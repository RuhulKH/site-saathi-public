import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getSite } from "./server-api";

vi.mock("./forwarded-headers", () => ({
  forwardedCookieHeaders: async () => ({ cookie: "better-auth.session_token=abc" }),
}));

const SITE_A = "01a17293-46c8-7292-99f1-495712c09227";

/** The server's batched answer to one call, superjson encoded as on the wire (AC-21). */
function answer(body: { result: { data: unknown } } | { error: unknown }, status = 200) {
  const encoded =
    "result" in body
      ? { result: { data: superjson.serialize(body.result.data) } }
      : { error: superjson.serialize(body.error) };
  return new Response(JSON.stringify([encoded]), { status, headers: { "content-type": "application/json" } });
}

function refusal(code: string, httpStatus: number, reason: string | null = null) {
  return answer(
    { error: { message: code, code: -32003, data: { code, httpStatus, path: "sites.get", reason } } },
    httpStatus,
  );
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("server side calls (AC-20)", () => {
  it("returns the data of an allowed call, sent with the user's cookie", async () => {
    fetchMock.mockResolvedValue(answer({ result: { data: { id: SITE_A, name: "Aladdin Park" } } }));

    await expect(getSite(SITE_A)).resolves.toEqual({ ok: true, data: { id: SITE_A, name: "Aladdin Park" } });
    const init = fetchMock.mock.calls[0]![1];
    expect(new Headers(init?.headers).get("cookie")).toBe("better-auth.session_token=abc");
  });

  it.each([
    ["FORBIDDEN", 403, "no_role_on_site"],
    ["FORBIDDEN", 403, "tenant_suspended"],
    ["NOT_FOUND", 404, null],
    ["UNAUTHORIZED", 401, null],
  ])("turns %s (%i, %s) into the failure the page shows", async (code, status, reason) => {
    fetchMock.mockResolvedValue(refusal(code, status, reason));

    await expect(getSite(SITE_A)).resolves.toEqual({ ok: false, code, reason });
  });

  // covers: AC-16
  it("shows a malformed site id in the URL as not found", async () => {
    fetchMock.mockResolvedValue(refusal("BAD_REQUEST", 400));

    await expect(getSite("not-a-site")).resolves.toEqual({ ok: false, code: "NOT_FOUND", reason: null });
  });

  it("decodes bigint and Date with superjson, as the server sends them (AC-21)", async () => {
    const issuedAt = new Date("2026-10-24T10:15:00.000Z");
    fetchMock.mockResolvedValue(answer({ result: { data: { id: SITE_A, amountPaise: 10_000_000n, issuedAt } } }));

    const result = await getSite(SITE_A);

    expect(result).toEqual({ ok: true, data: { id: SITE_A, amountPaise: 10_000_000n, issuedAt } });
    const data = (result as unknown as { data: { amountPaise: unknown; issuedAt: unknown } }).data;
    expect(typeof data.amountPaise).toBe("bigint");
    expect(data.issuedAt).toBeInstanceOf(Date);
  });

  it("throws any other server error, so the error page handles it", async () => {
    fetchMock.mockResolvedValue(refusal("INTERNAL_SERVER_ERROR", 500));

    await expect(getSite(SITE_A)).rejects.toThrow();
  });
});
