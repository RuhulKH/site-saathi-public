// A synthetic published site for the map viewer's speed and size checks (spec 0009, AC-20): N plots (500 by
// default, or 2000 with --plots 2000) in rows along roads, with a published map version and every seed role
// on it. Run after db:seed; it adds the site to the sample tenant. Running it again changes nothing.
// Usage, from the repo root: bun run db:seed:load -- --plots 2000
import { randomUUID } from "node:crypto";

import { LocalDiskFileStore } from "@site-saathi/api/lib/storage/index";
import { createFilesService } from "@site-saathi/api/modules/files/service";
import { auditedTransaction, createPrismaClient, type AuditContext } from "@site-saathi/db";

import { ENV } from "../src/env.server";

const SAMPLE_TENANT = "SiteSaathi Sample Builder";
const SIZES = { 500: { columns: 25 }, 2000: { columns: 50 } } as const;
const SEED_ROLES = { accountant: "accountant", staff: "site_staff", broker: "broker", owner: "land_owner" } as const;
const CUSTOMERS = ["customer", "customer2"];

/** Feet per background pixel: a 30 × 40 ft plot is 120 × 160 px. */
const FT_PER_PX = 0.25;
const PLOT_W = 120;
const PLOT_H = 160;
/** A 40 ft road between every two rows of plots, and a margin round the site. */
const ROAD = 160;
const MARGIN = 80;
const FACINGS = ["n", "s"] as const;
const AUDIT: AuditContext = { actorType: "system", actorId: "script:seed-load", action: "script:seed-load" };

/** A 1 × 1 white PNG: the background the editor and the preview need, kept tiny. */
const WHITE_PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAG7buVgAAAABJRU5ErkJggg==", "base64"),
);

async function* once(bytes: Uint8Array) {
  yield bytes;
}

const flag = process.argv.indexOf("--plots");
const count = flag === -1 ? 500 : Number(process.argv[flag + 1]);
if (count !== 500 && count !== 2000) {
  console.error("Usage: bun run db:seed:load -- --plots 500|2000");
  process.exit(1);
}
const { columns } = SIZES[count];
const rows = count / columns;
const site = { name: `Load Park ${count}`, slug: `load-park-${count}`, code: `LP${count}` };

const db = createPrismaClient(ENV, { poolMax: 2 });
const files = createFilesService({ db, store: new LocalDiskFileStore(ENV.FILES_DIR) });

