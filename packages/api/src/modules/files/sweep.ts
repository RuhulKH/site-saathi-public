import type { Database } from "@site-saathi/db";

import type { LocalDiskFileStore } from "../../lib/storage";

const HOUR_MS = 60 * 60 * 1000;
const BATCH_SIZE = 500;

/** Deletes temp files older than 1 hour (abandoned or failed uploads). */
export function sweepTempFiles(store: LocalDiskFileStore) {
  return store.removeStaleTemp(HOUR_MS);
}

/**
 * Deletes stored files with no `stored_file` row. Only files older than 1 hour are
 * considered, so a file renamed into place moments before its row commits is safe.
 */
export async function sweepOrphanFiles(db: Database, store: LocalDiskFileStore) {
  const cutoff = Date.now() - HOUR_MS;
  let removed = 0;
  let batch: string[] = [];

  async function flush() {
    if (batch.length === 0) return;
    const rows = await db.storedFile.findMany({
      where: { key: { in: batch } },
      select: { key: true },
    });
    const known = new Set(rows.map((row) => row.key));
    for (const key of batch) {
      if (!known.has(key)) {
        await store.delete(key);
        removed += 1;
      }
    }
    batch = [];
  }

  for await (const { key, mtimeMs } of store.listKeys()) {
    if (mtimeMs >= cutoff) continue;
    batch.push(key);
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return removed;
}
