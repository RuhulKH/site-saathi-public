import { randomUUID } from "node:crypto";

import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAccessResolver } from "../../access/resolver";
import { postgresAccessSource } from "../../access/source";
import { checkFileAccess } from "../../access/files";
import { callerFor, createAccessWorld, denied, sessionFor, type AccessWorld } from "../../test/access-world";
import { createBookingWorld } from "../../test/booking-world";
import { memoryJobs } from "../../test/memory-jobs";
import { memoryLive } from "../../test/memory-live";
import { runChecks } from "./checks";
import { EMPTY_DOC, type MapDoc, type PlanRow, type Pt, type Shape } from "./doc";

// Spec 0007's thin thread against real Postgres, as the app login: New site, a draft from an upload,
// the lock and save rules, and a publish that creates, updates, and refuses plots in one transaction.
const app = createTestClient({ poolMax: 8 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

let w: AccessWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;

beforeEach(async () => {
  w = await createAccessWorld(fixtures);
  live = memoryLive();
  jobs = memoryJobs();
});

const as = (userId: string) => callerFor(resolver, userId, live.live, jobs.jobs).caller;

async function storedFile(kind: "layout_plan" | "layout_background" | "map_preview", siteId = w.siteA) {
  const id = randomUUID();
  await fixtures.storedFile.create({
    data: {
      id,
      key: `${w.t1}/${siteId}/${kind}/${id}.png`,
      kind,
      size: 1,
      mime: "image/png",
      sha256: "0".repeat(64),
      tenantId: w.t1,
      siteId,
    },
  });
  return id;
}

/** What the worker's `prepare` job leaves behind: a ready version with a 1000 × 800 canvas. */
async function prepare(layoutMapId: string) {
  const backgroundFileId = await storedFile("layout_background");
  await fixtures.layoutMap.update({
    where: { id: layoutMapId },
    data: { prepStatus: "ready", backgroundFileId, canvasWidth: 1000, canvasHeight: 800 },
  });
}

const rect = (x: number, y = 10, width = 40, height = 100): Pt[] => [
  [x, y],
  [x + width, y],
  [x + width, y + height],
  [x, y + height],
];

function plotShape(number: string | null, x: number, plot: Partial<NonNullable<Shape["plot"]>> = {}): Shape {
  return {
    id: randomUUID(),
    kind: "plot",
    points: rect(x),
    origin: "drawn",
    needsReview: false,
    label: null,
    plot: {
      plotId: null,
      number,
      widthFt: 12,
      depthFt: 40,
      areaSqft: null,
      areaSource: "dims",
      facing: null,
      isCorner: false,
      roadWidthM: null,
      gardenFacing: false,
      mainRoad: false,
      tags: [],
      ...plot,
    },
  };
}

const road: Shape = {
  id: randomUUID(),
  kind: "road",
  points: rect(0, 200, 900, 30),
  origin: "drawn",
  needsReview: false,
  label: "12 m road",
  plot: null,
};

/** 40 px is 12 ft, so a 40 × 100 px rectangle measures 12 × 30 ft. */
const docOf = (shapes: Shape[]): MapDoc => ({
  ...EMPTY_DOC,
  shapes,
  scaleLine: { a: [0, 0], b: [40, 0], lengthFt: 12, needsReview: false },
});

/** A reason for every warning the document raises (AC-12): no summary table, gaps, sizes unlike the drawing. */
const acksFor = (doc: MapDoc) =>
  runChecks(doc, { canvas: { width: 1000, height: 800 }, plots: null }).warnings.map((warning) => ({
    checkId: warning.checkId,
    reason: "Checked against the plan",
  }));

/** A ready draft of site A from a fresh upload, locked by admin1. */
async function readyDraft() {
  const admin = as(w.admin1);
  const { layoutMapId, version } = await admin.maps.startDraft({
    siteId: w.siteA,
    from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
  });
  await prepare(layoutMapId);
  const { lockToken } = await admin.maps.lock({ siteId: w.siteA, layoutMapId });
  return { admin, layoutMapId, version, lockToken };
}

describe("sites.create (AC-1)", () => {
  it("creates a draft site with a slug from its name, uppercases the code, and audits it as site.create", async () => {
    const name = `Shree Ganesh Nagar ${randomUUID().slice(0, 8)}`;
    const { siteId, slug } = await as(w.admin1).sites.create({ tenantId: w.t1, name, code: "sg1" });

    expect(slug).toBe(name.toLowerCase().replaceAll(" ", "-"));
    expect(await fixtures.site.findUniqueOrThrow({ where: { id: siteId } })).toMatchObject({
      code: "SG1",
      status: "draft",
      createdBy: w.admin1,
    });
    const entry = await fixtures.auditEvent.findFirstOrThrow({ where: { entityType: "site", entityId: siteId } });
    expect(entry).toMatchObject({ action: "site.create", actorId: w.admin1 });

    const again = await as(w.admin1).sites.create({ tenantId: w.t1, name, code: "SG2" });
    expect(again.slug).toBe(`${slug}-2`);
  });

  it("refuses a code the builder already used, and anyone who is not a builder admin of the tenant", async () => {
    await as(w.admin1).sites.create({ tenantId: w.t1, name: "Code Owner", code: "CO1" });
    await denied(
      as(w.admin1).sites.create({ tenantId: w.t1, name: "Copy Cat", code: "co1" }),
      "CONFLICT",
      "site_code_taken",
    );
    await denied(
      as(w.staffA).sites.create({ tenantId: w.t1, name: "Staff Site", code: "ST1" }),
      "FORBIDDEN",
      "no_role_on_tenant",
    );
    await denied(
      as(w.admin2).sites.create({ tenantId: w.t1, name: "Other Builder", code: "OB1" }),
      "FORBIDDEN",
      "no_role_on_tenant",
    );
  });

  it("names `site` when the name has no ASCII letters or digits", async () => {
    const { slug } = await as(w.admin1).sites.create({ tenantId: w.t1, name: "॥ श्री ॥", code: "SH1" });
    expect(slug).toMatch(/^site(-\d+)?$/);
  });
});

describe("maps: draft, lock, and save (AC-2, AC-16, AC-17)", () => {
  it("starts a pending draft with the next version, enqueues its preparation, and refuses a second draft", async () => {
    const admin = as(w.admin1);
    const { layoutMapId, version } = await admin.maps.startDraft({
      siteId: w.siteA,
      from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
    });

    expect(version).toBe(1);
    expect(jobs.added).toEqual([
      { queue: "plans", name: "prepare", data: { layoutMapId }, id: `plan-${layoutMapId}-prepare` },
    ]);
    const overview = await admin.maps.overview({ siteId: w.siteA });
    expect(overview).toMatchObject({
      published: null,
      draft: { layoutMapId, version: 1, prepStatus: "pending", lock: { holderName: "admin1", mine: true } },
    });
    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "layout_map", entityId: layoutMapId },
    });
    expect(entry).toMatchObject({ action: "map.start_draft", op: "insert" });

    await denied(
      admin.maps.startDraft({
        siteId: w.siteA,
        from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
      }),
      "CONFLICT",
      "draft_exists",
    );
  });

  it("refuses an upload of another site", async () => {
    const elsewhere = await storedFile("layout_plan", w.siteB);
    await denied(
      as(w.admin1).maps.startDraft({ siteId: w.siteA, from: { kind: "upload", sourceFileId: elsewhere } }),
      "BAD_REQUEST",
      "file_not_plan",
    );
  });

  it("saves only for the lock holder on top of the stored revision, and names the holder to anyone else", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc = docOf([plotShape("1", 10)]);

    expect(await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc })).toEqual({
      revision: 1,
    });
    await denied(
      admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc }),
      "CONFLICT",
      "stale_revision",
    );
    await denied(as(w.superAdmin).maps.lock({ siteId: w.siteA, layoutMapId }), "CONFLICT", "locked_by_other");

    const { lockToken: newer } = await admin.maps.lock({ siteId: w.siteA, layoutMapId });
    await denied(
      admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1, doc }),
      "CONFLICT",
      "lock_lost",
    );
    expect(
      await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken: newer, baseRevision: 1, doc }),
    ).toEqual({ revision: 2 });
  });

  it("refuses a document that fails the schema or leaves the canvas", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const outside = docOf([{ ...plotShape("1", 10), points: rect(990) }]);
    await denied(
      admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc: outside }),
      "BAD_REQUEST",
      "invalid_doc",
    );
    await denied(
      admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc: { schema: 2 } }),
      "BAD_REQUEST",
      "invalid_doc",
    );
  });
});

