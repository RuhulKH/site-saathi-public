import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { AccessError, forbidden, withIds } from "@site-saathi/api/access/errors";
import type { AccessResolver } from "@site-saathi/api/access/resolver";
import type { SiteLive } from "@site-saathi/api/lib/live";
import { KycDecryptError } from "@site-saathi/api/modules/kyc/errors";
import { KYC_CUSTOMER_ACTIONS_PER_HOUR } from "@site-saathi/api/modules/kyc/save";
import type { KycFiles, KycUploadResult, KycUploadTarget } from "@site-saathi/api/modules/kyc/files";
import {
  KYC_DOCUMENT_TYPES,
  KYC_FILE_MAX_BYTES,
  KYC_PERSONS,
  type KycDocumentType,
  type KycPerson,
} from "@site-saathi/api/modules/kyc/rules";
import busboy from "busboy";
import { Hono } from "hono";
import { csrf } from "hono/csrf";

import { accessDenied, checkAccess, noteSuperAdmin, UUID_PATTERN } from "../access/http";
import { requireSession } from "../middleware/session";
import { requestIdOf } from "../request-id";
import type { AppEnv } from "../types";

/** At most this many uploads are processed at once per server process (spec 0017, Abuse limits). */
export const KYC_UPLOAD_SLOTS = 8;

/** The route's own body cap, below Caddy's 12 MB on `/kyc/*`: the 10 MB file plus the multipart framing. */
const KYC_BODY_MAX_BYTES = 11 * 1024 * 1024;

const OUTCOME_STATUS = {
  empty: 400,
  too_large: 400,
  unsupported_type: 400,
  slot_not_allowed: 409,
  locked_verified: 409,
  no_co_applicant: 409,
  no_customer: 409,
} as const satisfies Record<Exclude<KycUploadResult["outcome"], "uploaded">, number>;

class MissingFilePartError extends Error {}
class FileTooLargeError extends Error {}
/** The body is not a whole multipart form: cut off, malformed, or aborted by the client (spec 0018, AC-19). */
class MalformedBodyError extends Error {}

/**
 * The multipart part named `file`, held in memory (spec 0017: plaintext never touches disk, not even as a temp file).
 * Stops reading one byte past the cap and throws, so an oversized file is refused without buffering it all.
 */
function readFilePart(request: Request, body: ReadableStream<Uint8Array>, maxBytes: number) {
  return new Promise<Buffer>((resolve, reject) => {
    // Whatever busboy or the body stream fails with is the client's body, so it answers 400, never 500.
    const malformed = () => reject(new MalformedBodyError());
    let parser: ReturnType<typeof busboy>;
    try {
      parser = busboy({
        headers: Object.fromEntries(request.headers),
        limits: { files: 1, fields: 0, parts: 4, fileSize: maxBytes },
      });
    } catch {
      // A multipart content type with no boundary.
      malformed();
      return;
    }
    let found = false;
    parser.on("file", (name, stream) => {
      if (found || name !== "file") {
        stream.resume();
        return;
      }
      found = true;
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("limit", () => reject(new FileTooLargeError()));
      stream.on("end", () => {
        if (!(stream as Readable & { truncated?: boolean }).truncated) resolve(Buffer.concat(chunks));
      });
      stream.on("error", malformed);
    });
    // No file part counts only once the whole body parsed: busboy closes before it reports a body cut off mid header.
    pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), parser).then(() => {
      if (!found) reject(new MissingFilePartError());
    }, malformed);
  });
}

type UploadQuery =
  | { siteId: string; type: KycDocumentType; target: Extract<KycUploadTarget, { kind: "booking" }> }
  | { siteId: string; type: KycDocumentType; target: Extract<KycUploadTarget, { kind: "self" }> };

/** The upload's routing, from the query string so a refused caller's body is never read. Null when malformed. */
function uploadQueryOf(query: (name: string) => string | undefined): UploadQuery | null {
  const siteId = query("siteId") ?? "";
  const type = query("type") ?? "";
  if (!UUID_PATTERN.test(siteId) || !(KYC_DOCUMENT_TYPES as readonly string[]).includes(type)) return null;
  const documentType = type as KycDocumentType;
  if (query("self") === "1") return { siteId, type: documentType, target: { kind: "self" } };
  const bookingId = query("bookingId") ?? "";
  const person = query("person") ?? "";
  if (!UUID_PATTERN.test(bookingId) || !(KYC_PERSONS as readonly string[]).includes(person)) return null;
  return { siteId, type: documentType, target: { kind: "booking", bookingId, person: person as KycPerson } };
}

