import {
  PATTERN_SHAPES,
  PLOT_STATUS_META,
  PLOT_STATUSES,
  type PlotStatus,
  statusTokens,
} from "@site-saathi/ui/lib/plot-status";

/** The `id` of a status pattern; fill a map shape with `url(#<id>)`. */
export function statusPatternId(status: PlotStatus) {
  return `plot-pattern-${status}`;
}

/**
 * SVG `<pattern>` definitions for every plot status: the fill plus its pattern lines, in the same
 * shapes and colors as the CSS tile backgrounds. Render once per page that draws a map (#9), then
 * fill each plot shape with `url(#plot-pattern-<status>)` and stroke it with `--plot-outline`.
 *
 * Tiles are sized in the user space of the shape they fill. A map drawn in its own units (spec 0009)
 * passes `scale`, its units per screen pixel, so a tile stays the same size on screen at any zoom.
 */
function StatusPatternDefs({ scale = 1 }: { scale?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" className="absolute size-0 overflow-hidden">
      <defs>
        {PLOT_STATUSES.map((status) => {
          const tokens = statusTokens(status);
          const { pattern } = PLOT_STATUS_META[status];
          const shape = pattern ? PATTERN_SHAPES[pattern] : null;
          const size = shape?.size ?? 8;
          return (
            <pattern
              key={status}
              id={statusPatternId(status)}
              width={size}
              height={size}
              patternUnits="userSpaceOnUse"
              patternTransform={scale === 1 ? undefined : `scale(${scale})`}
            >
              <rect width={size} height={size} style={{ fill: `var(${tokens.fill})` }} />
              {shape ? (
                <path
                  d={shape.d}
                  style={
                    shape.paint === "fill"
                      ? { fill: `var(${tokens.pattern})` }
                      : { fill: "none", stroke: `var(${tokens.pattern})`, strokeWidth: shape.paint.stroke }
                  }
                />
              ) : null}
            </pattern>
          );
        })}
      </defs>
    </svg>
  );
}

export { StatusPatternDefs };
