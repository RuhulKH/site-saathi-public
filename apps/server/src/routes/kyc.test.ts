import { createAccessResolver } from "@site-saathi/api/access/resolver";
import type { FilesService } from "@site-saathi/api/modules/files/service";
import { KycDecryptError } from "@site-saathi/api/modules/kyc/errors";
import type { KycFiles, KycUploadResult } from "@site-saathi/api/modules/kyc/files";
import { sessionFor } from "@site-saathi/api/test/access-world";
import { IDS, memoryAccessWorld } from "@site-saathi/api/test/memory-access";
import { memoryLive } from "@site-saathi/api/test/memory-live";
import type { Database } from "@site-saathi/db";
import { describe, expect, it, vi } from "vitest";

import { fakeEventDatabase, mount } from "../test/fakes";
import { createFilesRoutes } from "./files";
import { createKycRoutes, KYC_UPLOAD_SLOTS } from "./kyc";

const auth = vi.hoisted(() => ({ api: { getSession: vi.fn() } }));
vi.mock("../services", () => ({ auth }));

const APP_ORIGIN = "http://localhost:8080";
const BOOKING = "01a17293-46c8-7292-99f1-495712c09801";
const RECORD = "01a17293-46c8-7292-99f1-495712c09802";
const FILE = "01a17293-46c8-7292-99f1-495712c09803";
const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3, 4]);

const UPLOADED: KycUploadResult = {
  outcome: "uploaded",
  documentId: "01a17293-46c8-7292-99f1-495712c09804",
  fileId: FILE,
  uploadedAt: new Date("2026-12-01T05:00:00Z"),
  version: 4,
  cipherBytes: 41,
};

function fakeKycFiles(answer: (bytes: Buffer) => Promise<KycUploadResult> = async () => UPLOADED) {
  const uploads: { bytes: Buffer; target: unknown; type: string }[] = [];
  return {
    files: {
      upload: vi.fn(async (input: { bytes: Buffer; target: unknown; type: string }) => {
        uploads.push(input);
        return answer(input.bytes);
      }),
      open: vi.fn(async () => Buffer.from("PLAIN-PHOTO-BYTES")),
    },
    uploads,
  };
}

function setupUpload(userId: string, answer?: (bytes: Buffer) => Promise<KycUploadResult>) {
  const world = memoryAccessWorld();
  const events = fakeEventDatabase();
  const resolver = createAccessResolver({ db: events.db, source: world.source });
  const kyc = fakeKycFiles(answer);
  const live = memoryLive();
  auth.api.getSession.mockResolvedValue(sessionFor(userId));
  const { app, log } = mount(
    "/kyc",
    createKycRoutes({ kycFiles: kyc.files as unknown as KycFiles, resolver, live: live.live, appOrigin: APP_ORIGIN }),
  );
  /** Sends one upload; `read` counts how often the body was pulled, so a refusal can prove it never read it. */
  const send = (query: string, bytes: Buffer = PHOTO) => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "image/jpeg" }), "card.jpg");
    const request = new Request(`http://localhost/kyc/documents?${query}`, {
      method: "POST",
      body: form,
      headers: { origin: APP_ORIGIN },
    });
    return app.request(request);
  };
  const sendWatched = async (query: string) => {
    const read = { pulls: 0 };
    const form = new FormData();
    form.append("file", new Blob([PHOTO], { type: "image/jpeg" }), "card.jpg");
    const encoded = new Response(form);
    const source = encoded.body!.getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          read.pulls += 1;
          const next = await source.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
      },
      // No prefetch: a pull happens only when someone reads.
      { highWaterMark: 0 },
    );
    const response = await app.request(
      new Request(`http://localhost/kyc/documents?${query}`, {
        method: "POST",
        body,
        headers: { origin: APP_ORIGIN, "content-type": encoded.headers.get("content-type")! },
        duplex: "half",
      } as RequestInit),
    );
    return { response, read };
  };
  return { app, send, sendWatched, kyc, live, log, events };
}

const staffQuery = (type = "aadhaar_front", siteId: string = IDS.siteA) =>
  `siteId=${siteId}&type=${type}&bookingId=${BOOKING}&person=buyer`;

