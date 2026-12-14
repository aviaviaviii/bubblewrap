// The public site as a visitor uses it: browse, filter by tag, night mode, sign up.
import { test, expect, POSTHOG_URL } from "./posthog-fixture";
import { readFileSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";
import data from "../src/data/gifts.json" with { type: "json" };

const live = data.filter((g) => !g.draft);
const tags = [...new Set(live.flatMap((g) => g.tags))].sort();
// NEW renders 16 (enough for 8 columns) and CSS shows only full rows; see below.
const NEW_COUNT = 16;
const SCRIPT = /script\.google\.com/;
// The one outside service the public pages may call: PostHog analytics, chosen on
// purpose (see Head.astro). Its events go to us.i.posthog.com and its script comes
// from us-assets.i.posthog.com (site.config.ts `posthog.host`); anything else outside
// still fails the check below. Written out here because site.config.ts reads
// import.meta.env, which Playwright's Node runner doesn't provide.
const ANALYTICS = /(^|\.)i\.posthog\.com$/;

test.describe("home", () => {
  test("shows NEW and SORTED BY PRICE with every live gift", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("bubblewrap - gifts that feel like art");
    const sections = page.locator("section.section");
    await expect(sections.nth(0).locator("h2")).toHaveText("NEW");
    await expect(sections.nth(1).locator("h2")).toHaveText("SORTED BY PRICE");
    await expect(sections.nth(0).locator(".card")).toHaveCount(Math.min(NEW_COUNT, live.length));
    await expect(sections.nth(1).locator(".card")).toHaveCount(live.length);
  });

  test("prices are sorted high to low and shown in rupees", async ({ page }) => {
    await page.goto("/");
    const prices = await page.locator("section.section").nth(1).locator(".card-price").allTextContents();
    expect(prices.every((p) => /^₹[\d,]+$/.test(p))).toBe(true);
    const nums = prices.map((p) => Number(p.replace(/[₹,]/g, "")));
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
  });

  test("no draft is shown", async ({ page }) => {
    await page.goto("/");
    const links = await page.locator(".card").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    for (const d of data.filter((g) => g.draft)) expect(links).not.toContain(d.link);
  });

  test("cards open the shop in a new tab, safely, with alt text", async ({ page }) => {
    await page.goto("/");
    const card = page.locator(".card").first();
    await expect(card).toHaveAttribute("target", "_blank");
    await expect(card).toHaveAttribute("rel", /noopener/);
    await expect(card.locator("img")).toHaveAttribute("alt", /.+/);
  });

  test("only the first images load eagerly", async ({ page }) => {
    await page.goto("/");
    const loading = await page.locator(".card img").evaluateAll((imgs) => imgs.map((i) => i.getAttribute("loading")));
    expect(loading.slice(0, 10).every((l) => l === "eager")).toBe(true);
    expect(loading.slice(NEW_COUNT).every((l) => l === "lazy")).toBe(true);
  });

  test("makes no third-party requests and logs no errors", async ({ page }) => {
    const errors: string[] = [];
    const outside: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.hostname !== "localhost" && !u.protocol.startsWith("data") && !ANALYTICS.test(u.hostname)) outside.push(r.url());
    });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    expect(outside).toEqual([]);
    expect(errors.filter((e) => !/Failed to load resource.*404/.test(e))).toEqual([]);
  });

  test("fits the screen with no sideways scroll", async ({ page }) => {
    await page.goto("/");
    const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(scroll).toBeLessThanOrEqual(width);
  });

  // Columns follow the width up to an 8-column cap (global.css `.grid`), so
  // tablets and wide monitors fill the screen instead of stopping at 3 or 5.
  // NEW then shows only full rows: the fewest that reach 9 gifts.
  const COLUMNS: [number, number, number][] = [
    [820, 3, 9], [1024, 4, 12], [1180, 4, 12], [1366, 5, 10], [1512, 6, 12], [1788, 7, 14], [1920, 7, 14], [2560, 8, 16],
  ];
  for (const [width, cols, shown] of COLUMNS) {
    test(`shows ${cols} columns and ${shown} NEW gifts in full rows at ${width}px`, async ({ page, isMobile }) => {
      test.skip(isMobile, "phone widths keep their own 3-column grid");
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const tops = await page.locator("section.section").first().locator(".grid > li")
        .evaluateAll((lis) => lis.filter((li) => li.getClientRects().length).map((li) => Math.round(li.getBoundingClientRect().top)));
      expect(tops.filter((t) => t === tops[0])).toHaveLength(cols);
      expect(tops).toHaveLength(shown);
    });
  }

  test("NEW shows 9 gifts in 3 full rows on a phone", async ({ page, isMobile }) => {
    test.skip(!isMobile, "phone only");
    await page.goto("/");
    await expect(page.locator("section.section").first().locator(".grid > li:visible")).toHaveCount(9);
  });
});

