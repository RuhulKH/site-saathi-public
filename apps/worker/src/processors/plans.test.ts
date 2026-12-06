import type { AuditContext } from "@site-saathi/db";
import type { Job } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { processPlans, requeueStalePrepares, type PlansQueue } from "./plans";
import type { JobLogger } from "./run";

// The `prepare` job (spec 0007, two phases since spec 0008) and its catch on the maintenance sweep. Postgres,
// the files store, the processor, and BullMQ stand behind fakes: the rules under test are what each processor
// answer does to the draft, and which stale drafts get their `prepare` job again.

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findUnique: vi.fn(),
  executeRaw: vi.fn(),
  normalize: vi.fn(),
  detect: vi.fn(),
  preview: vi.fn(),
  saveGenerated: vi.fn(),
  removeGenerated: vi.fn(),
  publishSiteEvent: vi.fn(),
}));
vi.mock("../services", () => ({
  db: { layoutMap: { findMany: mocks.findMany, findUnique: mocks.findUnique } },
  files: { saveGenerated: mocks.saveGenerated, removeGenerated: mocks.removeGenerated },
  planProcessor: { normalize: mocks.normalize, detect: mocks.detect, preview: mocks.preview },
  publisher: {},
}));
vi.mock("@site-saathi/db", () => ({
  auditedTransaction: (_db: unknown, _audit: unknown, fn: (tx: unknown) => unknown) =>
    fn({ $executeRaw: mocks.executeRaw }),
}));
vi.mock("@site-saathi/api/lib/events", () => ({ publishSiteEvent: mocks.publishSiteEvent }));

const NOW = new Date("2026-11-10T10:00:00.000Z");
const AUDIT: AuditContext = { actorType: "system", actorId: "job:plans:prepare", action: "job:plans:prepare" };
const PENDING = {
  tenantId: "t1",
  siteId: "s1",
  status: "draft",
  prepStatus: "pending",
  sourceFile: { key: "t1/s1/layout_plan/a.png" },
};

function prepareJob(attemptsMade = 0): Job {
  return { name: "prepare", data: { layoutMapId: "m1" }, attemptsMade, opts: { attempts: 5 } } as unknown as Job;
}

const DETECTING = {
  ...PENDING,
  prepStatus: "detecting",
  canvasWidth: 6000,
  canvasHeight: 4244,
  backgroundFile: { key: "t1/s1/layout_background/b.png" },
};

const square = (x: number, y = 0) => [
  [x, y],
  [x + 10, y],
  [x + 10, y + 10],
  [x, y + 10],
];
/** A processor answer with one numbered plot. */
const ANSWER = {
  schema: 1,
  detector: "1",
  method: "vector",
  plots: [{ points: square(0), numbers: ["45"], sides: [] }],
  areas: [],
  table: null,
  scale: null,
  stats: { numbersRead: 1, numbersUnplaced: [], dimsRead: 0, dimsUsed: 0, shapesDropped: 0, ms: 5 },
};

const log = { set: vi.fn(), warn: vi.fn() } as unknown as JobLogger;

/** The SQL text of each `$executeRaw` call, so a test can tell the failed update from the ready one. */
const statements = () => mocks.executeRaw.mock.calls.map(([strings]) => (strings as string[]).join("?"));

const changes = () => mocks.publishSiteEvent.mock.calls.map(([, event]) => (event as { change: string }).change);

