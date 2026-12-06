import { DETECT_TIMEOUT_MS, PREVIEW_TIMEOUT_MS } from "../maps/rules";

export type PlanProcessorConfig = {
  PLAN_PROCESSOR_URL: string;
};

const NORMALIZE_TIMEOUT_MS = 2 * 60 * 1000;

/** What `/detect` sends with a 422 (spec 0008). */
export const DETECT_REFUSALS = ["unreadable", "unsupported", "canvas_mismatch", "too_complex", "timeout"] as const;
export type DetectRefusal = (typeof DETECT_REFUSALS)[number];

/**
 * `/detect` (spec 0008): the processor's answer, still unparsed (the caller checks it with `detectResultSchema`),
 * or its reason for refusing (a 422). A timeout, an unreachable processor, or any other status throws.
 */
export type DetectAnswer = { kind: "ok"; body: unknown } | { kind: "rejected"; code: DetectRefusal };

export type DetectInput = { fileKey: string; backgroundKey: string; canvasWidth: number; canvasHeight: number };

/**
 * `/normalize` (spec 0007): the editor's PNG background and its size, or the processor's reason for
 * refusing the plan (a 422). Any other failure throws, and the job retries.
 */
export type NormalizeResult =
  | { kind: "ok"; png: Uint8Array; width: number; height: number; sourcePages: number | null }
  | { kind: "rejected"; code: string };

/** What `/preview` sends with a 422 (spec 0009). */
export const PREVIEW_REFUSALS = ["preview_too_large", "background_unreadable"] as const;
export type PreviewRefusal = (typeof PREVIEW_REFUSALS)[number];

/**
 * `/preview` (spec 0009, AC-16): the WebP copy of a background and its size, or the processor's reason
 * for refusing (a 422). A timeout (`PREVIEW_TIMEOUT_MS`) or any other failure throws; the worker logs it
 * and goes on without a preview.
 */
export type PreviewResult =
  { kind: "ok"; webp: Uint8Array; width: number; height: number } | { kind: "rejected"; code: PreviewRefusal };

/** Only the worker's `plans` queue calls the plan processor; it sends a file key, never a path. */
export function createPlanProcessorClient(env: PlanProcessorConfig) {
  async function call<T>(path: string, init: RequestInit & { timeoutMs: number }) {
    const { timeoutMs, ...rest } = init;
    const response = await fetch(new URL(path, env.PLAN_PROCESSOR_URL), {
      ...rest,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new Error(`Plan processor ${path} responded ${response.status}: ${detail}`);
    }
    return (await response.json()) as T;
  }

  return {
    health() {
      return call<{ status: string }>("/health", { method: "GET", timeoutMs: 5_000 });
    },
    async normalize(input: { fileKey: string }): Promise<NormalizeResult> {
      const response = await fetch(new URL("/normalize", env.PLAN_PROCESSOR_URL), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileKey: input.fileKey }),
        signal: AbortSignal.timeout(NORMALIZE_TIMEOUT_MS),
      });
      if (response.status === 422) {
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
        return { kind: "rejected", code: typeof body?.code === "string" ? body.code : "unreadable" };
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(`Plan processor /normalize responded ${response.status}: ${detail}`);
      }
      const width = Number(response.headers.get("x-width"));
      const height = Number(response.headers.get("x-height"));
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        throw new Error("Plan processor /normalize returned no image size");
      }
      const pages = response.headers.get("x-source-pages");
      return {
        kind: "ok",
        png: new Uint8Array(await response.arrayBuffer()),
        width,
        height,
        sourcePages: pages === null ? null : Number(pages),
      };
    },
    async detect(input: DetectInput): Promise<DetectAnswer> {
      const response = await fetch(new URL("/detect", env.PLAN_PROCESSOR_URL), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(DETECT_TIMEOUT_MS),
      });
      if (response.status === 422) {
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
        const code = DETECT_REFUSALS.find((refusal) => refusal === body?.code) ?? "unreadable";
        return { kind: "rejected", code };
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(`Plan processor /detect responded ${response.status}: ${detail}`);
      }
      return { kind: "ok", body: (await response.json()) as unknown };
    },
    async preview(input: { backgroundKey: string }): Promise<PreviewResult> {
      const response = await fetch(new URL("/preview", env.PLAN_PROCESSOR_URL), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      });
      if (response.status === 422) {
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
        const code = PREVIEW_REFUSALS.find((refusal) => refusal === body?.code) ?? "background_unreadable";
        return { kind: "rejected", code };
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(`Plan processor /preview responded ${response.status}: ${detail}`);
      }
      const width = Number(response.headers.get("x-width"));
      const height = Number(response.headers.get("x-height"));
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        throw new Error("Plan processor /preview returned no image size");
      }
      return { kind: "ok", webp: new Uint8Array(await response.arrayBuffer()), width, height };
    },
  };
}

export type PlanProcessorClient = ReturnType<typeof createPlanProcessorClient>;
