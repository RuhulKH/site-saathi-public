import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import {
  checkFileAccess,
  recordKycDocumentView,
  type FileReader,
  type KycDocumentRef,
} from "@site-saathi/api/access/files";
import type { AccessResolver } from "@site-saathi/api/access/resolver";
import type { SiteLive } from "@site-saathi/api/lib/live";
import {
  FILE_KINDS,
  FileRejectedError,
  isUploadableKind,
  type FilesService,
} from "@site-saathi/api/modules/files/service";
import { KycDecryptError } from "@site-saathi/api/modules/kyc/errors";
import { KYC_EXTENSIONS, type KycFiles } from "@site-saathi/api/modules/kyc/files";
import busboy from "busboy";
import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";

import { checkAccess, noteSuperAdmin, UUID_PATTERN } from "../access/http";
import { requireSession } from "../middleware/session";
import { requestIdOf } from "../request-id";
import type { AppEnv } from "../types";

const REJECTION_STATUS = {
  too_large: 413,
  unsupported_type: 415,
  empty: 400,
} as const;

class MissingFilePartError extends Error {}

/** Spec 0017: a user opening this many KYC photos in an hour (and each further this many) logs a warning. */
export const KYC_VIEW_TRIPWIRE = 100;

/**
 * Streams the multipart body and resolves with the first part named `file`, without
 * buffering it in memory. The limit is one byte over the kind's cap, so the file
 * store sees an oversize file and rejects it.
 */
function firstFilePart(request: Request, body: ReadableStream<Uint8Array>, maxBytes: number) {
  return new Promise<Readable>((resolve, reject) => {
    const parser = busboy({
      headers: Object.fromEntries(request.headers),
      limits: { files: 1, fileSize: maxBytes + 1 },
    });
    let filePart: Readable | undefined;

    parser.on("file", (name, stream) => {
      if (filePart || name !== "file") {
        stream.resume();
        return;
      }
      filePart = stream;
      resolve(stream);
    });
    parser.on("close", () => {
      if (!filePart) reject(new MissingFilePartError());
    });

    pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), parser).catch((error: Error) => {
      if (filePart) filePart.destroy(error);
      else reject(error);
    });
  });
}

function extensionOf(key: string) {
  return key.slice(key.lastIndexOf(".") + 1);
}

