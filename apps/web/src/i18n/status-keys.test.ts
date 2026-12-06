import { getMessages } from "@site-saathi/i18n/messages";
import { PLOT_STATUSES } from "@site-saathi/ui/lib/plot-status";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { STATUS_MESSAGE_KEYS } from "./status-keys";

const t = createTranslator({ locale: "en-IN", messages: getMessages("en-IN") });

describe("STATUS_MESSAGE_KEYS", () => {
  // covers: AC-2, AC-5
  it("gives every plot status its English word from the status table", () => {
    const words = Object.fromEntries(PLOT_STATUSES.map((status) => [status, t(STATUS_MESSAGE_KEYS[status])]));

    expect(words).toEqual({
      available: "Available",
      held: "Held",
      booked: "Booked",
      reserved: "Reserved",
      owner_share: "Owner share",
      not_for_sale: "Not for sale",
      blocked: "Blocked",
    });
  });

  it("gives every status a different word, so the word alone tells them apart", () => {
    const words = PLOT_STATUSES.map((status) => t(STATUS_MESSAGE_KEYS[status]));

    expect(new Set(words).size).toBe(PLOT_STATUSES.length);
  });

  it("covers exactly the known statuses", () => {
    expect(Object.keys(STATUS_MESSAGE_KEYS).sort()).toEqual([...PLOT_STATUSES].sort());
  });
});
