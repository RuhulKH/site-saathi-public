import type { ShapeKind } from "@site-saathi/api/modules/maps/doc";

/**
 * Each shape kind's color token and line dash (in screen pixels), shared by the map editor's canvas
 * (spec 0007) and the map viewer (spec 0009). The number or label on top tells kinds apart too.
 */
export const KIND_LOOK: Record<ShapeKind, { token: string; dash?: number[] }> = {
  plot: { token: "--primary" },
  road: { token: "--muted-foreground", dash: [10, 6] },
  garden: { token: "--success" },
  amenity: { token: "--info" },
  other: { token: "--muted-foreground", dash: [3, 5] },
};
