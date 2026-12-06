import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import type { MapDoc } from "@site-saathi/api/modules/maps/doc";
import { callerFor, createAccessWorld, type AccessWorld } from "@site-saathi/api/test/access-world";
import { memoryJobs } from "@site-saathi/api/test/memory-jobs";
import { memoryLive } from "@site-saathi/api/test/memory-live";
import type { AuditContext } from "@site-saathi/db";
import { createFixtureClient } from "@site-saathi/db/test/database";
import type { Job } from "bullmq";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "../services";
import { processPlans, requeueStalePrepares, type PlansQueue } from "./plans";
import type { JobLogger } from "./run";

// Spec 0008's two phase `prepare` against real Postgres (AC-1, AC-9, AC-10, AC-21): the conditional updates, the
// row guards, and the audit rows are real; only the plan processor and the event publisher stand behind fakes.
// Drafts are started through the API, as an upload would start them, and the files go to a temporary folder.

const mocks = vi.hoisted(() => ({
  normalize: vi.fn(),
  detect: vi.fn(),
  preview: vi.fn(),
  changes: [] as string[],
  dir: "",
}));

vi.mock("../services", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createTestClient } = await import("@site-saathi/db/test/database");
  const { LocalDiskFileStore } = await import("@site-saathi/api/lib/storage/index");
  const { createFilesService } = await import("@site-saathi/api/modules/files/service");
  mocks.dir = await mkdtemp(join(tmpdir(), "plans-pg-"));
  // The worker's own client: the app login, as `services.ts` makes it.
  const client = createTestClient({ poolMax: 4 });
  return {
    db: client,
    files: createFilesService({ db: client, store: new LocalDiskFileStore(mocks.dir) }),
    planProcessor: { normalize: mocks.normalize, detect: mocks.detect, preview: mocks.preview },
    publisher: {},
  };
});
vi.mock("@site-saathi/api/lib/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@site-saathi/api/lib/events")>()),
  publishSiteEvent: async (_publisher: unknown, event: { change: string }) => {
    mocks.changes.push(event.change);
  },
}));

const fixtures = createFixtureClient({ poolMax: 3 });
const resolver = createAccessResolver({ db, source: postgresAccessSource(db) });

afterAll(async () => {
  await Promise.all([db.$disconnect(), fixtures.$disconnect()]);
  await rm(mocks.dir, { recursive: true, force: true });
});

const AUDIT: AuditContext = { actorType: "system", actorId: "job:plans:prepare", action: "job:plans:prepare" };
const log = { set: vi.fn(), warn: vi.fn() } as unknown as JobLogger;
const prepareJob = (layoutMapId: string) =>
  ({ name: "prepare", data: { layoutMapId }, attemptsMade: 0, opts: { attempts: 5 } }) as unknown as Job;

const square = (x: number, y: number, size = 100) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
];

/** A processor answer on the 1000 × 800 canvas: two plots, a road, the plan's table, and a scale. */
const ANSWER = {
  schema: 1,
  detector: "1",
  method: "vector",
  plots: [
    { points: square(100, 100), numbers: ["01"], sides: [] },
    { points: square(200, 100), numbers: ["2"], sides: [] },
  ],
  areas: [
    {
      kind: "road",
      points: [
        [100, 300],
        [400, 300],
        [400, 340],
        [100, 340],
      ],
      label: "12.0 MT WIDE ROAD",
    },
  ],
  table: {
    rows: [
      { number: "1", areaSqft: 752, box: [800, 10, 60, 12] },
      { number: "2", areaSqft: 504, box: [800, 22, 60, 12] },
    ],
    dropped: 0,
  },
  scale: { a: [100, 100], b: [200, 100], lengthFt: 14, votes: 8, agreeing: 8 },
  stats: { numbersRead: 2, numbersUnplaced: [], dimsRead: 0, dimsUsed: 0, shapesDropped: 0, ms: 5 },
};

let w: AccessWorld;
let live: ReturnType<typeof memoryLive>;
let jobs: ReturnType<typeof memoryJobs>;

beforeEach(async () => {
  w = await createAccessWorld(fixtures);
  live = memoryLive();
  jobs = memoryJobs();
  mocks.changes.length = 0;
  mocks.normalize.mockReset().mockResolvedValue({
    kind: "ok",
    png: new Uint8Array([137, 80, 78, 71]),
    width: 1000,
    height: 800,
    sourcePages: 1,
  });
  mocks.detect.mockReset().mockResolvedValue({ kind: "ok", body: ANSWER });
  mocks.preview.mockReset().mockResolvedValue({
    kind: "ok",
    webp: new Uint8Array([82, 73, 70, 70]),
    width: 1000,
    height: 800,
  });
});

const admin = () => callerFor(resolver, w.admin1, live.live, jobs.jobs).caller;