try {
  const tenant = await db.tenant.findUnique({ where: { name: SAMPLE_TENANT }, select: { id: true } });
  if (!tenant) throw new Error(`Run bun run db:seed first: no "${SAMPLE_TENANT}".`);
  const existing = await db.site.findFirst({ where: { tenantId: tenant.id, slug: site.slug }, select: { id: true } });
  if (existing) {
    console.log(`${site.name} is already there (${existing.id}). Nothing was written.`);
    process.exit(0);
  }
  const admin = await db.user.findUniqueOrThrow({ where: { email: "admin@sitesaathi.test" }, select: { id: true } });

  // Rows pair up back to back, with a road between pairs: each pair's upper row faces north, its lower row south.
  const plots = Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const x = MARGIN + column * PLOT_W;
    const y = MARGIN + row * PLOT_H + Math.floor(row / 2) * ROAD;
    return {
      id: randomUUID(),
      number: String(index + 1),
      facing: FACINGS[row % 2]!,
      isCorner: column === 0 || column === columns - 1,
      mainRoad: row === 0,
      gardenFacing: row === rows - 1,
      polygon: [
        [x, y],
        [x + PLOT_W, y],
        [x + PLOT_W, y + PLOT_H],
        [x, y + PLOT_H],
      ],
    };
  });
  const width = MARGIN * 2 + columns * PLOT_W;
  const height = MARGIN * 2 + rows * PLOT_H + (rows / 2 - 1) * ROAD;
  // One road between each pair of rows.
  const roads = Array.from({ length: rows / 2 - 1 }, (_, pair) => {
    const y = MARGIN + (pair * 2 + 2) * PLOT_H + pair * ROAD;
    return [
      [MARGIN, y],
      [width - MARGIN, y],
      [width - MARGIN, y + ROAD],
      [MARGIN, y + ROAD],
    ];
  });

  const siteId = randomUUID();
  const layoutMapId = randomUUID();
  await auditedTransaction(db, AUDIT, async (tx) => {
    await tx.site.create({
      data: {
        id: siteId,
        tenantId: tenant.id,
        name: site.name,
        slug: site.slug,
        code: site.code,
        status: "pre_launch",
      },
    });
    await tx.$executeRaw`
      INSERT INTO plot (id, tenant_id, site_id, number, sort_order, width_ft, depth_ft, area_sqft, facing, is_corner, main_road, garden_facing)
      SELECT id, ${tenant.id}::uuid, ${siteId}::uuid, n, ord, 30, 40, 1200, f::"Facing", c, m, g
      FROM unnest(
        ${plots.map((plot) => plot.id)}::uuid[], ${plots.map((plot) => plot.number)}::text[],
        ${plots.map((_, index) => index + 1)}::int[], ${plots.map((plot) => plot.facing)}::text[],
        ${plots.map((plot) => plot.isCorner)}::bool[], ${plots.map((plot) => plot.mainRoad)}::bool[],
        ${plots.map((plot) => plot.gardenFacing)}::bool[]
      ) AS p(id, n, ord, f, c, m, g)`;
  });

  // Every seed role on the new site, as on Aladdin Park.
  const users = await db.user.findMany({
    where: { email: { in: [...Object.keys(SEED_ROLES), ...CUSTOMERS].map((key) => `${key}@sitesaathi.test`) } },
    select: { id: true, email: true },
  });
  const roleOf = (email: string) => {
    const key = email.split("@")[0]!;
    return CUSTOMERS.includes(key) ? "customer" : SEED_ROLES[key as keyof typeof SEED_ROLES];
  };

  const source = await files.saveGenerated({
    kind: "layout_plan",
    ext: "png",
    mime: "image/png",
    source: once(WHITE_PNG),
    tenantId: tenant.id,
    siteId,
    audit: AUDIT,
  });
  const background = await files.saveGenerated({
    kind: "layout_background",
    ext: "png",
    mime: "image/png",
    source: once(WHITE_PNG),
    tenantId: tenant.id,
    siteId,
    audit: AUDIT,
  });

  await auditedTransaction(db, AUDIT, async (tx) => {
    for (const user of users) {
      await tx.siteMember.create({ data: { tenantId: tenant.id, siteId, userId: user.id, role: roleOf(user.email) } });
    }
    await tx.layoutMap.create({
      data: {
        id: layoutMapId,
        tenantId: tenant.id,
        siteId,
        version: 1,
        status: "published",
        sourceFileId: source.id,
        backgroundFileId: background.id,
        prepStatus: "ready",
        canvasWidth: width,
        canvasHeight: height,
        scaleFtPerUnit: FT_PER_PX,
        scaleLine: { a: [MARGIN, MARGIN], b: [MARGIN + PLOT_W, MARGIN], lengthFt: 30 },
        northDeg: 0,
        publishedAt: new Date(),
        publishedBy: admin.id,
      },
    });
    await tx.mapShape.createMany({
      data: [
        ...plots.map((plot) => ({
          tenantId: tenant.id,
          siteId,
          layoutMapId,
          kind: "plot" as const,
          plotId: plot.id,
          polygon: plot.polygon,
        })),
        ...roads.map((polygon, index) => ({
          tenantId: tenant.id,
          siteId,
          layoutMapId,
          kind: "road" as const,
          label: `Road ${index + 1}`,
          polygon,
        })),
      ],
    });
  });

  console.log(
    `Seeded ${site.name} (${siteId}): ${count} plots, map version 1 (${width} × ${height}), ${users.length} roles.`,
  );
  console.log("Next: bun run maps:previews gives it a preview.");
} finally {
  await db.$disconnect();
}
process.exit(0);
