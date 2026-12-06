import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildDetectedDoc, detectResultSchema } from "./detection";
import { createPlanProcessorClient } from "./processor-client";

// Spec 0007's Prep scenario against the real plan processor (AC-2, AC-3), through the client the worker
// uses. Needs `bun run dev:infra`: each fixture is written into the files folder the dev container
// mounts read only (`.data/files`), then sent by key. The fixtures come from
// `apps/plan-processor/scripts/make_test_plans.py`.

const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
const filesDir = `${repoRoot}.data/files`;
const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));
const processor = createPlanProcessorClient({
  PLAN_PROCESSOR_URL: process.env.PLAN_PROCESSOR_URL ?? "http://localhost:8000",
});

const written: string[] = [];

/** Places a fixture under a fresh key, as an upload would, and returns that key. */
async function stage(fixture: string, ext: string): Promise<string> {
  const key = `_/_/layout_plan/${randomUUID()}.${ext}`;
  await mkdir(`${filesDir}/_/_/layout_plan`, { recursive: true });
  await writeFile(`${filesDir}/${key}`, await readFile(`${fixturesDir}${fixture}`));
  written.push(key);
  return key;
}

async function normalize(fixture: string, ext: string) {
  return processor.normalize({ fileKey: await stage(fixture, ext) });
}

/** The PNG's color type and its top left pixel. Pixel (0, 0) needs no unfiltering under any filter. */
function topLeft(png: Uint8Array): { colorType: number; rgb: [number, number, number] } {
  const view = Buffer.from(png);
  let offset = 8;
  let colorType = -1;
  const data: Buffer[] = [];
  while (offset < view.length) {
    const length = view.readUInt32BE(offset);
    const kind = view.toString("latin1", offset + 4, offset + 8);
    const body = view.subarray(offset + 8, offset + 8 + length);
    if (kind === "IHDR") colorType = body[9]!;
    if (kind === "IDAT") data.push(body);
    offset += length + 12;
  }
  const raw = inflateSync(Buffer.concat(data));
  return { colorType, rgb: [raw[1]!, raw[2]!, raw[3]!] };
}

beforeAll(async () => {
  const health = await processor.health().catch(() => null);
  if (health?.status !== "ok") throw new Error("The plan processor is not running. Start it with `bun run dev:infra`.");
});

afterAll(async () => {
  await Promise.all(written.map((key) => rm(`${filesDir}/${key}`, { force: true })));
});

describe("/normalize backgrounds (AC-2)", () => {
  it("renders page 1 of a PDF with the long edge capped at 6000 px, and counts its pages", async () => {
    const result = await normalize("three-pages.pdf", "pdf");
    expect(result).toMatchObject({ kind: "ok", width: 6000, height: 4244, sourcePages: 3 });
  });

  it("turns a phone photo upright from its EXIF orientation", async () => {
    const result = await normalize("rotated-phone.jpg", "jpg");
    expect(result).toMatchObject({ kind: "ok", width: 20, height: 40, sourcePages: null });
    if (result.kind !== "ok") return;
    // Upright, the stored bottom half (blue) is on the left.
    const [red, , blue] = topLeft(result.png).rgb;
    expect(blue).toBeGreaterThan(150);
    expect(red).toBeLessThan(80);
  });

  it("flattens transparency onto white", async () => {
    const result = await normalize("transparent.png", "png");
    expect(result).toMatchObject({ kind: "ok", width: 30, height: 20 });
    if (result.kind !== "ok") return;
    // Color type 2 is RGB with no alpha channel.
    expect(topLeft(result.png)).toEqual({ colorType: 2, rgb: [255, 255, 255] });
  });

  it("takes a WebP plan", async () => {
    expect(await normalize("plain.webp", "webp")).toMatchObject({
      kind: "ok",
      width: 64,
      height: 48,
      sourcePages: null,
    });
  });
});

describe("/normalize refusals (AC-3)", () => {
  it.each([
    ["oversized.png", "png", "too_many_pixels"],
    ["truncated.png", "png", "unreadable"],
    ["renamed-eps.png", "png", "unsupported"],
    // PDFium refuses to load a document whose page tree is empty, so `empty` never comes back for one.
    ["no-pages.pdf", "pdf", "unreadable"],
  ])("refuses %s as %s", async (fixture, ext, code) => {
    expect(await normalize(fixture, ext)).toEqual({ kind: "rejected", code });
  });

  it("refuses a key with no file behind it", async () => {
    expect(await processor.normalize({ fileKey: `_/_/layout_plan/${randomUUID()}.png` })).toEqual({
      kind: "rejected",
      code: "unreadable",
    });
  });

  it("throws, so the job retries, when the processor cannot be reached", async () => {
    const down = createPlanProcessorClient({ PLAN_PROCESSOR_URL: "http://127.0.0.1:9" });
    await expect(down.normalize({ fileKey: `_/_/layout_plan/${randomUUID()}.png` })).rejects.toThrow();
  });
});

