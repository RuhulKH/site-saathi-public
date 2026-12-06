import { trpcServer } from "@hono/trpc-server";
import { appRouter } from "@site-saathi/api/routers/index";
import { initLogger, log } from "evlog";
import type { BetterAuthInstance } from "evlog/better-auth";
import { createFsDrain } from "evlog/fs";
import { evlog } from "evlog/hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { startAccessChangeListener } from "./access/listener";
import { createContext } from "./context";
import { ENV } from "./env.server";
import { createEventsRoutes } from "./routes/events";
import { checkKycKeysOrExit } from "./kyc-keyring";
import { createFilesRoutes } from "./routes/files";
import { createKycRoutes } from "./routes/kyc";
import {
  accessCache,
  accessCacheConnection,
  accessResolver,
  auth,
  db,
  files,
  kycFiles,
  kycKeys,
  liveConnection,
  siteEvents,
  siteLive,
} from "./services";
import type { AppEnv } from "./types";
import { createUserIdentifier } from "./user-identity";

initLogger({
  env: { service: "site-saathi-server" },
});

// Access checks read Postgres until both are up (spec 0004); ioredis keeps retrying the cache connection.
// `bun --hot` runs this file again on every change, so the previous listener and connection stop first.
const hot = globalThis as {
  accessListener?: { stop(): Promise<void> };
  accessCacheConnection?: { disconnect(): void };
  liveConnection?: { disconnect(): void };
};
void hot.accessListener?.stop();
hot.accessCacheConnection?.disconnect();
hot.liveConnection?.disconnect();
accessCacheConnection.connect().catch((error: unknown) => {
  log.warn({
    message: "access cache not connected yet",
    access: { cache: { error: error instanceof Error ? error.message : String(error) } },
  });
});
hot.accessCacheConnection = accessCacheConnection;
// Until it is up, snapshots read Postgres, events wait for the next refetch, and the hold limit lets calls through.
liveConnection.connect().catch((error: unknown) => {
  log.warn({
    message: "live connection not connected yet",
    live: { error: error instanceof Error ? error.message : String(error) },
  });
});
hot.liveConnection = liveConnection;
hot.accessListener = startAccessChangeListener({
  databaseUrl: ENV.DATABASE_URL,
  cache: accessCache,
  hub: siteEvents,
  log: { warn: (fields) => log.warn(fields), error: (fields) => log.error(fields) },
});

// Spec 0017, AC-18: every master key a stored KYC data key uses must be in the keyring and unwrap, or the server stops
// before it listens.
await checkKycKeysOrExit(db, kycKeys);

const identifyUser = createUserIdentifier(auth as BetterAuthInstance);

/** Above the 2 MB draft cap (MAX_DOC_BYTES) plus the request's other fields and encoding. */
const TRPC_BODY_MAX_BYTES = 3 * 1024 * 1024;

const app = new Hono<AppEnv>();

app.use(evlog({ drain: process.env.NODE_ENV === "production" ? undefined : createFsDrain() }));
app.use("*", async (c, next) => {
  await identifyUser(c.get("log"), c.req.raw.headers, c.req.path);
  await next();
});

// Every environment serves one origin behind Caddy, so there is no CORS middleware.
app.on(["POST", "GET"], "/api/auth/*", async (c) => auth.handler(c.req.raw));

// Spec 0007: the map editor saves its whole draft (capped at 2 MB, refused as `doc_too_large` by the
// procedure). A body past 3 MB is answered 413 here instead of being read, and the editor reads a 413
// as that same refusal.
app.use(
  "/trpc/*",
  bodyLimit({ maxSize: TRPC_BODY_MAX_BYTES, onError: (c) => c.json({ error: "doc_too_large" }, 413) }),
);

app.use(
  "/trpc/*",
  trpcServer({
    endpoint: "/trpc",
    router: appRouter,
    createContext: (_opts, context) => {
      return createContext({ context });
    },
  }),
);

app.route("/events", createEventsRoutes(siteEvents, accessResolver));
app.route("/files", createFilesRoutes(files, ENV.CORS_ORIGIN, accessResolver, { files: kycFiles, live: siteLive }));
app.route("/kyc", createKycRoutes({ kycFiles, resolver: accessResolver, live: siteLive, appOrigin: ENV.CORS_ORIGIN }));

app.get("/health", (c) => {
  return c.text("OK");
});

export default {
  port: ENV.PORT,
  fetch: app.fetch,
};
