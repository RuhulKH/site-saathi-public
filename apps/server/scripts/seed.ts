// Sample data for development and staging (spec 0003, AC-12): the sample tenant, the Aladdin Park
// site with 128 available plots, its price list, stages, payment plans, profile with two owners, and ₹11,000 token, and one sign
// in per role. Every row is upserted by its natural key,
// so running it again changes nothing. Never set SEED_USER_PASSWORD on the production VM.
// Usage, from the repo root: bun run db:seed
// Then, optionally, add your own account: bun run bootstrap:tenant -- --tenant "SiteSaathi Sample Builder" --admin-email <you>
import { randomUUID } from "node:crypto";

import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import type { JobProducer } from "@site-saathi/api/lib/jobs";
import type { SiteLive } from "@site-saathi/api/lib/live";
import { LocalDiskFileStore } from "@site-saathi/api/lib/storage/index";
import { appRouter } from "@site-saathi/api/routers/index";
import { createAuth, type Session } from "@site-saathi/auth";
import { auditedTransaction, createPrismaClient, type SiteRole, type TenantRole } from "@site-saathi/db";

import { ENV } from "../src/env.server";
import { SAMPLE_ALLOCATIONS, seedSampleAllocations } from "./sample-allocations";
import { seedSampleLaunch } from "./sample-launch";
import { SAMPLE_STAGES, seedSamplePlans } from "./sample-plans";
import { seedSamplePrices } from "./sample-prices";
import { SAMPLE_APPROVALS, seedSampleProfile } from "./sample-profile";
import { SEED_NO_KYC_KEYS, seedKycKeysOf, seedSampleKyc } from "./sample-kyc";
import { SAMPLE_SET_ASIDE, seedSampleSetAside } from "./sample-set-aside";

const SAMPLE_TENANT = "SiteSaathi Sample Builder";
/** The sample customer whose made up KYC the seed records (spec 0017). */
const SAMPLE_KYC_MOBILE = "9876543210";

// The code prints on booking and receipt numbers (spec 0005): AP-B-0001, AP/2026-27/00001.
/** Spec 0016, AC-14: the sample site takes a ₹11,000 token, so tokens and refunds can be tried at once. */
const SAMPLE_SITE = { name: "Aladdin Park", slug: "aladdin-park", code: "AP", tokenPaise: 11_000_00n };

// Plots 1 to 107 follow the sample plan. PLACEHOLDER: the split of plots 108 to 128 is a guess
// until the plan's summary table is available (spec 0003 follow up).
const PLOT_GROUPS = [
  { from: 1, to: 101, widthFt: 12, depthFt: 40 },
  { from: 102, to: 107, widthFt: 13, depthFt: 48 },
  { from: 108, to: 118, widthFt: 18, depthFt: 48 },
  { from: 119, to: 128, widthFt: 20, depthFt: 48 },
];

type SeedUser = {
  key: string;
  name: string;
  superAdmin?: boolean;
  tenantRoles?: TenantRole[];
  siteRoles?: SiteRole[];
  /** Also links a customer row with this mobile to the login. */
  customerMobile?: string;
};

const SEED_USERS: SeedUser[] = [
  { key: "superadmin", name: "Sample Super Admin", superAdmin: true, tenantRoles: ["builder_admin"] },
  { key: "admin", name: "Sample Builder Admin", tenantRoles: ["builder_admin"] },
  // Spec 0004: accountant is a site role.
  { key: "accountant", name: "Sample Accountant", siteRoles: ["accountant"] },
  { key: "staff", name: "Sample Site Staff", siteRoles: ["site_staff"] },
  { key: "broker", name: "Sample Broker", siteRoles: ["broker"] },
  // Spec 0015, AC-18: a second broker, so plots can be shared and exclusive to different brokers.
  { key: "broker2", name: "Sample Broker Two", siteRoles: ["broker"] },
  { key: "owner", name: "Sample Land Owner", siteRoles: ["land_owner"] },
  // Spec 0012, AC-20: a second land owner, so the site lists two owners.
  { key: "partner", name: "Sample Partner", siteRoles: ["land_owner"] },
  { key: "customer", name: "Sample Customer", siteRoles: ["customer"], customerMobile: "9876543210" },
  // Spec 0005: a second buyer, so two customers can race for one plot.
  { key: "customer2", name: "Sample Customer Two", siteRoles: ["customer"], customerMobile: "9876543211" },
];

