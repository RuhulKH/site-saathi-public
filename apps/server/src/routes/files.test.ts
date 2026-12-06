import { createAccessResolver } from "@site-saathi/api/access/resolver";
import type { Database } from "@site-saathi/db";
import { FileRejectedError, type FilesService } from "@site-saathi/api/modules/files/service";
import type { KycFiles } from "@site-saathi/api/modules/kyc/files";
import { sessionFor } from "@site-saathi/api/test/access-world";
import { IDS, memoryAccessWorld, NO_DATABASE } from "@site-saathi/api/test/memory-access";
import { memoryLive } from "@site-saathi/api/test/memory-live";
import { describe, expect, it, vi } from "vitest";

import { mount } from "../test/fakes";
import { createFilesRoutes } from "./files";

const auth = vi.hoisted(() => ({ api: { getSession: vi.fn() } }));
vi.mock("../services", () => ({ auth }));

/** No KYC file in these tests (spec 0017 has its own route tests). */
const NO_KYC = { files: {} as KycFiles, live: memoryLive().live };

const APP_ORIGIN = "http://app.test";
const PLAN_BYTES = new TextEncoder().encode("layout plan bytes");
const NEW_FILE_ID = "10000000-0000-4000-8000-0000000000f0";

type StoredFile = {
  id: string;
  key: string;
  kind: string;
  size: number;
  mime: string;
  tenantId: string | null;
  siteId: string | null;
  createdBy: string | null;
};

const fileId = (n: number) => `10000000-0000-4000-8000-0000000000f${n}`;

const FILES: Record<string, StoredFile> = {
  planOnA: {
    id: fileId(1),
    key: `layout_plan/${fileId(1)}.png`,
    kind: "layout_plan",
    size: 7,
    mime: "image/png",
    tenantId: IDS.t1,
    siteId: IDS.siteA,
    createdBy: IDS.admin1,
  },
  planOnGone: {
    id: fileId(2),
    key: `layout_plan/${fileId(2)}.pdf`,
    kind: "layout_plan",
    size: 7,
    mime: "application/pdf",
    tenantId: IDS.t1,
    siteId: IDS.siteGone,
    createdBy: IDS.admin1,
  },
  untenanted: {
    id: fileId(3),
    key: `layout_plan/${fileId(3)}.png`,
    kind: "layout_plan",
    size: 7,
    mime: "image/png",
    tenantId: null,
    siteId: null,
    createdBy: IDS.staffA,
  },
  /** The site's published map preview (spec 0009). */
  previewOnA: {
    id: fileId(5),
    key: `map_preview/${fileId(5)}.webp`,
    kind: "map_preview",
    size: 7,
    mime: "image/webp",
    tenantId: IDS.t1,
    siteId: IDS.siteA,
    createdBy: null,
  },
  tenantOnly: {
    id: fileId(4),
    key: `layout_plan/${fileId(4)}.png`,
    kind: "layout_plan",
    size: 7,
    mime: "image/png",
    tenantId: IDS.t1,
    siteId: null,
    createdBy: IDS.admin1,
  },
};

/** The file store and its table: records what an upload received and serves the rows above. */
function fakeFiles() {
  const received: { input: Parameters<FilesService["saveUpload"]>[0]; bytes: Buffer }[] = [];
  const service = {
    saveUpload: vi.fn(async (input: Parameters<FilesService["saveUpload"]>[0]) => {
      const chunks: Buffer[] = [];
      for await (const chunk of input.source) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      received.push({ input, bytes });
      return {
        id: NEW_FILE_ID,
        kind: input.kind,
        size: bytes.length,
        mime: "image/png",
        sha256: "a".repeat(64),
        createdAt: new Date("2026-10-25T10:00:00.000Z"),
      };
    }),
    findById: vi.fn(async (id: string) => Object.values(FILES).find((file) => file.id === id) ?? null),
    openStream: vi.fn(async () => new Response("PNGDATA").body!),
  };
  return { service, received };
}

function setup(userId: string | null) {
  const world = memoryAccessWorld();
  const resolver = createAccessResolver({ db: NO_DATABASE, source: world.source });
  const files = fakeFiles();
  auth.api.getSession.mockResolvedValue(userId ? sessionFor(userId) : null);
  const { app, log } = mount(
    "/files",
    createFilesRoutes(files.service as unknown as FilesService, APP_ORIGIN, resolver, NO_KYC),
  );

  const upload = (query: string, { origin = APP_ORIGIN, field = "file" }: { origin?: string; field?: string } = {}) => {
    const form = new FormData();
    form.append(field, new Blob([PLAN_BYTES], { type: "image/png" }), "plan.png");
    return app.request(`/files?${query}`, { method: "POST", body: form, headers: { origin } });
  };
  const download = (id: string) => app.request(`/files/${id}`);
  return { world, files, log, upload, download };
}

const uploadQuery = (siteId: string = IDS.siteA) => `kind=layout_plan&siteId=${siteId}`;

