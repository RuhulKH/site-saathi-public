import { Redis, type RedisOptions } from "ioredis";

export type ValkeyConfig = {
  VALKEY_URL: string;
};

/**
 * ioredis is used for both BullMQ and pub/sub (BullMQ requires it).
 * BullMQ worker connections must pass `maxRetriesPerRequest: null`.
 */
export function createValkeyConnection(env: ValkeyConfig, options: RedisOptions = {}) {
  return new Redis(env.VALKEY_URL, options);
}

const CONNECTION_WARNING_INTERVAL_MS = 60_000;

/**
 * Logs a connection's errors at most once a minute and returns the connection. Without an `error`
 * listener, ioredis prints a raw stack trace for every failed reconnect, which floods the logs while
 * Valkey is down. BullMQ adds its own listener to the connections it is given.
 */
export function logConnectionErrors(
  connection: Valkey,
  onWarning: (message: string, fields: Record<string, unknown>) => void,
): Valkey {
  let lastAt = 0;
  connection.on("error", (error: unknown) => {
    const now = Date.now();
    if (now - lastAt < CONNECTION_WARNING_INTERVAL_MS) return;
    lastAt = now;
    onWarning("valkey connection error", {
      valkey: {
        connection: connection.options.connectionName,
        error: error instanceof Error ? error.message : String(error),
      },
    });
  });
  return connection;
}

export type Valkey = Redis;
