import type { AuditContext } from "@site-saathi/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { backfillPreviews } from "./previews";

// Spec 0009, AC-16: `bun run maps:previews`. Postgres, the files store, and the processor stand behind fakes: the
// rules under test are which versions get a preview, and what each outcome counts as.

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  executeRaw: vi.fn(),
  preview: vi.fn(),
  saveGenerated: vi.fn(),
  removeGenerated: vi.fn(),
}));
vi.mock("../services", () => ({
  db: { layoutMap: { findMany: mocks.findMany } },
  files: { saveGenerated: mocks.saveGenerated, removeGenerated: mocks.removeGenerated },
  planProcessor: { preview: mocks.preview },
}));
vi.mock("@site-saathi/db", () => ({
  auditedTransaction: (_db: unknown, _audit: unknown, fn: (tx: unknown) => unknown) =>
    fn({ $executeRaw: mocks.executeRaw }),
}));

const AUDIT: AuditContext = { actorType: "system", actorId: "script:maps:previews", action: "script:maps:previews" };
const log = { set: vi.fn() };

const version = (id: string) => ({
  id,
  tenantId: "t1",
  siteId: "s1",
  backgroundFile: { key: `t1/s1/layout_background/${id}.png` },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({ kind: "ok", webp: new Uint8Array([1]), width: 10, height: 10 });
  mocks.saveGenerated.mockImplementation(() =>
    Promise.resolve({ id: `pv-${mocks.saveGenerated.mock.calls.length}`, key: "k" }),
  );
  mocks.executeRaw.mockResolvedValue(1);
});

describe("backfillPreviews (spec 0009, AC-16)", () => {
  it("asks only for versions with a background and no preview", async () => {
    mocks.findMany.mockResolvedValue([]);

    expect(await backfillPreviews(log, AUDIT)).toEqual({ made: 0, skipped: 0, failed: 0 });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { previewFileId: null, backgroundFileId: { not: null } } }),
    );
  });

  it("makes each preview, sets it only while the version still has none, and counts what happened", async () => {
    mocks.findMany.mockResolvedValue([version("a"), version("b"), version("c")]);
    // b gained a preview meanwhile (its update matches no row); c's background is unreadable.
    mocks.executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    mocks.preview
      .mockResolvedValueOnce({ kind: "ok", webp: new Uint8Array([1]), width: 10, height: 10 })
      .mockResolvedValueOnce({ kind: "ok", webp: new Uint8Array([1]), width: 10, height: 10 })
      .mockResolvedValueOnce({ kind: "rejected", code: "background_unreadable" });

    expect(await backfillPreviews(log, AUDIT)).toEqual({ made: 1, skipped: 1, failed: 1 });
    expect(mocks.preview.mock.calls.map(([input]) => input)).toEqual([
      { backgroundKey: "t1/s1/layout_background/a.png" },
      { backgroundKey: "t1/s1/layout_background/b.png" },
      { backgroundKey: "t1/s1/layout_background/c.png" },
    ]);
    const update = (mocks.executeRaw.mock.calls[0]![0] as string[]).join("?");
    expect(update).toContain("preview_file_id IS NULL");
    // The skipped version's new file goes again: nothing will reference it.
    expect(mocks.removeGenerated).toHaveBeenCalledWith({ id: "pv-2", key: "k" }, AUDIT);
    expect(log.set).toHaveBeenCalledWith({ previews: { made: 1, skipped: 1, failed: 1 } });
  });
});
