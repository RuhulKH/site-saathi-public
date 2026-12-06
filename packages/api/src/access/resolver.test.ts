import { describe, expect, it } from "vitest";

import { sessionFor } from "../test/access-world";
import { IDS, memoryAccessWorld, NO_DATABASE } from "../test/memory-access";
import { AccessError } from "./errors";
import { createAccessResolver, SUSPENDED_CUSTOMER_READS, type CallerSession } from "./resolver";

function setup() {
  const world = memoryAccessWorld();
  const resolver = createAccessResolver({ db: NO_DATABASE, source: world.source });
  return { world, resolver };
}

/** The AccessError a check throws; fails the test when the check passes or throws something else. */
async function refusal(check: Promise<unknown>): Promise<AccessError> {
  const error = await check.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(AccessError);
  return error as AccessError;
}

const as = (userId: string) => sessionFor(userId);

describe("resolver.site (AC-1, AC-4, AC-16)", () => {
  it("answers UNAUTHORIZED without a session", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.site(null, IDS.siteA, "site.view"));
    expect(error.code).toBe("UNAUTHORIZED");
  });

  it("answers NOT_FOUND for an unknown or soft deleted site, even to the super admin", async () => {
    const { resolver } = setup();
    for (const siteId of [IDS.unknown, IDS.siteGone]) {
      expect((await refusal(resolver.site(as(IDS.superAdmin), siteId, "site.view"))).code).toBe("NOT_FOUND");
      expect((await refusal(resolver.site(as(IDS.admin1), siteId, "site.view"))).code).toBe("NOT_FOUND");
    }
  });

  it("refuses a site where the caller holds no role with no_role_on_site, carrying ids for the denial log", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.site(as(IDS.staffA), IDS.siteB, "site.view"));
    expect([error.code, error.reason]).toEqual(["FORBIDDEN", "no_role_on_site"]);
    // Staff of a sibling site still hold a membership in this builder (spec 0006, AC-8).
    expect(error.ids).toEqual({
      userId: IDS.staffA,
      siteId: IDS.siteB,
      tenantId: IDS.t1,
      action: "site.view",
      outside: false,
    });
  });

  it("marks a refusal on another builder's site as outside, unless a membership there counts", async () => {
    const { resolver } = setup();

    const stranger = await refusal(resolver.site(as(IDS.staffA), IDS.siteC, "site.view"));
    expect(stranger.ids).toEqual({
      userId: IDS.staffA,
      siteId: IDS.siteC,
      tenantId: IDS.t2,
      action: "site.view",
      outside: true,
    });
    // multi is a broker on site A, so a refusal on its sibling site B is not an outsider's; admin2
    // runs T2 only, so a refusal on T1's site A is.
    const brokerOnA = await refusal(resolver.site(as(IDS.multi), IDS.siteB, "site.view"));
    expect(brokerOnA.ids).toMatchObject({ tenantId: IDS.t1, outside: false });
    const adminOfT2 = await refusal(resolver.site(as(IDS.admin2), IDS.siteA, "site.view"));
    expect(adminOfT2.ids).toMatchObject({ tenantId: IDS.t1, outside: true });
  });

  it("refuses an action the caller's roles do not allow with no_permission", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.site(as(IDS.staffA), IDS.siteA, "site.edit"));
    expect([error.code, error.reason]).toEqual(["FORBIDDEN", "no_permission"]);
  });

  // covers: AC-8
  it("never marks a refusal on the caller's own site as an outsider's, so its entry keeps the builder", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.site(as(IDS.staffA), IDS.siteA, "site.edit"));
    expect(error.ids).toMatchObject({ tenantId: IDS.t1, siteId: IDS.siteA });
    expect(error.ids.outside ?? false).toBe(false);
  });

  // covers: AC-4
  it("gives a builder admin mode all on every site of their tenant without a site membership", async () => {
    const { resolver } = setup();
    const access = await resolver.site(as(IDS.admin1), IDS.siteB, "payment.record");
    expect(access).toMatchObject({
      tenantId: IDS.t1,
      siteId: IDS.siteB,
      roles: ["builder_admin"],
      mode: "all",
      ownRules: [],
      siteCustomersOnly: false,
      superAdminOutside: false,
    });
  });

  // covers: AC-11
  it("narrows customer reads to the site for every role but the builder admin", async () => {
    const { resolver } = setup();
    const access = await resolver.site(as(IDS.staffA), IDS.siteA, "customer.view");
    expect(access.siteCustomersOnly).toBe(true);
  });

  it("takes the caller's ids and expiry from the session, and never trusts a super admin flag sent with it", async () => {
    const { resolver } = setup();
    const expiresAt = new Date("2026-10-25T12:00:00Z");
    const forged = {
      user: { id: IDS.staffA, isSuperAdmin: true },
      session: { id: "session-forged", expiresAt },
    } as CallerSession;

    const access = await resolver.site(forged, IDS.siteA, "site.view");
    expect(access).toMatchObject({ userId: IDS.staffA, sessionId: "session-forged", isSuperAdmin: false });
    expect(access.sessionExpiresAt).toEqual(expiresAt);
    expect((await refusal(resolver.site(forged, IDS.siteC, "site.view"))).reason).toBe("no_role_on_site");
  });

  it("drops a role on the next call once the membership is gone", async () => {
    const { world, resolver } = setup();
    await resolver.site(as(IDS.staffA), IDS.siteA, "site.view");
    world.profiles[IDS.staffA]!.sites = {};
    expect((await refusal(resolver.site(as(IDS.staffA), IDS.siteA, "site.view"))).reason).toBe("no_role_on_site");
  });
});

