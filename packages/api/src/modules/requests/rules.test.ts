import { RequestCloseReason, RequestStatus } from "@site-saathi/db";
import { describe, expect, it } from "vitest";

import { canDecide, isOwnRequest, REQUEST_CLOSE_REASONS, REQUEST_STATUSES, type DecideFacts } from "./rules";
import { createRequestInput, decideRequestInput } from "./schema";

const facts = (overrides: Partial<DecideFacts> = {}, request: Partial<DecideFacts["request"]> = {}): DecideFacts => ({
  userId: "me",
  isAdmin: false,
  approvingOwnerId: null,
  ...overrides,
  request: { requestedBy: "sender", buyerUserId: null, siteOwnerId: null, ...request },
});

describe("the request lists", () => {
  it("match the database enums", () => {
    expect([...REQUEST_STATUSES].toSorted()).toEqual(Object.values(RequestStatus).toSorted());
    expect([...REQUEST_CLOSE_REASONS].toSorted()).toEqual(Object.values(RequestCloseReason).toSorted());
  });
});

describe("canDecide (AC-8, AC-14)", () => {
  it("lets a builder admin decide any request but their own", () => {
    expect(canDecide(facts({ isAdmin: true }))).toBe(true);
    expect(canDecide(facts({ isAdmin: true }, { requestedBy: "me" }))).toBe(false);
    expect(canDecide(facts({ isAdmin: true }, { buyerUserId: "me" }))).toBe(false);
  });

  it("lets an approving owner decide requests routed to any owner or to their own row, never another owner's", () => {
    expect(canDecide(facts({ approvingOwnerId: "o1" }))).toBe(true);
    expect(canDecide(facts({ approvingOwnerId: "o1" }, { siteOwnerId: "o1" }))).toBe(true);
    expect(canDecide(facts({ approvingOwnerId: "o1" }, { siteOwnerId: "o2" }))).toBe(false);
    expect(canDecide(facts({}, { siteOwnerId: "o1" }))).toBe(false);
  });

  it("calls a request your own when you sent it or it is for your buyer row", () => {
    expect(isOwnRequest({ userId: "me", request: { requestedBy: "me", buyerUserId: null } })).toBe(true);
    expect(isOwnRequest({ userId: "me", request: { requestedBy: "staff", buyerUserId: "me" } })).toBe(true);
    expect(isOwnRequest({ userId: "me", request: { requestedBy: "staff", buyerUserId: "buyer" } })).toBe(false);
  });
});

describe("request inputs (AC-6, AC-12)", () => {
  const id = "0192f6f4-6f4a-7c55-8a37-0d9c1b0e4b21";

  it("takes the Walk in buyer fields, and a note of up to 500", () => {
    expect(createRequestInput.safeParse({ plotId: id, buyer: { mobile: "9876543210", name: " Asha " } }).success).toBe(
      true,
    );
    expect(createRequestInput.safeParse({ plotId: id, buyer: { mobile: "12345", name: "Asha" } }).success).toBe(false);
    expect(createRequestInput.safeParse({ plotId: id, note: "x".repeat(501) }).success).toBe(false);
  });

  it("needs a 5 to 500 character reason to reject, and none to approve", () => {
    expect(decideRequestInput.safeParse({ requestId: id, decision: "reject", note: " no  " }).success).toBe(false);
    expect(decideRequestInput.safeParse({ requestId: id, decision: "reject", note: "Kept for family" }).success).toBe(
      true,
    );
    expect(decideRequestInput.safeParse({ requestId: id, decision: "reject", note: "x".repeat(501) }).success).toBe(
      false,
    );
    expect(decideRequestInput.safeParse({ requestId: id, decision: "approve" }).success).toBe(true);
  });
});
