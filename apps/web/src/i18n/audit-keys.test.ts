import { describe, expect, it } from "vitest";

import { AUDIT_ACTION_KEYS, AUDIT_FIELD_KEYS, AUDIT_VALUE_KEYS, entryIn } from "./audit-keys";

// Looking up stored names in the History page's key maps (spec 0006, AC-10). The names come from
// audit entries, so a lookup must find only the map's own entries and fall back for anything else.

describe("entryIn (AC-10)", () => {
  it("finds a stored name's message key", () => {
    expect(entryIn(AUDIT_FIELD_KEYS.plot, "area_sqft")).toBe("fields.plot.areaSqft");
    expect(entryIn(AUDIT_VALUE_KEYS.booking.status, "pending_approval")).toBe("values.bookingStatus.pendingApproval");
    expect(entryIn(AUDIT_ACTION_KEYS, "file.upload")).toBe("actions.fileUpload");
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "finds nothing for %s, a name every object inherits, so the page falls back to the raw name",
    (name) => {
      expect(entryIn(AUDIT_FIELD_KEYS.plot, name)).toBeUndefined();
      expect(entryIn(AUDIT_ACTION_KEYS, name)).toBeUndefined();
    },
  );

  it("finds nothing for a name the map does not have, in any other case", () => {
    expect(entryIn(AUDIT_FIELD_KEYS.plot, "new_column")).toBeUndefined();
    expect(entryIn(AUDIT_FIELD_KEYS.plot, "AREA_SQFT")).toBeUndefined();
  });

  it("finds nothing for a missing name or a missing map", () => {
    expect(entryIn(AUDIT_ACTION_KEYS, null)).toBeUndefined();
    expect(entryIn(AUDIT_ACTION_KEYS, undefined)).toBeUndefined();
    expect(entryIn(AUDIT_VALUE_KEYS.plot.status, "available")).toBeUndefined();
  });
});
