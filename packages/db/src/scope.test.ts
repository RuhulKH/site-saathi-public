import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { AuditContext } from "./audit";
import type { Database } from "./index";
import { createAuditedClient, RELATIONS, ScopeError } from "./scope";

type RuntimeModel = { fields: { name: string; kind: string; type: string }[] };

/** The data model the generated client carries, read from its source (Prisma 7 does not export it). */
function generatedRelations(): Record<string, Record<string, string>> {
  const source = readFileSync(new URL("../prisma/generated/internal/class.ts", import.meta.url), "utf8");
  const literal = /config\.runtimeDataModel = JSON\.parse\(("(?:[^"\\]|\\.)*")\)/.exec(source)?.[1];
  if (!literal) throw new Error("runtimeDataModel not found in the generated client");
  const { models } = JSON.parse(JSON.parse(literal) as string) as { models: Record<string, RuntimeModel> };
  return Object.fromEntries(
    Object.entries(models).map(([model, { fields }]) => [
      model,
      Object.fromEntries(fields.filter((field) => field.kind === "object").map((field) => [field.name, field.type])),
    ]),
  );
}

describe("the scoped client's relation table", () => {
  it("lists every relation of every model in the schema, so the nested read check walks them all", () => {
    expect(RELATIONS).toEqual(generatedRelations());
  });
});

const READ_OPS = ["findMany", "findFirst", "findUnique", "count"] as const;
const WRITE_OPS = [
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
] as const;
const RAW_SQL = ["$executeRaw", "$executeRawUnsafe", "$queryRaw", "$queryRawUnsafe"] as const;

const AUDIT: AuditContext = {
  actorType: "user",
  actorId: "user-1",
  superAdmin: false,
  action: "site.edit",
  requestId: "request-1",
};

/**
 * A client that records every call that reaches it, in order. Its transaction records too, and
 * names the statement that sets the audit context.
 */
function recordingClient() {
  const calls: string[] = [];
  const model = (name: string) =>
    Object.fromEntries(
      [...READ_OPS, ...WRITE_OPS].map((op) => [
        op,
        vi.fn(async (_args?: unknown) => (calls.push(`${name}.${op}`), [])),
      ]),
    );
  const contexts: unknown[][] = [];
  const tx = {
    plot: model("tx.plot"),
    $executeRaw: vi.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join("").includes("set_config")) {
        contexts.push(values);
        calls.push("set audit context");
      } else {
        calls.push("tx.$executeRaw");
      }
      return 1;
    }),
  };
  const client = {
    plot: model("plot"),
    user: model("user"),
    auditEvent: model("auditEvent"),
    ...Object.fromEntries(RAW_SQL.map((name) => [name, vi.fn(async () => (calls.push(name), 1))])),
    $transaction: vi.fn(async (work: unknown, _options?: unknown) =>
      typeof work === "function"
        ? (work as (inner: typeof tx) => Promise<unknown>)(tx)
        : Promise.all(work as unknown[]),
    ),
  };
  return { audited: createAuditedClient(client as unknown as Database, AUDIT), client, calls, contexts };
}

type Bag = Record<string, Record<string, (args?: unknown) => Promise<unknown>>>;

describe("createAuditedClient (spec 0006, AC-5)", () => {
  it.each(WRITE_OPS)("refuses %s on every model outside a transaction, before it reaches the database", async (op) => {
    const { audited, calls } = recordingClient();

    for (const model of ["plot", "user", "auditEvent"]) {
      const attempt = (audited as unknown as Bag)[model]![op]!({ data: {} });
      await expect(attempt).rejects.toBeInstanceOf(ScopeError);
      await expect(attempt).rejects.toThrow(`write outside an audited transaction: run ${model}.${op}`);
    }
    expect(calls).toEqual([]);
  });

  it.each(RAW_SQL)("refuses raw SQL through %s outside a transaction", async (name) => {
    const { audited, calls } = recordingClient();

    const attempt = (audited as unknown as Record<string, (sql: string) => Promise<unknown>>)[name]!(
      "UPDATE plot SET tags = '{}'",
    );

    await expect(attempt).rejects.toBeInstanceOf(ScopeError);
    expect(calls).toEqual([]);
  });

  it("refuses the array form of $transaction without opening one, since it cannot set the context first", async () => {
    const { audited, client } = recordingClient();

    const attempt = audited.$transaction([]);

    await expect(attempt).rejects.toBeInstanceOf(ScopeError);
    await expect(attempt).rejects.toThrow(/array form of \$transaction/);
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it("passes reads straight through, with the caller's arguments", async () => {
    const { audited, client, calls } = recordingClient();

    await audited.plot.findMany({ where: { number: "45" } });

    expect(calls).toEqual(["plot.findMany"]);
    expect(client.plot.findMany).toHaveBeenCalledWith({ where: { number: "45" } });
  });

  it("sets the call's context first in every transaction, then lets the work write, raw SQL included", async () => {
    const { audited, client, calls, contexts } = recordingClient();

    const result = await audited.$transaction(
      async (tx) => {
        await tx.plot.update({ where: { id: "plot-1" }, data: { tags: ["corner"] } });
        await tx.$executeRaw`UPDATE plot SET tags = '{}' WHERE id = ${"plot-1"}`;
        return "done";
      },
      { timeout: 5_000 },
    );

    expect(result).toBe("done");
    expect(calls).toEqual(["set audit context", "tx.plot.update", "tx.$executeRaw"]);
    expect(contexts).toEqual([["user", "user-1", "false", "site.edit", "request-1", ""]]);
    expect(client.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 5_000 });
  });
});