describe("maps.publish (AC-13, AC-14, AC-15, AC-22)", () => {
  it("creates the plots, freezes the shapes, moves the site to pre launch, audits it, and sends map.published", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc = docOf([
      plotShape("10", 10),
      plotShape("2", 60, { facing: "e", tags: ["park"] }),
      plotShape("A-1", 110, { areaSource: "typed", areaSqft: 500 }),
      road,
    ]);
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const result = await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });

    expect(result).toEqual({ version: 1, plotsCreated: 3, plotsUpdated: 0, plotsRemoved: 0 });
    const plots = await fixtures.plot.findMany({ where: { siteId: w.siteA }, orderBy: { sortOrder: "asc" } });
    expect(plots.map((plot) => [plot.number, plot.sortOrder, Number(plot.areaSqft), plot.status])).toEqual([
      ["2", 1, 480, "available"],
      ["10", 2, 480, "available"],
      ["A-1", 3, 500, "available"],
    ]);
    expect(plots[0]).toMatchObject({ facing: "e", tags: ["park"], createdBy: w.admin1 });
    expect(await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA } })).toMatchObject({ status: "pre_launch" });
    expect(await fixtures.mapDraft.findUnique({ where: { layoutMapId } })).toBeNull();

    const version = await fixtures.layoutMap.findUniqueOrThrow({
      where: { id: layoutMapId },
      include: { shapes: true },
    });
    expect(version).toMatchObject({ status: "published", publishedBy: w.admin1 });
    expect(Number(version.scaleFtPerUnit)).toBeCloseTo(0.3, 8);
    expect(
      version.shapes
        .filter((shape) => shape.kind === "plot")
        .map((shape) => shape.plotId)
        .toSorted(),
    ).toEqual(plots.map((plot) => plot.id).toSorted());
    expect(version.shapes.find((shape) => shape.kind === "road")).toMatchObject({ plotId: null, label: "12 m road" });

    const publishEntry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "layout_map", entityId: layoutMapId, op: "update", action: "map.publish" },
    });
    expect(publishEntry).toMatchObject({ reason: "Published version 1", actorId: w.admin1 });
    expect(publishEntry.changedFields).toEqual(expect.arrayContaining(["status", "published_at", "scale_ft_per_unit"]));
    const plotEntry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "plot", entityId: plots[0]!.id },
    });
    expect(plotEntry).toMatchObject({ action: "map.publish", op: "insert" });
    expect(live.published.filter((event) => event.type === "map.published")).toEqual([
      expect.objectContaining({ siteId: w.siteA, layoutMapId, version: 1 }),
    ]);
    // Spec 0012, AC-17: the first publish is a status move too, counted from now.
    expect(live.published.filter((event) => event.type === "site.status_changed")).toEqual([
      expect.objectContaining({ siteId: w.siteA, status: "pre_launch" }),
    ]);
    const moved = await fixtures.site.findUniqueOrThrow({ where: { id: w.siteA }, select: { statusChangedAt: true } });
    expect(Date.now() - moved.statusChangedAt.getTime()).toBeLessThan(60_000);

    const published = await as(w.staffA).maps.published({ siteId: w.siteA });
    expect(published).toMatchObject({ layoutMapId, version: 1, canvasWidth: 1000, canvasHeight: 800, northDeg: null });
    expect(published?.shapes).toHaveLength(4);
    expect(live.maps.has(layoutMapId)).toBe(true);
    expect(await as(w.admin1).maps.overview({ siteId: w.siteA })).toMatchObject({
      published: { layoutMapId, version: 1, publishedByName: "admin1", plotCount: 3 },
      draft: null,
    });
  });

  it("refuses a draft with errors, naming them", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc = {
      ...docOf([plotShape("7", 10), plotShape("07", 60), plotShape(null, 110, { widthFt: null })]),
      scaleLine: null,
    };
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const error = await admin.maps
      .publish({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1 })
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED", cause: { reason: "checks_failed" } });
    const codes = (error as { cause: { detail: { errors: { code: string }[] } } }).cause.detail.errors.map(
      (issue) => issue.code,
    );
    expect(codes.toSorted()).toEqual(["duplicate_number", "no_number", "no_scale", "no_size"]);
    expect(await fixtures.plot.count({ where: { siteId: w.siteA } })).toBe(0);
  });

  it("links a new upload's plots by number, updates and removes Available ones, and never touches a Held plot's size", async () => {
    const first = await readyDraft();
    const firstDoc = docOf([plotShape("1", 10), plotShape("2", 60), plotShape("3", 110)]);
    await first.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 0,
      doc: firstDoc,
    });
    await first.admin.maps.publish({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(firstDoc),
    });
    const before = new Map(
      (await fixtures.plot.findMany({ where: { siteId: w.siteA } })).map((plot) => [plot.number, plot]),
    );
    await fixtures.plot.update({ where: { id: before.get("1")!.id }, data: { status: "held", statusVersion: 1 } });

    const second = await readyDraft();
    expect(second.version).toBe(2);
    const resized = docOf([
      plotShape("1", 10, { widthFt: 15 }),
      plotShape("2", 60, { depthFt: 50 }),
      plotShape("4", 160),
    ]);
    await second.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: second.layoutMapId,
      lockToken: second.lockToken,
      baseRevision: 0,
      doc: resized,
    });
    await denied(
      second.admin.maps.publish({
        siteId: w.siteA,
        layoutMapId: second.layoutMapId,
        lockToken: second.lockToken,
        baseRevision: 1,
        acknowledgements: acksFor(resized),
      }),
      "CONFLICT",
      "plot_changed",
    );
    expect(live.published.filter((event) => event.type === "map.published")).toHaveLength(1);

    const kept = docOf([plotShape("1", 10, { facing: "n" }), plotShape("2", 60, { depthFt: 50 }), plotShape("4", 160)]);
    await second.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: second.layoutMapId,
      lockToken: second.lockToken,
      baseRevision: 1,
      doc: kept,
    });
    const result = await second.admin.maps.publish({
      siteId: w.siteA,
      layoutMapId: second.layoutMapId,
      lockToken: second.lockToken,
      baseRevision: 2,
      acknowledgements: acksFor(kept),
    });

    expect(result).toEqual({ version: 2, plotsCreated: 1, plotsUpdated: 2, plotsRemoved: 1 });
    const after = await fixtures.plot.findMany({ where: { siteId: w.siteA }, orderBy: { sortOrder: "asc" } });
    expect(after.map((plot) => [plot.number, plot.id === before.get(plot.number)?.id])).toEqual([
      ["1", true],
      ["2", true],
      ["4", false],
    ]);
    expect(after[0]).toMatchObject({ status: "held", facing: "n" });
    expect(Number(after[1]!.depthFt)).toBe(50);
    // The fixture client hides soft deleted rows, so the removed plot is read with raw SQL.
    const removed = await fixtures.$queryRaw<{ deletedBy: string | null }[]>`
      SELECT deleted_by AS "deletedBy" FROM plot WHERE id = ${before.get("3")!.id}::uuid AND deleted_at IS NOT NULL`;
    expect(removed).toEqual([{ deletedBy: w.admin1 }]);
    expect(await fixtures.layoutMap.findUniqueOrThrow({ where: { id: first.layoutMapId } })).toMatchObject({
      status: "archived",
    });
  });
});

