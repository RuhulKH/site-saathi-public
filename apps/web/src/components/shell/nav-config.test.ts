import { ACTIONS, modeFor, ROLES, type Action, type Mode } from "@site-saathi/api/access/policy";
import { getMessages } from "@site-saathi/i18n/messages";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { NAV_ITEMS, navItemsFor, siteHref } from "./nav-config";

const ITEMS = [
  { id: "dashboard", action: "site.view" },
  { id: "brokers", action: "plot.assign_broker" },
  { id: "collections", action: "report.collections" },
] as const satisfies readonly { id: string; action: Action }[];

const SITE_ID = "01a17293-46c8-7292-99f1-495712c09227";

describe("navItemsFor (AC-20)", () => {
  it("shows only the items whose action the user holds, in their original order", () => {
    const staff: Partial<Record<Action, Mode>> = {
      "site.view": "all",
      "plot.assign_broker": "none",
      "report.collections": "own",
    };
    expect(navItemsFor(ITEMS, staff).map((item) => item.id)).toEqual(["dashboard", "collections"]);
  });

  it("hides an item whose action is missing from the user's actions", () => {
    expect(navItemsFor(ITEMS, { "site.view": "all" }).map((item) => item.id)).toEqual(["dashboard"]);
    expect(navItemsFor(ITEMS, {})).toEqual([]);
  });

  it("returns a new array, so callers cannot change the config", () => {
    const shown = navItemsFor(ITEMS, { "site.view": "all", "plot.assign_broker": "all", "report.collections": "all" });
    shown.pop();

    expect(ITEMS).toHaveLength(3);
  });
});

describe("siteHref", () => {
  it("puts every screen under its site", () => {
    expect(siteHref(SITE_ID, "dashboard")).toBe(`/sites/${SITE_ID}/dashboard`);
  });
});

describe("NAV_ITEMS", () => {
  // covers: AC-5, AC-7
  it("labels every item from nav.json", () => {
    const t = createTranslator({ locale: "en-IN", messages: getMessages("en-IN"), namespace: "nav" });

    expect(NAV_ITEMS.map((item) => t(item.labelKey))).toEqual([
      "Dashboard",
      "Site profile",
      "Plots",
      "Requests",
      "Counter",
      "Dues",
      "Launch",
      "My registration",
      "Map setup",
      "Prices",
      "Payment plans",
    ]);
  });

  it("gives every item a unique id and segment, and an action from the policy map", () => {
    expect(new Set(NAV_ITEMS.map((item) => item.id)).size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((item) => item.segment)).size).toBe(NAV_ITEMS.length);
    for (const item of NAV_ITEMS) {
      expect(ACTIONS).toContain(item.action);
    }
  });

  it("shows the dashboard, the Site profile, and Plots to every role", () => {
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(navItemsFor(NAV_ITEMS, actions).map((item) => item.id)).toEqual(
        expect.arrayContaining(["dashboard", "profile", "plots"]),
      );
    }
  });

  // Spec 0007, AC-21: the map page and editor are for builder admins only.
  it("shows the map item to builder admins and to no other role", () => {
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "map")).toBe(role === "builder_admin");
    }
  });

  // Spec 0010, AC-1: the Prices page is for builder admins and accountants.
  it("shows the prices item to builder admins and accountants and to no other role", () => {
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "prices")).toBe(
        role === "builder_admin" || role === "accountant",
      );
    }
  });

  // Spec 0011, AC-17: the Payment plans page is for builder admins and accountants, right after Prices.
  it("shows the payment plans item after prices, to builder admins and accountants only", () => {
    expect(NAV_ITEMS.findIndex((item) => item.id === "payment-plans")).toBe(
      NAV_ITEMS.findIndex((item) => item.id === "prices") + 1,
    );
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "payment-plans")).toBe(
        role === "builder_admin" || role === "accountant",
      );
    }
  });

  // Spec 0011, AC-17: the Dues page is for builder admins, staff, and accountants, right after the Counter.
  // Spec 0018, AC-1: the Launch screen, for builder admins and site staff only.
  it("shows the launch item to builder admins and staff only", () => {
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(
        navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "launch"),
        role,
      ).toBe(role === "builder_admin" || role === "site_staff");
    }
  });

  // Spec 0018, AC-9: My registration, for customers only (staff read every registration on the Launch screen).
  it("shows My registration to customers only", () => {
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(
        navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "registration"),
        role,
      ).toBe(role === "customer");
    }
  });

  it("shows the dues item after the counter, to builder admins, staff, and accountants only", () => {
    expect(NAV_ITEMS.findIndex((item) => item.id === "dues")).toBe(
      NAV_ITEMS.findIndex((item) => item.id === "counter") + 1,
    );
    for (const role of ROLES) {
      const actions = Object.fromEntries(ACTIONS.map((action) => [action, modeFor([role], action).mode]));
      expect(navItemsFor(NAV_ITEMS, actions).some((item) => item.id === "dues")).toBe(
        role === "builder_admin" || role === "site_staff" || role === "accountant",
      );
    }
  });
});
