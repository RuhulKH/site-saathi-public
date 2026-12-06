import { Queue, type DefaultJobOptions } from "bullmq";

import type { Valkey } from "./valkey";

export const QUEUE_NAMES = ["holds", "launch", "notifications", "documents", "plans", "maintenance"] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

/** Each queue's concurrency is set by the feature that owns it. */
export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 1000 },
  removeOnComplete: { age: 24 * 60 * 60 },
  removeOnFail: { age: 7 * 24 * 60 * 60 },
};

export const QUEUE_PREFIX = "bull";

export function createQueue(name: QueueName, connection: Valkey) {
  return new Queue(name, {
    connection,
    prefix: QUEUE_PREFIX,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
}

/** What a procedure needs from the queues: enqueue after commit, and cancel a job not started yet (spec 0007). */
export type JobProducer = {
  /**
   * Adds a job under a derived id; a job with that id already in the queue absorbs it. `delayMs` holds
   * it until then (spec 0010: a scheduled price list taking effect).
   */
  add(
    queue: QueueName,
    name: string,
    data: Record<string, unknown>,
    id: string,
    options?: { delayMs?: number },
  ): Promise<void>;
  /** Removes the job if it is still waiting or delayed; true when it did. An active or finished job stays. */
  removeWaiting(queue: QueueName, id: string): Promise<boolean>;
};

export function createJobProducer(connection: Valkey): JobProducer {
  const queues = new Map<QueueName, Queue>();
  const queueOf = (name: QueueName) => {
    let queue = queues.get(name);
    if (!queue) {
      queue = createQueue(name, connection);
      queues.set(name, queue);
    }
    return queue;
  };

  return {
    async add(queue, name, data, id, options) {
      const delay = options?.delayMs === undefined ? {} : { delay: Math.max(0, Math.round(options.delayMs)) };
      await queueOf(queue).add(name, data, { jobId: id, ...delay });
    },
    async removeWaiting(queue, id) {
      const job = await queueOf(queue).getJob(id);
      if (!job) return false;
      const state = await job.getState();
      if (state !== "waiting" && state !== "delayed" && state !== "prioritized") return false;
      await job.remove();
      return true;
    },
  };
}

/**
 * Job ids derive from the entity, so a retry or a double enqueue collapses into one job.
 * BullMQ rejects `:` in custom ids and digit only ids, so parts join with `-`.
 * Example: `jobId("hold", holdId, "expire")` gives `hold-<holdId>-expire`.
 */
export function jobId(...parts: Array<string | number>) {
  const id = parts.join("-");
  if (id.includes(":") || /^\d+$/.test(id)) {
    throw new Error(`Invalid job id: ${id}`);
  }
  return id;
}