describe("maps.publish warnings (AC-12)", () => {
  it("refuses a warning without a reason, then stores each reason on the version", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc = docOf([plotShape("1", 10), plotShape("3", 60)]);
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const error = await admin.maps
      .publish({
        siteId: w.siteA,
        layoutMapId,
        lockToken,
        baseRevision: 1,
        acknowledgements: [{ checkId: "missing_numbers:", reason: "ok" }],
      })
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED", cause: { reason: "checks_failed" } });
    const { errors, unacknowledged } = (
      error as { cause: { detail: { errors: unknown[]; unacknowledged: { checkId: string }[] } } }
    ).cause.detail;
    expect(errors).toEqual([]);
    // "ok" is shorter than 5 characters, so the gap at 2 still counts as unacknowledged.
    expect(unacknowledged.map((issue) => issue.checkId).toSorted()).toEqual(
      [
        "missing_numbers:",
        "size_mismatch:" + doc.shapes[0]!.id,
        "size_mismatch:" + doc.shapes[1]!.id,
        "summary_missing",
      ].toSorted(),
    );
    expect(await fixtures.plot.count({ where: { siteId: w.siteA } })).toBe(0);

    await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });
    const version = await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } });
    expect(version.acknowledgements).toEqual(
      expect.arrayContaining([
        {
          checkId: "missing_numbers:",
          kind: "missing_numbers",
          detail: { numbers: "2", count: 1, rest: 0 },
          reason: "Checked against the plan",
        },
        expect.objectContaining({ checkId: "summary_missing", reason: "Checked against the plan" }),
      ]),
    );
    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "layout_map", entityId: layoutMapId, op: "update", action: "map.publish" },
    });
    expect(entry.changedFields).toEqual(expect.arrayContaining(["acknowledgements"]));
  });
});

