import { describe, it, expect } from "vitest";
import {
  ANY_PRICE,
  FILTER_EVENT,
  captureFilterChanged,
  categoryFromPath,
  filterProperties,
  normalizeBand,
  pageCapture,
  pagePath,
  trackPriceFilter,
  type FilterChange,
} from "../../src/lib/filter-tracking";

const BANDS = ["under-500", "under-1000", "1000-2500", "over-10000"];

type Listener = () => void;

function fakeSelect(value = "") {
  const listeners: Listener[] = [];
  const select = {
    value,
    addEventListener(_type: string, fn: Listener) {
      listeners.push(fn);
    },
  } as unknown as HTMLSelectElement;
  return {
    select,
    pick(v: string) {
      (select as { value: string }).value = v;
      for (const fn of listeners) fn();
    },
    fire() {
      for (const fn of listeners) fn();
    },
  };
}

function recorder() {
  const calls: { event: string; properties?: Record<string, unknown> }[] = [];
  return {
    calls,
    capture: (event: string, properties?: Record<string, unknown>) => {
      calls.push({ event, properties });
    },
  };
}

const change: FilterChange = {
  filter: "price",
  value: "1000-2500",
  previous: "any",
  page: "/",
  category: "all",
  results: 12,
  order: "price_asc",
};

describe("normalizeBand", () => {
  it("maps ANY PRICE to any and keeps known band ids", () => {
    expect(normalizeBand("", BANDS)).toBe(ANY_PRICE);
    expect(normalizeBand("under-500", BANDS)).toBe("under-500");
  });
  it("rejects anything that is not a band", () => {
    expect(normalizeBand("<script>", BANDS)).toBeNull();
    expect(normalizeBand("any", BANDS)).toBeNull();
  });
});

describe("paths", () => {
  it("reads the category from a tag page and all elsewhere", () => {
    expect(categoryFromPath("/")).toBe("all");
    expect(categoryFromPath("/read")).toBe("read");
    expect(categoryFromPath("/read/")).toBe("read");
    expect(categoryFromPath("/success")).toBe("all");
  });
  it("keeps the path without a trailing slash", () => {
    expect(pagePath("/")).toBe("/");
    expect(pagePath("/live/")).toBe("/live");
    expect(pagePath("/live")).toBe("/live");
  });
});

describe("captureFilterChanged", () => {
  it("sends filter_changed with the fixed schema", () => {
    const r = recorder();
    captureFilterChanged(r.capture, change);
    expect(r.calls).toEqual([{ event: FILTER_EVENT, properties: filterProperties(change) }]);
    expect(Object.keys(r.calls[0].properties!).sort()).toEqual(
      ["category", "filter", "order", "page", "previous", "results", "value"],
    );
  });
  it("does nothing without PostHog", () => {
    expect(() => captureFilterChanged(undefined, change)).not.toThrow();
  });
  it("swallows a throwing capture", () => {
    expect(() =>
      captureFilterChanged(() => {
        throw new Error("blocked");
      }, change),
    ).not.toThrow();
  });
});

describe("pageCapture", () => {
  it("returns undefined when PostHog is not on the page", () => {
    const g = globalThis as { posthog?: unknown };
    const before = g.posthog;
    delete g.posthog;
    expect(pageCapture()).toBeUndefined();
    g.posthog = {};
    expect(pageCapture()).toBeUndefined();
    if (before === undefined) delete g.posthog;
    else g.posthog = before;
  });
});

describe("trackPriceFilter", () => {
  const setup = (initial = "", path = "/", results = 5) => {
    const sel = fakeSelect(initial);
    const r = recorder();
    trackPriceFilter(sel.select, {
      bandIds: BANDS,
      countResults: () => results,
      capture: () => r.capture,
      location: { pathname: path },
    });
    return { sel, r };
  };

  it("sends one event per pick with value, previous, page, category, results and order", () => {
    const { sel, r } = setup("", "/read");
    sel.pick("1000-2500");
    sel.pick("under-500");
    sel.pick("");
    expect(r.calls).toEqual([
      { event: FILTER_EVENT, properties: { filter: "price", value: "1000-2500", previous: "any", page: "/read", category: "read", results: 5, order: "price_asc" } },
      { event: FILTER_EVENT, properties: { filter: "price", value: "under-500", previous: "1000-2500", page: "/read", category: "read", results: 5, order: "price_asc" } },
      { event: FILTER_EVENT, properties: { filter: "price", value: "any", previous: "under-500", page: "/read", category: "read", results: 5, order: "price_desc" } },
    ]);
  });

  it("starts previous from a shared ?price= link and sends nothing on load", () => {
    const { sel, r } = setup("over-10000");
    expect(r.calls).toEqual([]);
    sel.pick("under-500");
    expect(r.calls[0].properties).toMatchObject({ value: "under-500", previous: "over-10000" });
  });

  it("dedupes a change that lands on the band already shown", () => {
    const { sel, r } = setup();
    sel.pick("under-500");
    sel.fire();
    sel.fire();
    expect(r.calls).toHaveLength(1);
  });

  it("ignores values that are not bands", () => {
    const { sel, r } = setup();
    sel.pick("whatever");
    expect(r.calls).toEqual([]);
  });

  it("never throws when capture or the result count throws", () => {
    const sel = fakeSelect();
    trackPriceFilter(sel.select, {
      bandIds: BANDS,
      countResults: () => {
        throw new Error("dom");
      },
      capture: () => () => {
        throw new Error("blocked");
      },
      location: { pathname: "/" },
    });
    expect(() => sel.pick("under-500")).not.toThrow();
    const sel2 = fakeSelect();
    expect(() =>
      trackPriceFilter(sel2.select, {
        bandIds: BANDS,
        countResults: () => 1,
        capture: () => () => {
          throw new Error("blocked");
        },
        location: { pathname: "/" },
      }),
    ).not.toThrow();
    expect(() => sel2.pick("under-500")).not.toThrow();
  });

  it("works when PostHog is missing", () => {
    const sel = fakeSelect();
    trackPriceFilter(sel.select, {
      bandIds: BANDS,
      countResults: () => 1,
      capture: () => undefined,
      location: { pathname: "/" },
    });
    expect(() => sel.pick("under-500")).not.toThrow();
  });
});