const emailOf = (user: SeedUser) => `${user.key}@sitesaathi.test`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const password = ENV.SEED_USER_PASSWORD;
if (!password || password.length < 12) {
  fail("Set SEED_USER_PASSWORD (12 characters or more) to seed. Nothing was written.");
}

// Spec 0017: the sample KYC needs this machine's keys. They are parsed once, before anything is written, and unusable
// keys skip the KYC parts rather than fail the seed partway (spec 0018, AC-19).
const sampleKeys = seedKycKeysOf(ENV);

const db = createPrismaClient(ENV, { poolMax: 2 });
const auth = createAuth(ENV, db);

try {
  const foreign = await db.tenant.findFirst({
    where: { name: { not: SAMPLE_TENANT } },
    select: { name: true },
  });
  if (foreign) {
    fail(
      `This database holds a real tenant ("${foreign.name}"). The seed only runs beside the sample tenant. Nothing was written.`,
    );
  }

  // Sign up through Better Auth so passwords hash the way sign in expects.
  const userIds = new Map<string, string>();
  let usersCreated = 0;
  for (const user of SEED_USERS) {
    const email = emailOf(user);
    const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      userIds.set(user.key, existing.id);
      continue;
    }
    const { user: created } = await auth.api.signUpEmail({ body: { name: user.name, email, password } });
    userIds.set(user.key, created.id);
    usersCreated += 1;
  }

  const plots = PLOT_GROUPS.flatMap((group) =>
    Array.from({ length: group.to - group.from + 1 }, (_, index) => ({
      number: group.from + index,
      widthFt: group.widthFt,
      depthFt: group.depthFt,
    })),
  );

  // Every row the seed writes is recorded as the system actor `script:seed` (spec 0006). Better Auth's
  // sign ups above touch only tables the audit trail leaves out.
  const counts = await auditedTransaction(
    db,
    { actorType: "system", actorId: "script:seed", action: "script:seed" },
    async (tx) => {
      const tenantRows = await tx.$executeRaw`
      INSERT INTO tenant (name) VALUES (${SAMPLE_TENANT})
      ON CONFLICT (name) DO NOTHING`;
      const { id: tenantId } = await tx.tenant.findUniqueOrThrow({
        where: { name: SAMPLE_TENANT },
        select: { id: true },
      });

      const siteRows = await tx.$executeRaw`
      INSERT INTO site (tenant_id, name, slug, status, code, token_paise)
      VALUES (${tenantId}::uuid, ${SAMPLE_SITE.name}, ${SAMPLE_SITE.slug}, 'pre_launch', ${SAMPLE_SITE.code},
        ${SAMPLE_SITE.tokenPaise})
      ON CONFLICT (slug) WHERE deleted_at IS NULL DO NOTHING`;
      const { id: siteId } = await tx.site.findFirstOrThrow({
        where: { tenantId, slug: SAMPLE_SITE.slug },
        select: { id: true },
      });
      // A site made before spec 0005 got its code from the backfill; the trigger site_code_frozen
      // refuses this once the site has a booking or payment.
      const codeRows = await tx.$executeRaw`
      UPDATE site SET code = ${SAMPLE_SITE.code} WHERE id = ${siteId}::uuid AND code <> ${SAMPLE_SITE.code}`;

      const plotRows = await tx.$executeRaw`
      INSERT INTO plot (tenant_id, site_id, number, sort_order, width_ft, depth_ft, area_sqft)
      SELECT ${tenantId}::uuid, ${siteId}::uuid, n::text, n, w, d, w * d
      FROM unnest(
        ${plots.map((plot) => plot.number)}::int[],
        ${plots.map((plot) => plot.widthFt)}::numeric[],
        ${plots.map((plot) => plot.depthFt)}::numeric[]
      ) AS p(n, w, d)
      ON CONFLICT (site_id, number) WHERE deleted_at IS NULL DO NOTHING`;

      let memberRows = 0;
      let customerRows = 0;
      let superAdmins = 0;
      for (const user of SEED_USERS) {
        const userId = userIds.get(user.key)!;
        for (const role of user.tenantRoles ?? []) {
          memberRows += await tx.$executeRaw`
          INSERT INTO tenant_member (tenant_id, user_id, role)
          VALUES (${tenantId}::uuid, ${userId}, ${role}::"TenantRole")
          ON CONFLICT (tenant_id, user_id, role) WHERE deleted_at IS NULL DO NOTHING`;
        }
        for (const role of user.siteRoles ?? []) {
          memberRows += await tx.$executeRaw`
          INSERT INTO site_member (tenant_id, site_id, user_id, role)
          VALUES (${tenantId}::uuid, ${siteId}::uuid, ${userId}, ${role}::"SiteRole")
          ON CONFLICT (site_id, user_id, role) WHERE deleted_at IS NULL DO NOTHING`;
        }
        if (user.customerMobile) {
          customerRows += await tx.$executeRaw`
          INSERT INTO customer (tenant_id, name, mobile, user_id)
          VALUES (${tenantId}::uuid, ${user.name}, ${user.customerMobile}, ${userId})
          ON CONFLICT (tenant_id, mobile) WHERE deleted_at IS NULL DO NOTHING`;
        }
        if (user.superAdmin) {
          superAdmins += await tx.$executeRaw`
          UPDATE "user" SET is_super_admin = true WHERE id = ${userId} AND NOT is_super_admin`;
        }
      }

      // Spec 0011, AC-18: the site's development stages, then its four payment plans.
      const { stageRows, planRows } = await seedSamplePlans(tx, { tenantId, siteId });

      // Spec 0012, AC-20: the site's profile and its two owners, once both are land owners on it (above).
      const profile = await seedSampleProfile(tx, {
        tenantId,
        siteId,
        owners: { landOwner: userIds.get("owner")!, partner: userIds.get("partner")! },
      });

      // Spec 0014, AC-23: five set aside plots and one open request, once the two owners above are listed.
      const setAside = await seedSampleSetAside(tx, {
        tenantId,
        siteId,
        owners: { landOwner: userIds.get("owner")!, partner: userIds.get("partner")! },
        customerUserId: userIds.get("customer")!,
      });

      // Spec 0015, AC-18: the two brokers' sample allocations, once both are brokers on the site (above).
      const allocations = await seedSampleAllocations(tx, {
        tenantId,
        siteId,
        brokers: { broker: userIds.get("broker")!, broker2: userIds.get("broker2")! },
      });

      // Spec 0017: the sample customer's made up Aadhaar and PAN, encrypted with this machine's KYC keys.
      const kyc = sampleKeys
        ? await seedSampleKyc(tx, { tenantId, customerMobile: SAMPLE_KYC_MOBILE, keys: sampleKeys })
        : { kycRows: 0 };

      return {
        tenantId,
        siteId,
        tenantRows,
        siteRows,
        codeRows,
        plotRows,
        memberRows,
        customerRows,
        superAdmins,
        stageRows,
        planRows,
        ...profile,
        ...setAside,
        ...allocations,
        ...kyc,
      };
    },
  );

  // The later sample data goes through the real procedures as the seed admin, so the triggers and audit rows run as
  // in use. Open screens are not told (no Valkey here); they read the data on their next load.
  const adminId = userIds.get("admin")!;
  const session = {
    user: { id: adminId },
    session: { id: `seed-${randomUUID()}`, expiresAt: new Date(Date.now() + 60_000) },
  } as unknown as Session;
  const quiet: SiteLive = {
    readSnapshot: async () => null,
    writeSnapshot: async () => {},
    publishAfterCommit: async () => {},
    countHoldAction: async () => true,
    countKycAction: async () => true,
    countLaunchPageRead: async () => true,
    countRegisterAction: async () => true,
    kycViewedRecently: async () => false,
    markKycViewed: async () => {},
    countKycView: async () => null,
    readPublishedMap: async () => null,
    writePublishedMap: async () => {},
  };
  const noJobs: JobProducer = { add: async () => {}, removeWaiting: async () => false };
  const caller = appRouter.createCaller({
    session,
    resolver: createAccessResolver({ db, source: postgresAccessSource(db) }),
    log: null,
    requestId: `script:seed-${randomUUID()}`,
    live: quiet,
    jobs: noJobs,
    kyc: sampleKeys ?? SEED_NO_KYC_KEYS,
    fileStore: new LocalDiskFileStore(ENV.FILES_DIR),
    forwardedFor: null,
    selfRegistration: false,
  });

  // Spec 0010, AC-18: version 1 of the site's prices. Only on a site with no price list yet.
  const priceLists = await db.priceList.count({ where: { siteId: counts.siteId } });
  if (priceLists === 0) await seedSamplePrices(caller, counts.siteId);

  // Spec 0018: a published launch 30 days ahead, and the sample privacy contact it needs. Only on a site with no
  // launch at all.
  const { launchRows } = await seedSampleLaunch(caller, { tenantId: counts.tenantId, siteId: counts.siteId });

  console.log(`Seeded "${SAMPLE_TENANT}" / ${SAMPLE_SITE.name}:`);
  console.log(
    `  tenant ${counts.tenantRows ? "created" : "already there"}, site ${counts.siteRows ? "created" : "already there"}`,
  );
  console.log(`  site code ${SAMPLE_SITE.code}: ${counts.codeRows ? "set" : "already set"}`);
  console.log(`  plots added: ${counts.plotRows} (of ${plots.length})`);
  console.log(`  users signed up: ${usersCreated} (of ${SEED_USERS.length}), memberships added: ${counts.memberRows}`);
  console.log(`  customer rows added: ${counts.customerRows}, super admins set: ${counts.superAdmins}`);
  console.log(`  price list: ${priceLists === 0 ? "version 1 published" : "already there"}`);
  console.log(`  launch: ${launchRows ? "published, 30 days ahead" : "already there"}`);
  console.log(
    `  stages added: ${counts.stageRows} (of ${SAMPLE_STAGES.length}), payment plans added: ${counts.planRows}`,
  );
  console.log(
    `  profile cards filled: ${counts.cardRows} (of 2), approvals added: ${counts.approvalRows} (of ${SAMPLE_APPROVALS.length}), owners listed: ${counts.ownerRows} (of 2)`,
  );
  console.log(
    `  plots set aside: ${counts.setAsideRows} (of ${SAMPLE_SET_ASIDE.length}), open requests added: ${counts.requestRows} (of 1)`,
  );
  console.log(
    `  broker allocations added: ${counts.allocationRows} (of ${SAMPLE_ALLOCATIONS.reduce((sum, sample) => sum + (sample.to - sample.from + 1) * sample.brokers.length, 0)})`,
  );
  console.log(
    `  sample KYC: ${sampleKeys ? `${counts.kycRows} buyer given an Aadhaar and PAN` : "skipped, the KYC keys are not usable"}`,
  );
  console.log(`Sign in as ${SEED_USERS.map(emailOf).join(", ")} with SEED_USER_PASSWORD.`);
} finally {
  await db.$disconnect();
}
process.exit(0);
