/**
 * `bun run check:contrast` (spec 0002, AC-1 and AC-2). Reads the token values from
 * `src/styles/globals.css`, computes every pair in `PAIRS` and every plot status pair, checks the
 * status pattern images against `src/lib/plot-status.ts`, writes the results into `design.md`
 * between the contrast markers, and exits 1 when anything fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PLOT_STATUSES, PLOT_STATUS_META, patternDataUri, statusTokens } from "../src/lib/plot-status";

const CSS_PATH = fileURLToPath(new URL("../src/styles/globals.css", import.meta.url));
const DESIGN_PATH = fileURLToPath(new URL("../design.md", import.meta.url));
const START = "<!-- contrast-table:start -->";
const END = "<!-- contrast-table:end -->";

type Scope = "app" | "navy" | "venue";
const SCOPE_SELECTORS: Record<Scope, string | null> = {
  app: null,
  navy: '[data-surface="navy"]',
  venue: '[data-theme="venue"]',
};

const TEXT = 4.5;
const LARGE_OR_UI = 3;

/** [what it is, foreground token, background token, minimum ratio, scope] */
const PAIRS: [string, string, string, number, Scope][] = [
  // Body and headings
  ["Body text on the page", "foreground", "background", TEXT, "app"],
  ["Body text on cards", "card-foreground", "card", TEXT, "app"],
  ["Headings on the page", "heading", "background", TEXT, "app"],
  ["Headings on cards", "heading", "card", TEXT, "app"],
  ["Secondary text on the page", "muted-foreground", "background", TEXT, "app"],
  ["Secondary text on cards", "muted-foreground", "card", TEXT, "app"],
  ["Secondary text on muted fills", "muted-foreground", "muted", TEXT, "app"],
  ["Menu text on popovers", "popover-foreground", "popover", TEXT, "app"],
  ["Links on the page", "primary", "background", TEXT, "app"],
  ["Links on cards", "primary", "card", TEXT, "app"],
  // Buttons and selection
  ["Primary button", "primary-foreground", "primary", TEXT, "app"],
  ["Primary button, hover", "primary-foreground", "primary-hover", TEXT, "app"],
  ["Claim button", "claim-foreground", "claim", TEXT, "app"],
  ["Claim button, hover", "claim-foreground", "claim-hover", TEXT, "app"],
  ["Secondary button", "secondary-foreground", "secondary", TEXT, "app"],
  ["Secondary button, hover", "secondary-foreground", "border", TEXT, "app"],
  ["Outline and ghost button, hover", "heading", "muted", TEXT, "app"],
  ["Destructive button", "destructive-foreground", "destructive", TEXT, "app"],
  ["Destructive button, hover", "destructive-foreground", "destructive-hover", TEXT, "app"],
  ["Selected item", "accent-foreground", "accent", TEXT, "app"],
  ["Tooltip", "card", "heading", TEXT, "app"],
  ["Calendar today, avatar initials", "accent-foreground", "accent", TEXT, "app"],
  ["Switch off track against cards", "input", "card", LARGE_OR_UI, "app"],
  ["Switch on track against cards", "primary", "card", LARGE_OR_UI, "app"],
  // Feedback
  ["Error text on cards", "destructive-text", "card", TEXT, "app"],
  ["Error text on the page", "destructive-text", "background", TEXT, "app"],
  ["Error alert", "destructive-text", "destructive-surface", TEXT, "app"],
  ["Warning badge", "warning-foreground", "warning", TEXT, "app"],
  ["Warning alert (live alert)", "warning-text", "warning-surface", TEXT, "app"],
  ["Warning text on cards", "warning-text", "card", TEXT, "app"],
  ["Success badge", "success-foreground", "success", TEXT, "app"],
  ["Success alert", "success-text", "success-surface", TEXT, "app"],
  ["Success text on cards", "success-text", "card", TEXT, "app"],
  ["Info badge", "info-foreground", "info", TEXT, "app"],
  ["Info alert", "info-text", "info-surface", TEXT, "app"],
  ["Info text on cards", "info-text", "card", TEXT, "app"],
  // Boundaries and focus (non text, 3:1)
  ["Focus ring against the page", "ring", "background", LARGE_OR_UI, "app"],
  ["Focus ring against cards", "ring", "card", LARGE_OR_UI, "app"],
  ["Input boundary against the page", "input", "background", LARGE_OR_UI, "app"],
  ["Input boundary against cards", "input", "card", LARGE_OR_UI, "app"],
  ["Checked control fill against cards", "primary", "card", LARGE_OR_UI, "app"],
  ["Plot outline against the page", "plot-outline", "background", LARGE_OR_UI, "app"],
  ["Plot outline against cards", "plot-outline", "card", LARGE_OR_UI, "app"],
  // Navy surface (sidebar, brand panel)
  ["Sidebar text", "sidebar-foreground", "sidebar", TEXT, "navy"],
  ["Sidebar headings and wordmark", "sidebar-heading", "sidebar", TEXT, "navy"],
  ["Sidebar secondary text", "sidebar-muted-foreground", "sidebar", TEXT, "navy"],
  ["Sidebar active item", "sidebar-accent-foreground", "sidebar-accent", TEXT, "navy"],
  ["Sidebar text on the active item", "sidebar-foreground", "sidebar-accent", TEXT, "navy"],
  ["Focus ring on the sidebar", "ring", "sidebar", LARGE_OR_UI, "navy"],
  ["Focus ring on the active item", "ring", "sidebar-accent", LARGE_OR_UI, "navy"],
  // Venue scope (launch display only)
  ["Venue text", "foreground", "background", TEXT, "venue"],
  ["Venue text on panels", "card-foreground", "card", TEXT, "venue"],
  ["Venue headings", "heading", "background", TEXT, "venue"],
  ["Venue secondary text", "muted-foreground", "background", TEXT, "venue"],
  ["Venue secondary text on panels", "muted-foreground", "card", TEXT, "venue"],
  ["Venue focus ring", "ring", "background", LARGE_OR_UI, "venue"],
  ["Venue plot outline", "plot-outline", "background", LARGE_OR_UI, "venue"],
  ["Venue plot outline on panels", "plot-outline", "card", LARGE_OR_UI, "venue"],
];

