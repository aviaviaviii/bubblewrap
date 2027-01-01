// Keeps every browser test off PostHog project 745883.
//
// The built pages load PostHog in production, and the e2e server serves that build,
// so any test that did not stub it used to send real pageviews, autocapture and
// web vitals to the project. This fixture runs for every test in every e2e file:
//
// 1. A stub window.posthog with __loaded set is installed before any page script.
//    PostHog's loader leaves an existing loaded posthog alone, so array.js is never
//    fetched and nothing is queued for sending. Captures land in window.__bwEvents,
//    the same array the capture-spy tests read.
// 2. Any request to a PostHog host is aborted anyway, as a second line of defence.
// 3. Every request to a PostHog host is recorded in posthogRequests, which the guard
//    test checks stays empty.
//
// A test that installs its own window.posthog (the capture spy, or the throwing stub)
// adds its init script after this one, so its stub wins.
import { test as base, expect } from "@playwright/test";

export const POSTHOG_URL = /(^|\/\/|\.)([a-z0-9-]+\.)*posthog\.com(?::\d+)?(\/|$)/i;

// posthogStub: false turns off the stub window.posthog so a test can run the real
// library (served from e2e/fixtures). Requests to PostHog hosts are still recorded in
// posthogRequests and still aborted unless the test answers them itself, because a route
// the test registers later is tried before this one.
export const test = base.extend<{ posthogRequests: string[]; posthogStub: boolean }>({
  posthogStub: [true, { option: true }],
  posthogRequests: [
    async ({ context, posthogStub }, use) => {
      const requests: string[] = [];
      context.on("request", (r) => {
        if (POSTHOG_URL.test(r.url())) requests.push(r.url());
      });
      if (posthogStub) await context.addInitScript(() => {
        const w = window as unknown as {
          __bwEvents?: { event: string; properties?: Record<string, unknown> }[];
          posthog?: unknown;
        };
        const events: { event: string; properties?: Record<string, unknown> }[] = [];
        w.__bwEvents = events;
        const stub: Record<string, unknown> = {
          __loaded: true,
          capture(event: string, properties?: Record<string, unknown>) {
            events.push({ event, properties: { ...(properties || {}) } });
          },
        };
        // Any other posthog method the page might call is a no-op.
        w.posthog = new Proxy(stub, {
          get(target, key) {
            if (key in target) return target[key as string];
            if (typeof key === "symbol") return undefined;
            return () => undefined;
          },
        });
      });
      await context.route(POSTHOG_URL, (route) => route.abort());
      await use(requests);
    },
    { auto: true },
  ],
});

export { expect };
