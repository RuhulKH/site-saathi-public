import { ACTIONS, type Action, type Mode, type Role } from "@site-saathi/api/access/policy";
import { describe, expect, it } from "vitest";

import type { AccessMe } from "./server-api";
import { boardViewerOf, siteAccessOf, type SiteActions } from "./site-access";

const SITE = "01a17293-46c8-7292-99f1-495712c09227";
const OTHER_SITE = "01a17293-46c8-7292-99f1-495712c09228";

function me({
  isSuperAdmin = false,
  roles = [],
  actions = {},
}: {
  isSuperAdmin?: boolean;
  roles?: Role[];
  actions?: SiteActions;
}): AccessMe {
  return {
    isSuperAdmin,
    tenants: [],
    sites: [
      {
        id: SITE,
        name: "Aladdin Park",
        tenantId: "t1",
        status: "launched",
        roles,
        actions: actions as Record<Action, Mode>,
      },
    ],
  };
}

describe("siteAccessOf", () => {
  it("gives the caller's roles and modes on the site they asked about", () => {
    const access = siteAccessOf(me({ roles: ["site_staff"], actions: { "plot.hold": "all" } }), SITE);

    expect(access).toEqual({ actions: { "plot.hold": "all" }, roles: ["site_staff"] });
  });

  it("gives a site the caller has no role on no actions and no roles", () => {
    expect(siteAccessOf(me({ roles: ["site_staff"], actions: { "plot.hold": "all" } }), OTHER_SITE)).toEqual({
      actions: {},
      roles: [],
    });
  });

  it("gives a super admin every action as all on a site outside their memberships, with no roles", () => {
    const access = siteAccessOf(me({ isSuperAdmin: true }), OTHER_SITE);

    expect(access.roles).toEqual([]);
    expect(Object.keys(access.actions)).toHaveLength(ACTIONS.length);
    expect(new Set(Object.values(access.actions))).toEqual(new Set(["all"]));
  });
});

// Spec 0005, AC-15 and AC-17: the plot panel offers only what the viewer's role allows.
describe("boardViewerOf", () => {
  it("makes staff and builder admins, who hold for any buyer, the staff viewer", () => {
    expect(boardViewerOf({ actions: { "plot.hold": "all", "plot.select": "all" }, roles: ["site_staff"] })).toBe(
      "staff",
    );
    expect(boardViewerOf({ actions: { "plot.hold": "all" }, roles: ["builder_admin"] })).toBe("staff");
  });

  it("makes a customer who selects their own plots the customer viewer", () => {
    expect(boardViewerOf({ actions: { "plot.select": "own" }, roles: ["customer"] })).toBe("customer");
  });

  // Spec 0015, AC-7, AC-8: a broker holds their own allocated plots for buyers.
  it("makes a broker who holds their own plots the broker viewer", () => {
    expect(boardViewerOf({ actions: { "plot.hold": "own", "plot.select": "own" }, roles: ["broker"] })).toBe("broker");
  });

  it("shows everyone else statuses only: a land owner, an accountant", () => {
    expect(boardViewerOf({ actions: { "site.view": "all" }, roles: ["land_owner"] })).toBe("readonly");
    expect(boardViewerOf({ actions: { "site.view": "all" }, roles: ["accountant"] })).toBe("readonly");
  });

  it("never makes a customer role the customer viewer without plot.select in mode own", () => {
    expect(boardViewerOf({ actions: {}, roles: ["customer"] })).toBe("readonly");
    expect(boardViewerOf({ actions: { "plot.select": "own" }, roles: ["broker"] })).toBe("readonly");
  });
});