test.describe("price filter", () => {
  const priced = (lo: number, hi: number) => live.filter((g) => g.price >= lo && g.price < hi).length;

  test("narrows SORTED BY PRICE to one band, low to high, and leaves NEW alone", async ({ page }) => {
    await page.goto("/");
    const sorted = page.locator("section.section").nth(1);
    const menu = sorted.getByLabel("Price");
    const shownPrices = async () =>
      (await sorted.locator(".card:visible .card-price").allTextContents()).map((p) => Number(p.replace(/[₹,]/g, "")));
    await expect(menu).toHaveValue("");
    await menu.selectOption("1000-2500");
    await expect(page).toHaveURL(/\?price=1000-2500$/);
    await expect(sorted.locator(".card:visible")).toHaveCount(priced(1000, 2500));
    const band = await shownPrices();
    expect(band.every((p) => p >= 1000 && p < 2500)).toBe(true);
    expect(band).toEqual([...band].sort((a, b) => a - b));
    await expect(page.locator("section.section").nth(0).locator(".card")).toHaveCount(Math.min(NEW_COUNT, live.length));
    await menu.selectOption("");
    await expect(page).toHaveURL(/\/$/);
    await expect(sorted.locator(".card:visible")).toHaveCount(live.length);
    const all = await shownPrices();
    expect(all).toEqual([...all].sort((a, b) => b - a));
  });

  test("a shared ?price= link opens filtered, on tag pages too", async ({ page }) => {
    await page.goto("/read?price=over-10000");
    const sorted = page.locator("section.section").nth(1);
    await expect(sorted.getByLabel("Price")).toHaveValue("over-10000");
    await expect(sorted.locator(".card:visible")).toHaveCount(live.filter((g) => g.tags.includes("read") && g.price >= 10000).length);
  });

  test("UNDER ₹500 shows only gifts under ₹500, low to high", async ({ page }) => {
    await page.goto("/?price=under-500");
    const sorted = page.locator("section.section").nth(1);
    await expect(sorted.getByLabel("Price")).toHaveValue("under-500");
    await expect(sorted.locator(".card:visible")).toHaveCount(priced(0, 500));
    const prices = (await sorted.locator(".card:visible .card-price").allTextContents()).map((p) => Number(p.replace(/[₹,]/g, "")));
    expect(prices.every((p) => p < 500)).toBe(true);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  test("an unknown ?price= shows everything", async ({ page }) => {
    await page.goto("/?price=free");
    await expect(page.locator("section.section").nth(1).locator(".card:visible")).toHaveCount(live.length);
  });
});

test.describe("tags", () => {
  test("nav marks the current page", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: "ALL", exact: true })).toHaveAttribute("aria-current", "page");
    await page.goto("/live");
    await expect(page.getByRole("link", { name: "LIVE", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "ALL", exact: true })).not.toHaveAttribute("aria-current", "page");
  });

  test("clicking a nav tag filters the list", async ({ page, isMobile }) => {
    test.skip(isMobile, "nav layout differs on phones; covered by the direct-visit test");
    await page.goto("/");
    await page.getByRole("link", { name: "PLAY", exact: true }).click();
    await expect(page).toHaveURL(/\/play$/);
    await expect(page.locator("section.section").nth(1).locator(".card")).toHaveCount(live.filter((g) => g.tags.includes("play")).length);
  });

  for (const tag of tags) {
    test(`/${tag} only lists ${tag} gifts`, async ({ page }) => {
      await page.goto(`/${tag}`);
      await expect(page).toHaveTitle(`${tag} · bubblewrap - gifts that feel like art`);
      const links = await page.locator("section.section").nth(1).locator(".card").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      const expected = new Set(live.filter((g) => g.tags.includes(tag)).map((g) => g.link));
      expect(links.length).toBe(expected.size);
      expect(links.every((l) => expected.has(l!))).toBe(true);
    });
  }
});

