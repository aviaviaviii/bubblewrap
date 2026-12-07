// Newsletter signup tracking for PostHog.
//
// The footer form POSTs to Google Apps Script with fetch mode "no-cors", so the
// browser cannot read the provider's response. A request that reaches the script
// is the same success signal the site already uses (then it goes to /success).
// Only a network failure is visible to JS, which shows "Try again".
//
// newsletter_signup is fired on /success after that request has been sent, so the
// event has time to leave while the visitor is on the thanks page. The form page
// and placement are stored in sessionStorage at that point, not on click.
// newsletter_signup_failed is fired in the form's catch block. Neither event
// includes the email address.

export const SIGNUP_EVENT = "newsletter_signup";
export const FAILED_EVENT = "newsletter_signup_failed";
export const SIGNUP_KEY = "bw-newsletter-signup";

export type SignupMemory = { page: string; placement: string };
export type Capture = (event: string, properties?: Record<string, string>) => void;

export type NewsletterDeps = {
  fetch: typeof fetch;
  assign: (url: string) => void;
  pathname: string;
  storage: Storage;
  capture?: Capture;
};

export function signupProperties(page: string, placement: string): SignupMemory {
  return { page, placement };
}

export function failedProperties(error: string): { error: string } {
  return { error: String(error) };
}

export function rememberSignup(storage: Storage, data: SignupMemory): boolean {
  try {
    storage.setItem(SIGNUP_KEY, JSON.stringify(signupProperties(data.page, data.placement)));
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
    return signupProperties(data.page, data.placement);
  } catch {
    return null;
  }
}

export function captureSignup(capture: Capture | undefined, data: SignupMemory): void {
  capture?.(SIGNUP_EVENT, signupProperties(data.page, data.placement));
}

export function captureSignupFailed(capture: Capture | undefined, error: string): void {
  capture?.(FAILED_EVENT, failedProperties(error));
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
  try {
    await opts.fetch(opts.action, { method: "POST", mode: "no-cors", body: opts.body });
    const remembered = rememberSignup(opts.storage, { page: opts.page, placement: opts.placement });
    // If sessionStorage is blocked, fire now so the signup is not lost on redirect.
    if (!remembered) captureSignup(opts.capture, { page: opts.page, placement: opts.placement });
    opts.assign(opts.successUrl || "/success");
  } catch {
    captureSignupFailed(opts.capture, "network");
    opts.onRetry?.();
  }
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