export function createFilesRoutes(
  files: FilesService,
  appOrigin: string,
  resolver: AccessResolver,
  kyc: { files: KycFiles; live: SiteLive },
) {
  const routes = new Hono<AppEnv>();
  routes.use("*", requireSession);

  /**
   * A KYC photo (spec 0017, AC-6, AC-7): the `kyc.document_viewed` event is written before any byte is sent, and a
   * failed write sends nothing (500). Repeat opens of one slot by one viewer within 10 minutes write no second event.
   * The bytes are decrypted in memory and never cached; a sandbox CSP and nosniff keep an uploaded file from running
   * script on the app's origin.
   */
  async function serveKycDocument(
    c: Context<AppEnv>,
    file: { id: string; key: string; mime: string; tenantId: string },
    reader: FileReader & { kycDocument: KycDocumentRef },
  ) {
    const log = c.get("log");
    const { recordId, type } = reader.kycDocument;
    const fields = { action: "kyc.document_viewed", recordId, docType: type };
    // The stored file is part of the key, so a replaced photo's first open is recorded inside the 10 minutes too.
    const view = { userId: reader.userId, recordId, documentType: type, storedFileId: file.id };
    if (!(await kyc.live.kycViewedRecently(view))) {
      try {
        await recordKycDocumentView(resolver, reader, requestIdOf(log));
      } catch (error) {
        log.error(error as Error, { kyc: { ...fields, outcome: "view_not_recorded" } });
        return c.json({ error: "view_not_recorded" }, 500);
      }
      await kyc.live.markKycViewed(view);
    }
    const views = await kyc.live.countKycView(reader.userId);
    if (views !== null && views >= KYC_VIEW_TRIPWIRE && views % KYC_VIEW_TRIPWIRE === 0) {
      log.warn("kyc view tripwire", { kyc: { action: "kyc.document_viewed", viewerId: reader.userId, views } });
    }
    let bytes: Buffer;
    try {
      bytes = await kyc.files.open(file, recordId);
    } catch (error) {
      if (!(error instanceof KycDecryptError)) throw error;
      log.error(error, { kyc: { ...fields, reason: error.reason } });
      return c.json({ error: "decrypt_failed" }, 500);
    }
    log.set({ kyc: { ...fields, outcome: "served" } });
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": file.mime,
      "content-length": String(bytes.byteLength),
      "content-disposition": `inline; filename="${type}.${KYC_EXTENSIONS[file.mime] ?? "bin"}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    });
  }

  // POST /files?kind=layout_plan&siteId=<uuid> with a multipart `file` field. The kind's upload
  // action on the site is checked before the body is read (AC-21).
  routes.post("/", csrf({ origin: appOrigin }), async (c) => {
    const kind = c.req.query("kind") ?? "";
    const uploadAction = isUploadableKind(kind) ? FILE_KINDS[kind].uploadAction : null;
    if (!isUploadableKind(kind) || !uploadAction) {
      return c.json({ error: "invalid_kind" }, 400);
    }
    const siteId = c.req.query("siteId") ?? "";
    if (!UUID_PATTERN.test(siteId)) {
      return c.json({ error: "invalid_site_id" }, 400);
    }
    const checked = await checkAccess(c, resolver, () => resolver.site(c.get("session"), siteId, uploadAction));
    if (!checked.ok) return checked.response;
    const { access } = checked;
    await noteSuperAdmin(c, resolver, access);

    const contentType = c.req.header("content-type") ?? "";
    const body = c.req.raw.body;
    if (!contentType.toLowerCase().startsWith("multipart/form-data") || !body) {
      return c.json({ error: "expected_multipart" }, 415);
    }

    try {
      const source = await firstFilePart(c.req.raw, body, FILE_KINDS[kind].maxBytes);
      const file = await files.saveUpload({
        kind,
        source,
        createdBy: access.userId,
        tenantId: access.tenantId,
        siteId: access.siteId,
        // The upload is attributed to the session user (spec 0006).
        audit: {
          actorType: "user",
          actorId: access.userId,
          superAdmin: access.isSuperAdmin,
          action: "file.upload",
          requestId: requestIdOf(c.get("log")),
        },
      });
      return c.json(
        {
          id: file.id,
          kind: file.kind,
          size: file.size,
          mime: file.mime,
          sha256: file.sha256,
          createdAt: file.createdAt,
        },
        201,
      );
    } catch (error) {
      if (error instanceof MissingFilePartError) {
        return c.json({ error: "missing_file" }, 400);
      }
      if (error instanceof FileRejectedError) {
        return c.json({ error: error.reason }, REJECTION_STATUS[error.reason]);
      }
      throw error;
    }
  });

  // The kind's view action on the file's site, or the rules for files with no tenant or site (AC-21).
  // KYC files (spec 0017) have their own branch in checkFileAccess and are served decrypted below.
  routes.get("/:id", async (c) => {
    const id = c.req.param("id");
    const file = UUID_PATTERN.test(id) ? await files.findById(id) : null;
    if (!file) {
      return c.json({ error: "not_found" }, 404);
    }
    const checked = await checkAccess(c, resolver, () => checkFileAccess(resolver, c.get("session"), file));
    if (!checked.ok) return checked.response;
    await noteSuperAdmin(c, resolver, checked.access);
    const { kycDocument } = checked.access;
    if (kycDocument) {
      return serveKycDocument(c, { ...file, tenantId: kycDocument.tenantId }, { ...checked.access, kycDocument });
    }

    // A map preview (spec 0009, AC-14): access is checked on every use, so the browser keeps a copy but
    // must ask again each time; a matching ETag gets 304 only after the check above passed.
    const revalidate = file.kind === "map_preview";
    const etag = `"${file.id}"`;
    if (revalidate && c.req.header("if-none-match") === etag) {
      return c.body(null, 304, { etag, "cache-control": "private, no-cache" });
    }
    const stream = await files.openStream(file);
    return c.body(stream, 200, {
      "content-type": file.mime,
      "content-length": String(file.size),
      "content-disposition": `inline; filename="${file.kind}-${file.id}.${extensionOf(file.key)}"`,
      "cache-control": revalidate ? "private, no-cache" : "private",
      ...(revalidate ? { etag } : {}),
      "x-content-type-options": "nosniff",
    });
  });

  return routes;
}
