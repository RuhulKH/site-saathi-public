import type { AppRouter } from "@site-saathi/api/routers/index";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";

import { bookingErrorOf } from "./booking-errors";

function clientError(code: string, reason: string | null) {
  return new TRPCClientError<AppRouter>(code, {
    result: { error: { code: -32012, message: code, data: { code, httpStatus: 412, path: "holds.claim", reason } } },
  } as never);
}

// Spec 0005: a refused hold or booking call shows its reason in words; anything else offers a retry.
describe("bookingErrorOf", () => {
  it.each(["no_customer_profile", "site_not_open", "rate_limited", "client_ref_reused", "release_reason_required"])(
    "returns the reason %s of a refused call",
    (reason) => {
      expect(bookingErrorOf(clientError("PRECONDITION_FAILED", reason))).toBe(reason);
    },
  );

  it("returns null for an access refusal, which the forbidden view handles instead", () => {
    expect(bookingErrorOf(clientError("FORBIDDEN", "no_role_on_site"))).toBeNull();
  });

  it("returns null for a failure with no reason: a network error, a bug, or something not from tRPC", () => {
    expect(bookingErrorOf(clientError("INTERNAL_SERVER_ERROR", null))).toBeNull();
    expect(bookingErrorOf(TRPCClientError.from(new TypeError("Failed to fetch")))).toBeNull();
    expect(bookingErrorOf(new Error("site_not_open"))).toBeNull();
    expect(bookingErrorOf(undefined)).toBeNull();
  });
});
