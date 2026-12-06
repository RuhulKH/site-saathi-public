import type { JobProducer, QueueName } from "../lib/jobs";

/** A JobProducer held in memory: tests read `added` and `removed` to check what a call enqueued or cancelled. */
export function memoryJobs() {
  const added: {
    queue: QueueName;
    name: string;
    data: Record<string, unknown>;
    id: string;
    delayMs?: number | undefined;
  }[] = [];
  const removed: { queue: QueueName; id: string }[] = [];

  const jobs: JobProducer = {
    async add(queue, name, data, id, options) {
      if (!added.some((job) => job.queue === queue && job.id === id)) {
        added.push({ queue, name, data, id, ...(options?.delayMs === undefined ? {} : { delayMs: options.delayMs }) });
      }
    },
    async removeWaiting(queue, id) {
      const index = added.findIndex((job) => job.queue === queue && job.id === id);
      if (index === -1) return false;
      added.splice(index, 1);
      removed.push({ queue, id });
      return true;
    },
  };

  return { jobs, added, removed };
}
