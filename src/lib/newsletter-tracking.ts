// Newsletter signup tracking for PostHog.
//
// The footer form POSTs to Google Apps Script as a normal CORS fetch (form-encoded
// body, no custom headers, so no preflight). Apps Script 302s to
// script.googleusercontent.com; the browser follows that and can read the body
// because ContentService sets Access-Control-Allow-Origin: *.
//
// The new script replies with JSON: {ok: true} after the row is written (or the
// email is already on the sheet), or {ok: false, error: "<short code>"}.
// newsletter_signup fires only then, on /success, with { page, placement, confirmed }.
// confirmed is true for JSON ok, and false for the previous script's plain "ok"
// text, so signups still work until that script is redeployed.
// newsletter_signup_failed uses the script's error code, "network" if the request
// never got through, or "bad_response" if the body is not usable. Neither event
// includes the email address. Both skip PostHog's batch queue (see CRITICAL below).

export const SIGNUP_EVENT = "newsletter_signup";
export const FAILED_EVENT = "newsletter_signup_failed";
export const SIGNUP_KEY = "bw-newsletter-signup";

export type SignupMemory = { page: string; placement: string; confirmed: boolean };
export type SignupProperties = { page: string; placement: string; confirmed: boolean };
export type CaptureOptions = { send_instantly?: boolean; transport?: "sendBeacon" | "fetch" | "XHR" };
export type Capture = (event: string, properties?: Record<string, string | boolean>, options?: CaptureOptions) => void;

// PostHog sends $pageview at once but holds every other event in a batch queue for about
// 3 seconds. A visitor who leaves /success inside that window (or whose phone freezes the
// tab) loses the signup while the pageview survives. Signup events are the ones we cannot
// afford to lose, so they skip the queue. sendBeacon also survives the redirect from the
// form page when sessionStorage is blocked.
export const CRITICAL: CaptureOptions = { send_instantly: true, transport: "sendBeacon" };

export type ScriptReply =
  | { kind: "confirmed" }
  | { kind: "unconfirmed" }
  | { kind: "failed"; error: string };

export type NewsletterDeps = {
  fetch: typeof fetch;
  assign: (url: string) => void;
  pathname: string;
  storage: Storage;
  capture?: Capture;
};

export function signupProperties(page: string, placement: string, confirmed: boolean): SignupProperties {
  return { page, placement, confirmed };
}

export function failedProperties(error: string): { error: string } {
  return { error: String(error) };
}

export function interpretSignupResponse(status: number, text: string): ScriptReply {
  const raw = String(text ?? "").trim();
  try {
    const data = JSON.parse(raw) as { ok?: unknown; error?: unknown };
    if (data && data.ok === true) return { kind: "confirmed" };
    if (data && data.ok === false) {
      const error = typeof data.error === "string" && data.error ? data.error : "write_failed";
      return { kind: "failed", error };
    }
    return { kind: "failed", error: "bad_response" };
  } catch {
    // Previous script replies with plain text, MimeType.TEXT.
  }
  if (status >= 200 && status < 300 && raw === "ok") return { kind: "unconfirmed" };
  if (status >= 200 && status < 300 && raw === "invalid email") return { kind: "failed", error: "invalid_email" };
  return { kind: "failed", error: "bad_response" };
}

export function rememberSignup(storage: Storage, data: SignupMemory): boolean {
  try {
    storage.setItem(SIGNUP_KEY, JSON.stringify(signupProperties(data.page, data.placement, data.confirmed)));
    return true;
  } catch {
    return false;
  }
}

export function consumeSignup(storage: Storage): SignupMemory | null {
  try {
    const raw = storage.getItem(SIGNUP_KEY);
    if (!raw) return null;
    storage.removeItem(SIGNUP_KEY);
    const data = JSON.parse(raw) as Partial<SignupMemory>;
    if (typeof data?.page !== "string" || typeof data?.placement !== "string") return null;
    return signupProperties(data.page, data.placement, data.confirmed === true);
  } catch {
    return null;
  }
}

export function captureSignup(capture: Capture | undefined, data: SignupMemory): void {
  try {
    capture?.(SIGNUP_EVENT, signupProperties(data.page, data.placement, data.confirmed), CRITICAL);
  } catch {
    // A throwing PostHog capture must not skip the /success redirect or show Try again.
  }
}

export function captureSignupFailed(capture: Capture | undefined, error: string): void {
  try {
    capture?.(FAILED_EVENT, failedProperties(error), CRITICAL);
  } catch {
    // A throwing capture must not hide the retry state.
  }
}

export function pageCapture(): Capture | undefined {
  const ph = (globalThis as { posthog?: { capture?: Capture } }).posthog;
  return typeof ph?.capture === "function" ? (ph.capture as Capture).bind(ph) : undefined;
}

export async function sendNewsletter(opts: {
  action: string;
  successUrl: string;
  body: URLSearchParams;
  page: string;
  placement: string;
  fetch: typeof fetch;
  assign: (url: string) => void;
  storage: Storage;
  capture?: Capture;
  onSoon?: () => void;
  onSending?: () => void;
  onRetry?: () => void;
}): Promise<void> {
  if (!opts.action) {
    opts.onSoon?.();
    return;
  }
  opts.onSending?.();
  let response: Response;
  try {
    // Never add custom headers. URLSearchParams is form-encoded and stays a simple request;
    // a CORS preflight would fail against Apps Script.
    response = await opts.fetch(opts.action, { method: "POST", body: opts.body, redirect: "follow" });
  } catch {
    captureSignupFailed(opts.capture, "network");
    opts.onRetry?.();
    return;
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    captureSignupFailed(opts.capture, "bad_response");
    opts.onRetry?.();
    return;
  }
  const result = interpretSignupResponse(response.status, text);
  if (result.kind === "failed") {
    captureSignupFailed(opts.capture, result.error);
    opts.onRetry?.();
    return;
  }
  const memory = { page: opts.page, placement: opts.placement, confirmed: result.kind === "confirmed" };
  const remembered = rememberSignup(opts.storage, memory);
  // If sessionStorage is blocked, fire now so the signup is not lost on redirect.
  if (!remembered) captureSignup(opts.capture, memory);
  opts.assign(opts.successUrl || "/success");
}

export function flushNewsletterSignup(deps: { storage: Storage; capture?: Capture }): void {
  const data = consumeSignup(deps.storage);
  if (data) captureSignup(deps.capture, data);
}

export function bindNewsletterForm(form: HTMLFormElement, deps?: Partial<NewsletterDeps>): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    const resolved: NewsletterDeps = {
      fetch: deps?.fetch ?? ((...args) => fetch(...args)),
      assign: deps?.assign ?? ((url) => {
        location.href = url;
      }),
      pathname: deps?.pathname ?? location.pathname,
      storage: deps?.storage ?? sessionStorage,
      capture: deps?.capture ?? pageCapture(),
    };
    void sendNewsletter({
      action: form.getAttribute("action") ?? "",
      successUrl: form.dataset.success || "/success",
      body: new URLSearchParams(
        [...new FormData(form)].filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ),
      page: resolved.pathname,
      placement: form.dataset.placement || "footer",
      fetch: resolved.fetch,
      assign: resolved.assign,
      storage: resolved.storage,
      capture: resolved.capture,
      onSoon: () => {
        if (button) button.textContent = "Soon!";
      },
      onSending: () => {
        if (button) {
          button.disabled = true;
          button.textContent = "Sending";
        }
      },
      onRetry: () => {
        if (button) {
          button.disabled = false;
          button.textContent = "Try again";
        }
      },
    });
  });
}
