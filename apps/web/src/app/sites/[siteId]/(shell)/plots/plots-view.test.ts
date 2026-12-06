import { afterEach, describe, expect, it, vi } from "vitest";

import {
  addressWithView,
  openingViewOf,
  plotLinkOf,
  readStoredView,
  storeView,
  urlViewOf,
  VIEW_STORAGE_KEY,
} from "./plots-view";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("urlViewOf (spec 0009, AC-2, AC-11)", () => {
  it("takes the view the address names", () => {
    expect(urlViewOf({ view: "list" })).toBe("list");
    expect(urlViewOf({ view: ["map", "list"] })).toBe("map");
  });

  it("opens the Map for a plot link, unless the address names a view", () => {
    expect(urlViewOf({ plot: "A-12" })).toBe("map");
    expect(urlViewOf({ plot: "A-12", view: "list" })).toBe("list");
  });

  it("asks for nothing with no view, an unknown view, or neither", () => {
    expect(urlViewOf({})).toBeNull();
    expect(urlViewOf({ view: "grid" })).toBeNull();
  });
});

describe("openingViewOf (spec 0009, AC-2)", () => {
  it("shows the List when the site has no published map, whatever was asked", () => {
    expect(openingViewOf({ hasMap: false, asked: "map", stored: "map" })).toBe("list");
  });

  it("lets what was asked win over the device's memory, and the memory over the Map", () => {
    expect(openingViewOf({ hasMap: true, asked: "map", stored: "list" })).toBe("map");
    expect(openingViewOf({ hasMap: true, asked: null, stored: "list" })).toBe("list");
    expect(openingViewOf({ hasMap: true, asked: null, stored: null })).toBe("map");
  });
});

describe("device memory", () => {
  it("remembers the picked view", () => {
    storeView("list");
    expect(window.localStorage.getItem(VIEW_STORAGE_KEY)).toBe("list");
    expect(readStoredView()).toBe("list");
  });

  it("ignores anything but a view", () => {
    window.localStorage.setItem(VIEW_STORAGE_KEY, "grid");
    expect(readStoredView()).toBeNull();
  });

  it("treats a blocked store as no memory", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(() => storeView("map")).not.toThrow();
    expect(readStoredView()).toBeNull();
  });
});

describe("addressWithView", () => {
  it("sets view and keeps the rest of the address", () => {
    expect(addressWithView("http://localhost:8080/sites/s1/plots?plot=A-12&view=map#top", "list")).toBe(
      "/sites/s1/plots?plot=A-12&view=list#top",
    );
  });
});

describe("plotLinkOf (spec 0009, AC-11)", () => {
  it("names the plot by its number, URL encoded", () => {
    expect(plotLinkOf("https://app.example", "s1", "A-12")).toBe("https://app.example/sites/s1/plots?plot=A-12");
    expect(plotLinkOf("https://app.example", "s1", "B 7/1")).toBe("https://app.example/sites/s1/plots?plot=B%207%2F1");
  });
});
