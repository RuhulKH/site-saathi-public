/**
 * Plot statuses (spec 0002, status table). Keys follow the PRD; the data model (#3) owns the
 * names. Colors live in `globals.css` as `--status-<key>`, `--status-<key>-pattern`, and
 * `--status-<key>-label`; the word lives in messages (`status.<key>`). No copy here.
 */
export const PLOT_STATUSES = [
  "available",
  "held",
  "booked",
  "reserved",
  "owner_share",
  "not_for_sale",
  "blocked",
] as const;

export type PlotStatus = (typeof PLOT_STATUSES)[number];

export type PatternShape = {
  /** Tile size in CSS pixels; the shape repeats seamlessly at this size. */
  size: number;
  /** SVG path data, in tile coordinates. */
  d: string;
  /** Line patterns stroke the path; shape patterns fill it. */
  paint: { stroke: number } | "fill";
};

export const PATTERN_SHAPES = {
  diagonal: { size: 8, d: "M-2 2l4-4M0 8l8-8M6 10l4-4", paint: { stroke: 2 } },
  crossHatch: {
    size: 8,
    d: "M-2 2l4-4M0 8l8-8M6 10l4-4M-2 6l4 4M0 0l8 8M6-2l4 4",
    paint: { stroke: 1.5 },
  },
  dots: { size: 8, d: "M4 2.25a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5z", paint: "fill" },
  vertical: { size: 8, d: "M3 0h2v8H3z", paint: "fill" },
  wideHatch: { size: 14, d: "M0 0l14 14M-2 12l4 4M12-2l4 4", paint: { stroke: 2 } },
  horizontal: { size: 8, d: "M0 3h8v2H0z", paint: "fill" },
} as const satisfies Record<string, PatternShape>;

export type PatternId = keyof typeof PATTERN_SHAPES;

type StatusMeta = {
  /** Shown in badges, lists, the legend, and beside the plot number in forced colors mode. */
  letter: string;
  /** `null` means a solid fill. */
  pattern: PatternId | null;
};

export const PLOT_STATUS_META = {
  available: { letter: "A", pattern: null },
  held: { letter: "H", pattern: "diagonal" },
  booked: { letter: "B", pattern: "crossHatch" },
  reserved: { letter: "R", pattern: "dots" },
  owner_share: { letter: "O", pattern: "vertical" },
  not_for_sale: { letter: "N", pattern: "wideHatch" },
  blocked: { letter: "X", pattern: "horizontal" },
} as const satisfies Record<PlotStatus, StatusMeta>;

/** CSS custom property names for a status; values live in `globals.css`. */
export function statusTokens(status: PlotStatus) {
  const key = status.replaceAll("_", "-");
  return {
    fill: `--status-${key}`,
    pattern: `--status-${key}-pattern`,
    label: `--status-${key}-label`,
  } as const;
}

/** The SVG tile for a pattern in one color, as a CSS `url()` data URI. */
export function patternDataUri(id: PatternId, color: string) {
  const { size, d, paint } = PATTERN_SHAPES[id];
  const paintAttrs =
    paint === "fill" ? `fill='${color}'` : `fill='none' stroke='${color}' stroke-width='${paint.stroke}'`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'><path d='${d}' ${paintAttrs}/></svg>`;
  const encoded = svg.replaceAll("#", "%23").replaceAll("<", "%3C").replaceAll(">", "%3E");
  return `url("data:image/svg+xml,${encoded}")`;
}
