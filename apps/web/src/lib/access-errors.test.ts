import type { AppRouter } from "@site-saathi/api/routers/index";
import { createTRPCClient, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { afterEach, describe, expect, it, vi } from "vitest";

import { accessErrorLink, accessFailureOf, accessFailures } from "./access-errors";

const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";

/** A client error as httpBatchLink builds it from the server's answer. */
function clientError(code: string, reason: string | null = null) {
  return new TRPCClientError<AppRouter>(`${code}`, {
    result: { error: { code: -32003, message: code, data: { code, httpStatus: 403, path: "sites.get", reason } } },
  } as never);
}

/** A client whose server answers every call with `answer`: an error to throw, or data to return. */
function clientAnswering(answer: { error: unknown } | { data: unknown }) {
  const server: TRPCLink<AppRouter> = () => () =>
    observable((observer) => {
      if ("error" in answer) observer.error(answer.error as TRPCClientError<AppRouter>);
      else {
        observer.next({ result: { type: "data", data: answer.data } });
        observer.complete();
      }
    });
  return createTRPCClient<AppRouter>({ links: [accessErrorLink, server] });
}

afterEach(() => {
  accessFailures.clear();
});

describe("accessFailureOf (AC-20)", () => {
  it("reads the code and reason of a FORBIDDEN or NOT_FOUND answer", () => {
    expect(accessFailureOf(clientError("FORBIDDEN", "no_role_on_site"))).toEqual({
      code: "FORBIDDEN",
      reason: "no_role_on_site",
    });
    expect(accessFailureOf(clientError("NOT_FOUND"))).toEqual({ code: "NOT_FOUND", reason: null });
  });

  it("ignores every other error, so it gets the normal error handling", () => {
    expect(accessFailureOf(clientError("INTERNAL_SERVER_ERROR"))).toBeNull();
    expect(accessFailureOf(clientError("UNAUTHORIZED"))).toBeNull();
    expect(accessFailureOf(new Error("Failed to fetch"))).toBeNull();
    expect(accessFailureOf(undefined)).toBeNull();
  });
});

describe("accessFailures", () => {
  it("remembers the latest refusal with the page it happened on, and tells subscribers", () => {
    window.history.replaceState(null, "", `/sites/${SITE_A}/dashboard`);
    const listener = vi.fn();
    const unsubscribe = accessFailures.subscribe(listener);

    accessFailures.report({ code: "FORBIDDEN", reason: "tenant_suspended" });

    expect(accessFailures.get()).toEqual({
      code: "FORBIDDEN",
      reason: "tenant_suspended",
      path: `/sites/${SITE_A}/dashboard`,
    });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("clears once, and stays quiet when there is nothing to clear", () => {
    const listener = vi.fn();
    const unsubscribe = accessFailures.subscribe(listener);
    accessFailures.report({ code: "NOT_FOUND", reason: null });

    accessFailures.clear();
    accessFailures.clear();

    expect(accessFailures.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("reports nothing during server rendering", () => {
    expect(accessFailures.getServer()).toBeNull();
  });
});

describe("accessErrorLink (AC-20)", () => {
  it("reports a refused call and passes the same error on to the caller", async () => {
    const refusal = clientError("FORBIDDEN", "no_role_on_site");
    const client = clientAnswering({ error: refusal });

    await expect(client.sites.get.query({ siteId: SITE_A })).rejects.toBe(refusal);
    expect(accessFailures.get()).toMatchObject({ code: "FORBIDDEN", reason: "no_role_on_site" });
  });

  // Spec 0015, AC-9: the broker's hold dialog says "Plot N is not allocated to you." itself; the page stays.
  it("leaves a broker's refused hold to the dialog, but still reports other refusals of the same call", async () => {
    const hold = { siteId: SITE_A, plotId: SITE_A, buyer: { mobile: "9876543210", name: "B" } };
    const notOwner = clientError("FORBIDDEN", "not_owner");
    await expect(clientAnswering({ error: notOwner }).holds.createForBuyer.mutate(hold)).rejects.toBe(notOwner);
    expect(accessFailures.get()).toBeNull();

    await expect(
      clientAnswering({ error: clientError("FORBIDDEN", "no_permission") }).holds.createForBuyer.mutate(hold),
    ).rejects.toThrow();
    expect(accessFailures.get()).toMatchObject({ code: "FORBIDDEN", reason: "no_permission" });
  });

  it("reports nothing for another error, and passes data through untouched", async () => {
    await expect(
      clientAnswering({ error: clientError("INTERNAL_SERVER_ERROR") }).sites.get.query({ siteId: SITE_A }),
    ).rejects.toThrow();
    expect(accessFailures.get()).toBeNull();

    await expect(clientAnswering({ data: { id: SITE_A } }).sites.get.query({ siteId: SITE_A })).resolves.toEqual({
      id: SITE_A,
    });
    expect(accessFailures.get()).toBeNull();
  });
});