/** The document and report phase 2 wrote (its map_draft and layout_map updates, in that order). */
function written() {
  const draft = mocks.executeRaw.mock.calls.find(([strings]) =>
    (strings as string[]).join("?").includes("UPDATE map_draft"),
  );
  const ready = mocks.executeRaw.mock.calls.find(([strings]) =>
    (strings as string[]).join("?").includes("prep_status = 'ready'"),
  );
  return {
    doc: JSON.parse(draft![1] as string) as {
      schema: number;
      shapes: { origin: string; needsReview: boolean; plot: { number: string | null } }[];
    },
    report: JSON.parse(ready![1] as string) as {
      outcome: string;
      reason: string | null;
      counts: { plots: number; numbered: number };
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue(PENDING);
  mocks.executeRaw.mockResolvedValue(1);
  mocks.saveGenerated.mockImplementation(({ kind }: { kind: string }) =>
    Promise.resolve(
      kind === "map_preview"
        ? { id: "pv1", key: "t1/s1/map_preview/p.webp" }
        : { id: "bg1", key: "t1/s1/layout_background/b.png" },
    ),
  );
  mocks.preview.mockResolvedValue({ kind: "ok", webp: new Uint8Array([2]), width: 2400, height: 1697 });
  mocks.normalize.mockResolvedValue({
    kind: "ok",
    png: new Uint8Array([1]),
    width: 6000,
    height: 4244,
    sourcePages: 3,
  });
  mocks.detect.mockResolvedValue({ kind: "ok", body: ANSWER });
});

describe("prepare (spec 0007 AC-2, AC-3, AC-18; spec 0008 AC-1, AC-9)", () => {
  it("saves the background, moves the draft to detecting, then writes the detected plots and marks it ready", async () => {
    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });
    expect(mocks.normalize).toHaveBeenCalledWith({ fileKey: "t1/s1/layout_plan/a.png" });
    expect(mocks.saveGenerated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "layout_background", ext: "png", tenantId: "t1", siteId: "s1", audit: AUDIT }),
    );
    expect(statements()[0]).toContain("prep_status = 'detecting'");
    expect(statements()[0]).toContain("prep_status = 'pending'");
    // Spec 0009, AC-16: the WebP preview is stored and set in the same update as the background.
    expect(mocks.preview).toHaveBeenCalledWith({ backgroundKey: "t1/s1/layout_background/b.png" });
    expect(mocks.saveGenerated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "map_preview", ext: "webp", mime: "image/webp", tenantId: "t1", siteId: "s1" }),
    );
    expect(mocks.executeRaw.mock.calls[0]!.slice(1)).toEqual(["bg1", "pv1", 6000, 4244, 3, "m1"]);
    expect(mocks.detect).toHaveBeenCalledWith({
      fileKey: "t1/s1/layout_plan/a.png",
      backgroundKey: "t1/s1/layout_background/b.png",
      canvasWidth: 6000,
      canvasHeight: 4244,
    });
    expect(statements()[1]).toContain("revision = 0");
    expect(statements()[2]).toContain("prep_status = 'detecting'");
    const { doc, report } = written();
    expect(doc.schema).toBe(2);
    expect(doc.shapes).toMatchObject([{ origin: "detected", needsReview: true, plot: { number: "45" } }]);
    expect(report).toMatchObject({ outcome: "found", reason: null, counts: { plots: 1, numbered: 1 } });
    expect(changes()).toEqual(["detecting", "prepared"]);
  });

  it("resumes a detecting draft at detection, without a new background", async () => {
    mocks.findUnique.mockResolvedValue(DETECTING);

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });
    expect(mocks.normalize).not.toHaveBeenCalled();
    expect(mocks.saveGenerated).not.toHaveBeenCalled();
    expect(mocks.detect).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundKey: "t1/s1/layout_background/b.png", canvasWidth: 6000 }),
    );
    expect(changes()).toEqual(["prepared"]);
  });

  it.each([
    [
      "a processor refusal",
      () => mocks.detect.mockResolvedValue({ kind: "rejected", code: "too_complex" }),
      "too_complex",
    ],
    [
      "the processor's own deadline",
      () => mocks.detect.mockResolvedValue({ kind: "rejected", code: "timeout" }),
      "timeout",
    ],
    [
      "a canvas unlike the background",
      () => mocks.detect.mockResolvedValue({ kind: "rejected", code: "canvas_mismatch" }),
      "canvas_mismatch",
    ],
    [
      "a plan the processor cannot read",
      () => mocks.detect.mockResolvedValue({ kind: "rejected", code: "unreadable" }),
      "error",
    ],
    [
      "an unreachable processor",
      () => mocks.detect.mockRejectedValue(new TypeError("fetch failed")),
      "processor_unavailable",
    ],
    [
      "a refused connection",
      () => mocks.detect.mockRejectedValue(Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" })),
      "processor_unavailable",
    ],
    [
      "the worker's timeout",
      () => mocks.detect.mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
      "timeout",
    ],
    [
      "a server error",
      () => mocks.detect.mockRejectedValue(new Error("Plan processor /detect responded 500")),
      "error",
    ],
    [
      "an answer that does not parse",
      () => mocks.detect.mockResolvedValue({ kind: "ok", body: { plots: "no" } }),
      "error",
    ],
    [
      "an answer over the draft caps",
      () =>
        mocks.detect.mockResolvedValue({
          kind: "ok",
          body: {
            ...ANSWER,
            plots: Array.from({ length: 2600 }, (_, i) => ({
              points: square((i % 100) * 11, Math.floor(i / 100) * 11),
              numbers: [],
              sides: [],
            })),
          },
        }),
      "too_many_shapes",
    ],
  ])("opens an empty ready draft after %s, never retrying detection", async (_label, arrange, reason) => {
    arrange();

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "ready", detection: "failed" });
    const { doc, report } = written();
    expect(doc.shapes).toEqual([]);
    expect(report).toMatchObject({ outcome: "failed", reason });
    expect(log.warn).toHaveBeenCalled();
    expect(changes()).toEqual(["detecting", "prepared"]);
  });

  it("writes nothing when the draft was discarded during detection", async () => {
    mocks.findUnique.mockResolvedValue(DETECTING);
    mocks.executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "discarded" });
    expect(changes()).toEqual([]);
  });

  it("throws a database failure in phase 2, so the job retries into detection", async () => {
    mocks.findUnique.mockResolvedValue(DETECTING);
    mocks.executeRaw.mockRejectedValue(new Error("connection lost"));

    await expect(processPlans(prepareJob(), log, AUDIT)).rejects.toThrow("connection lost");
    expect(changes()).toEqual([]);
  });

  it("fails the draft at once with the processor's reason, and never retries", async () => {
    mocks.normalize.mockResolvedValue({ kind: "rejected", code: "too_many_pixels" });

    await expect(processPlans(prepareJob(), log, AUDIT)).rejects.toThrow(
      expect.objectContaining({ name: "UnrecoverableError" }),
    );
    expect(statements()[0]).toContain("prep_status = 'failed'");
    expect(mocks.executeRaw.mock.calls[0]!.slice(1)).toEqual(["too_many_pixels", "m1"]);
    expect(mocks.saveGenerated).not.toHaveBeenCalled();
    expect(changes()).toEqual(["prep_failed"]);
  });

  it("records a reason it does not know as unreadable", async () => {
    mocks.normalize.mockResolvedValue({ kind: "rejected", code: "something_new" });

    await expect(processPlans(prepareJob(), log, AUDIT)).rejects.toThrow();
    expect(mocks.executeRaw.mock.calls[0]![1]).toBe("unreadable");
  });

  it("leaves the draft pending while the processor is unreachable, and fails it on the fifth attempt", async () => {
    mocks.normalize.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(processPlans(prepareJob(3), log, AUDIT)).rejects.toThrow("ECONNREFUSED");
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    expect(changes()).toEqual([]);

    await expect(processPlans(prepareJob(4), log, AUDIT)).rejects.toThrow("ECONNREFUSED");
    expect(mocks.executeRaw.mock.calls[0]!.slice(1)).toEqual(["processor_unavailable", "m1"]);
    expect(changes()).toEqual(["prep_failed"]);
  });

  it("removes the background it just saved when the draft was discarded meanwhile", async () => {
    mocks.normalize.mockResolvedValue({
      kind: "ok",
      png: new Uint8Array([1]),
      width: 10,
      height: 10,
      sourcePages: null,
    });
    mocks.executeRaw.mockResolvedValue(0);

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "discarded" });
    expect(mocks.removeGenerated).toHaveBeenCalledWith({ id: "bg1", key: "t1/s1/layout_background/b.png" }, AUDIT);
    expect(mocks.removeGenerated).toHaveBeenCalledWith({ id: "pv1", key: "t1/s1/map_preview/p.webp" }, AUDIT);
    expect(changes()).toEqual([]);
  });

  // Spec 0009, AC-16: a failed or slow preview never fails the prepare.
  it.each([
    [
      "the processor refuses it",
      () => mocks.preview.mockResolvedValue({ kind: "rejected", code: "preview_too_large" }),
      "preview_too_large",
    ],
    [
      "the call times out",
      () => mocks.preview.mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
      "timeout",
    ],
    [
      "the processor is down",
      () => mocks.preview.mockRejectedValue(new TypeError("fetch failed")),
      "processor_unavailable",
    ],
  ])("goes on to detection with no preview when %s", async (_case, arrange, code) => {
    arrange();

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });
    expect(mocks.executeRaw.mock.calls[0]!.slice(1)).toEqual(["bg1", null, 6000, 4244, 3, "m1"]);
    expect(mocks.saveGenerated).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "map_preview" }));
    expect(log.set).toHaveBeenCalledWith({ plan: expect.objectContaining({ preview: "failed", previewError: code }) });
  });

  it("goes on with no preview when storing it fails", async () => {
    mocks.saveGenerated.mockImplementation(({ kind }: { kind: string }) =>
      kind === "map_preview"
        ? Promise.reject(new Error("disk full"))
        : Promise.resolve({ id: "bg1", key: "t1/s1/layout_background/b.png" }),
    );

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "ready", detection: "found" });
    expect(mocks.executeRaw.mock.calls[0]!.slice(1)).toEqual(["bg1", null, 6000, 4244, 3, "m1"]);
    expect(log.set).toHaveBeenCalledWith({
      plan: expect.objectContaining({ preview: "failed", previewError: "store_failed" }),
    });
  });

  it("skips a draft that is no longer pending without calling the processor", async () => {
    mocks.findUnique.mockResolvedValue({ ...PENDING, status: "discarded" });

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "skipped" });
    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it("skips a draft that is already ready, so a late retry never detects twice", async () => {
    mocks.findUnique.mockResolvedValue({ ...DETECTING, prepStatus: "ready" });

    expect(await processPlans(prepareJob(), log, AUDIT)).toEqual({ outcome: "skipped" });
    expect(mocks.detect).not.toHaveBeenCalled();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  // covers: AC-25 (the job's log carries ids, counts, and codes, never text from the plan)
  it("logs the detection with ids, counts, and codes only", async () => {
    mocks.detect.mockResolvedValue({
      kind: "ok",
      body: { ...ANSWER, areas: [{ kind: "garden", points: square(50), label: "GARDEN" }] },
    });

    await processPlans(prepareJob(), log, AUDIT);

    const fields = vi
      .mocked(log.set)
      .mock.calls.map(([entry]) => (entry as { plan: Record<string, unknown> }).plan)
      .find((plan) => plan.outcome === "ready");
    expect(fields).toEqual({
      layoutMapId: "m1",
      outcome: "ready",
      detectMethod: "vector",
      detectOutcome: "found",
      detectReason: null,
      plots: 1,
      numbered: 1,
      sized: 0,
      areas: 1,
      tableRows: 0,
      scaleVotes: null,
      detectMs: expect.any(Number),
    });
  });
});

