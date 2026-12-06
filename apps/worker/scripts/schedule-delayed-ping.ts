// Working example for delayed jobs (spec 0001, AC-5): schedules `dev:delayed-ping` 10 seconds out.
// The running worker logs how late it fired (`ping.lateMs`).
// Usage, from apps/worker: bun run schedule-delayed-ping [delayMs]
import { jobId } from "@site-saathi/api/lib/jobs";

import { MAINTENANCE_JOBS, type DelayedPingData } from "../src/jobs";
import { createProducerQueue } from "../src/services";

const delayMs = Number(process.argv[2] ?? 10_000);
const dueAt = new Date(Date.now() + delayMs).toISOString();

const queue = createProducerQueue("maintenance");
const job = await queue.add(MAINTENANCE_JOBS.delayedPing, { dueAt } satisfies DelayedPingData, {
  delay: delayMs,
  jobId: jobId("dev", "delayed-ping", Date.now()),
});
console.log(`Scheduled ${job.name} (${job.id}), due at ${dueAt}`);
await queue.close();
process.exit(0);