describe("POST /kyc/documents (spec 0017, AC-5, AC-15, AC-16)", () => {
  it("hands the file to the service in memory and answers 201 with the new document", async () => {
    const { send, kyc, log } = setupUpload(IDS.staffA);
    const response = await send(staffQuery("photo"));

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      documentId: UPLOADED.documentId,
      fileId: FILE,
      uploadedAt: "2026-12-01T05:00:00.000Z",
      version: 4,
    });
    expect(kyc.uploads).toEqual([
      expect.objectContaining({
        type: "photo",
        target: { kind: "booking", bookingId: BOOKING, person: "buyer" },
        bytes: PHOTO,
      }),
    ]);
    // AC-19: ids and codes only on the wide event.
    expect(log.set).toHaveBeenCalledWith({
      kyc: {
        action: "kyc.upload",
        outcome: "uploaded",
        docType: "photo",
        documentId: UPLOADED.documentId,
        fileId: FILE,
        cipherBytes: 41,
      },
    });
  });

  it("refuses brokers, other sites, and a customer naming a booking, without reading the body, and audits each", async () => {
    for (const [userId, query, reason] of [
      [IDS.multi, staffQuery(), "no_permission"],
      [IDS.admin2, staffQuery(), "no_role_on_site"],
      [IDS.multi, staffQuery("photo", IDS.siteC), "no_permission"],
    ] as const) {
      const { sendWatched, kyc, events } = setupUpload(userId);
      const { response, read } = await sendWatched(query);
      expect(response.status, userId).toBe(403);
      expect(await response.json()).toEqual({ error: "forbidden", reason });
      expect(read.pulls).toBe(0);
      expect(kyc.files.upload).not.toHaveBeenCalled();
      expect(events.denials).toHaveLength(1);
    }
  });

  it("answers 400 for a malformed request, naming no document type or person it does not know", async () => {
    const { send, kyc } = setupUpload(IDS.staffA);
    for (const query of [
      `siteId=${IDS.siteA}&type=passport&bookingId=${BOOKING}&person=buyer`,
      `siteId=${IDS.siteA}&type=photo&bookingId=${BOOKING}&person=nominee`,
      `siteId=not-a-uuid&type=photo&bookingId=${BOOKING}&person=buyer`,
    ]) {
      const response = await send(query);
      expect(response.status, query).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }
    expect(kyc.files.upload).not.toHaveBeenCalled();
  });

  it("maps each refusal to its status: 400 for the file, 409 for the slot or the person", async () => {
    for (const [outcome, status] of [
      ["unsupported_type", 400],
      ["empty", 400],
      ["slot_not_allowed", 409],
      ["no_co_applicant", 409],
    ] as const) {
      const { send } = setupUpload(IDS.admin1, async () => ({ outcome }));
      const response = await send(staffQuery());
      expect(response.status, outcome).toBe(status);
      expect(await response.json()).toEqual({ error: outcome });
    }
  });

  it("answers 400 invalid_request for a cut off or malformed multipart body, never 500 (spec 0018, AC-19)", async () => {
    const { app, kyc } = setupUpload(IDS.staffA);
    const encoded = new Response(
      (() => {
        const form = new FormData();
        form.append("file", new Blob([PHOTO], { type: "image/jpeg" }), "card.jpg");
        return form;
      })(),
    );
    const contentType = encoded.headers.get("content-type")!;
    const whole = Buffer.from(await encoded.arrayBuffer());
    const bodies = {
      "cut off": whole.subarray(0, whole.length - 20),
      "no closing boundary": whole.subarray(0, whole.indexOf(PHOTO) + PHOTO.length),
      "cut inside a part header": whole.subarray(0, whole.indexOf("filename=")),
    };
    for (const [name, bytes] of Object.entries(bodies)) {
      const response = await app.request(
        new Request(`http://localhost/kyc/documents?${staffQuery()}`, {
          method: "POST",
          body: bytes,
          headers: { origin: APP_ORIGIN, "content-type": contentType },
        }),
      );
      expect(response.status, name).toBe(400);
      expect(await response.json(), name).toEqual({ error: "invalid_request" });
    }
    const noBoundary = await app.request(
      new Request(`http://localhost/kyc/documents?${staffQuery()}`, {
        method: "POST",
        body: whole,
        headers: { origin: APP_ORIGIN, "content-type": "multipart/form-data" },
      }),
    );
    expect(noBoundary.status).toBe(400);
    expect(await noBoundary.json()).toEqual({ error: "invalid_request" });

    // A whole, well formed body with no part named `file` is still missing_file.
    const other = new FormData();
    other.append("photo", new Blob([PHOTO], { type: "image/jpeg" }), "card.jpg");
    const missing = await app.request(
      new Request(`http://localhost/kyc/documents?${staffQuery()}`, {
        method: "POST",
        body: other,
        headers: { origin: APP_ORIGIN },
      }),
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "missing_file" });
    expect(kyc.files.upload).not.toHaveBeenCalled();
  });

  it("refuses a file over 10 MB as too_large", async () => {
    const { send, kyc } = setupUpload(IDS.staffA);
    const response = await send(staffQuery(), Buffer.alloc(10 * 1024 * 1024 + 1, 1));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "too_large" });
    expect(kyc.files.upload).not.toHaveBeenCalled();
  });

  it("answers busy once every upload slot of the process is taken, and frees the slot after", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { send, kyc } = setupUpload(IDS.staffA, async () => {
      await gate;
      return UPLOADED;
    });
    const running = Array.from({ length: KYC_UPLOAD_SLOTS }, () => send(staffQuery()));
    // Every running upload holds a slot inside the service before the next one arrives.
    await vi.waitFor(() => expect(kyc.files.upload).toHaveBeenCalledTimes(KYC_UPLOAD_SLOTS));
    const ninth = await send(staffQuery());
    expect(ninth.status).toBe(503);
    expect(await ninth.json()).toEqual({ error: "busy" });
    release();
    expect((await Promise.all(running)).map((response) => response.status)).toEqual(Array(KYC_UPLOAD_SLOTS).fill(201));
    expect((await send(staffQuery())).status).toBe(201);
  });

  it("lets a customer upload to their own record at most 20 times an hour", async () => {
    const { send, kyc } = setupUpload(IDS.multi);
    const self = `siteId=${IDS.siteC}&type=photo&self=1`;
    const statuses: number[] = [];
    for (let call = 0; call < 21; call += 1) statuses.push((await send(self)).status);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(201));
    expect(statuses[20]).toBe(429);
    expect(kyc.uploads[0]?.target).toEqual({ kind: "self" });
    expect(kyc.files.upload).toHaveBeenCalledTimes(20);
  });

  it("keeps self uploads for customers: staff get no_permission", async () => {
    const { send } = setupUpload(IDS.staffA);
    const response = await send(`siteId=${IDS.siteA}&type=photo&self=1`);
    expect(response.status).toBe(403);
  });
});

