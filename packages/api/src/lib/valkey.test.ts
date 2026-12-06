import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createValkeyConnection, logConnectionErrors, type Valkey } from "./valkey";

function fakeConnection(connectionName: string) {
  return Object.assign(new EventEmitter(), { options: { connectionName } }) as unknown as Valkey;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("logConnectionErrors", () => {
  it("keeps ioredis from printing a raw stack for each failed reconnect, logging a warning instead", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const onWarning = vi.fn();
    // Nothing listens on port 1, so the connect is refused at once.
    const connection = logConnectionErrors(
      createValkeyConnection(
        { VALKEY_URL: "redis://127.0.0.1:1" },
        { lazyConnect: true, connectionName: "test", enableOfflineQueue: false, maxRetriesPerRequest: 0 },
      ),
      onWarning,
    );

    await connection.connect().catch(() => {});
    connection.disconnect();

    expect(printed).not.toHaveBeenCalled();
    expect(onWarning).toHaveBeenCalledWith("valkey connection error", {
      valkey: { connection: "test", error: expect.stringContaining("ECONNREFUSED") },
    });
  });

  it("warns at most once a minute while the connection keeps failing", () => {
    vi.useFakeTimers();
    const onWarning = vi.fn();
    const connection = logConnectionErrors(fakeConnection("server-live"), onWarning);

    connection.emit("error", new Error("connect ECONNREFUSED"));
    connection.emit("error", new Error("connect ECONNREFUSED"));
    expect(onWarning).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    connection.emit("error", new Error("read ECONNRESET"));

    expect(onWarning).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenLastCalledWith("valkey connection error", {
      valkey: { connection: "server-live", error: "read ECONNRESET" },
    });
  });
});
