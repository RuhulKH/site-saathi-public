import { ACCESS_CACHE_CONNECTION, createAccessCache } from "@site-saathi/api/access/cache";
import { createAccessResolver } from "@site-saathi/api/access/resolver";
import { postgresAccessSource } from "@site-saathi/api/access/source";
import { createJobProducer } from "@site-saathi/api/lib/jobs";
import { createSiteLive, LIVE_CONNECTION } from "@site-saathi/api/lib/live";
import { LocalDiskFileStore } from "@site-saathi/api/lib/storage/index";
import { createValkeyConnection, logConnectionErrors } from "@site-saathi/api/lib/valkey";
import { createFilesService } from "@site-saathi/api/modules/files/service";
import { createKycFiles } from "@site-saathi/api/modules/kyc/files";
import { createAuth } from "@site-saathi/auth";
import { createPrismaClient } from "@site-saathi/db";
import { log } from "evlog";

import { ENV } from "./env.server";
import { createSiteEventHub } from "./events/hub";
import { kycKeysOrExit } from "./kyc-keyring";

export const db = createPrismaClient(ENV, { poolMax: 20 });
export const auth = createAuth(ENV, db);

const warnConnection = (message: string, fields: Record<string, unknown>) => log.warn({ ...fields, message });

// The server entry connects it and starts the change listener, so tools that import this file stay offline.
export const accessCacheConnection = logConnectionErrors(
  createValkeyConnection(ENV, { ...ACCESS_CACHE_CONNECTION, lazyConnect: true }),
  warnConnection,
);
export const accessCache = createAccessCache({
  origin: postgresAccessSource(db),
  valkey: accessCacheConnection,
  enabled: ENV.ACCESS_CACHE_ENABLED ?? true,
  onWarning: (message, fields) => log.warn({ ...fields, message }),
  onError: (message, fields) => log.error({ ...fields, message }),
});
export const accessResolver = createAccessResolver({
  db,
  source: accessCache.source,
  accessChanged: (userId) => accessCache.bumpVersion(userId),
});

// Spec 0017: the KYC master keys and fingerprint key, parsed once. A bad keyring stops the server here; index.ts then
// checks every key in use before listening. They never enter Valkey, logs, or the database.
export const kycKeys = kycKeysOrExit(ENV);

export const fileStore = new LocalDiskFileStore(ENV.FILES_DIR);
export const files = createFilesService({ db, store: fileStore });
// Spec 0017: KYC uploads and the decrypted reads of KYC files.
export const kycFiles = createKycFiles({ db, store: fileStore, keys: kycKeys });

// Spec 0005: the status snapshot cache, plot events after commit, and the hold rate limit, on their
// own fail fast connection. The server entry connects it, like the access cache's.
export const liveConnection = logConnectionErrors(
  createValkeyConnection(ENV, { ...LIVE_CONNECTION, lazyConnect: true }),
  warnConnection,
);
export const siteLive = createSiteLive({
  valkey: liveConnection,
  onWarning: (message, fields) => log.warn({ ...fields, message }),
});

// Spec 0007: jobs a call starts after commit (preparing an uploaded plan). Connects on first use.
export const jobs = createJobProducer(
  createValkeyConnection(ENV, { lazyConnect: true, connectionName: "server-jobs" }),
);

// Connects on the first subscriber, so tools that import this file (auth:generate) stay offline.
export const siteEvents = createSiteEventHub(
  logConnectionErrors(
    createValkeyConnection(ENV, { lazyConnect: true, connectionName: "server-events" }),
    warnConnection,
  ),
);