describe("GET /files/:id for a KYC photo (spec 0017, AC-6, AC-7)", () => {
  const KYC_FILE = {
    id: FILE,
    key: `${IDS.t1}/_/kyc_document/${FILE}.bin`,
    kind: "kyc_document",
    size: 999,
    mime: "image/jpeg",
    sha256: "0".repeat(64),
    tenantId: IDS.t1,
    siteId: null,
    createdBy: IDS.staffA,
    createdAt: new Date("2026-12-01T05:00:00Z"),
  };

  function setupView(userId: string, { failingEvents = false } = {}) {
    const world = memoryAccessWorld();
    const events = fakeEventDatabase({ failing: failingEvents });
    const db = {
      ...events.db,
      $queryRaw: events.db.$queryRaw,
      kycDocument: {
        findFirst: vi.fn(async () => ({
          kycRecordId: RECORD,
          type: "aadhaar_front",
          kycRecord: { kind: "buyer", customerId: "customer-1" },
        })),
      },
      customer: { findFirst: vi.fn(async () => ({ userId: "someone-else" })) },
    };
    const resolver = createAccessResolver({ db: db as unknown as Database, source: world.source });
    const kyc = fakeKycFiles();
    const live = memoryLive();
    const files = { findById: vi.fn(async () => KYC_FILE), openStream: vi.fn() };
    auth.api.getSession.mockResolvedValue(sessionFor(userId));
    const { app, log } = mount(
      "/files",
      createFilesRoutes(files as unknown as FilesService, APP_ORIGIN, resolver, {
        files: kyc.files as unknown as KycFiles,
        live: live.live,
      }),
    );
    return { open: () => app.request(`/files/${FILE}`), kyc, live, log, events, files };
  }

  it("serves the decrypted bytes to a builder admin, recording the view first, never cached", async () => {
    const { open, kyc, events } = setupView(IDS.admin1);
    const response = await open();

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("PLAIN-PHOTO-BYTES");
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/jpeg",
      "content-length": String("PLAIN-PHOTO-BYTES".length),
      "content-disposition": 'inline; filename="aadhaar_front.jpg"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    });
    expect(kyc.files.open).toHaveBeenCalledWith(expect.objectContaining({ id: FILE, tenantId: IDS.t1 }), RECORD);
    expect(events.events).toHaveLength(1);
    expect(events.events[0]).toEqual(
      expect.arrayContaining([IDS.t1, null, "kyc_record", RECORD, "kyc.document_viewed", "aadhaar_front", IDS.admin1]),
    );
  });

  it("writes one view event for repeat opens of one slot within 10 minutes", async () => {
    const { open, events } = setupView(IDS.admin1);
    await open();
    await open();
    expect(events.events).toHaveLength(1);
  });

  it("records the first open of a replaced photo inside the 10 minutes (spec 0018, AC-19)", async () => {
    const { open, events, files } = setupView(IDS.admin1);
    await open();
    // Staff replace the photo: the slot is the same, its stored file is new.
    const REPLACED = "01a17293-46c8-7292-99f1-495712c09805";
    files.findById.mockResolvedValue({ ...KYC_FILE, id: REPLACED, key: `${IDS.t1}/_/kyc_document/${REPLACED}.bin` });
    await open();
    await open();
    expect(events.events).toHaveLength(2);
  });

  it("sends nothing when the view cannot be recorded", async () => {
    const { open, kyc, log } = setupView(IDS.admin1, { failingEvents: true });
    const response = await open();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "view_not_recorded" });
    expect(kyc.files.open).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalled();
  });

  it("refuses site staff with an audited denial and no bytes", async () => {
    const { open, kyc, events } = setupView(IDS.staffA);
    const response = await open();
    expect(response.status).toBe(403);
    expect(events.denials).toHaveLength(1);
    expect(events.events).toHaveLength(0);
    expect(kyc.files.open).not.toHaveBeenCalled();
  });

  it("answers 500 and logs the reason when the photo cannot be decrypted", async () => {
    const { open, kyc, log } = setupView(IDS.admin1);
    kyc.files.open.mockRejectedValueOnce(new KycDecryptError(RECORD, "erased"));
    const response = await open();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "decrypt_failed" });
    expect(log.error).toHaveBeenCalledWith(
      expect.any(KycDecryptError),
      expect.objectContaining({ kyc: expect.objectContaining({ recordId: RECORD, reason: "erased" }) }),
    );
  });

  it("logs ids, the document type, and the outcome, never the photo's bytes (AC-19)", async () => {
    const { open, log } = setupView(IDS.admin1);
    await open();
    const logged = JSON.stringify([log.set.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).toContain(RECORD);
    expect(logged).not.toContain("PLAIN-PHOTO-BYTES");
    expect(log.set).toHaveBeenCalledWith({
      kyc: { action: "kyc.document_viewed", recordId: RECORD, docType: "aadhaar_front", outcome: "served" },
    });
  });

  it("warns, with ids only, when a user opens 100 photos in an hour", async () => {
    const { open, live, log } = setupView(IDS.admin1);
    live.counts.set(`kycviews:${IDS.admin1}`, 99);
    await open();
    expect(log.warn).toHaveBeenCalledWith("kyc view tripwire", {
      kyc: { action: "kyc.document_viewed", viewerId: IDS.admin1, views: 100 },
    });
  });
});