describe("dev:detect (spec 0008 tuning aid)", () => {
  const debugJob = { name: "dev:detect", data: { layoutMapId: "m1" }, attemptsMade: 0, opts: {} } as unknown as Job;

  it("builds the draft for a version with a background and returns its report, writing nothing", async () => {
    mocks.findUnique.mockResolvedValue(DETECTING);

    expect(await processPlans(debugJob, log, AUDIT)).toMatchObject({
      outcome: "found",
      counts: { plots: 1, numbered: 1 },
    });
    expect(mocks.detect).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundKey: "t1/s1/layout_background/b.png" }),
    );
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    expect(changes()).toEqual([]);
  });

  it("refuses a version that has no background yet", async () => {
    mocks.findUnique.mockResolvedValue({ ...PENDING, backgroundFile: null, canvasWidth: null, canvasHeight: null });
    await expect(processPlans(debugJob, log, AUDIT)).rejects.toThrow("Version has no background yet: m1");
  });

  it("refuses a plans job it does not know", async () => {
    await expect(processPlans({ ...debugJob, name: "unknown" } as Job, log, AUDIT)).rejects.toThrow(
      "Unknown plans job: unknown",
    );
  });
});

function fakeQueue(states: Record<string, string>) {
  const removed: string[] = [];
  const added: { name: string; data: unknown; id: unknown }[] = [];
  const queue = {
    getJob: vi.fn(async (id: string) =>
      id in states ? { getState: async () => states[id], remove: async () => void removed.push(id) } : undefined,
    ),
    add: vi.fn(async (name: string, data: unknown, options: { jobId?: string }) => {
      added.push({ name, data, id: options.jobId });
    }),
  };
  return { queue: queue as unknown as PlansQueue, removed, added };
}