/**
 * `POST /kyc/documents` (spec 0017, AC-5, AC-15): one KYC photo or PDF into a person's slot. Before the body is read it
 * checks the session, `customer.edit_kyc` on the site (mode `all` for a booking's person, `own` for `self=1`), the
 * customer rate limit, and takes one of the process's upload slots (`busy` when all are taken). The file is then held
 * in memory, encrypted, and stored as ciphertext only. Ids and outcome codes reach the logs, never file contents.
 */
export function createKycRoutes(deps: {
  kycFiles: KycFiles;
  resolver: AccessResolver;
  live: SiteLive;
  appOrigin: string;
}) {
  const { kycFiles, resolver, live } = deps;
  const routes = new Hono<AppEnv>();
  routes.use("*", requireSession);
  // Uploads in flight in this process: owned by this route instance, released in a finally.
  let inFlight = 0;

  routes.post("/documents", csrf({ origin: deps.appOrigin }), async (c) => {
    const query = uploadQueryOf((name) => c.req.query(name));
    if (!query) return c.json({ error: "invalid_request" }, 400);
    const session = c.get("session");
    const checked = await checkAccess(c, resolver, () => resolver.site(session, query.siteId, "customer.edit_kyc"));
    if (!checked.ok) return checked.response;
    const { access } = checked;
    // A booking's person is for staff and admins (mode all); `self` is for a customer's own record (mode own).
    const wantMode = query.target.kind === "self" ? "own" : "all";
    if (access.mode !== wantMode) {
      const ids = { userId: access.userId, tenantId: access.tenantId, siteId: access.siteId, action: access.action };
      return accessDenied(c, resolver, withIds(forbidden("no_permission"), ids));
    }
    await noteSuperAdmin(c, resolver, access);
    const log = c.get("log");
    const logged = (outcome: string, extra: Record<string, unknown> = {}) =>
      log.set({ kyc: { action: "kyc.upload", outcome, docType: query.type, ...extra } });

    if (query.target.kind === "self" && !(await live.countKycAction(access.userId, KYC_CUSTOMER_ACTIONS_PER_HOUR))) {
      logged("rate_limited");
      return c.json({ error: "rate_limited" }, 429);
    }
    if (inFlight >= KYC_UPLOAD_SLOTS) {
      logged("busy");
      log.warn("kyc upload slots full", { kyc: { action: "kyc.upload", outcome: "busy" } });
      return c.json({ error: "busy" }, 503);
    }

    inFlight += 1;
    try {
      const contentType = c.req.header("content-type") ?? "";
      const body = c.req.raw.body;
      if (!contentType.toLowerCase().startsWith("multipart/form-data") || !body) {
        return c.json({ error: "expected_multipart" }, 400);
      }
      // Hono's bodyLimit would buffer a chunked body before the access check, so the cap is checked here instead.
      if (Number(c.req.header("content-length") ?? 0) > KYC_BODY_MAX_BYTES) {
        logged("too_large");
        return c.json({ error: "too_large" }, 400);
      }
      const bytes = await readFilePart(c.req.raw, body, KYC_FILE_MAX_BYTES);
      const result = await kycFiles.upload({
        resolver,
        access,
        requestId: requestIdOf(log),
        target: query.target,
        type: query.type,
        bytes,
      });
      if (result.outcome !== "uploaded") {
        logged(result.outcome);
        return c.json({ error: result.outcome }, OUTCOME_STATUS[result.outcome]);
      }
      logged("uploaded", { documentId: result.documentId, fileId: result.fileId, cipherBytes: result.cipherBytes });
      return c.json(
        {
          documentId: result.documentId,
          fileId: result.fileId,
          uploadedAt: result.uploadedAt,
          version: result.version,
        },
        201,
      );
    } catch (error) {
      // The booking is read in scope after the role check: out of scope is FORBIDDEN or NOT_FOUND, audited.
      if (error instanceof AccessError) return accessDenied(c, resolver, error);
      if (error instanceof MissingFilePartError) return c.json({ error: "missing_file" }, 400);
      if (error instanceof MalformedBodyError) {
        logged("invalid_request");
        return c.json({ error: "invalid_request" }, 400);
      }
      if (error instanceof FileTooLargeError) {
        logged("too_large");
        return c.json({ error: "too_large" }, 400);
      }
      if (error instanceof KycDecryptError) {
        log.error(error, { kyc: { action: "kyc.upload", recordId: error.recordId, reason: error.reason } });
        return c.json({ error: "internal" }, 500);
      }
      throw error;
    } finally {
      inFlight -= 1;
    }
  });

  return routes;
}