describe("requests and two roles on one site (AC-9, AC-10)", () => {
  // covers: AC-9
  it("refuses an action the caller may only request, unless the procedure takes requests", async () => {
    const { resolver } = setup();
    const direct = await refusal(resolver.site(as(IDS.multi), IDS.siteC, "booking.cancel"));
    expect(direct.reason).toBe("no_permission");

    const request = await resolver.site(as(IDS.multi), IDS.siteC, "booking.cancel", { allowRequest: true });
    expect(request).toMatchObject({ mode: "request", ownRules: ["customer_user_id"] });
  });

  // covers: AC-10
  it("gives a broker who is also a customer mode own with both roles' rules", async () => {
    const { resolver } = setup();
    const access = await resolver.site(as(IDS.brokerAndCustomer), IDS.siteA, "booking.view");
    expect(access.mode).toBe("own");
    expect(access.ownRules.toSorted()).toEqual(["broker_id", "customer_user_id"]);
  });
});

describe("a suspended tenant (AC-13)", () => {
  function suspended() {
    const ctx = setup();
    ctx.world.tenants[IDS.t1]!.status = "suspended";
    return ctx;
  }

  it("lists exactly the four reads a customer keeps", () => {
    expect([...SUSPENDED_CUSTOMER_READS].toSorted()).toEqual([
      "booking.view",
      "customer.view",
      "document.view",
      "payment.view",
    ]);
  });

  it("refuses staff and builder admins with tenant_suspended", async () => {
    const { resolver } = suspended();
    expect((await refusal(resolver.site(as(IDS.staffA), IDS.siteA, "site.view"))).reason).toBe("tenant_suspended");
    expect((await refusal(resolver.site(as(IDS.admin1), IDS.siteA, "site.view"))).reason).toBe("tenant_suspended");
  });

  it("counts only the customer role of someone who is also staff, in mode own", async () => {
    const { resolver } = suspended();
    const read = await resolver.site(as(IDS.staffAndCustomer), IDS.siteA, "booking.view");
    expect(read).toMatchObject({ roles: ["customer"], mode: "own", ownRules: ["customer_user_id"] });

    const staffWork = await refusal(resolver.site(as(IDS.staffAndCustomer), IDS.siteA, "payment.record"));
    expect(staffWork.reason).toBe("tenant_suspended");
    const otherRead = await refusal(resolver.site(as(IDS.staffAndCustomer), IDS.siteA, "map.view"));
    expect(otherRead.reason).toBe("tenant_suspended");
  });

  it("still lets the super admin act with mode all", async () => {
    const { resolver } = suspended();
    const access = await resolver.site(as(IDS.superAdmin), IDS.siteA, "payment.record");
    expect(access).toMatchObject({ mode: "all", superAdminOutside: true });
  });
});

describe("the super admin (AC-12)", () => {
  it("acts with mode all on any site, marked as outside when they hold no membership in its tenant", async () => {
    const { resolver } = setup();
    const access = await resolver.site(as(IDS.superAdmin), IDS.siteC, "site.edit");
    expect(access).toMatchObject({ isSuperAdmin: true, mode: "all", tenantId: IDS.t2, superAdminOutside: true });
  });

  it("is not marked as outside in a tenant where they hold any site membership", async () => {
    const { resolver } = setup();
    expect((await resolver.site(as(IDS.superMember), IDS.siteB, "site.view")).superAdminOutside).toBe(false);
    expect((await resolver.site(as(IDS.superMember), IDS.siteC, "site.view")).superAdminOutside).toBe(true);
  });
});