test.describe("night mode", () => {
  // The theme follows the visitor's local clock (day 7:00 to 19:00); a tap holds until
  // the next switch. Dates have no offset, so they read as the browser's local time.
  test("is day in the daytime and night at night", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-18T10:00:00"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("#theme-toggle")).toHaveText("NIGHT");

    await page.clock.setFixedTime(new Date("2026-11-18T21:00:00"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("#theme-toggle")).toHaveText("DAY");
  });

  test("ignores the system setting", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.clock.setFixedTime(new Date("2026-11-18T10:00:00"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("a tap is remembered across pages until the next switch", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-18T10:00:00"));
    await page.goto("/");
    const btn = page.locator("#theme-toggle");
    await btn.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(btn).toHaveText("DAY");
    await page.goto("/read");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // After 19:00 the tap has expired and the clock decides again (night).
    await page.clock.setFixedTime(new Date("2026-11-18T19:30:00"));
    await page.goto("/");
    await page.locator("#theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    // The next morning the clock takes over again.
    await page.clock.setFixedTime(new Date("2026-11-19T08:00:00"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.clock.setFixedTime(new Date("2026-11-19T20:00:00"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});

async function installCaptureSpy(page: import("@playwright/test").Page) {
  // Stub PostHog before the page snippet runs. The official loader leaves an
  // existing window.posthog alone when __loaded is set, so tests can record
  // captures without sending anything to the project.
  await page.addInitScript(() => {
    const events: { event: string; properties?: Record<string, unknown> }[] = [];
    (window as unknown as { __bwEvents: typeof events }).__bwEvents = events;
    (window as unknown as { posthog: { __loaded: boolean; init: () => void; capture: (event: string, properties?: Record<string, unknown>) => void } }).posthog = {
      __loaded: true,
      init() {},
      capture(event, properties) {
        events.push({ event, properties: { ...(properties || {}) } });
      },
    };
  });
}


function expectNoEmailInEvents(
  events: { event: string; properties?: Record<string, unknown> }[],
  url: string,
) {
  for (const ev of events) {
    expect(ev.properties ?? {}).not.toHaveProperty("email");
    expect(JSON.stringify(ev.properties ?? {})).not.toMatch(/reader@example\.com/i);
  }
  expect(JSON.stringify(events)).not.toMatch(/reader@example\.com/i);
  expect(url).not.toMatch(/reader@example\.com/i);
  expect(url).not.toMatch(/[?&]email=/i);
}

test.describe("newsletter", () => {
  test.beforeEach(async ({ page }) => {
    await installCaptureSpy(page);
  });

  test("a signup posts to the Apps Script and lands on /success", async ({ page }) => {
    let sent: URLSearchParams | null = null;
    await page.route(SCRIPT, async (route) => {
      sent = new URLSearchParams(route.request().postData() ?? "");
      await route.fulfill({ status: 200, body: "ok" });
    });
    await page.goto("/live");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/success$/);
    await expect(page.getByText("Thanks love <3")).toBeVisible();
    expect(sent!.get("email")).toBe("reader@example.com");
    expect(sent!.get("page")).toBe("/live");
    expect(sent!.get("website")).toBe("");
  });

  test("an invalid email never leaves the page", async ({ page }) => {
    let calls = 0;
    await page.route(SCRIPT, (r) => (calls++, r.fulfill({ body: "ok" })));
    await page.goto("/");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(calls).toBe(0);
  });

  test("a network failure says Try again and lets them retry", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.abort("internetdisconnected"));
    await page.goto("/");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  test("the success page links home", async ({ page }) => {
    await page.goto("/success");
    await page.getByRole("link", { name: "Woahh! take me back" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("a successful signup fires newsletter_signup on /success, with no email", async ({ page }) => {
    await page.route(SCRIPT, (route) => route.fulfill({ status: 200, body: "ok" }));
    await page.goto("/live");
    await page.getByLabel("Email").fill("reader@example.com");
    const eventsBeforeClick = await page.evaluate(() => (window as unknown as { __bwEvents: unknown[] }).__bwEvents.slice());
    expect(eventsBeforeClick).toEqual([]);
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/success$/);
    await expect.poll(async () =>
      page.evaluate(() => (window as unknown as { __bwEvents: { event: string }[] }).__bwEvents.filter((e) => e.event === "newsletter_signup").length),
    ).toBe(1);
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: { event: string; properties?: Record<string, unknown> }[] }).__bwEvents);
    const signups = events.filter((e) => e.event === "newsletter_signup");
    const failures = events.filter((e) => e.event === "newsletter_signup_failed");
    expect(signups).toEqual([{ event: "newsletter_signup", properties: { page: "/live", placement: "footer", confirmed: false } }]);
    expect(failures).toEqual([]);
    expectNoEmailInEvents(events, page.url());
  });

  test("a network failure fires newsletter_signup_failed with error and no email", async ({ page }) => {
    await page.route(SCRIPT, (route) => route.abort("internetdisconnected"));
    await page.goto("/");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: { event: string; properties?: Record<string, unknown> }[] }).__bwEvents);
    expect(events).toEqual([{ event: "newsletter_signup_failed", properties: { error: "network" } }]);
    expectNoEmailInEvents(events, page.url());
    expect(page.url()).not.toMatch(/success/);
  });

  test("an invalid email does not fire a signup or failure event", async ({ page }) => {
    let calls = 0;
    await page.route(SCRIPT, (route) => (calls++, route.fulfill({ body: "ok" })));
    await page.goto("/");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(calls).toBe(0);
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: unknown[] }).__bwEvents);
    expect(events).toEqual([]);
  });

  test("a direct visit to /success does not fire newsletter_signup", async ({ page }) => {
    await page.goto("/success");
    await expect(page.getByText("Thanks love <3")).toBeVisible();
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: unknown[] }).__bwEvents);
    expect(events).toEqual([]);
  });

  test("a JSON ok reply fires newsletter_signup with confirmed true and no email", async ({ page }) => {
    await page.route(SCRIPT, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) }),
    );
    await page.goto("/live");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/success$/);
    await expect.poll(async () =>
      page.evaluate(() => (window as unknown as { __bwEvents: { event: string }[] }).__bwEvents.filter((e) => e.event === "newsletter_signup").length),
    ).toBe(1);
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: { event: string; properties?: Record<string, unknown> }[] }).__bwEvents);
    expect(events.filter((e) => e.event === "newsletter_signup")).toEqual([
      { event: "newsletter_signup", properties: { page: "/live", placement: "footer", confirmed: true } },
    ]);
    expect(events.filter((e) => e.event === "newsletter_signup_failed")).toEqual([]);
    expectNoEmailInEvents(events, page.url());
  });

  test("a JSON ok false reply fires newsletter_signup_failed with the script error", async ({ page }) => {
    await page.route(SCRIPT, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: "write_failed" }) }),
    );
    await page.goto("/");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: { event: string; properties?: Record<string, unknown> }[] }).__bwEvents);
    expect(events).toEqual([{ event: "newsletter_signup_failed", properties: { error: "write_failed" } }]);
    expectNoEmailInEvents(events, page.url());
    expect(page.url()).not.toMatch(/success/);
  });

  test("a non-JSON reply other than ok fires newsletter_signup_failed with bad_response", async ({ page }) => {
    await page.route(SCRIPT, (route) => route.fulfill({ status: 200, body: "unexpected" }));
    await page.goto("/");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
    const events = await page.evaluate(() => (window as unknown as { __bwEvents: { event: string; properties?: Record<string, unknown> }[] }).__bwEvents);
    expect(events).toEqual([{ event: "newsletter_signup_failed", properties: { error: "bad_response" } }]);
    expectNoEmailInEvents(events, page.url());
    expect(page.url()).not.toMatch(/success/);
  });
});