/* ---------------------------------------------------------------- CSS parsing */

function blockBody(css: string, selector: string) {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) {
    throw new Error(`globals.css has no "${selector}" block`);
  }
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

function declarations(body: string) {
  const values = new Map<string, string>();
  for (const match of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    values.set(match[1]!, match[2]!.trim());
  }
  return values;
}

const css = readFileSync(CSS_PATH, "utf8");
const root = declarations(blockBody(css, ":root"));

function scopeValues(scope: Scope) {
  const selector = SCOPE_SELECTORS[scope];
  return selector ? new Map([...root, ...declarations(blockBody(css, selector))]) : root;
}

function resolve(values: Map<string, string>, token: string, seen = new Set<string>()): string {
  const raw = values.get(token);
  if (raw === undefined) {
    throw new Error(`Token --${token} is not defined`);
  }
  const ref = /^var\(--([\w-]+)\)$/.exec(raw);
  if (ref) {
    if (seen.has(token)) {
      throw new Error(`Token --${token} refers to itself`);
    }
    seen.add(token);
    return resolve(values, ref[1]!, seen);
  }
  if (!/^#[0-9a-f]{6}$/i.test(raw)) {
    throw new Error(`Token --${token} must be a 6 digit hex or a var() of one, found "${raw}"`);
  }
  return raw.toLowerCase();
}

/* ---------------------------------------------------------------- WCAG math */

