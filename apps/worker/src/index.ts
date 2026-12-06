import { QUEUE_PREFIX } from "@site-saathi/api/lib/jobs";
import { Worker } from "bullmq";
import { initLogger, log } from "evlog";
import { createFsDrain } from "evlog/fs";

import { MAINTENANCE_JOBS, MAINTENANCE_SCHEDULERS } from "./jobs";
import { processDocuments } from "./processors/documents";
import { processHolds } from "./processors/holds";
import { processMaintenance } from "./processors/maintenance";
import { processPlans } from "./processors/plans";
import { withJobLogger } from "./processors/run";
import { createProducerQueue, createWorkerConnection, db } from "./services";

initLogger({
  env: { service: "site-saathi-worker" },
  drain: process.env.NODE_ENV === "production" ? undefined : createFsDrain(),
});

// Concurrency per queue belongs to the feature that owns it; these are the starting values.
const workers = [
  new Worker("maintenance", withJobLogger("maintenance", processMaintenance), {
    connection: createWorkerConnection("worker-maintenance"),
    prefix: QUEUE_PREFIX,
    concurrency: 1,
  }),
  new Worker("documents", withJobLogger("documents", processDocuments), {
    connection: createWorkerConnection("worker-documents"),
    prefix: QUEUE_PREFIX,
    concurrency: 2,
  }),
  new Worker("plans", withJobLogger("plans", processPlans), {
    connection: createWorkerConnection("worker-plans"),
    prefix: QUEUE_PREFIX,
    concurrency: 1,
  }),
  // Spec 0016: each hold ends at its deadline; four at once, so a launch day wave of deadlines does not queue up.
  new Worker("holds", withJobLogger("holds", processHolds), {
    connection: createWorkerConnection("worker-holds"),
    prefix: QUEUE_PREFIX,
    concurrency: 4,
  }),
];

for (const worker of workers) {
  worker.on("error", (error) => log.error("worker", `${worker.name}: ${error.message}`));
}

const maintenance = createProducerQueue("maintenance");
await maintenance.upsertJobScheduler(
  MAINTENANCE_SCHEDULERS.sweep.id,
  { every: MAINTENANCE_SCHEDULERS.sweep.everyMs },
  { name: MAINTENANCE_JOBS.sweep },
);
await maintenance.upsertJobScheduler(
  MAINTENANCE_SCHEDULERS.orphanFiles.id,
  { every: MAINTENANCE_SCHEDULERS.orphanFiles.everyMs },
  { name: MAINTENANCE_JOBS.orphanFiles },
);
await maintenance.upsertJobScheduler(
  MAINTENANCE_SCHEDULERS.auditExport.id,
  { every: MAINTENANCE_SCHEDULERS.auditExport.everyMs },
  // A failed run is simply the next run's work; retries would only crowd the queue.
  { name: MAINTENANCE_JOBS.auditExport, opts: { attempts: 1 } },
);
await maintenance.upsertJobScheduler(
  MAINTENANCE_SCHEDULERS.auditVerify.id,
  { pattern: MAINTENANCE_SCHEDULERS.auditVerify.pattern, tz: MAINTENANCE_SCHEDULERS.auditVerify.tz },
  { name: MAINTENANCE_JOBS.auditVerify, opts: { attempts: 1 } },
);

log.info("worker", `started: ${workers.map((worker) => worker.name).join(", ")}`);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("worker", `${signal} received, finishing active jobs`);
  await Promise.all(workers.map((worker) => worker.close()));
  await maintenance.close();
  await db.$disconnect();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