test.describe("PostHog is stubbed in browser tests", () => {
  test("no request reaches a PostHog host while browsing, filtering and signing up", async ({ page, posthogRequests }) => {
    await page.route(SCRIPT, (route) =>
      route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "ok" }),
    );
    await page.goto("/");
    await page.locator("section.section").nth(1).getByLabel("Price").selectOption("under-500");
    await page.goto("/read");
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/success$/);
    await page.waitForLoadState("networkidle");
    // The stub stands in for the library, so the loader never fetches it.
    expect(await page.evaluate(() => (window as unknown as { posthog?: { __loaded?: boolean } }).posthog?.__loaded)).toBe(true);
    expect(posthogRequests).toEqual([]);
  });
});

// Turns a PostHog ingest body into its events. Bodies arrive as plain JSON, gzip, or
// base64 (sendBeacon with ?compression=base64, or a form field data=<base64>).
function decodeEvents(buf: Buffer | null): { event: string; properties?: Record<string, unknown> }[] {
  if (!buf || buf.length === 0) return [];
  let text = "";
  if (buf[0] === 0x1f && buf[1] === 0x8b) text = gunzipSync(buf).toString();
  else if (buf[0] === 0x78) text = inflateSync(buf).toString();
  else text = buf.toString("utf8");
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    let b64 = trimmed;
    const form = new URLSearchParams(trimmed);
    if (form.has("data")) b64 = form.get("data")!;
    try {
      const raw = Buffer.from(b64, "base64");
      text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString() : raw.toString("utf8");
    } catch {
      text = trimmed;
    }
  }
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.batch)) return data.batch;
    return [data];
  } catch {
    throw new Error("Could not decode a PostHog ingest body");
  }
}