describe("resolver.tenant", () => {
  it("gives a builder admin of the tenant mode all", async () => {
    const { resolver } = setup();
    const access = await resolver.tenant(as(IDS.admin1), IDS.t1, "member.manage");
    expect(access).toMatchObject({ scope: "tenant", tenantId: IDS.t1, roles: ["builder_admin"], mode: "all" });
  });

  // covers: AC-2
  it("refuses a builder admin naming another tenant with no_role_on_tenant", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.tenant(as(IDS.admin1), IDS.t2, "member.manage"));
    expect([error.code, error.reason]).toEqual(["FORBIDDEN", "no_role_on_tenant"]);
    // admin1 holds nothing in T2, so the refusal is an outsider's (spec 0006, AC-8).
    expect(error.ids).toEqual({ userId: IDS.admin1, tenantId: IDS.t2, action: "member.manage", outside: true });
  });

  // covers: AC-8
  it("never counts a retired tenant accountant, nor a site role, as a tenant role", async () => {
    const { resolver } = setup();
    expect((await refusal(resolver.tenant(as(IDS.tenantAccountant), IDS.t1, "member.manage"))).reason).toBe(
      "no_role_on_tenant",
    );
    expect((await refusal(resolver.tenant(as(IDS.staffA), IDS.t1, "member.manage"))).reason).toBe("no_role_on_tenant");
  });

  // covers: AC-8
  it("keeps a tenant refusal inside the builder for someone who holds only a site role there", async () => {
    const { resolver } = setup();
    const error = await refusal(resolver.tenant(as(IDS.staffA), IDS.t1, "member.manage"));
    expect(error.ids).toEqual({ userId: IDS.staffA, tenantId: IDS.t1, action: "member.manage", outside: false });
  });

  // covers: AC-13
  it("refuses a builder admin of a suspended tenant with tenant_suspended", async () => {
    const { world, resolver } = setup();
    world.tenants[IDS.t1]!.status = "suspended";
    expect((await refusal(resolver.tenant(as(IDS.admin1), IDS.t1, "member.manage"))).reason).toBe("tenant_suspended");
  });

  it("answers NOT_FOUND for an unknown tenant", async () => {
    const { resolver } = setup();
    expect((await refusal(resolver.tenant(as(IDS.admin1), IDS.unknown, "member.manage"))).code).toBe("NOT_FOUND");
  });

  // covers: AC-12
  it("lets the super admin act on any tenant, marked as outside", async () => {
    const { resolver } = setup();
    const access = await resolver.tenant(as(IDS.superAdmin), IDS.t2, "member.manage");
    expect(access).toMatchObject({ mode: "all", superAdminOutside: true });
  });
});

describe("resolver.platform", () => {
  it("lets only the super admin through, refusing everyone else with no_permission", async () => {
    const { resolver } = setup();
    await expect(resolver.platform(as(IDS.superAdmin), "tenant.view_all")).resolves.toMatchObject({
      scope: "platform",
    });
    const error = await refusal(resolver.platform(as(IDS.admin1), "tenant.view_all"));
    expect([error.code, error.reason]).toEqual(["FORBIDDEN", "no_permission"]);
    expect(error.ids).toEqual({ userId: IDS.admin1, action: "tenant.view_all" });
  });
});

describe("lookups per check", () => {
  /** A source whose profile answers only once the site has been asked for, and which counts views. */
  function gatedSource() {
    const world = memoryAccessWorld();
    let siteAsked = () => {};
    const asked = new Promise<void>((resolve) => {
      siteAsked = resolve;
    });
    let views = 0;
    const lookups = {
      ...world.source,
      profile: async (userId: string) => {
        await asked;
        return world.source.profile(userId);
      },
      site: async (siteId: string) => {
        siteAsked();
        return world.source.site(siteId);
      },
    };
    const source = {
      ...lookups,
      forCheck: () => {
        views += 1;
        return lookups;
      },
    };
    return { source, views: () => views };
  }

  it("loads the profile and the site together, through one view of the source per check", async () => {
    const { source, views } = gatedSource();
    const resolver = createAccessResolver({ db: NO_DATABASE, source });

    await expect(resolver.site(as(IDS.staffA), IDS.siteA, "site.view")).resolves.toMatchObject({ siteId: IDS.siteA });
    expect(views()).toBe(1);
  });

  it("answers UNAUTHORIZED before any lookup", async () => {
    const { source, views } = gatedSource();
    const resolver = createAccessResolver({ db: NO_DATABASE, source });

    expect((await refusal(resolver.site(null, IDS.siteA, "site.view"))).code).toBe("UNAUTHORIZED");
    expect((await refusal(resolver.tenant(null, IDS.t1, "member.manage"))).code).toBe("UNAUTHORIZED");
    expect(views()).toBe(0);
  });
});
