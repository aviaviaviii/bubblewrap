import { describe, it, expect } from "vitest";
import {
  FAILED_EVENT,
  SIGNUP_EVENT,
  SIGNUP_KEY,
  captureSignup,
  captureSignupFailed,
  CRITICAL,
  consumeSignup,
  failedProperties,
  flushNewsletterSignup,
  interpretSignupResponse,
  pageCapture,
  rememberSignup,
  sendNewsletter,
  signupProperties,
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

const jsonOk = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const textOk = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });

describe("signup payloads", () => {
  it("only includes page, placement and confirmed, never an email", () => {
    const props = signupProperties("/live", "footer", true);
    expect(props).toEqual({ page: "/live", placement: "footer", confirmed: true });
    expect(props).not.toHaveProperty("email");
    expect(JSON.stringify(props)).not.toMatch(/reader@example\.com|@/);
  });

  it("failed payloads only include a short error, never an email", () => {
    const props = failedProperties("write_failed");
    expect(props).toEqual({ error: "write_failed" });
    expect(props).not.toHaveProperty("email");
    expect(JSON.stringify(props)).not.toMatch(/@/);
  });

  it("capture calls never pass the email address", () => {
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const capture = (event: string, properties?: Record<string, string | boolean>) => {
      events.push({ event, properties });
    };
    captureSignup(capture, { page: "/live", placement: "footer", confirmed: true });
    captureSignupFailed(capture, "network");
    expect(events).toEqual([
      { event: SIGNUP_EVENT, properties: { page: "/live", placement: "footer", confirmed: true } },
      { event: FAILED_EVENT, properties: { error: "network" } },
    ]);
    for (const e of events) {
      expect(e.properties).not.toHaveProperty("email");
      expect(JSON.stringify(e)).not.toMatch(/reader@example\.com/);
    }
  });

  it("sends signup and failure events instantly, skipping PostHog's 3 second batch queue", () => {
    // Regression: PostHog sends $pageview at once but queues custom events, so a visitor
    // leaving /success within 3 seconds kept the pageview and lost newsletter_signup.
    const calls: unknown[][] = [];
    const capture = (...args: unknown[]) => void calls.push(args);
    captureSignup(capture as never, { page: "/", placement: "footer", confirmed: false });
    captureSignupFailed(capture as never, "network");
    expect(CRITICAL).toEqual({ send_instantly: true, transport: "sendBeacon" });
    expect(calls.map((c) => c[2])).toEqual([CRITICAL, CRITICAL]);
  });

  it("swallows a throwing capture so it cannot break the caller", () => {
    expect(() => captureSignup(() => { throw new Error("ph"); }, { page: "/", placement: "footer", confirmed: true })).not.toThrow();
    expect(() => captureSignupFailed(() => { throw new Error("ph"); }, "network")).not.toThrow();
  });
});

describe("interpretSignupResponse", () => {
  it("treats JSON {ok: true} as confirmed", () => {
    expect(interpretSignupResponse(200, '{"ok":true}')).toEqual({ kind: "confirmed" });
  });

  it("treats JSON {ok: false} as a failure with the script's error code", () => {
    expect(interpretSignupResponse(200, '{"ok":false,"error":"write_failed"}')).toEqual({ kind: "failed", error: "write_failed" });
    expect(interpretSignupResponse(200, '{"ok":false}')).toEqual({ kind: "failed", error: "write_failed" });
  });

  it("treats the previous script's plain ok as unconfirmed success", () => {
    expect(interpretSignupResponse(200, "ok")).toEqual({ kind: "unconfirmed" });
    expect(interpretSignupResponse(200, "  ok\n")).toEqual({ kind: "unconfirmed" });
  });

  it("maps the previous script's invalid email text to invalid_email", () => {
    expect(interpretSignupResponse(200, "invalid email")).toEqual({ kind: "failed", error: "invalid_email" });
  });

  it("treats non-JSON or unusable JSON as bad_response", () => {
    expect(interpretSignupResponse(200, "nope")).toEqual({ kind: "failed", error: "bad_response" });
    expect(interpretSignupResponse(200, '{"ok":"yes"}')).toEqual({ kind: "failed", error: "bad_response" });
    expect(interpretSignupResponse(500, "ok")).toEqual({ kind: "failed", error: "bad_response" });
  });
});

