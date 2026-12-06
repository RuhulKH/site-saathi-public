import type { AnyRouter } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { isAction, POLICY } from "../access/policy";
import { publicProcedure, router, t, type ProcedureMeta } from "../index";
import { appRouter } from "./index";

// The only procedures that declare no action (spec 0004, "Key invariants").
const PUBLIC_ALLOWLIST = ["healthCheck", "launches.publicPage"];
const AUTHED_ALLOWLIST = ["access.me", "launches.registerForm", "launches.register"];

/** Every procedure path that breaks the rule "declare exactly one action through a builder". */
function undeclaredProcedures(appRouterToCheck: AnyRouter): string[] {
  const procedures = appRouterToCheck._def.procedures as Record<string, { _def: { meta?: ProcedureMeta } }>;
  return Object.entries(procedures)
    .filter(([path, procedure]) => {
      const meta = procedure._def.meta;
      switch (meta?.kind) {
        case "public":
          return !PUBLIC_ALLOWLIST.includes(path);
        case "authed":
          return !AUTHED_ALLOWLIST.includes(path);
        case "site":
        case "tenant":
        case "platform":
          return !isAction(meta.action) || POLICY[meta.action].scope !== meta.kind;
        default:
          return true;
      }
    })
    .map(([path]) => path);
}

describe("the router walk (AC-3)", () => {
  it("finds every procedure built from an access builder with one declared action", () => {
    expect(Object.keys(appRouter._def.procedures).length).toBeGreaterThan(0);
    expect(undeclaredProcedures(appRouter)).toEqual([]);
  });

  it("flags a procedure that declares nothing, or uses the public builder off the allowlist", () => {
    const leaky = router({
      bare: t.procedure.query(() => "no action"),
      sneaky: publicProcedure.query(() => "public by mistake"),
      healthCheck: publicProcedure.query(() => "OK"),
    });
    expect(undeclaredProcedures(leaky).toSorted()).toEqual(["bare", "sneaky"]);
  });
});
