// Working example for PDFs (spec 0001, AC-6): the worker renders a sample receipt through
// Gotenberg and saves it through the file store. Needs the worker running.
// Usage, from apps/worker: bun run render-sample-pdf
import { QUEUE_PREFIX } from "@site-saathi/api/lib/jobs";
import { QueueEvents } from "bullmq";

import { DOCUMENT_JOBS, type SamplePdfData } from "../src/jobs";
import { createProducerQueue, createWorkerConnection } from "../src/services";

const queue = createProducerQueue("documents");
const events = new QueueEvents("documents", {
  connection: createWorkerConnection("dev-script-events"),
  prefix: QUEUE_PREFIX,
});
await events.waitUntilReady();

const job = await queue.add(DOCUMENT_JOBS.samplePdf, {
  requestedAt: new Date().toISOString(),
} satisfies SamplePdfData);
const result = (await job.waitUntilFinished(events, 60_000)) as { fileId: string };
console.log(`Rendered sample PDF: file ${result.fileId}`);
console.log(`Open it signed in at /files/${result.fileId}`);

await events.close();
await queue.close();
process.exit(0);
