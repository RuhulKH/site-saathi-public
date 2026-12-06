import { PLOT_STATUSES } from "@site-saathi/ui/lib/plot-status";
import { describe, expect, it } from "vitest";

import { PlotStatus } from "../prisma/generated/enums";

describe("PlotStatus", () => {
  // AC-10: the database enum and the UI's status list (colors, patterns, labels) never drift apart.
  it("holds exactly the values of PLOT_STATUSES in packages/ui", () => {
    expect(Object.values(PlotStatus).toSorted()).toEqual([...PLOT_STATUSES].toSorted());
  });
});