describe("/detect on the Zam Zam City plan (spec 0008, AC-2 to AC-9)", () => {
  const zamzam = `${repoRoot}apps/plan-processor/tests/fixtures/zamzam-city-palej.pdf`;

  /** A plan staged as an upload, its background made, and the keys, canvas, and background `/detect` takes. */
  async function prepared(upload: Uint8Array = new Uint8Array(0), ext = "pdf") {
    const fileKey = `_/_/layout_plan/${randomUUID()}.${ext}`;
    await mkdir(`${filesDir}/_/_/layout_plan`, { recursive: true });
    await writeFile(`${filesDir}/${fileKey}`, upload.length > 0 ? upload : await readFile(zamzam));
    written.push(fileKey);
    const background = await processor.normalize({ fileKey });
    if (background.kind !== "ok") throw new Error(`normalize refused the fixture: ${background.code}`);
    const backgroundKey = `_/_/layout_background/${randomUUID()}.png`;
    await mkdir(`${filesDir}/_/_/layout_background`, { recursive: true });
    await writeFile(`${filesDir}/${backgroundKey}`, background.png);
    written.push(backgroundKey);
    return {
      fileKey,
      backgroundKey,
      canvasWidth: background.width,
      canvasHeight: background.height,
      png: background.png,
    };
  }

  it("answers plots in background pixels that build into a draft with at least 190 numbered plots", async () => {
    const { png: _png, ...input } = await prepared();
    const answer = await processor.detect(input);

    expect(answer.kind).toBe("ok");
    if (answer.kind !== "ok") return;
    const parsed = detectResultSchema.safeParse(answer.body);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const { doc, report } = buildDetectedDoc(parsed.data, {
      canvas: { width: input.canvasWidth, height: input.canvasHeight },
    });
    expect(report).toMatchObject({
      outcome: "found",
      method: "vector",
      counts: { plots: 193, tableRows: 193, tableRowsDropped: 0 },
    });
    expect(report.counts.numbered).toBeGreaterThanOrEqual(190);
    expect(report.counts.sized).toBeGreaterThanOrEqual(185);
    expect(doc.shapes.every((shape) => shape.origin === "detected" && shape.needsReview)).toBe(true);

    // AC-7 and AC-8: the plan table read exactly, plot 01 named as the table prints it with its area typed.
    const truth = JSON.parse(
      await readFile(`${repoRoot}apps/plan-processor/tests/fixtures/zamzam-table.json`, "utf8"),
    ) as {
      rows: { number: string; areaSqft: number }[];
    };
    expect(doc.planTable.map((row) => [row.number, row.areaSqft])).toEqual(
      truth.rows.map((row) => [row.number, row.areaSqft]),
    );
    expect(doc.expectedRanges).toEqual(["1 to 193"]);
    const first = doc.shapes.find((shape) => shape.plot?.number === "1");
    expect(first?.plot).toMatchObject({ areaSqft: 752, areaSource: "typed" });

    // AC-5 and AC-6: a scale waiting for confirmation, and the roads, gardens, and parking as open areas.
    expect(doc.scaleLine?.needsReview).toBe(true);
    expect(report.scale?.agreeing).toBeGreaterThanOrEqual(5);
    const kinds = new Set(doc.shapes.filter((shape) => shape.kind !== "plot").map((shape) => shape.kind));
    expect(kinds).toEqual(new Set(["road", "garden", "amenity"]));
  }, 120_000);

  it("refuses a canvas unlike the background it made", async () => {
    const { png: _png, ...input } = await prepared();
    expect(await processor.detect({ ...input, canvasWidth: input.canvasWidth - 1 })).toEqual({
      kind: "rejected",
      code: "canvas_mismatch",
    });
  }, 60_000);

  it("traces the plan uploaded as an image on pixels, its margins trimmed first (AC-22, AC-23)", async () => {
    // The PDF's own background, uploaded again as a PNG: a plan image with the sheet's blank side margins.
    const page = await prepared();
    const { png: _png, ...input } = await prepared(page.png, "png");
    expect(input.canvasWidth).toBeLessThan(page.canvasWidth);
    const answer = await processor.detect(input);

    expect(answer.kind).toBe("ok");
    if (answer.kind !== "ok") return;
    const parsed = detectResultSchema.safeParse(answer.body);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const { doc, report } = buildDetectedDoc(parsed.data, {
      canvas: { width: input.canvasWidth, height: input.canvasHeight },
    });
    // AC-22's bar, moved by the engineer on 2026-11-20 from the 128 plot sample image to this plan: 80% of 193.
    expect(report).toMatchObject({ outcome: "found", method: "raster", counts: { tableRows: 193 } });
    expect(report.counts.numbered).toBeGreaterThanOrEqual(155);
    // Scale, sizes, and use words are not read from images.
    expect(doc.scaleLine).toBeNull();
    expect(doc.shapes.every((shape) => shape.kind === "plot" && shape.origin === "detected" && shape.needsReview)).toBe(
      true,
    );
  }, 120_000);
});