/** A draft started from a fresh PDF upload, as the map page starts one: `pending`, revision 0. */
async function upload(siteId = w.siteA): Promise<string> {
  const id = randomUUID();
  await fixtures.storedFile.create({
    data: {
      id,
      key: `${w.t1}/${siteId}/layout_plan/${id}.pdf`,
      kind: "layout_plan",
      size: 1,
      mime: "application/pdf",
      sha256: "0".repeat(64),
      tenantId: w.t1,
      siteId,
    },
  });
  const { layoutMapId } = await admin().maps.startDraft({ siteId, from: { kind: "upload", sourceFileId: id } });
  return layoutMapId;
}

const version = (layoutMapId: string) => fixtures.layoutMap.findUniqueOrThrow({ where: { id: layoutMapId } });
const draftOf = (layoutMapId: string) => fixtures.mapDraft.findUnique({ where: { layoutMapId } });
const backgrounds = (siteId = w.siteA) => fixtures.storedFile.count({ where: { siteId, kind: "layout_background" } });

describe("prepare against Postgres (spec 0008, AC-1, AC-8, AC-9, AC-10)", () => {
  it("moves a new upload through detecting to ready, writing the detected draft and the report, each step audited", async () => {
    const layoutMapId = await upload();
    let during: string | null = null;
    mocks.detect.mockImplementation(async () => {
      during = (await version(layoutMapId)).prepStatus;
      return { kind: "ok", body: ANSWER };
    });

    expect(await processPlans(prepareJob(layoutMapId), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });

    // Phase 1 committed before the processor was asked.
    expect(during).toBe("detecting");
    const map = await version(layoutMapId);
    expect(map).toMatchObject({
      status: "draft",
      prepStatus: "ready",
      canvasWidth: 1000,
      canvasHeight: 800,
      sourcePages: 1,
    });
    expect(map.backgroundFileId).not.toBeNull();
    expect(map.detection).toMatchObject({
      outcome: "found",
      reason: null,
      method: "vector",
      counts: { plots: 2, numbered: 2, areas: 1, tableRows: 2 },
      scale: { votes: 8, agreeing: 8 },
    });

    const saved = await draftOf(layoutMapId);
    expect(saved?.revision).toBe(1);
    const doc = saved!.doc as MapDoc;
    expect(doc.schema).toBe(2);
    expect(doc.shapes.map((shape) => [shape.kind, shape.origin, shape.needsReview])).toEqual([
      ["plot", "detected", true],
      ["plot", "detected", true],
      ["road", "detected", true],
    ]);
    // AC-8: the drawing's 01 takes the table's printed number and its area, typed.
    expect(doc.shapes.find((shape) => shape.plot?.number === "1")?.plot).toMatchObject({
      areaSqft: 752,
      areaSource: "typed",
    });
    expect(doc.planTable.map((row) => [row.number, row.areaSqft, row.box])).toEqual([
      ["1", 752, [800, 10, 60, 12]],
      ["2", 504, [800, 22, 60, 12]],
    ]);
    expect(doc.scaleLine).toMatchObject({ lengthFt: 14, needsReview: true });
    expect(mocks.changes).toEqual(["detecting", "prepared"]);

    // Both layout_map updates under the job's own actor: the background, then the report.
    const entries = await fixtures.auditEvent.findMany({
      where: { entityType: "layout_map", entityId: layoutMapId, op: "update", actorId: "job:plans:prepare" },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => entry.changedFields)).toEqual([
      expect.arrayContaining(["prep_status", "background_file_id", "canvas_width", "canvas_height"]),
      expect.arrayContaining(["prep_status", "detection"]),
    ]);

    // AC-10: the editor reads the same report.
    expect((await admin().maps.draft({ siteId: w.siteA, layoutMapId })).detection).toEqual(map.detection);
  });

  it("opens an empty ready draft when the processor refuses, keeping the background and never asking again", async () => {
    const layoutMapId = await upload();
    mocks.detect.mockResolvedValue({ kind: "rejected", code: "too_complex" });

    expect(await processPlans(prepareJob(layoutMapId), log, AUDIT)).toEqual({ outcome: "ready", detection: "failed" });

    const map = await version(layoutMapId);
    expect(map).toMatchObject({
      prepStatus: "ready",
      detection: expect.objectContaining({ outcome: "failed", reason: "too_complex" }),
    });
    expect(map.backgroundFileId).not.toBeNull();
    expect((await draftOf(layoutMapId))?.doc).toMatchObject({ schema: 2, shapes: [], planTable: [] });
    expect(mocks.detect).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when the draft is discarded while detection runs", async () => {
    const layoutMapId = await upload();
    mocks.detect.mockImplementation(async () => {
      // A preparing draft needs no lock to discard (spec 0007, AC-18).
      await admin().maps.discard({ siteId: w.siteA, layoutMapId });
      return { kind: "ok", body: ANSWER };
    });

    expect(await processPlans(prepareJob(layoutMapId), log, AUDIT)).toEqual({ outcome: "discarded" });

    expect(await version(layoutMapId)).toMatchObject({ status: "discarded", detection: null });
    expect(await draftOf(layoutMapId)).toBeNull();
    expect(mocks.changes).toEqual(["detecting"]);
  });
});