describe("maps.startDraft from the published version (AC-14)", () => {
  it("copies the plan, keeps each plot's id, takes numbers and details from the plot rows, and republishes a swap", async () => {
    const first = await readyDraft();
    const firstDoc = docOf([
      plotShape("1", 10),
      plotShape("2", 60),
      plotShape("3", 110, { areaSource: "typed", areaSqft: 500 }),
      road,
    ]);
    await first.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 0,
      doc: firstDoc,
    });
    await first.admin.maps.publish({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(firstDoc),
    });
    const before = new Map(
      (await fixtures.plot.findMany({ where: { siteId: w.siteA } })).map((plot) => [plot.number, plot]),
    );
    // A change made outside the map (say, the board) shows up in the copy.
    await fixtures.plot.update({ where: { id: before.get("2")!.id }, data: { facing: "w", isCorner: true } });

    const admin = as(w.admin1);
    const { layoutMapId, version } = await admin.maps.startDraft({ siteId: w.siteA, from: { kind: "published" } });
    expect(version).toBe(2);
    expect(jobs.added).toEqual([
      {
        queue: "plans",
        name: "prepare",
        data: { layoutMapId: first.layoutMapId },
        id: `plan-${first.layoutMapId}-prepare`,
      },
    ]);
    const copy = await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } });
    const original = await fixtures.layoutMap.findUniqueOrThrow({ where: { id: first.layoutMapId } });
    expect(copy).toMatchObject({
      status: "draft",
      prepStatus: "ready",
      basedOnId: first.layoutMapId,
      sourceFileId: original.sourceFileId,
      backgroundFileId: original.backgroundFileId,
      canvasWidth: 1000,
      canvasHeight: 800,
    });
    expect(live.published).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "map.draft_changed", layoutMapId, change: "prepared" })]),
    );

    const draft = await admin.maps.draft({ siteId: w.siteA, layoutMapId });
    expect(draft.doc.scaleLine).toEqual(firstDoc.scaleLine);
    const byNumber = new Map(
      draft.doc.shapes.flatMap((shape) => (shape.plot?.number ? [[shape.plot.number, shape.plot] as const] : [])),
    );
    expect(byNumber.get("2")).toMatchObject({
      plotId: before.get("2")!.id,
      facing: "w",
      isCorner: true,
      widthFt: 12,
      depthFt: 40,
      areaSource: "dims",
    });
    expect(byNumber.get("3")).toMatchObject({ plotId: before.get("3")!.id, areaSource: "typed", areaSqft: 500 });
    expect(draft.doc.shapes.find((shape) => shape.kind === "road")).toMatchObject({ label: "12 m road", plot: null });

    // Swap plots 1 and 2: the same rows take each other's numbers, through a temporary number.
    const { lockToken } = await admin.maps.lock({ siteId: w.siteA, layoutMapId });
    const swapped: MapDoc = {
      ...draft.doc,
      shapes: draft.doc.shapes.map((shape) =>
        shape.plot?.number === "1"
          ? { ...shape, plot: { ...shape.plot, number: "2" } }
          : shape.plot?.number === "2"
            ? { ...shape, plot: { ...shape.plot, number: "1" } }
            : shape,
      ),
    };
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: draft.revision, doc: swapped });
    const result = await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: draft.revision + 1,
      acknowledgements: acksFor(swapped),
    });

    expect(result).toEqual({ version: 2, plotsCreated: 0, plotsUpdated: 2, plotsRemoved: 0 });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: before.get("1")!.id } })).toMatchObject({
      number: "2",
    });
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: before.get("2")!.id } })).toMatchObject({
      number: "1",
      facing: "w",
    });
    expect(await fixtures.layoutMap.findUniqueOrThrow({ where: { id: first.layoutMapId } })).toMatchObject({
      status: "archived",
    });
  });

  it("refuses a copy when nothing is published, or while a draft is open", async () => {
    await denied(
      as(w.admin1).maps.startDraft({ siteId: w.siteA, from: { kind: "published" } }),
      "BAD_REQUEST",
      "no_published_map",
    );
    await readyDraft();
    await denied(
      as(w.admin1).maps.startDraft({ siteId: w.siteA, from: { kind: "published" } }),
      "CONFLICT",
      "draft_exists",
    );
  });
});