describe("requeueStalePrepares", () => {
  it("asks only for drafts still pending, or still detecting, after 5 minutes (spec 0008, AC-21)", async () => {
    mocks.findMany.mockResolvedValue([]);
    await requeueStalePrepares(fakeQueue({}).queue, NOW);

    const before = new Date("2026-11-10T09:55:00.000Z");
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        status: "draft",
        OR: [
          { prepStatus: "pending", createdAt: { lt: before } },
          { prepStatus: "detecting", updatedAt: { lt: before } },
        ],
      },
      select: { id: true },
    });
  });

  it("enqueues a missing, completed, or failed job again under the same id, and leaves a waiting or running one", async () => {
    mocks.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }]);
    const { queue, removed, added } = fakeQueue({
      "plan-b-prepare": "completed",
      "plan-c-prepare": "failed",
      "plan-d-prepare": "waiting",
      "plan-e-prepare": "active",
    });

    expect(await requeueStalePrepares(queue, NOW)).toBe(3);
    expect(removed).toEqual(["plan-b-prepare", "plan-c-prepare"]);
    expect(added).toEqual([
      { name: "prepare", data: { layoutMapId: "a" }, id: "plan-a-prepare" },
      { name: "prepare", data: { layoutMapId: "b" }, id: "plan-b-prepare" },
      { name: "prepare", data: { layoutMapId: "c" }, id: "plan-c-prepare" },
    ]);
  });
});
