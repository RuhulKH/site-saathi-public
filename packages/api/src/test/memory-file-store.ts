import { createHash } from "node:crypto";

import { FileTooLargeError, type FileStore } from "../lib/storage/file-store";

/**
 * A FileStore held in memory: tests read `files` to see exactly which bytes were written under which key, and
 * `writes` to see every chunk in the order it arrived (spec 0017: only ciphertext ever reaches the store).
 */
export function memoryFileStore() {
  const files = new Map<string, Buffer>();
  const writes: { key: string; chunk: Buffer }[] = [];

  const store: FileStore = {
    async put(key, source, options = {}) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of source) {
        const bytes = Buffer.from(chunk);
        size += bytes.byteLength;
        if (options.maxBytes !== undefined && size > options.maxBytes) throw new FileTooLargeError(options.maxBytes);
        writes.push({ key, chunk: bytes });
        chunks.push(bytes);
      }
      const all = Buffer.concat(chunks);
      files.set(key, all);
      return { size, sha256: createHash("sha256").update(all).digest("hex") };
    },
    async getStream(key) {
      const bytes = files.get(key);
      if (!bytes) throw new Error(`no file at ${key}`);
      return new Response(bytes).body!;
    },
    async exists(key) {
      return files.has(key);
    },
    async delete(key) {
      files.delete(key);
    },
  };

  return { store, files, writes };
}
