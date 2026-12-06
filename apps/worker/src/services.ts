import { resolve } from "node:path";

import { createJobProducer, createQueue, type QueueName } from "@site-saathi/api/lib/jobs";
import { LocalDiskFileStore } from "@site-saathi/api/lib/storage/index";
import { createValkeyConnection, logConnectionErrors } from "@site-saathi/api/lib/valkey";
import { createGotenbergClient } from "@site-saathi/api/modules/documents/gotenberg";
import { createFilesService } from "@site-saathi/api/modules/files/service";
import { createPlanProcessorClient } from "@site-saathi/api/modules/plans/processor-client";
import { createPrismaClient } from "@site-saathi/db";
import { log } from "evlog";

import { ENV } from "./env.server";

export const db = createPrismaClient(ENV, { poolMax: 10 });

/** The hash chained audit file's folder (spec 0006), resolved from the worker's folder in dev. */
export const auditDir = resolve(ENV.AUDIT_DIR);

export const fileStore = new LocalDiskFileStore(ENV.FILES_DIR);
export const files = createFilesService({ db, store: fileStore });

export const gotenberg = createGotenbergClient(ENV);
export const planProcessor = createPlanProcessorClient(ENV);

/** BullMQ worker connections must not limit retries per request. */
export function createWorkerConnection(name: string) {
  return createValkeyConnection(ENV, { maxRetriesPerRequest: null, connectionName: name });
}

export function createProducerQueue(name: QueueName) {
  return createQueue(name, createValkeyConnection(ENV, { connectionName: `producer-${name}` }));
}

export function createPublisher() {
  return createValkeyConnection(ENV, { connectionName: "publisher" });
}

/** Site events from jobs (spec 0007's `map.draft_changed`). Connects on the first publish. */
export const publisher = logConnectionErrors(
  createValkeyConnection(ENV, { connectionName: "worker-publisher", lazyConnect: true }),
  (message, fields) => log.warn({ ...fields, message }),
);

/** The `plans` queue, for the sweeper to enqueue a lost plan preparation again (spec 0007). */
export const plansQueue = createProducerQueue("plans");

/** Jobs the sweeper adds again by their derived ids: each hold due soon gets its `holds.expire` job (spec 0016). */
export const sweepJobs = createJobProducer(createValkeyConnection(ENV, { connectionName: "producer-sweep" }));