describe("maps: heartbeat, takeover, and unlock (AC-16)", () => {
  it("keeps the lock fresh for its holder, refuses the old token after a takeover, and frees it on unlock", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    await fixtures.mapDraft.update({
      where: { layoutMapId },
      data: { lockSeenAt: new Date(Date.now() - 10 * 60_000) },
    });
    expect(await admin.maps.heartbeat({ siteId: w.siteA, layoutMapId, lockToken })).toEqual({ ok: true });
    const seen = (await fixtures.mapDraft.findUniqueOrThrow({ where: { layoutMapId } })).lockSeenAt!;
    expect(Date.now() - seen.getTime()).toBeLessThan(60_000);

    // The super admin takes over; admin1's heartbeat and save now fail with lock_lost.
    const other = as(w.superAdmin);
    const { lockToken: taken } = await other.maps.lock({ siteId: w.siteA, layoutMapId, takeOver: true });
    await denied(admin.maps.heartbeat({ siteId: w.siteA, layoutMapId, lockToken }), "CONFLICT", "lock_lost");
    await denied(
      admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc: docOf([]) }),
      "CONFLICT",
      "lock_lost",
    );
    expect(live.published).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "map.draft_changed", layoutMapId, change: "lock" })]),
    );

    // A stale token's unlock changes nothing; the holder's frees the lock, and a second call is fine too.
    expect(await admin.maps.unlock({ siteId: w.siteA, layoutMapId, lockToken })).toEqual({ ok: true });
    expect(await fixtures.mapDraft.findUniqueOrThrow({ where: { layoutMapId } })).toMatchObject({ lockToken: taken });
    expect(await other.maps.unlock({ siteId: w.siteA, layoutMapId, lockToken: taken })).toEqual({ ok: true });
    expect(await other.maps.unlock({ siteId: w.siteA, layoutMapId, lockToken: taken })).toEqual({ ok: true });
    expect(await fixtures.mapDraft.findUniqueOrThrow({ where: { layoutMapId } })).toMatchObject({
      lockHolderId: null,
      lockToken: null,
      lockSeenAt: null,
    });
    expect((await admin.maps.overview({ siteId: w.siteA })).draft?.lock).toBeNull();

    // Free again: admin1 takes it without a takeover.
    await admin.maps.lock({ siteId: w.siteA, layoutMapId });
    await denied(
      admin.maps.heartbeat({ siteId: w.siteA, layoutMapId: randomUUID(), lockToken }),
      "CONFLICT",
      "not_draft",
    );
  });

  it("lets only builder admins send heartbeats or unlock", async () => {
    const { layoutMapId, lockToken } = await readyDraft();
    await denied(
      as(w.staffA).maps.heartbeat({ siteId: w.siteA, layoutMapId, lockToken }),
      "FORBIDDEN",
      "no_permission",
    );
    await denied(as(w.staffA).maps.unlock({ siteId: w.siteA, layoutMapId, lockToken }), "FORBIDDEN", "no_permission");
  });
});

describe("maps.startDraft races (AC-2)", () => {
  it("gives two drafts started at once one version, and refuses the other with draft_exists", async () => {
    const files = await Promise.all([storedFile("layout_plan"), storedFile("layout_plan")]);
    const results = await Promise.allSettled(
      files.map((sourceFileId) =>
        as(w.admin1).maps.startDraft({ siteId: w.siteA, from: { kind: "upload", sourceFileId } }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "CONFLICT", cause: { reason: "draft_exists" } });
    expect(await fixtures.layoutMap.count({ where: { siteId: w.siteA } })).toBe(1);
  });
});

describe("maps.publish refusals and scale (AC-14, AC-24)", () => {
  it("refuses to resize a Booked plot, or to remove a Reserved one", async () => {
    const first = await readyDraft();
    const firstDoc = docOf([plotShape("1", 10), plotShape("2", 60)]);
    await first.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 0,
      doc: firstDoc,
    });
    await first.admin.maps.publish({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(firstDoc),
    });
    const plots = new Map(
      (await fixtures.plot.findMany({ where: { siteId: w.siteA } })).map((plot) => [plot.number, plot]),
    );
    await fixtures.plot.update({ where: { id: plots.get("1")!.id }, data: { status: "booked", statusVersion: 1 } });
    await fixtures.plot.update({
      where: { id: plots.get("2")!.id },
      data: { status: "reserved", statusVersion: 1, reservedReason: "vip" },
    });

    const second = await readyDraft();
    const publishOf = async (doc: MapDoc, baseRevision: number) => {
      await second.admin.maps.saveDraft({
        siteId: w.siteA,
        layoutMapId: second.layoutMapId,
        lockToken: second.lockToken,
        baseRevision,
        doc,
      });
      return second.admin.maps
        .publish({
          siteId: w.siteA,
          layoutMapId: second.layoutMapId,
          lockToken: second.lockToken,
          baseRevision: baseRevision + 1,
          acknowledgements: acksFor(doc),
        })
        .catch((cause: unknown) => cause);
    };
    expect(await publishOf(docOf([plotShape("1", 10, { depthFt: 45 }), plotShape("2", 60)]), 0)).toMatchObject({
      code: "CONFLICT",
      cause: { reason: "plot_changed", detail: { number: "1", status: "booked" } },
    });
    expect(await publishOf(docOf([plotShape("1", 10)]), 1)).toMatchObject({
      code: "CONFLICT",
      cause: { reason: "plot_changed", detail: { number: "2", status: "reserved" } },
    });

    expect(Number((await fixtures.plot.findUniqueOrThrow({ where: { id: plots.get("1")!.id } })).depthFt)).toBe(40);
    expect(await fixtures.plot.count({ where: { siteId: w.siteA } })).toBe(2);
    expect(await fixtures.layoutMap.findUniqueOrThrow({ where: { id: second.layoutMapId } })).toMatchObject({
      status: "draft",
    });
  });

  it("publishes 2000 plots well within 10 seconds", { timeout: 60_000 }, async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    // 50 columns of 40 rows, 20 × 20 px each (6 × 6 ft at the scale), on the 1000 × 800 canvas.
    const shapes = Array.from({ length: 2000 }, (_, index): Shape => {
      const x = (index % 50) * 20;
      const y = Math.floor(index / 50) * 20;
      return {
        ...plotShape(String(index + 1), 0, { widthFt: 6, depthFt: 6 }),
        points: [
          [x, y],
          [x + 20, y],
          [x + 20, y + 20],
          [x, y + 20],
        ],
      };
    });
    const doc = docOf(shapes);
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const started = performance.now();
    const result = await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });
    const elapsed = performance.now() - started;

    expect(result).toEqual({ version: 1, plotsCreated: 2000, plotsUpdated: 0, plotsRemoved: 0 });
    expect(elapsed).toBeLessThan(10_000);
    expect(await fixtures.mapShape.count({ where: { layoutMapId } })).toBe(2000);
  });
});

