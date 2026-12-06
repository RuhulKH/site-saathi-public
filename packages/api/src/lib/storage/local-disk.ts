import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { FileTooLargeError, type FileStore, type PutOptions, type PutResult } from "./file-store";
import { assertValidFileKey, isValidFileKey } from "./keys";

const TEMP_DIR = "tmp";

export type StoredKeyInfo = {
  key: string;
  mtimeMs: number;
};

/** One implementation of FileStore, rooted at `FILES_DIR` on the files volume. */
export class LocalDiskFileStore implements FileStore {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private pathFor(key: string) {
    assertValidFileKey(key);
    return path.join(this.root, ...key.split("/"));
  }

  /** Streams into a temp file under `tmp/`, hashing as it goes, then renames atomically into place. */
  async put(key: string, source: AsyncIterable<Uint8Array>, options: PutOptions = {}): Promise<PutResult> {
    const target = this.pathFor(key);
    const tempDir = path.join(this.root, TEMP_DIR);
    await mkdir(tempDir, { recursive: true });
    const tempPath = path.join(tempDir, randomUUID());

    const hash = createHash("sha256");
    let size = 0;
    const { maxBytes } = options;

    async function* counted() {
      for await (const chunk of source) {
        size += chunk.byteLength;
        if (maxBytes !== undefined && size > maxBytes) {
          throw new FileTooLargeError(maxBytes);
        }
        hash.update(chunk);
        yield chunk;
      }
    }

    try {
      await pipeline(counted, createWriteStream(tempPath, { flags: "wx" }));
      await mkdir(path.dirname(target), { recursive: true });
      await rename(tempPath, target);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }

    return { size, sha256: hash.digest("hex") };
  }

  async getStream(key: string) {
    const filePath = this.pathFor(key);
    await stat(filePath);
    return Readable.toWeb(createReadStream(filePath)) as ReadableStream<Uint8Array>;
  }

  async exists(key: string) {
    try {
      return (await stat(this.pathFor(key))).isFile();
    } catch {
      return false;
    }
  }

  async delete(key: string) {
    await rm(this.pathFor(key), { force: true });
  }

  /** Deletes temp files older than `maxAgeMs` (abandoned uploads). Returns how many it removed. */
  async removeStaleTemp(maxAgeMs: number) {
    const tempDir = path.join(this.root, TEMP_DIR);
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    let names: string[];
    try {
      names = await readdir(tempDir);
    } catch {
      return 0;
    }
    for (const name of names) {
      const filePath = path.join(tempDir, name);
      const info = await stat(filePath).catch(() => null);
      if (info && info.mtimeMs < cutoff) {
        await rm(filePath, { force: true, recursive: true });
        removed += 1;
      }
    }
    return removed;
  }

  /** Walks every stored file whose path is a valid key. Files with other names are left alone. */
  async *listKeys(): AsyncGenerator<StoredKeyInfo> {
    let entries;
    try {
      entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const filePath = path.join(entry.parentPath, entry.name);
      const key = path.relative(this.root, filePath).split(path.sep).join("/");
      if (key.startsWith(`${TEMP_DIR}/`) || !isValidFileKey(key)) continue;
      const info = await stat(filePath).catch(() => null);
      if (info) yield { key, mtimeMs: info.mtimeMs };
    }
  }
}
