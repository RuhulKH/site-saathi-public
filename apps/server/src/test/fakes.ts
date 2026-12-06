import { EventEmitter } from "node:events";

import type { Valkey } from "@site-saathi/api/lib/valkey";
import type { Database } from "@site-saathi/db";
import { Hono } from "hono";
import { vi } from "vitest";

import type { AppEnv } from "../types";

/** The pub/sub side of Valkey the hub uses: subscribe, unsubscribe, and the `message` and `ready` events. */
export class FakeSubscriber extends EventEmitter {
  channels = new Set<string>();

  subscribe = vi.fn(async (channel: string) => {
    this.channels.add(channel);
    return this.channels.size;
  });

  unsubscribe = vi.fn(async (channel: string) => {
    this.channels.delete(channel);
    return this.channels.size;
  });

  asValkey() {
    return this as unknown as Valkey;
  }
}

/**
 * The request's evlog wide event, recording what the access layer writes to it. `set` merges into
 * its context, as evlog's does, so a request id set once is read back.
 */
export function fakeRequestLog(context: Record<string, unknown> = { requestId: "request-test" }) {
  const fields = { ...context };
  return {
    set: vi.fn((more: Record<string, unknown>) => {
      Object.assign(fields, more);
    }),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    getContext: vi.fn(() => fields),
    audit: { deny: vi.fn() },
  };
}

/**
 * The unscoped client as far as audit events reach it (spec 0006): records each
 * `audit_record_event` call's values in `events` and each `audit_record_denial` call's in `denials`
 * (every denial `recorded`), or fails every one when `failing` is set.
 */
export function fakeEventDatabase({ failing = false }: { failing?: boolean } = {}) {
  const events: unknown[][] = [];
  const denials: unknown[][] = [];
  const $queryRaw = vi.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
    const denial = sql.join("?").includes("audit_record_denial");
    if (failing) throw new Error(`${denial ? "audit_record_denial" : "audit_record_event"} failed`);
    if (denial) {
      denials.push(values);
      return [{ result: "recorded", cap: null }];
    }
    events.push(values);
    return [{ id: `event-${events.length}` }];
  });
  return { db: { $queryRaw } as unknown as Database, events, denials };
}

/**
 * Mounts routes the way index.ts does, with a recording log in place of evlog's middleware;
 * `context` is what that middleware would have put on the wide event.
 */
export function mount(path: string, routes: Hono<AppEnv>, context?: Record<string, unknown>) {
  const log = fakeRequestLog(context);
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    c.set("log", log as unknown as AppEnv["Variables"]["log"]);
    await next();
  });
  app.route(path, routes);
  return { app, log };
}