describe("maps.discard (AC-18)", () => {
  it("discards a preparing draft with no lock, cancels its job, and never reuses its number", async () => {
    const admin = as(w.admin1);
    const { layoutMapId } = await admin.maps.startDraft({
      siteId: w.siteA,
      from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
    });

    expect(await admin.maps.discard({ siteId: w.siteA, layoutMapId })).toEqual({ ok: true });
    expect(await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } })).toMatchObject({
      status: "discarded",
    });
    expect(await fixtures.mapDraft.findUnique({ where: { layoutMapId } })).toBeNull();
    expect(jobs.removed).toEqual([{ queue: "plans", id: `plan-${layoutMapId}-prepare` }]);
    expect(
      await fixtures.auditEvent.findFirst({ where: { entityId: layoutMapId, action: "map.discard" } }),
    ).not.toBeNull();

    const next = await admin.maps.startDraft({
      siteId: w.siteA,
      from: { kind: "upload", sourceFileId: await storedFile("layout_plan") },
    });
    expect(next.version).toBe(2);
  });

  it("needs the lock to discard a ready draft", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    await denied(admin.maps.discard({ siteId: w.siteA, layoutMapId }), "CONFLICT", "lock_lost");
    expect(await admin.maps.discard({ siteId: w.siteA, layoutMapId, lockToken })).toEqual({ ok: true });
    await denied(admin.maps.discard({ siteId: w.siteA, layoutMapId, lockToken }), "CONFLICT", "not_draft");
  });
});

describe("map access (AC-21)", () => {
  it("keeps the editor to builder admins, and lets every site role read the published map", async () => {
    await denied(as(w.staffA).maps.overview({ siteId: w.siteA }), "FORBIDDEN", "no_permission");
    await denied(
      as(w.owner).maps.startDraft({ siteId: w.siteA, from: { kind: "upload", sourceFileId: randomUUID() } }),
      "FORBIDDEN",
      "no_permission",
    );
    expect(await as(w.staffA).maps.published({ siteId: w.siteA })).toBeNull();
    expect(await as(w.accountant).maps.published({ siteId: w.siteA })).toBeNull();
  });
});

const row = (number: string, areaSqft: number | null, box: PlanRow["box"] = [900, 10, 60, 12]): PlanRow => ({
  id: randomUUID(),
  number,
  areaSqft,
  box,
});

/** A shape's check id, as the publish refusal names it. */
const checkId = (code: string, key: string | null) => (key === null ? code : `${code}:${key}`);

describe("the plan table and the detected scale at publish (spec 0008, AC-5, AC-17, AC-18)", () => {
  it("refuses an unconfirmed scale and a repeated table row on the server, then wants a reason for each table warning", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    // 12 × 40 ft plots (480 sq ft) whose drawing measures 12 × 30 ft.
    const plots = [plotShape("1", 10), plotShape("2", 60), plotShape("3", 110)];
    const doubtful: MapDoc = {
      ...docOf(plots),
      scaleLine: { a: [0, 0], b: [40, 0], lengthFt: 12, needsReview: true },
      planTable: [row("1", 480), row("01", 480), row("2", 600), row("9", 480)],
    };
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc: doubtful });

    // Straight to the server, as a client that skipped its own checks would.
    const refused = await admin.maps
      .publish({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1 })
      .catch((cause: unknown) => cause);
    expect(refused).toMatchObject({ code: "PRECONDITION_FAILED", cause: { reason: "checks_failed" } });
    const errors = (refused as { cause: { detail: { errors: { code: string; checkId: string }[] } } }).cause.detail
      .errors;
    expect(errors.map((issue) => issue.checkId).toSorted()).toEqual(["scale_not_confirmed", "table_duplicate_row:1"]);

    const fixed: MapDoc = {
      ...doubtful,
      scaleLine: { ...doubtful.scaleLine!, needsReview: false },
      planTable: [row("1", 480), row("2", 600), row("9", 480)],
    };
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1, doc: fixed });
    const unreasoned = await admin.maps
      .publish({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 2 })
      .catch((cause: unknown) => cause);
    const pending = (unreasoned as { cause: { detail: { errors: unknown[]; unacknowledged: { checkId: string }[] } } })
      .cause.detail;
    expect(pending.errors).toEqual([]);
    const ids = pending.unacknowledged.map((issue) => issue.checkId);
    expect(ids).toEqual(
      expect.arrayContaining([
        checkId("table_area_mismatch", plots[1]!.id),
        checkId("table_row_unmatched", "9"),
        checkId("table_plot_unlisted", plots[2]!.id),
      ]),
    );
    // A table stands in for the summary and the gaps check, and for the size check on plots it lists.
    expect(ids.filter((id) => id.startsWith("summary_") || id.startsWith("missing_numbers"))).toEqual([]);
    expect(ids).not.toContain(checkId("size_mismatch", plots[0]!.id));
    expect(ids).not.toContain(checkId("size_mismatch", plots[1]!.id));
    expect(await fixtures.plot.count({ where: { siteId: w.siteA } })).toBe(0);

    await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 2,
      acknowledgements: acksFor(fixed),
    });
    expect(await fixtures.plot.count({ where: { siteId: w.siteA } })).toBe(3);
  });

  it("freezes the plan table on the version at publish, and Edit map brings it back with its boxes", async () => {
    const first = await readyDraft();
    const table = [row("1", 480, [900, 10, 60, 12]), row("2", 480, [900, 22, 60, 12])];
    const doc: MapDoc = { ...docOf([plotShape("1", 10), plotShape("2", 60)]), planTable: table };
    await first.admin.maps.saveDraft({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 0,
      doc,
    });
    await first.admin.maps.publish({
      siteId: w.siteA,
      layoutMapId: first.layoutMapId,
      lockToken: first.lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });

    expect((await fixtures.layoutMap.findUniqueOrThrow({ where: { id: first.layoutMapId } })).planTable).toEqual(table);
    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "layout_map", entityId: first.layoutMapId, action: "map.publish" },
    });
    expect(entry.changedFields).toEqual(expect.arrayContaining(["plan_table"]));

    const admin = as(w.admin1);
    const { layoutMapId } = await admin.maps.startDraft({ siteId: w.siteA, from: { kind: "published" } });
    const copy = await admin.maps.draft({ siteId: w.siteA, layoutMapId });
    expect(copy.doc.planTable).toEqual(table);
    expect(copy.doc.scaleLine?.needsReview).toBe(false);
    // A copy skips detection, so it has no report of its own.
    expect(copy.detection).toBeNull();
  });
});