// The tests above replace window.posthog with a spy, so they never run the real library.
// That is how a signup event that PostHog held back in its batch queue went unnoticed: the
// spy records a capture the moment it is called, the real library does not. This one runs
// the real posthog-js 1.458.10 from a checked-in copy (e2e/fixtures) and answers every
// request to a PostHog host itself, so nothing reaches the network. It checks that the
// signup event goes out as soon as /success loads.
test.describe("newsletter with the real PostHog library", () => {
  test.use({ posthogStub: false });
  test.skip(({ browserName, isMobile }) => browserName !== "chromium" || isMobile, "one real-library run is enough");

  test("newsletter_signup is sent at once on /success, not after PostHog's 3 second batch", async ({ page, posthogRequests }) => {
    // PostHog drops events from anything that looks like an automated browser.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
      Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
    });
    await page.route(SCRIPT, (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "ok" }));

    const answered = new Set<string>();
    const unexpected: string[] = [];
    const sent: { events: { event: string; properties?: Record<string, unknown> }[]; at: number }[] = [];
    const decoded: string[] = [];
    const library = readFileSync(new URL("./fixtures/posthog-array-1.458.10.txt", import.meta.url));
    const cors = { "access-control-allow-origin": "*" };

    await page.route(POSTHOG_URL, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      answered.add(req.url());
      if (path === "/static/array.js") {
        return route.fulfill({ status: 200, contentType: "application/javascript", headers: cors, body: library });
      }
      if (/\/config(\.js)?$/.test(path)) {
        // Remote config as JSON, or as the JS form when the .js path is requested.
        const cfg = JSON.stringify({ token: "test", supportedCompression: ["gzip-js"], autocapture_opt_out: false });
        return path.endsWith(".js")
          ? route.fulfill({ status: 200, contentType: "application/javascript", headers: cors, body: cfg })
          : route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: cfg });
      }
      if (/^\/(flags|decide)\/?$/.test(path)) {
        return route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ featureFlags: {}, featureFlagPayloads: {}, errorsWhileComputingFlags: false }) });
      }
      if (/^\/(e|batch|i\/v0\/e|s)\/?$/.test(path)) {
        const events = decodeEvents(req.postDataBuffer());
        for (const ev of events) decoded.push(JSON.stringify(ev));
        sent.push({ events, at: Date.now() });
        return route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: '{"status":1}' });
      }
      if (/^\/static\/.*\.js$/.test(path) || /surveys/.test(path)) {
        // Optional extensions (recorder, surveys, web vitals) and survey definitions.
        return path.endsWith(".js")
          ? route.fulfill({ status: 200, contentType: "application/javascript", headers: cors, body: "" })
          : route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: '{"surveys":[]}' });
      }
      unexpected.push(req.method() + " " + req.url());
      return route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: "{}" });
    });

    await page.goto("/live", { waitUntil: "load" });
    await page.waitForFunction(() => (window as unknown as { posthog?: { __loaded?: boolean } }).posthog?.__loaded === true, null, { timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { posthog?: { version?: string } }).posthog?.version)).toBe("1.458.10");

    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByRole("button", { name: "Subscribe" }).click();
    await expect(page).toHaveURL(/\/success$/);
    const arrived = Date.now();

    await expect.poll(() => sent.some((s) => s.events.some((e) => e.event === "newsletter_signup")), { timeout: 2000, intervals: [100] }).toBe(true);
    const signupBatch = sent.find((s) => s.events.some((e) => e.event === "newsletter_signup"))!;
    expect(signupBatch.at - arrived).toBeLessThan(2000);
    const signup = signupBatch.events.find((e) => e.event === "newsletter_signup")!;
    expect(signup.properties).toMatchObject({ page: "/live", placement: "footer" });

    // Beacon and compressed bodies are base64 or gzip, so check the decoded events.
    await page.waitForTimeout(3500);
    expect(decoded.length).toBeGreaterThan(0);
    for (const text of decoded) {
      expect(text).not.toMatch(/reader@example\.com/i);
      expect(text).not.toContain("@");
    }
    for (const s of sent) for (const e of s.events) expect(e.properties ?? {}).not.toHaveProperty("email");

    // Every request to a PostHog host was answered by this test, and none was left for the network.
    expect(unexpected).toEqual([]);
    expect(posthogRequests.length).toBeGreaterThan(0);
    expect(posthogRequests.filter((u) => !answered.has(u))).toEqual([]);
  });
});
