// Price filter tracking for PostHog.
//
// Visitors pick a price band in the SORTED BY PRICE menu, but PostHog only saw that
// as an autocapture "change" on the <select>, which records the element and not the
// band. filter_changed records which band was picked, the band before it, the page,
// the category (tag) and how many gifts the band shows.
//
// The site has no separate sort control: the price menu is the only filter. Picking a
// band also flips the grid from high to low (ANY PRICE) to low to high, so the event
// carries the resulting order too.
//
// Nothing here reads the visitor: only fixed band ids, the path and counts. Every
// capture is wrapped so a PostHog failure can never break filtering.

export const FILTER_EVENT = "filter_changed";
export const ANY_PRICE = "any";

export type FilterCapture = (event: string, properties?: Record<string, string | number>) => void;

export type FilterChange = {
  filter: "price";
  /** Band id from priceBands, or "any" for ANY PRICE. */
  value: string;
  /** Band before this pick, "any" for ANY PRICE. */
  previous: string;
  /** Path only, no query string. */
  page: string;
  /** Tag of the page, or "all" on the home page. */
  category: string;
  /** Gifts shown in the grid after the pick. */
  results: number;
  /** Order the grid ends up in: ANY PRICE is high to low, a band is low to high. */
  order: "price_desc" | "price_asc";
};

/** "" (the ANY PRICE option) becomes "any"; anything outside the known bands is null. */
export function normalizeBand(value: string, bandIds: readonly string[]): string | null {
  if (value === "") return ANY_PRICE;
  return bandIds.includes(value) ? value : null;
}

/** Tag pages are /<tag>; the home page and anything else count as "all". */
export function categoryFromPath(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts.length === 1 && parts[0] !== "success" && parts[0] !== "admin" ? parts[0] : "all";
}

export function pagePath(pathname: string): string {
  const p = pathname.replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

export function filterProperties(change: FilterChange): Record<string, string | number> {
  return {
    filter: change.filter,
    value: change.value,
    previous: change.previous,
    page: change.page,
    category: change.category,
    results: change.results,
    order: change.order,
  };
}

export function captureFilterChanged(capture: FilterCapture | undefined, change: FilterChange): void {
  try {
    capture?.(FILTER_EVENT, filterProperties(change));
  } catch {
    // A throwing PostHog capture must not break the price filter.
  }
}

export function pageCapture(): FilterCapture | undefined {
  const ph = (globalThis as { posthog?: { capture?: FilterCapture } }).posthog;
  return typeof ph?.capture === "function" ? (ph.capture as FilterCapture).bind(ph) : undefined;
}

/**
 * Tracks one price menu. `apply` is the existing filter logic; it runs first, then the
 * event is built from the resulting DOM. A shared ?price= link applies on load without
 * an event, because the visitor did not pick anything. A change that lands on the band
 * already shown sends nothing, so one choice is one event.
 */
export function trackPriceFilter(
  select: HTMLSelectElement,
  opts: {
    bandIds: readonly string[];
    countResults: () => number;
    capture?: () => FilterCapture | undefined;
    location?: Pick<Location, "pathname">;
  },
): void {
  const capture = opts.capture ?? pageCapture;
  const loc = opts.location ?? location;
  let current = normalizeBand(select.value, opts.bandIds) ?? ANY_PRICE;
  select.addEventListener("change", () => {
    const next = normalizeBand(select.value, opts.bandIds);
    if (next === null || next === current) return;
    const previous = current;
    current = next;
    try {
      captureFilterChanged(capture(), {
        filter: "price",
        value: next,
        previous,
        page: pagePath(loc.pathname),
        category: categoryFromPath(loc.pathname),
        results: opts.countResults(),
        order: next === ANY_PRICE ? "price_desc" : "price_asc",
      });
    } catch {
      // Reading the DOM or PostHog must never throw out of the change handler.
    }
  });
}