describe("detection's report and the plan table stay with builder admins (spec 0008, AC-26)", () => {
  it("refuses every other site role the draft and its saves, and the published map carries neither", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc: MapDoc = { ...docOf([plotShape("1", 10)]), planTable: [row("1", 480)] };
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const customer = (
      await fixtures.user.create({
        data: { id: randomUUID(), name: "customer", email: `customer-${randomUUID()}@example.test` },
      })
    ).id;
    await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: customer, role: "customer" } });
    for (const userId of [w.staffA, w.multi, w.owner, w.accountant, customer]) {
      await denied(as(userId).maps.draft({ siteId: w.siteA, layoutMapId }), "FORBIDDEN", "no_permission");
      await denied(
        as(userId).maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1, doc }),
        "FORBIDDEN",
        "no_permission",
      );
    }

    await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });
    const published = await as(w.staffA).maps.published({ siteId: w.siteA });
    // Spec 0009 adds the plan image (through the plan rule) and the plan table's size; the table's rows go
    // through maps.planTable, numbers and areas only. The detection report and the row boxes never leave.
    expect(Object.keys(published!).toSorted()).toEqual(
      [
        "canvasHeight",
        "canvasWidth",
        "labels",
        "layoutMapId",
        "northDeg",
        "planImage",
        "planTableRows",
        "scaleFtPerUnit",
        "shapes",
        "version",
      ].toSorted(),
    );
    expect(published!.planTableRows).toBe(1);
    const table = await as(customer).maps.planTable({ siteId: w.siteA });
    expect(table.rows).toEqual([{ number: "1", areaSqft: 480 }]);
  });
});

