import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DETECT_TIMEOUT_MS } from "../maps/rules";
import { createPlanProcessorClient, DETECT_REFUSALS } from "./processor-client";

// The worker's client for the plan processor (spec 0007's `/normalize`, spec 0008's `/detect`). The network is the
// boundary: `fetch` is stubbed, and each test says what the processor answered. The container itself is exercised
// by `processor-client.processor.test.ts`.

const fetchMock = vi.fn<typeof fetch>();
const client = createPlanProcessorClient({ PLAN_PROCESSOR_URL: "http://plan-processor:8000" });
const INPUT = {
  fileKey: "t1/s1/layout_plan/a.pdf",
  backgroundKey: "t1/s1/layout_background/b.png",
  canvasWidth: 6000,
  canvasHeight: 4244,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The URL and request of the one call made. */
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]!;
  return { url: String(url), init: init! };
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("detect (spec 0008)", () => {
  it("posts the file keys and canvas as JSON and hands back the answer unparsed", async () => {
    const body = { schema: 1, plots: [] };
    fetchMock.mockResolvedValue(json(body));

    expect(await client.detect(INPUT)).toEqual({ kind: "ok", body });
    const { url, init } = sent();
    expect(url).toBe("http://plan-processor:8000/detect");
    expect(init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
    expect(JSON.parse(init.body as string)).toEqual(INPUT);
  });

  it("waits longer than the processor's own deadline before giving up", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(json({}));

    await client.detect(INPUT);

    expect(timeout).toHaveBeenCalledWith(DETECT_TIMEOUT_MS);
    expect(sent().init.signal).toBeInstanceOf(AbortSignal);
  });

  // covers: AC-9 (a 422 gives an empty draft with its reason)
  it.each(DETECT_REFUSALS)("passes on a 422 refusal with code %s", async (code) => {
    fetchMock.mockResolvedValue(json({ code }, 422));
    expect(await client.detect(INPUT)).toEqual({ kind: "rejected", code });
  });

  it("reads a 422 with a code it does not know, or no JSON at all, as unreadable", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: "something_new" }, 422))
      .mockResolvedValueOnce(new Response("<html>", { status: 422 }));

    expect(await client.detect(INPUT)).toEqual({ kind: "rejected", code: "unreadable" });
    expect(await client.detect(INPUT)).toEqual({ kind: "rejected", code: "unreadable" });
  });

  it("throws for any other status, naming it with at most 500 characters of the body", async () => {
    fetchMock.mockResolvedValue(new Response("x".repeat(2000), { status: 500 }));

    await expect(client.detect(INPUT)).rejects.toThrow(/^Plan processor \/detect responded 500: x{500}$/);
  });

  it("lets an unreachable processor throw, so the worker can name it", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(client.detect(INPUT)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("normalize (spec 0007, AC-23)", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const picture = (headers: Record<string, string>) =>
    new Response(png, { status: 200, headers: { "content-type": "image/png", ...headers } });

  it("returns the PNG with its size and the plan's page count", async () => {
    fetchMock.mockResolvedValue(picture({ "x-width": "6000", "x-height": "4244", "x-source-pages": "3" }));

    expect(await client.normalize({ fileKey: INPUT.fileKey })).toEqual({
      kind: "ok",
      png,
      width: 6000,
      height: 4244,
      sourcePages: 3,
    });
    expect(JSON.parse(sent().init.body as string)).toEqual({ fileKey: INPUT.fileKey });
  });

  it("has no page count for an image upload", async () => {
    fetchMock.mockResolvedValue(picture({ "x-width": "800", "x-height": "600" }));
    expect(await client.normalize({ fileKey: INPUT.fileKey })).toMatchObject({ kind: "ok", sourcePages: null });
  });

  it.each([
    ["no size", {}],
    ["a size that is not a whole number", { "x-width": "80.5", "x-height": "600" }],
    ["a zero size", { "x-width": "0", "x-height": "600" }],
  ])("throws for a picture with %s", async (_label, headers) => {
    fetchMock.mockResolvedValue(picture(headers));
    await expect(client.normalize({ fileKey: INPUT.fileKey })).rejects.toThrow("returned no image size");
  });

  it("passes on the processor's reason for refusing a plan, and reads a missing one as unreadable", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: "too_many_pixels" }, 422))
      .mockResolvedValueOnce(json({ code: 7 }, 422));

    expect(await client.normalize({ fileKey: INPUT.fileKey })).toEqual({ kind: "rejected", code: "too_many_pixels" });
    expect(await client.normalize({ fileKey: INPUT.fileKey })).toEqual({ kind: "rejected", code: "unreadable" });
  });

  it("throws for a server error, so the job retries", async () => {
    fetchMock.mockResolvedValue(new Response("boom", { status: 503 }));
    await expect(client.normalize({ fileKey: INPUT.fileKey })).rejects.toThrow(
      "Plan processor /normalize responded 503: boom",
    );
  });
});
