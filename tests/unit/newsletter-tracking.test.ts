import { describe, it, expect } from "vitest";
import {
  FAILED_EVENT,
  SIGNUP_EVENT,
  SIGNUP_KEY,
  captureSignup,
  captureSignupFailed,
  consumeSignup,
  failedProperties,
  flushNewsletterSignup,
  rememberSignup,
  sendNewsletter,
  signupProperties,
  pageCapture,
} from "../../src/lib/newsletter-tracking";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear() {
      m.clear();
    },
    getItem(k) {
      return m.has(k) ? m.get(k)! : null;
    },
    setItem(k, v) {
      m.set(k, String(v));
    },
    removeItem(k) {
      m.delete(k);
    },
    key(i) {
      return [...m.keys()][i] ?? null;
    },
  };
}

function blockedStorage(): Storage {
  return {
    get length() {
      return 0;
    },
    clear() {},
    getItem() {
      return null;
    },
    setItem() {
      throw new Error("blocked");
    },
    removeItem() {},
    key() {
      return null;
    },
  };
}

const emailBody = () => new URLSearchParams({ email: "reader@example.com", page: "/live", website: "" });

describe("signup payloads", () => {
  it("only includes page and placement, never an email", () => {
    const props = signupProperties("/live", "footer");
    expect(props).toEqual({ page: "/live", placement: "footer" });
    expect(props).not.toHaveProperty("email");
    expect(JSON.stringify(props)).not.toMatch(/@|email/i);
  });

  it("failed payloads only include a short error, never an email", () => {
    const props = failedProperties("network");
    expect(props).toEqual({ error: "network" });
    expect(props).not.toHaveProperty("email");
    expect(JSON.stringify(props)).not.toMatch(/@|email/i);
  });

  it("capture calls never pass the email address", () => {
    const events: { event: string; properties?: Record<string, string> }[] = [];
    const capture = (event: string, properties?: Record<string, string>) => {
      events.push({ event, properties });
    };
    captureSignup(capture, { page: "/live", placement: "footer" });
    captureSignupFailed(capture, "network");
    expect(events).toEqual([
      { event: SIGNUP_EVENT, properties: { page: "/live", placement: "footer" } },
      { event: FAILED_EVENT, properties: { error: "network" } },
    ]);
    for (const e of events) {
      expect(JSON.stringify(e)).not.toMatch(/reader@example\.com|email/i);
    }
  });
});

describe("sessionStorage handoff", () => {
  it("stores only page and placement, then flush fires the signup event once", () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string> }[] = [];
    expect(rememberSignup(storage, { page: "/live", placement: "footer" })).toBe(true);
    expect(JSON.parse(storage.getItem(SIGNUP_KEY)!)).toEqual({ page: "/live", placement: "footer" });
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/live", placement: "footer" } }]);
    expect(storage.getItem(SIGNUP_KEY)).toBeNull();
    expect(JSON.stringify(events)).not.toMatch(/@|email/i);

    events.length = 0;
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([]);
  });

  it("drops extra fields such as an email if they were written to storage", () => {
    const storage = memoryStorage();
    storage.setItem(SIGNUP_KEY, JSON.stringify({ page: "/", placement: "footer", email: "reader@example.com" }));
    const events: { event: string; properties?: Record<string, string> }[] = [];
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/", placement: "footer" } }]);
    expect(JSON.stringify(events)).not.toMatch(/reader@example\.com|email/i);
  });

  it("consumeSignup returns null for missing or invalid values", () => {
    const storage = memoryStorage();
    expect(consumeSignup(storage)).toBeNull();
    storage.setItem(SIGNUP_KEY, "not-json");
    expect(consumeSignup(storage)).toBeNull();
    storage.setItem(SIGNUP_KEY, JSON.stringify({ page: "/live" }));
    expect(consumeSignup(storage)).toBeNull();
  });
});

describe("sendNewsletter", () => {
  it("does not fire a signup event on a successful send; it defers to /success via storage", async () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string> }[] = [];
    const assigned: string[] = [];
    let fetched = 0;
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/live",
      placement: "footer",
      fetch: (async () => {
        fetched += 1;
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(fetched).toBe(1);
    expect(assigned).toEqual(["/success"]);
    expect(events).toEqual([]);
    expect(consumeSignup(storage)).toEqual({ page: "/live", placement: "footer" });
  });

  it("fires newsletter_signup only after a successful send when storage is blocked", async () => {
    const events: { event: string; properties?: Record<string, string> }[] = [];
    const assigned: string[] = [];
    let phase: "before-fetch" | "after-fetch" = "before-fetch";
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => {
        expect(events).toEqual([]);
        phase = "after-fetch";
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage: blockedStorage(),
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(phase).toBe("after-fetch");
    expect(assigned).toEqual(["/success"]);
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/", placement: "footer" } }]);
    expect(JSON.stringify(events)).not.toMatch(/reader@example\.com|email/i);
  });

  it("does not fetch or fire events when the form has no action", async () => {
    const events: { event: string; properties?: Record<string, string> }[] = [];
    let fetched = 0;
    let soon = false;
    await sendNewsletter({
      action: "",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => {
        fetched += 1;
        return new Response(null);
      }) as typeof fetch,
      assign: () => {
        throw new Error("should not redirect");
      },
      storage: memoryStorage(),
      capture: (event, properties) => events.push({ event, properties }),
      onSoon: () => {
        soon = true;
      },
    });
    expect(soon).toBe(true);
    expect(fetched).toBe(0);
    expect(events).toEqual([]);
  });

  it("fires newsletter_signup_failed with a short error on network failure, and does not fire signup", async () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string> }[] = [];
    const assigned: string[] = [];
    let retry = false;
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage,
      capture: (event, properties) => events.push({ event, properties }),
      onRetry: () => {
        retry = true;
      },
    });
    expect(retry).toBe(true);
    expect(assigned).toEqual([]);
    expect(storage.getItem(SIGNUP_KEY)).toBeNull();
    expect(events).toEqual([{ event: FAILED_EVENT, properties: { error: "network" } }]);
    expect(JSON.stringify(events)).not.toMatch(/reader@example\.com|email/i);
  });
});

describe("pageCapture", () => {
  const g = globalThis as { posthog?: { capture?: unknown } };

  it("returns undefined when posthog is missing or capture is not a function", () => {
    const prev = g.posthog;
    delete g.posthog;
    expect(pageCapture()).toBeUndefined();
    g.posthog = {};
    expect(pageCapture()).toBeUndefined();
    g.posthog = prev;
  });

  it("binds posthog.capture when it exists", () => {
    const prev = g.posthog;
    const events: { event: string; properties?: Record<string, string> }[] = [];
    const ph = {
      capture(event: string, properties?: Record<string, string>) {
        events.push({ event, properties });
      },
    };
    g.posthog = ph;
    const capture = pageCapture();
    capture?.("newsletter_signup", { page: "/", placement: "footer" });
    expect(events).toEqual([{ event: "newsletter_signup", properties: { page: "/", placement: "footer" } }]);
    g.posthog = prev;
  });
});