describe("maps.publish racing the counter (AC-15)", () => {
  it("never deadlocks with 20 walk in holds on the same site, and whichever commits first wins cleanly", async () => {
    const booking = await createBookingWorld(fixtures, { plotCount: 20 });
    w = booking;
    const { admin, layoutMapId, lockToken } = await readyDraft();
    // Plots 1 to 19 keep their numbers and sizes; plot 20 has no shape, so the publish removes it.
    const doc = docOf(booking.plots.slice(0, 19).map((plot, index) => plotShape(plot.number, index * 45)));
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });

    const staff = as(w.staffA);
    const [publish, ...holds] = await Promise.allSettled([
      admin.maps.publish({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 1, acknowledgements: acksFor(doc) }),
      ...booking.plots.map((plot, index) =>
        staff.holds.createForBuyer({
          siteId: w.siteA,
          plotId: plot.id,
          buyer: { mobile: `98${String(index).padStart(8, "0")}`, name: `Buyer ${index + 1}` },
        }),
      ),
    ]);

    // No deadlock or other error on the counter side: every hold answers with an outcome.
    const outcomes = holds.map((hold) =>
      hold.status === "fulfilled" ? hold.value.outcome : `error: ${String(hold.reason)}`,
    );
    expect(outcomes.slice(0, 19)).toEqual(Array.from({ length: 19 }, () => "held"));

    const plot20 = booking.plots[19]!.id;
    const removed = await fixtures.$queryRaw<
      { id: string }[]
    >`SELECT id FROM plot WHERE id = ${plot20}::uuid AND deleted_at IS NOT NULL`;
    const published = live.published.filter((event) => event.type === "map.published");
    if (publish.status === "fulfilled") {
      // The publish locked the site first: plot 20 was gone by the time its hold ran.
      expect(publish.value).toMatchObject({ version: 1, plotsRemoved: 1 });
      expect(outcomes[19]).toBe("not_available");
      expect(removed).toHaveLength(1);
      expect(published).toHaveLength(1);
    } else {
      // The hold on plot 20 committed first: the locked recheck refused the whole publish.
      await denied(Promise.reject(publish.reason), "CONFLICT", "plot_changed");
      expect(outcomes[19]).toBe("held");
      expect(removed).toHaveLength(0);
      expect(published).toHaveLength(0);
      expect(await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } })).toMatchObject({
        status: "draft",
      });
    }

    const mismatched = await fixtures.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM plot p LEFT JOIN hold h ON h.plot_id = p.id AND h.status = 'active'
      WHERE p.site_id = ${w.siteA}::uuid AND p.deleted_at IS NULL
      GROUP BY p.id, p.status HAVING (p.status = 'held') <> (count(h.id) = 1)`;
    expect(mismatched).toEqual([]);
  });
});

describe("the plan drawing (spec 0009, AC-14, AC-15, AC-16)", () => {
  /** A customer and a broker on site A, beside the world's staff, owner, and accountant. */
  async function viewers() {
    const make = async (role: "customer" | "broker") => {
      const id = randomUUID();
      await fixtures.user.create({ data: { id, name: role, email: `${role}-${id}@example.test` } });
      await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: id, role } });
      return id;
    };
    return { customer: await make("customer"), broker: await make("broker") };
  }

  /** Publishes a ready draft whose prepare stored a preview, as the worker does (AC-16). */
  async function publishWithPreview() {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const previewFileId = await storedFile("map_preview");
    await fixtures.layoutMap.update({ where: { id: layoutMapId }, data: { previewFileId } });
    const doc = docOf([plotShape("1", 10)]);
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });
    await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });
    return { layoutMapId, previewFileId };
  }

  const preview = (fileId: string) => ({
    id: fileId,
    kind: "map_preview",
    tenantId: w.t1,
    siteId: w.siteA,
    createdBy: null,
  });
  const readPreview = (userId: string, fileId: string) =>
    checkFileAccess(resolver, sessionFor(userId), preview(fileId));
  const planImageFor = async (userId: string) => (await as(userId).maps.published({ siteId: w.siteA }))!.planImage;

  it("shows the published drawing to the team always, and to customers and brokers only while the switch is on", async () => {
    const { customer, broker } = await viewers();
    const { previewFileId } = await publishWithPreview();
    const team = [w.admin1, w.staffA, w.owner, w.accountant];

    for (const userId of [...team, customer, broker]) {
      expect(await planImageFor(userId)).toEqual({ fileId: previewFileId });
      await expect(readPreview(userId, previewFileId)).resolves.toMatchObject({ siteId: w.siteA });
    }

    expect(await as(w.admin1).sites.setShowPlan({ siteId: w.siteA, showPlan: false })).toEqual({ showPlan: false });

    // The map is cached by now: the switch still applies, read fresh on every call.
    for (const userId of team) expect(await planImageFor(userId)).toEqual({ fileId: previewFileId });
    for (const userId of [customer, broker]) {
      expect(await planImageFor(userId)).toBeNull();
      await denied(readPreview(userId, previewFileId), "FORBIDDEN", "no_permission");
    }
    await expect(readPreview(w.staffA, previewFileId)).resolves.toMatchObject({ siteId: w.siteA });
  });

  it("keeps an archived version's drawing for the team, and a draft's for site.edit", async () => {
    const { customer } = await viewers();
    const first = await publishWithPreview();
    const second = await publishWithPreview();
    expect(await planImageFor(customer)).toEqual({ fileId: second.previewFileId });

    await expect(readPreview(w.staffA, first.previewFileId)).resolves.toMatchObject({ siteId: w.siteA });
    await denied(readPreview(customer, first.previewFileId), "FORBIDDEN", "no_permission");
    expect((await as(customer).maps.published({ siteId: w.siteA, version: 1 }))!.planImage).toBeNull();
    expect((await as(w.staffA).maps.published({ siteId: w.siteA, version: 1 }))!.planImage).toEqual({
      fileId: first.previewFileId,
    });

    const { layoutMapId } = await readyDraft();
    const draftPreview = await storedFile("map_preview");
    await fixtures.layoutMap.update({ where: { id: layoutMapId }, data: { previewFileId: draftPreview } });
    await expect(readPreview(w.admin1, draftPreview)).resolves.toMatchObject({ siteId: w.siteA });
    await denied(readPreview(w.staffA, draftPreview), "FORBIDDEN", "no_permission");
  });

  it("changes the switch only for site.edit, audits it as site.edit, and says so after commit", async () => {
    await publishWithPreview();
    await denied(as(w.staffA).sites.setShowPlan({ siteId: w.siteA, showPlan: false }), "FORBIDDEN", "no_permission");
    expect((await as(w.admin1).maps.overview({ siteId: w.siteA })).showPlan).toBe(true);

    await as(w.admin1).sites.setShowPlan({ siteId: w.siteA, showPlan: false });

    expect((await as(w.admin1).maps.overview({ siteId: w.siteA })).showPlan).toBe(false);
    const entry = await fixtures.auditEvent.findFirstOrThrow({
      where: { entityType: "site", entityId: w.siteA },
      orderBy: { seq: "desc" },
    });
    expect(entry).toMatchObject({ action: "site.edit", actorId: w.admin1 });
    expect(live.published).toContainEqual(expect.objectContaining({ type: "site.show_plan_changed", siteId: w.siteA }));
  });

  it("copies the published preview to a draft started from it, and sets a version's preview only once", async () => {
    const { layoutMapId, previewFileId } = await publishWithPreview();
    const { layoutMapId: draftId } = await as(w.admin1).maps.startDraft({
      siteId: w.siteA,
      from: { kind: "published" },
    });
    expect((await fixtures.layoutMap.findUniqueOrThrow({ where: { id: draftId } })).previewFileId).toBe(previewFileId);

    const other = await storedFile("map_preview");
    await expect(
      fixtures.layoutMap.update({ where: { id: layoutMapId }, data: { previewFileId: other } }),
    ).rejects.toThrow();
    // layout_map_flow refuses it (the presence test pins the rule); the version keeps its first preview.
    expect((await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } })).previewFileId).toBe(
      previewFileId,
    );
  });

  it("lets the backfill give a published version its first preview, of its own builder's files only", async () => {
    const { admin, layoutMapId, lockToken } = await readyDraft();
    const doc = docOf([plotShape("1", 10)]);
    await admin.maps.saveDraft({ siteId: w.siteA, layoutMapId, lockToken, baseRevision: 0, doc });
    await admin.maps.publish({
      siteId: w.siteA,
      layoutMapId,
      lockToken,
      baseRevision: 1,
      acknowledgements: acksFor(doc),
    });

    // Another builder's file never fits the same tenant key.
    const foreign = randomUUID();
    await fixtures.storedFile.create({
      data: {
        id: foreign,
        key: `${w.t2}/${w.siteB}/map_preview/${foreign}.webp`,
        kind: "map_preview",
        size: 1,
        mime: "image/webp",
        sha256: "0".repeat(64),
        tenantId: w.t2,
        siteId: w.siteC,
      },
    });
    await expect(
      fixtures.layoutMap.update({ where: { id: layoutMapId }, data: { previewFileId: foreign } }),
    ).rejects.toThrow();

    const own = await storedFile("map_preview");
    await fixtures.layoutMap.update({ where: { id: layoutMapId }, data: { previewFileId: own } });
    expect((await fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } })).previewFileId).toBe(own);
  });
});
