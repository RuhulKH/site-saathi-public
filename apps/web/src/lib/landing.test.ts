import { describe, expect, it } from "vitest";

import { landingPath, siteStartOf } from "./landing";

const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";
const SITE_B = "01a17293-46c8-7292-99f1-495712c09228";

describe("landingPath (AC-19)", () => {
  it("sends someone with one site straight to its first screen", () => {
    expect(landingPath({ isSuperAdmin: false, sites: [{ id: SITE_A, roles: ["site_staff"] }] })).toBe(
      `/sites/${SITE_A}/dashboard`,
    );
    expect(landingPath({ isSuperAdmin: false, sites: [{ id: SITE_A, roles: ["customer"] }] })).toBe(
      `/sites/${SITE_A}/plots`,
    );
  });

  it("sends someone with several sites to the picker", () => {
    expect(
      landingPath({
        isSuperAdmin: false,
        sites: [
          { id: SITE_A, roles: ["customer"] },
          { id: SITE_B, roles: ["customer"] },
        ],
      }),
    ).toBe("/sites");
  });

  it("sends someone with no site to the no access page", () => {
    expect(landingPath({ isSuperAdmin: false, sites: [] })).toBe("/no-access");
  });

  it("always sends the super admin to the picker, with any number of their own sites", () => {
    expect(landingPath({ isSuperAdmin: true, sites: [] })).toBe("/sites");
    expect(landingPath({ isSuperAdmin: true, sites: [{ id: SITE_A, roles: ["builder_admin"] }] })).toBe("/sites");
  });
});

describe("siteStartOf (spec 0009, AC-17)", () => {
  it("starts customers and brokers on Plots", () => {
    expect(siteStartOf(["customer"])).toBe("plots");
    expect(siteStartOf(["broker"])).toBe("plots");
    expect(siteStartOf(["customer", "broker"])).toBe("plots");
  });

  it("keeps the Dashboard for anyone with another role there, or none", () => {
    expect(siteStartOf(["customer", "site_staff"])).toBe("dashboard");
    expect(siteStartOf(["land_owner"])).toBe("dashboard");
    expect(siteStartOf(["accountant"])).toBe("dashboard");
    expect(siteStartOf([])).toBe("dashboard");
  });
});