function luminance(hex: string) {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------------------------------------------------------------- checks */

type Row = { group: string; what: string; fg: string; bg: string; ratio: number; min: number };
const rows: Row[] = [];
const problems: string[] = [];

for (const [what, fgToken, bgToken, min, scope] of PAIRS) {
  const values = scopeValues(scope);
  const fg = resolve(values, fgToken);
  const bg = resolve(values, bgToken);
  rows.push({
    group: scope,
    what,
    fg: `\`--${fgToken}\` ${fg}`,
    bg: `\`--${bgToken}\` ${bg}`,
    ratio: contrast(fg, bg),
    min,
  });
}

// Plot statuses: the label reaches 4.5:1 against the fill and against the pattern lines (the
// worst pixel), in both scopes. The fills are the same in the venue scope, so one check covers it.
for (const status of PLOT_STATUSES) {
  const tokens = statusTokens(status);
  const name = (t: string) => t.slice(2);
  const fill = resolve(root, name(tokens.fill));
  const pattern = resolve(root, name(tokens.pattern));
  const label = resolve(root, name(tokens.label));
  rows.push({
    group: "status",
    what: `${status}: label on fill`,
    fg: `\`${tokens.label}\` ${label}`,
    bg: `\`${tokens.fill}\` ${fill}`,
    ratio: contrast(label, fill),
    min: TEXT,
  });
  const { pattern: patternId } = PLOT_STATUS_META[status];
  if (patternId) {
    rows.push({
      group: "status",
      what: `${status}: label on pattern lines`,
      fg: `\`${tokens.label}\` ${label}`,
      bg: `\`${tokens.pattern}\` ${pattern}`,
      ratio: contrast(label, pattern),
      min: TEXT,
    });
    const imageToken = `${name(tokens.pattern)}-image`;
    const expected = patternDataUri(patternId, pattern.toUpperCase());
    if (root.get(imageToken) !== expected) {
      problems.push(`--${imageToken} does not match plot-status.ts; expected:\n  --${imageToken}: ${expected};`);
    }
  } else if (pattern !== fill) {
    problems.push(`${status} has no pattern, so ${tokens.pattern} must equal ${tokens.fill}`);
  }
}

for (const row of rows) {
  if (row.ratio < row.min) {
    problems.push(`${row.what}: ${row.ratio.toFixed(2)}:1 is below ${row.min}:1 (${row.fg} on ${row.bg})`);
  }
}

/* ---------------------------------------------------------------- design.md */

const GROUP_TITLES: Record<string, string> = {
  app: "App screens",
  navy: "Navy surface (sidebar, brand panel)",
  venue: "Venue scope (launch display only)",
  status: "Plot statuses (light and venue)",
};

const table = Object.entries(GROUP_TITLES)
  .map(([group, title]) => {
    const lines = rows
      .filter((row) => row.group === group)
      .map(
        (row) =>
          `| ${row.what} | ${row.fg} | ${row.bg} | ${row.ratio.toFixed(2)}:1 | ${row.min}:1 | ${row.ratio >= row.min ? "pass" : "**FAIL**"} |`,
      );
    return [
      `**${title}**`,
      "",
      "| Pair | Foreground | Background | Ratio | Minimum | Result |",
      "|---|---|---|---|---|---|",
      ...lines,
    ].join("\n");
  })
  .join("\n\n");

const design = readFileSync(DESIGN_PATH, "utf8");
const startAt = design.indexOf(START);
const endAt = design.indexOf(END);
if (startAt === -1 || endAt === -1) {
  problems.push(`design.md is missing the ${START} and ${END} markers`);
} else {
  const generated = `${START}\n_Generated by \`bun run check:contrast\` from \`src/styles/globals.css\`. Do not edit by hand._\n\n${table}\n${END}`;
  writeFileSync(DESIGN_PATH, design.slice(0, startAt) + generated + design.slice(endAt + END.length));
}

const failed = rows.filter((row) => row.ratio < row.min).length;
console.log(`Checked ${rows.length} pairs: ${rows.length - failed} pass, ${failed} fail.`);
if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join("\n"));
  process.exit(1);
}
console.log("All contrast pairs and status patterns pass. design.md updated.");