function fakeQueue() {
  const added: { name: string; data: unknown; id: unknown }[] = [];
  const queue = {
    getJob: vi.fn(async () => undefined),
    add: vi.fn(async (name: string, data: unknown, options: { jobId?: string }) => {
      added.push({ name, data, id: options.jobId });
    }),
  };
  return { queue: queue as unknown as PlansQueue, added };
}

describe("a detection lost with its worker (spec 0008, AC-21)", () => {
  it("is queued again after 5 minutes and resumes at detection without a new background", async () => {
    const lost = await upload();
    const recent = await upload(w.siteB);
    // What a worker killed during detection leaves: phase 1's commit (its background and canvas), then nothing.
    for (const [layoutMapId, siteId, minutesAgo] of [
      [lost, w.siteA, 6],
      [recent, w.siteB, 1],
    ] as const) {
      const backgroundId = randomUUID();
      await fixtures.storedFile.create({
        data: {
          id: backgroundId,
          key: `${w.t1}/${siteId}/layout_background/${backgroundId}.png`,
          kind: "layout_background",
          size: 1,
          mime: "image/png",
          sha256: "0".repeat(64),
          tenantId: w.t1,
          siteId,
        },
      });
      await fixtures.$executeRaw`
        UPDATE layout_map SET prep_status = 'detecting', background_file_id = ${backgroundId}::uuid, canvas_width = 1000, canvas_height = 800,
          updated_at = now() - make_interval(mins => ${minutesAgo}::int)
        WHERE id = ${layoutMapId}::uuid`;
    }
    const before = await version(lost);

    const { queue, added } = fakeQueue();
    await requeueStalePrepares(queue);
    expect(added).toEqual(
      expect.arrayContaining([{ name: "prepare", data: { layoutMapId: lost }, id: `plan-${lost}-prepare` }]),
    );
    expect(added).not.toEqual(expect.arrayContaining([expect.objectContaining({ data: { layoutMapId: recent } })]));

    expect(await processPlans(prepareJob(lost), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });
    expect(mocks.normalize).not.toHaveBeenCalled();
    expect(await version(lost)).toMatchObject({ prepStatus: "ready", backgroundFileId: before.backgroundFileId });
    expect(await backgrounds()).toBe(1);
    expect(mocks.changes).toEqual(["prepared"]);
  });
});

describe("the map viewer's preview at prepare (spec 0009, AC-16)", () => {
  it("stores a WebP preview of the background, set in the same audited update as the background", async () => {
    const layoutMapId = await upload();

    expect(await processPlans(prepareJob(layoutMapId), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });

    const map = await version(layoutMapId);
    expect(map.previewFileId).not.toBeNull();
    expect(await fixtures.storedFile.findUniqueOrThrow({ where: { id: map.previewFileId! } })).toMatchObject({
      kind: "map_preview",
      mime: "image/webp",
      tenantId: w.t1,
      siteId: w.siteA,
    });
    const background = await fixtures.storedFile.findUniqueOrThrow({ where: { id: map.backgroundFileId! } });
    expect(mocks.preview).toHaveBeenCalledWith({ backgroundKey: background.key });
    const [first] = await fixtures.auditEvent.findMany({
      where: { entityType: "layout_map", entityId: layoutMapId, op: "update", actorId: "job:plans:prepare" },
      orderBy: { seq: "asc" },
    });
    expect(first!.changedFields).toEqual(expect.arrayContaining(["background_file_id", "preview_file_id"]));
  });

  it.each([
    [
      "the processor refuses it",
      () => mocks.preview.mockResolvedValue({ kind: "rejected", code: "preview_too_large" }),
    ],
    [
      "the call times out",
      () => mocks.preview.mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
    ],
  ])("still reaches ready, with no preview, when %s", async (_case, arrange) => {
    arrange();
    const layoutMapId = await upload();

    expect(await processPlans(prepareJob(layoutMapId), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });

    const map = await version(layoutMapId);
    expect(map).toMatchObject({ prepStatus: "ready", previewFileId: null });
    expect(map.backgroundFileId).not.toBeNull();
    expect(await fixtures.storedFile.count({ where: { siteId: w.siteA, kind: "map_preview" } })).toBe(0);
  });
});
