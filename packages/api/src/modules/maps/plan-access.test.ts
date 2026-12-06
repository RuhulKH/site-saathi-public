import { describe, expect, it } from "vitest";

import { POLICY, ROLES } from "../../access/policy";
import { canSeePlan } from "./plan-access";

// Spec 0009, AC-14: who sees the plan drawing.
describe("canSeePlan", () => {
  it("shows the published drawing to the team always, and to everyone else only while the switch is on", () => {
    expect(canSeePlan({ planMode: "all", showPlan: false, version: "current" })).toBe(true);
    expect(canSeePlan({ planMode: "none", showPlan: true, version: "current" })).toBe(true);
    expect(canSeePlan({ planMode: "none", showPlan: false, version: "current" })).toBe(false);
  });

  it("keeps an archived drawing for the team, whatever the switch says", () => {
    expect(canSeePlan({ planMode: "all", showPlan: false, version: "archived" })).toBe(true);
    expect(canSeePlan({ planMode: "none", showPlan: true, version: "archived" })).toBe(false);
  });

  it("never opens a drawing that was never published (site.edit holders are checked on their own)", () => {
    expect(canSeePlan({ planMode: "all", showPlan: true, version: "unpublished" })).toBe(false);
  });
});

describe("plan.view (spec 0009, Data model sketch)", () => {
  it("goes to builder admins, site staff, land owners, and accountants, not to brokers or customers", () => {
    const { modes } = POLICY["plan.view"];
    expect(ROLES.filter((role) => modes[role] === "all")).toEqual([
      "builder_admin",
      "site_staff",
      "land_owner",
      "accountant",
    ]);
    expect(modes.broker).toBe("none");
    expect(modes.customer).toBe("none");
  });
});