describe("POST /files (AC-21)", () => {
  it("answers 401 without a session", async () => {
    const { upload, files } = setup(null);

    const response = await upload(uploadQuery());

    expect(response.status).toBe(401);
    expect(files.service.saveUpload).not.toHaveBeenCalled();
  });

  it("stores a builder admin's layout plan under the site and its tenant, and answers 201", async () => {
    const { upload, files } = setup(IDS.admin1);

    const response = await upload(uploadQuery());

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: NEW_FILE_ID,
      kind: "layout_plan",
      size: PLAN_BYTES.length,
      mime: "image/png",
      sha256: "a".repeat(64),
      createdAt: "2026-10-25T10:00:00.000Z",
    });
    expect(files.received).toHaveLength(1);
    expect(files.received[0]!.input).toMatchObject({
      kind: "layout_plan",
      createdBy: IDS.admin1,
      tenantId: IDS.t1,
      siteId: IDS.siteA,
    });
    expect(files.received[0]!.bytes.equals(Buffer.from(PLAN_BYTES))).toBe(true);
  });

  // covers: spec 0006 AC-5
  it("attributes the upload's stored_file row to the session user, with action file.upload and the request id", async () => {
    // One at a time: each setup points the shared session mock at its own user.
    const admin = setup(IDS.admin1);
    expect((await admin.upload(uploadQuery())).status).toBe(201);
    const superAdmin = setup(IDS.superAdmin);
    expect((await superAdmin.upload(uploadQuery())).status).toBe(201);

    expect(admin.files.received[0]!.input.audit).toEqual({
      actorType: "user",
      actorId: IDS.admin1,
      superAdmin: false,
      action: "file.upload",
      requestId: "request-test",
    });
    expect(superAdmin.files.received[0]!.input.audit).toMatchObject({
      actorId: IDS.superAdmin,
      superAdmin: true,
      action: "file.upload",
    });
  });

  it("takes the tenant from the site, whatever tenant the request names", async () => {
    const { upload, files } = setup(IDS.admin1);

    await upload(`${uploadQuery(IDS.siteB)}&tenantId=${IDS.t2}`);

    expect(files.received[0]!.input).toMatchObject({ tenantId: IDS.t1, siteId: IDS.siteB });
  });

  it("refuses staff, who may not edit the site, with 403 no_permission before reading the file", async () => {
    const { upload, files, log } = setup(IDS.staffA);

    const response = await upload(uploadQuery());

    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "no_permission" }]);
    expect(files.service.saveUpload).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith("access denied", {
      access: {
        denied: {
          userId: IDS.staffA,
          siteId: IDS.siteA,
          tenantId: IDS.t1,
          action: "site.edit",
          reason: "no_permission",
        },
      },
    });
  });

  // covers: AC-1, AC-2
  it("refuses a builder admin uploading to another tenant's site with 403 no_role_on_site", async () => {
    const { upload, files } = setup(IDS.admin2);

    const response = await upload(uploadQuery(IDS.siteA));

    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "no_role_on_site" }]);
    expect(files.service.saveUpload).not.toHaveBeenCalled();
  });

  it.each([
    ["without a siteId", "kind=layout_plan", "invalid_site_id"],
    ["with a malformed siteId", "kind=layout_plan&siteId=not-a-site", "invalid_site_id"],
    ["for an unknown kind", `kind=selfie&siteId=${IDS.siteA}`, "invalid_kind"],
    ["for a kind nobody uploads", `kind=document&siteId=${IDS.siteA}`, "invalid_kind"],
  ])("answers 400 %s", async (_case, query, error) => {
    const { upload, files } = setup(IDS.admin1);

    const response = await upload(query);

    expect([response.status, await response.json()]).toEqual([400, { error }]);
    expect(files.service.saveUpload).not.toHaveBeenCalled();
  });

  it("answers 404 for a site that does not exist or was soft deleted", async () => {
    const { upload } = setup(IDS.admin1);

    expect((await upload(uploadQuery(IDS.unknown))).status).toBe(404);
    expect((await upload(uploadQuery(IDS.siteGone))).status).toBe(404);
  });

  it("refuses a form posted from another origin", async () => {
    const { upload, files } = setup(IDS.admin1);

    const response = await upload(uploadQuery(), { origin: "http://evil.test" });

    expect(response.status).toBe(403);
    expect(files.service.saveUpload).not.toHaveBeenCalled();
  });

  it("answers 400 missing_file when the form has no file field", async () => {
    const { upload } = setup(IDS.admin1);

    const response = await upload(uploadQuery(), { field: "attachment" });

    expect([response.status, await response.json()]).toEqual([400, { error: "missing_file" }]);
  });

  it.each([
    ["too_large", 413],
    ["unsupported_type", 415],
    ["empty", 400],
  ] as const)("answers %s from the file store with %i", async (reason, status) => {
    const { upload, files } = setup(IDS.admin1);
    files.service.saveUpload.mockRejectedValueOnce(new FileRejectedError(reason, "rejected"));

    const response = await upload(uploadQuery());

    expect([response.status, await response.json()]).toEqual([status, { error: reason }]);
  });
});

