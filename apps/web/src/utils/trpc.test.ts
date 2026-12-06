import type { AppRouter } from "@site-saathi/api/routers/index";
import { toast } from "@site-saathi/ui/components/sonner";
import { TRPCClientError } from "@trpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getQueryClient } from "./trpc";

vi.mock("@site-saathi/ui/components/sonner", () => ({ toast: { error: vi.fn() } }));

const LABELS = { loadFailed: "Could not load this.", retry: "Try again" };

function clientError(code: string, reason: string | null = null) {
  return new TRPCClientError<AppRouter>(code, {
    result: { error: { code: -32003, message: code, data: { code, httpStatus: 403, path: "sites.get", reason } } },
  } as never);
}

/** Runs one failing query through the client's cache, as a screen would. */
async function failQuery(error: unknown) {
  const client = getQueryClient(LABELS);
  await client
    .fetchQuery({ queryKey: ["failing", Math.random()], queryFn: () => Promise.reject(error), retry: false })
    .catch(() => {});
}

afterEach(() => {
  vi.mocked(toast.error).mockClear();
});

describe("the browser query client (AC-20)", () => {
  it("keeps one client per browser tab", () => {
    expect(getQueryClient(LABELS)).toBe(getQueryClient(LABELS));
  });

  it("never retries a refused call, and retries other failures up to three times", () => {
    const retry = getQueryClient(LABELS).getDefaultOptions().queries?.retry as (
      failureCount: number,
      error: unknown,
    ) => boolean;

    expect(retry(0, clientError("FORBIDDEN", "no_role_on_site"))).toBe(false);
    expect(retry(0, clientError("NOT_FOUND"))).toBe(false);
    expect(retry(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retry(2, new TypeError("Failed to fetch"))).toBe(true);
    expect(retry(3, new TypeError("Failed to fetch"))).toBe(false);
  });

  it("shows no toast for a refused call, since the site frame swaps the page instead", async () => {
    await failQuery(clientError("FORBIDDEN", "tenant_suspended"));

    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers a retry toast for any other failure", async () => {
    await failQuery(clientError("INTERNAL_SERVER_ERROR"));

    expect(toast.error).toHaveBeenCalledWith(LABELS.loadFailed, {
      action: { label: LABELS.retry, onClick: expect.any(Function) },
    });
  });
});
