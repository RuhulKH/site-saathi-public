// Tuning aid for plan detection (spec 0008): runs `/detect` for a map version that already has its background,
// builds the draft without writing it, and prints the report counts. Needs the worker running.
// Usage, from apps/worker: bun run detect-plan <layoutMapId>
import { QUEUE_PREFIX } from "@site-saathi/api/lib/jobs";
import { QueueEvents } from "bullmq";

import { PLAN_JOBS, type DetectPlanData } from "../src/jobs";
import { createProducerQueue, createWorkerConnection } from "../src/services";

const layoutMapId = process.argv[2];
if (!layoutMapId) {
  console.error("Usage: bun run detect-plan <layoutMapId> (a version past its background, from the map page's draft)");
  process.exit(1);
}

const queue = createProducerQueue("plans");
const events = new QueueEvents("plans", {
  connection: createWorkerConnection("dev-script-events"),
  prefix: QUEUE_PREFIX,
});
await events.waitUntilReady();

const job = await queue.add(PLAN_JOBS.detect, { layoutMapId } satisfies DetectPlanData, { attempts: 1 });
const report = await job.waitUntilFinished(events, 6 * 60_000);
console.log(JSON.stringify(report, null, 2));

await events.close();
await queue.close();
process.exit(0);