describe("GET /files/:id (AC-21)", () => {
  it("serves a site file to someone holding the kind's view action on that site, inline and uncached by proxies", async () => {
    const { download } = setup(IDS.admin1);

    const response = await download(FILES.planOnA!.id);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("PNGDATA");
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/png",
      "content-disposition": `inline; filename="layout_plan-${FILES.planOnA!.id}.png"`,
      "cache-control": "private",
      "x-content-type-options": "nosniff",
    });
  });

  // Spec 0007, AC-21: the uploaded plan is admin only, so site staff no longer read it.
  it("refuses a layout plan to site staff on its site, since plans need site.edit", async () => {
    const { download, files } = setup(IDS.staffA);

    const response = await download(FILES.planOnA!.id);

    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "no_permission" }]);
    expect(files.service.openStream).not.toHaveBeenCalled();
  });

  // covers: AC-1
  it("refuses someone with no role on the file's site with 403", async () => {
    const { download, files } = setup(IDS.admin2);

    const response = await download(FILES.planOnA!.id);

    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "no_role_on_site" }]);
    expect(files.service.openStream).not.toHaveBeenCalled();
  });

  it("answers 404 for a file on a soft deleted site", async () => {
    const { download } = setup(IDS.admin1);

    expect((await download(FILES.planOnGone!.id)).status).toBe(404);
  });

  it("answers 404 for an unknown id, and does not look up a malformed one", async () => {
    const { download, files } = setup(IDS.admin1);

    expect((await download(IDS.unknown)).status).toBe(404);
    expect((await download("..%2Fsecrets")).status).toBe(404);
    expect(files.service.findById).toHaveBeenCalledTimes(1);
  });

  it("lets only the uploader or the super admin read a file with no tenant, marking the super admin's read", async () => {
    const uploader = setup(IDS.staffA);
    expect((await uploader.download(FILES.untenanted!.id)).status).toBe(200);

    const other = setup(IDS.admin1);
    const refused = await other.download(FILES.untenanted!.id);
    expect([refused.status, await refused.json()]).toEqual([403, { error: "forbidden", reason: "no_permission" }]);

    const superAdmin = setup(IDS.superAdmin);
    expect((await superAdmin.download(FILES.untenanted!.id)).status).toBe(200);
    expect(superAdmin.log.set).toHaveBeenCalledWith({
      access: { superAdmin: { userId: IDS.superAdmin, tenantId: null, siteId: null, action: "file.view" } },
    });
  });

  it("lets only the tenant's builder admins read a tenant file with no site", async () => {
    expect((await setup(IDS.admin1).download(FILES.tenantOnly!.id)).status).toBe(200);

    const staff = await setup(IDS.staffA).download(FILES.tenantOnly!.id);
    expect([staff.status, await staff.json()]).toEqual([403, { error: "forbidden", reason: "no_role_on_tenant" }]);
  });
});

describe("GET /files/:id for a map preview (spec 0009, AC-14)", () => {
  /** The plan rule's two reads: the published version that holds the preview, and the site's switch. */
  function setupPreview(userId: string, showPlan: boolean) {
    const world = memoryAccessWorld();
    const db = {
      layoutMap: { findMany: vi.fn(async () => [{ status: "published" }]) },
      site: { findFirst: vi.fn(async () => ({ showPlan })) },
    };
    const resolver = createAccessResolver({ db: db as unknown as Database, source: world.source });
    const files = fakeFiles();
    auth.api.getSession.mockResolvedValue(sessionFor(userId));
    const { app } = mount(
      "/files",
      createFilesRoutes(files.service as unknown as FilesService, APP_ORIGIN, resolver, NO_KYC),
    );
    const download = (headers: Record<string, string> = {}) =>
      app.request(`/files/${FILES.previewOnA!.id}`, { headers });
    return { download, files, db };
  }
  const ETAG = `"${fileId(5)}"`;

  it("sends the preview checked on every use: private, no-cache, with an ETag", async () => {
    const { download } = setupPreview(IDS.brokerAndCustomer, true);

    const response = await download();

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/webp",
      "cache-control": "private, no-cache",
      etag: ETAG,
    });
  });

  it("answers a matching ETag with 304 and no body, once the check has passed", async () => {
    const { download, files, db } = setupPreview(IDS.brokerAndCustomer, true);

    const response = await download({ "if-none-match": ETAG });

    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
    expect(files.service.openStream).not.toHaveBeenCalled();
    expect(db.site.findFirst).toHaveBeenCalled();
  });

  it("refuses customers and brokers once the switch is off, a matching ETag or not, and keeps serving the team", async () => {
    const outsider = setupPreview(IDS.brokerAndCustomer, false);
    const asked: Record<string, string>[] = [{}, { "if-none-match": ETAG }];
    for (const headers of asked) {
      const response = await outsider.download(headers);
      expect([response.status, await response.json()]).toEqual([403, { error: "forbidden", reason: "no_permission" }]);
    }
    expect(outsider.files.service.openStream).not.toHaveBeenCalled();

    const staff = setupPreview(IDS.staffA, false);
    expect((await staff.download()).status).toBe(200);
  });
});
