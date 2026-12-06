import { describe, expect, it } from "vitest";

import { ACTIONS, modeFor, OWN_RULES, POLICY, ROLES, type Action, type Role } from "./policy";

// Every row of the PRD permissions matrix (`Site Saathi CRM — PRD & Project Plan.md`, "Stakeholders
// and roles"). Removing the action that implements a row, or adding a row here, fails this test (AC-3).
const PRD_MATRIX_ROWS = [
  "Create / edit site & plot map",
  "Set plot price / pricing rules",
  "Reserve / unreserve plot",
  "Assign plots to broker",
  "View plot map",
  "Select plot on launch day",
  "Book a reserved plot",
  "Record cash payment",
  "Cancel booking / refund",
  "Transfer plot to another buyer",
  "View reports",
  "Manage users & roles",
];

type AnyPolicy = {
  scope: string;
  modes?: Record<Role, string>;
  own?: Partial<Record<Role, readonly string[]>>;
  prd?: string;
};

const policyOf = (action: Action) => POLICY[action] as AnyPolicy;

describe("the policy map (AC-3)", () => {
  it("implements every PRD matrix row", () => {
    const covered = new Set(ACTIONS.map((action) => policyOf(action).prd));
    expect(PRD_MATRIX_ROWS.filter((row) => !covered.has(row))).toEqual([]);
  });

  it("gives every action a scope, and every site or tenant action one mode per role", () => {
    for (const action of ACTIONS) {
      const policy = policyOf(action);
      expect(["site", "tenant", "platform"]).toContain(policy.scope);
      if (policy.scope === "platform") {
        expect(policy.modes).toBeUndefined();
        continue;
      }
      expect(Object.keys(policy.modes ?? {}).toSorted()).toEqual([...ROLES].toSorted());
    }
  });

  it("names ownership rules for every `own` role, and only for `own` or `request` roles", () => {
    for (const action of ACTIONS) {
      const { modes, own = {} } = policyOf(action);
      if (!modes) continue;
      for (const role of ROLES) {
        const rules = own[role] ?? [];
        if (modes[role] === "own") expect(rules.length, `${action} ${role}`).toBeGreaterThan(0);
        if (modes[role] === "all" || modes[role] === "none") expect(rules, `${action} ${role}`).toEqual([]);
        for (const rule of rules) expect(OWN_RULES).toContain(rule);
      }
    }
  });

  it("keeps the super admin only actions on the platform scope", () => {
    expect(["tenant.create", "tenant.suspend", "tenant.view_all"].map((a) => policyOf(a as Action).scope)).toEqual([
      "platform",
      "platform",
      "platform",
    ]);
  });
});