describe("sessionStorage handoff", () => {
  it("stores page, placement and confirmed, then flush fires the signup event once", () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    expect(rememberSignup(storage, { page: "/live", placement: "footer", confirmed: true })).toBe(true);
    expect(JSON.parse(storage.getItem(SIGNUP_KEY)!)).toEqual({ page: "/live", placement: "footer", confirmed: true });
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/live", placement: "footer", confirmed: true } }]);
    expect(storage.getItem(SIGNUP_KEY)).toBeNull();
    expect(JSON.stringify(events)).not.toMatch(/@/);

    events.length = 0;
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([]);
  });

  it("drops extra fields such as an email if they were written to storage", () => {
    const storage = memoryStorage();
    storage.setItem(SIGNUP_KEY, JSON.stringify({ page: "/", placement: "footer", confirmed: true, email: "reader@example.com" }));
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    flushNewsletterSignup({
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/", placement: "footer", confirmed: true } }]);
    expect(JSON.stringify(events)).not.toMatch(/reader@example\.com/);
    expect(events[0].properties).not.toHaveProperty("email");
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
  it("does not fire a signup event on a confirmed send; it defers to /success via storage", async () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const assigned: string[] = [];
    const fetched: RequestInit[] = [];
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/live",
      placement: "footer",
      fetch: (async (_url, init) => {
        fetched.push(init ?? {});
        return jsonOk({ ok: true });
      }) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(fetched).toHaveLength(1);
    expect(fetched[0].method).toBe("POST");
    expect(fetched[0].mode).toBeUndefined();
    expect(fetched[0].headers).toBeUndefined();
    expect(fetched[0].redirect).toBe("follow");
    expect(fetched[0].body).toBeInstanceOf(URLSearchParams);
    expect(assigned).toEqual(["/success"]);
    expect(events).toEqual([]);
    expect(consumeSignup(storage)).toEqual({ page: "/live", placement: "footer", confirmed: true });
  });

  it("treats the previous script's plain ok as unconfirmed success, and still redirects", async () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const assigned: string[] = [];
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => textOk("ok")) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage,
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(assigned).toEqual(["/success"]);
    expect(events).toEqual([]);
    expect(consumeSignup(storage)).toEqual({ page: "/", placement: "footer", confirmed: false });
  });

  it("fires newsletter_signup only after a successful send when storage is blocked", async () => {
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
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
        return jsonOk({ ok: true });
      }) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage: blockedStorage(),
      capture: (event, properties) => events.push({ event, properties }),
    });
    expect(phase).toBe("after-fetch");
    expect(assigned).toEqual(["/success"]);
    expect(events).toEqual([{ event: SIGNUP_EVENT, properties: { page: "/", placement: "footer", confirmed: true } }]);
    expect(JSON.stringify(events)).not.toMatch(/reader@example\.com/);
  });

  it("still redirects when storage is blocked and PostHog capture throws", async () => {
    const assigned: string[] = [];
    let retry = false;
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => jsonOk({ ok: true })) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage: blockedStorage(),
      capture: () => {
        throw new Error("ph");
      },
      onRetry: () => {
        retry = true;
      },
    });
    expect(assigned).toEqual(["/success"]);
    expect(retry).toBe(false);
  });

  it("does not fetch or fire events when the form has no action", async () => {
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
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
        return jsonOk({ ok: true });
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

  it("fires newsletter_signup_failed with the script error when ok is false, and does not redirect", async () => {
    const storage = memoryStorage();
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const assigned: string[] = [];
    let retry = false;
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => jsonOk({ ok: false, error: "write_failed" })) as typeof fetch,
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
    expect(events).toEqual([{ event: FAILED_EVENT, properties: { error: "write_failed" } }]);
    expect(events[0].properties).not.toHaveProperty("email");
  });

  it("fires newsletter_signup_failed with network if the request never gets through, and still shows Try again if capture throws", async () => {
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
      storage: memoryStorage(),
      capture: () => {
        throw new Error("ph");
      },
      onRetry: () => {
        retry = true;
      },
    });
    expect(retry).toBe(true);
    expect(assigned).toEqual([]);
  });

  it("fires newsletter_signup_failed with bad_response for unusable non-JSON", async () => {
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const assigned: string[] = [];
    let retry = false;
    await sendNewsletter({
      action: "https://script.google.com/macros/s/example/exec",
      successUrl: "/success",
      body: emailBody(),
      page: "/",
      placement: "footer",
      fetch: (async () => textOk("unexpected")) as typeof fetch,
      assign: (url) => assigned.push(url),
      storage: memoryStorage(),
      capture: (event, properties) => events.push({ event, properties }),
      onRetry: () => {
        retry = true;
      },
    });
    expect(retry).toBe(true);
    expect(assigned).toEqual([]);
    expect(events).toEqual([{ event: FAILED_EVENT, properties: { error: "bad_response" } }]);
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
    const events: { event: string; properties?: Record<string, string | boolean> }[] = [];
    const ph = {
      capture(event: string, properties?: Record<string, string | boolean>) {
        events.push({ event, properties });
      },
    };
    g.posthog = ph;
    const capture = pageCapture();
    capture?.("newsletter_signup", { page: "/", placement: "footer", confirmed: true });
    expect(events).toEqual([{ event: "newsletter_signup", properties: { page: "/", placement: "footer", confirmed: true } }]);
    g.posthog = prev;
  });
});
