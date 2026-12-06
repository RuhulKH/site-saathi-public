import { randomUUID } from "node:crypto";

import { auditedTransaction, type AuditContext, type Database } from "@site-saathi/db";
import { fileTypeFromBuffer } from "file-type";

import type { SiteAction } from "../../access/policy";
import { buildFileKey, FileTooLargeError, type FileStore } from "../../lib/storage";
import { PREVIEW_MAX_BYTES } from "../maps/rules";

const MB = 1024 * 1024;

type FileKindRule = {
  maxBytes: number;
  mimes: readonly string[];
  /** The action `POST /files` requires on the site (spec 0004); null when users never upload this kind. */
  uploadAction: SiteAction | null;
  /** The action `GET /files/:id` requires on the file's site. */
  viewAction: SiteAction;
};

/**
 * Size caps from spec 0001: layout plans 50 MB, everything else 10 MB.
 * Features add their own kinds here as they land (for example KYC with #19).
 * The uploaded plan and its normalized background are admin only (spec 0007): plans can carry
 * architect stamps, owner names, or junk banners.
 */
export const FILE_KINDS = {
  layout_plan: {
    maxBytes: 50 * MB,
    mimes: ["application/pdf", "image/png", "image/jpeg", "image/webp"],
    uploadAction: "site.edit",
    viewAction: "site.edit",
  },
  /** The editor's PNG background, made by the worker from a layout_plan (spec 0007). */
  layout_background: {
    maxBytes: 50 * MB,
    mimes: ["image/png"],
    uploadAction: null,
    viewAction: "site.edit",
  },
  /**
   * The map viewer's WebP copy of a background, made by the worker (spec 0009). `map.view` gets a
   * caller to the file; the plan rule in checkFileAccess then decides (AC-14).
   */
  map_preview: {
    maxBytes: PREVIEW_MAX_BYTES,
    mimes: ["image/webp"],
    uploadAction: null,
    viewAction: "map.view",
  },
  document: {
    maxBytes: 10 * MB,
    mimes: ["application/pdf"],
    uploadAction: null,
    viewAction: "document.view",
  },
  /**
   * A KYC photo or PDF (spec 0017), stored encrypted: `POST /files` refuses it (uploads go through `POST /kyc/documents`),
   * and `checkFileAccess` decides reads in its own branch, so `viewAction` names the action for the type only. Rows
   * carry a tenant and no site, and are written by raw SQL in `modules/kyc/files.ts`. `mimes` are of the plaintext.
   */
  kyc_document: {
    maxBytes: 10 * MB,
    mimes: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
    uploadAction: null,
    viewAction: "customer.view_kyc_documents",
  },
} as const satisfies Record<string, FileKindRule>;

export type FileKind = keyof typeof FILE_KINDS;

export function isKnownKind(kind: string): kind is FileKind {
  return Object.hasOwn(FILE_KINDS, kind);
}

export function isUploadableKind(kind: string): kind is FileKind {
  return isKnownKind(kind) && FILE_KINDS[kind].uploadAction !== null;
}

export class FileRejectedError extends Error {
  constructor(
    readonly reason: "too_large" | "unsupported_type" | "empty",
    message: string,
  ) {
    super(message);
    this.name = "FileRejectedError";
  }
}

/** file-type needs at most this many leading bytes to recognise the formats we accept. */
const SNIFF_BYTES = 4100;

async function peek(source: AsyncIterable<Uint8Array>, size: number) {
  const iterator = source[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let ended = false;
  while (length < size) {
    const next = await iterator.next();
    if (next.done) {
      ended = true;
      break;
    }
    chunks.push(next.value);
    length += next.value.byteLength;
  }
  const head = Buffer.concat(chunks);

  async function* rest() {
    if (head.byteLength > 0) yield head;
    if (ended) return;
    while (true) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value;
    }
  }

  return { head, rest: rest() };
}

type Deps = {
  db: Database;
  store: FileStore;
};

export function createFilesService({ db, store }: Deps) {
  async function storeAndRecord(input: {
    kind: FileKind;
    ext: string;
    mime: string;
    source: AsyncIterable<Uint8Array>;
    createdBy: string | null;
    tenantId: string | null;
    siteId: string | null;
    /** Who the row is attributed to (spec 0006): the uploader, or the job that made the file. */
    audit: AuditContext;
  }) {
    const id = randomUUID();
    const key = buildFileKey({ kind: input.kind, id, ext: input.ext });
    let written;
    try {
      written = await store.put(key, input.source, { maxBytes: FILE_KINDS[input.kind].maxBytes });
    } catch (error) {
      if (error instanceof FileTooLargeError) {
        throw new FileRejectedError("too_large", error.message);
      }
      throw error;
    }

    try {
      return await auditedTransaction(db, input.audit, (tx) =>
        tx.storedFile.create({
          data: {
            id,
            key,
            kind: input.kind,
            size: written.size,
            mime: input.mime,
            sha256: written.sha256,
            createdBy: input.createdBy,
            tenantId: input.tenantId,
            siteId: input.siteId,
          },
        }),
      );
    } catch (error) {
      await store.delete(key).catch(() => {});
      throw error;
    }
  }

  return {
    /**
     * Checks the type by file signature, not by file name, before the file is moved into place.
     * The route checked the kind's upload action on the site; the file records that site and its
     * tenant, and its audit entry names the uploader with action `file.upload` (spec 0006).
     */
    async saveUpload(input: {
      kind: FileKind;
      source: AsyncIterable<Uint8Array>;
      createdBy: string;
      tenantId: string;
      siteId: string;
      audit: AuditContext;
    }) {
      const rule = FILE_KINDS[input.kind];
      const { head, rest } = await peek(input.source, SNIFF_BYTES);
      if (head.byteLength === 0) {
        throw new FileRejectedError("empty", "File is empty");
      }
      const detected = await fileTypeFromBuffer(head);
      if (!detected || !(rule.mimes as readonly string[]).includes(detected.mime)) {
        throw new FileRejectedError("unsupported_type", `Unsupported file type for ${input.kind}`);
      }
      return storeAndRecord({
        kind: input.kind,
        ext: detected.ext,
        mime: detected.mime,
        source: rest,
        createdBy: input.createdBy,
        tenantId: input.tenantId,
        siteId: input.siteId,
        audit: input.audit,
      });
    },

    /** Files the system produces itself (PDFs from the worker), scoped by the job's tenant and site. */
    saveGenerated(input: {
      kind: FileKind;
      ext: string;
      mime: string;
      source: AsyncIterable<Uint8Array>;
      createdBy?: string | null;
      tenantId?: string | null;
      siteId?: string | null;
      /** The job that made the file, as a system actor (spec 0006). */
      audit: AuditContext;
    }) {
      return storeAndRecord({
        ...input,
        createdBy: input.createdBy ?? null,
        tenantId: input.tenantId ?? null,
        siteId: input.siteId ?? null,
      });
    },

    /**
     * Removes a file the system made that nothing will ever reference: the background of a draft
     * discarded while its plan was being prepared (spec 0007). The row first, then the bytes.
     */
    async removeGenerated(file: { id: string; key: string }, audit: AuditContext) {
      await auditedTransaction(db, audit, (tx) => tx.storedFile.delete({ where: { id: file.id } }));
      await store.delete(file.key).catch(() => {});
    },

    findById(id: string) {
      return db.storedFile.findUnique({ where: { id } });
    },

    openStream(file: { key: string }) {
      return store.getStream(file.key);
    },
  };
}

export type FilesService = ReturnType<typeof createFilesService>;