describe("modeFor", () => {
  it("gives a builder admin `all` for every site and tenant action (AC-4)", () => {
    for (const action of ACTIONS) {
      if (policyOf(action).scope === "platform") continue;
      expect(modeFor(["builder_admin"], action)).toEqual({ mode: "all", ownRules: [] });
    }
  });

  it("grants nothing without roles, and nothing on platform actions", () => {
    expect(modeFor([], "site.view")).toEqual({ mode: "none", ownRules: [] });
    expect(modeFor(["builder_admin"], "tenant.view_all")).toEqual({ mode: "none", ownRules: [] });
  });

  it("narrows a broker to their own bookings and a customer to their own payments", () => {
    expect(modeFor(["broker"], "booking.view")).toEqual({ mode: "own", ownRules: ["broker_id"] });
    expect(modeFor(["customer"], "payment.view")).toEqual({ mode: "own", ownRules: ["customer_user_id"] });
    expect(modeFor(["site_staff"], "report.collections")).toEqual({ mode: "own", ownRules: ["received_by"] });
  });

  it("resolves the matrix's approval cells to `request` (AC-9)", () => {
    expect(modeFor(["customer"], "booking.cancel")).toEqual({ mode: "request", ownRules: ["customer_user_id"] });
    expect(modeFor(["site_staff"], "booking.transfer")).toEqual({ mode: "request", ownRules: [] });
  });

  it("keeps land owners and accountants read only (AC-7, AC-8)", () => {
    for (const role of ["land_owner", "accountant"] as const) {
      expect(modeFor([role], "booking.view").mode).toBe("all");
      expect(modeFor([role], "report.collections").mode).toBe("all");
      for (const write of [
        "booking.create",
        "payment.record",
        "plot.hold",
        "hold.release",
        "site.edit",
        "member.manage",
      ] as const) {
        expect(modeFor([role], write).mode).toBe("none");
      }
    }
  });

  // Spec 0007, AC-1: only a builder admin of the tenant creates sites; a super admin reaches it as one.
  it("lets only a builder admin create a site, on the tenant scope", () => {
    expect(policyOf("site.create").scope).toBe("tenant");
    expect(modeFor(["builder_admin"], "site.create")).toEqual({ mode: "all", ownRules: [] });
    for (const role of ROLES.filter((role) => role !== "builder_admin")) {
      expect(modeFor([role], "site.create").mode).toBe("none");
    }
  });

  // Spec 0005, AC-15.
  it("lets staff see and release every hold, and a customer only their own", () => {
    for (const role of ["builder_admin", "site_staff"] as const) {
      expect(modeFor([role], "hold.view")).toEqual({ mode: "all", ownRules: [] });
      expect(modeFor([role], "hold.release")).toEqual({ mode: "all", ownRules: [] });
    }
    expect(modeFor(["customer"], "hold.view")).toEqual({ mode: "own", ownRules: ["customer_user_id"] });
    expect(modeFor(["customer"], "hold.release")).toEqual({ mode: "own", ownRules: ["customer_self"] });
    expect(modeFor(["land_owner"], "hold.view")).toEqual({ mode: "all", ownRules: [] });
    expect(modeFor(["broker"], "hold.view")).toEqual({ mode: "own", ownRules: ["broker_id"] });
    expect(modeFor(["accountant"], "hold.view").mode).toBe("none");
    for (const role of ["land_owner", "accountant"] as const) {
      expect(modeFor([role], "hold.release").mode).toBe("none");
    }
  });

  // Spec 0015, AC-8, AC-9, AC-13: a broker holds and releases only their own, never records cash, and sees only their
  // own allocations; land owners, accountants, and customers get no allocation data.
  // Spec 0016, AC-6, AC-9: only a builder admin extends a hold. A token refund is counter cash (`payment.record`), not
  // the PRD's "Cancel booking / refund" (`booking.cancel`, staff by request), which stays for refunds of bookings (#38).
  it("lets only a builder admin extend a hold, and staff pay back tokens as counter cash", () => {
    expect(modeFor(["builder_admin"], "hold.extend").mode).toBe("all");
    for (const role of ["site_staff", "broker", "land_owner", "accountant", "customer"] as const) {
      expect(modeFor([role], "hold.extend").mode).toBe("none");
    }
    expect(modeFor(["site_staff"], "payment.record").mode).toBe("all");
    expect(modeFor(["site_staff"], "booking.cancel").mode).toBe("request");
  });

  it("lets a broker hold their allocated plots and release their holds, but never book", () => {
    expect(modeFor(["broker"], "plot.hold")).toEqual({ mode: "own", ownRules: ["allocated_plot"] });
    expect(modeFor(["broker"], "hold.release")).toEqual({ mode: "own", ownRules: ["broker_id"] });
    expect(modeFor(["broker"], "booking.create").mode).toBe("none");
    expect(modeFor(["broker"], "payment.record").mode).toBe("none");
    // plot.select stays `own` on allocated_plot, but holds.claim acts for the caller's own buyer row, which a broker
    // does not have (`no_customer_profile`), so nothing opens before #22 decides launch day selection for brokers.
    expect(modeFor(["broker"], "plot.select")).toEqual({ mode: "own", ownRules: ["allocated_plot"] });
    for (const role of ["builder_admin", "site_staff"] as const) {
      expect(modeFor([role], "allocation.view"), role).toEqual({ mode: "all", ownRules: [] });
    }
    expect(modeFor(["broker"], "allocation.view")).toEqual({ mode: "own", ownRules: ["broker_id"] });
    for (const role of ["land_owner", "accountant", "customer"] as const) {
      expect(modeFor([role], "allocation.view").mode, role).toBe("none");
    }
    expect(modeFor(["builder_admin"], "plot.assign_broker").mode).toBe("all");
    for (const role of ROLES.filter((role) => role !== "builder_admin")) {
      expect(modeFor([role], "plot.assign_broker").mode, role).toBe("none");
    }
  });

  // Spec 0010, AC-1: the Prices page is for builder admins and accountants; editing stays with admins.
  it("shows the Prices page to builder admins and accountants only, and lets only admins change prices", () => {
    for (const role of ROLES) {
      const sees = role === "builder_admin" || role === "accountant";
      expect(modeFor([role], "price_list.view"), role).toEqual({ mode: sees ? "all" : "none", ownRules: [] });
    }
    expect(modeFor(["accountant"], "site.set_prices").mode).toBe("none");
    // Plot prices under the list in force reach every map viewer through map.view, not price_list.view.
    for (const role of ROLES) expect(modeFor([role], "map.view").mode, role).not.toBe("none");
  });

  // Spec 0010, AC-13, AC-14: staff book, but only a builder admin may take money off the list price.
  it("lets only a builder admin give a discount, even where a role may book", () => {
    expect(modeFor(["builder_admin"], "booking.discount")).toEqual({ mode: "all", ownRules: [] });
    for (const role of ROLES.filter((role) => role !== "builder_admin")) {
      expect(modeFor([role], "booking.discount").mode, role).toBe("none");
    }
    expect(modeFor(["site_staff"], "booking.create").mode).toBe("all");
    expect(modeFor(["site_staff", "accountant"], "booking.discount").mode).toBe("none");
  });

  // Spec 0012, AC-18: every role sees the site profile; owners only for admins, land owners, and accountants;
  // only an admin moves the status.
  it("shows owners to admins, land owners, and accountants, and lets only an admin move the status", () => {
    for (const role of ROLES) {
      const seesOwners = role === "builder_admin" || role === "land_owner" || role === "accountant";
      expect(modeFor([role], "site.view").mode, role).toBe("all");
      expect(modeFor([role], "site.view_owners"), role).toEqual({ mode: seesOwners ? "all" : "none", ownRules: [] });
      expect(modeFor([role], "site.change_status"), role).toEqual({
        mode: role === "builder_admin" ? "all" : "none",
        ownRules: [],
      });
    }
  });

  // Spec 0014, AC-5, AC-9, AC-22: Requests for every role but accountants, narrowed for brokers and customers; set
  // aside reasons and owners never for customers or brokers.
  it("shows requests by role and keeps set aside details from customers and brokers", () => {
    for (const role of ["builder_admin", "site_staff", "land_owner"] as const) {
      expect(modeFor([role], "request.view"), role).toEqual({ mode: "all", ownRules: [] });
    }
    expect(modeFor(["broker"], "request.view")).toEqual({ mode: "own", ownRules: ["requested_by"] });
    expect(modeFor(["customer"], "request.view")).toEqual({ mode: "own", ownRules: ["customer_user_id"] });
    expect(modeFor(["accountant"], "request.view").mode).toBe("none");
    for (const role of ROLES) {
      const sees = role !== "broker" && role !== "customer";
      expect(modeFor([role], "plot.view_set_aside"), role).toEqual({ mode: sees ? "all" : "none", ownRules: [] });
    }
  });

  // Spec 0017, AC-6, AC-15, AC-16: KYC details for admins and staff, and a customer's own; photos for admins and the
  // customer only; brokers, land owners, and accountants never reach any of it. Builder settings are admins' alone.
  it("keeps KYC from brokers, land owners, and accountants, and photos from staff", () => {
    const kycActions = [
      "customer.view_kyc",
      "customer.edit_kyc",
      "customer.verify_kyc",
      "customer.view_kyc_documents",
      "booking.edit_parties",
    ] as const;
    for (const role of ["broker", "land_owner", "accountant"] as const) {
      for (const action of kycActions) expect(modeFor([role], action).mode, `${role} ${action}`).toBe("none");
    }
    for (const action of ["customer.view_kyc", "customer.edit_kyc", "customer.verify_kyc", "booking.edit_parties"]) {
      expect(modeFor(["site_staff"], action as Action), action).toEqual({ mode: "all", ownRules: [] });
    }
    expect(modeFor(["site_staff"], "customer.view_kyc_documents").mode).toBe("none");
    for (const action of ["customer.view_kyc", "customer.edit_kyc", "customer.view_kyc_documents"] as const) {
      expect(modeFor(["customer"], action), action).toEqual({ mode: "own", ownRules: ["customer_user_id"] });
    }
    for (const action of ["customer.verify_kyc", "booking.edit_parties"] as const) {
      expect(modeFor(["customer"], action).mode, action).toBe("none");
    }
    expect(policyOf("tenant.edit_settings").scope).toBe("tenant");
    for (const role of ROLES) {
      expect(modeFor([role], "tenant.edit_settings").mode, role).toBe(role === "builder_admin" ? "all" : "none");
    }
  });

  // Spec 0018, AC-18: the launch for admins (write) and staff (read), registrations for both and a customer's own; no
  // broker, land owner, or accountant reaches any of it.
  it("keeps launches and registrations to admins, staff, and a customer's own", () => {
    for (const role of ["broker", "land_owner", "accountant"] as const) {
      for (const action of ["launch.view", "launch.manage", "registration.view", "registration.create"] as const) {
        expect(modeFor([role], action).mode, `${role} ${action}`).toBe("none");
      }
    }
    for (const action of ["launch.view", "registration.view", "registration.create"] as const) {
      expect(modeFor(["builder_admin"], action), action).toEqual({ mode: "all", ownRules: [] });
      expect(modeFor(["site_staff"], action), action).toEqual({ mode: "all", ownRules: [] });
    }
    expect(modeFor(["builder_admin"], "launch.manage").mode).toBe("all");
    expect(modeFor(["site_staff"], "launch.manage").mode).toBe("none");
    expect(modeFor(["customer"], "registration.view")).toEqual({ mode: "own", ownRules: ["customer_user_id"] });
    for (const action of ["launch.view", "launch.manage", "registration.create"] as const) {
      expect(modeFor(["customer"], action).mode, action).toBe("none");
    }
  });

  describe("two roles on one site (AC-10)", () => {
    it("takes the strongest mode and drops the rules when one role grants `all`", () => {
      expect(modeFor(["broker", "land_owner"], "booking.view")).toEqual({ mode: "all", ownRules: [] });
    });

    it("combines the `own` rules of every role granting `own` with OR", () => {
      expect(modeFor(["broker", "customer"], "plot.select")).toEqual({
        mode: "own",
        ownRules: ["allocated_plot", "customer_self"],
      });
      expect(modeFor(["broker", "customer"], "booking.view")).toEqual({
        mode: "own",
        ownRules: ["broker_id", "customer_user_id"],
      });
    });

    it("covers the whole scope when one of the roles grants `request` with no rules", () => {
      expect(modeFor(["site_staff", "customer"], "booking.cancel")).toEqual({ mode: "request", ownRules: [] });
      expect(modeFor(["broker", "customer"], "booking.book_reserved")).toEqual({ mode: "request", ownRules: [] });
    });
  });
});
