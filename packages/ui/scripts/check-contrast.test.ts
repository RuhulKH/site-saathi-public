import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The script rewrites design.md, so every run works on a copy of the files it reads and writes.
const pkg = fileURLToPath(new URL("..", import.meta.url));
const FILES = ["scripts/check-contrast.ts", "src/lib/plot-status.ts", "src/styles/globals.css", "design.md"];

let dir: string;

function edit(file: string, change: (text: string) => string) {
  const path = join(dir, file);
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

function runCheck() {
  const result = spawnSync("bun", ["scripts/check-contrast.ts"], { cwd: dir, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "check-contrast-"));
  for (const file of FILES) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    cpSync(join(pkg, file), join(dir, file));
  }
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("bun run check:contrast", () => {
  // covers: AC-1
  it("passes every pair with the shipped tokens and exits 0", () => {
    const { code, stdout } = runCheck();
    expect(code).toBe(0);
    expect(stdout).toMatch(/Checked (\d+) pairs: \1 pass, 0 fail\./);
  });

  // covers: AC-1
  it("writes the contrast table into design.md between the markers", () => {
    edit("design.md", (text) =>
      text.replace(
        /<!-- contrast-table:start -->[\s\S]*<!-- contrast-table:end -->/,
        "<!-- contrast-table:start -->\n<!-- contrast-table:end -->",
      ),
    );

    runCheck();

    const design = readFileSync(join(dir, "design.md"), "utf8");
    const table = design.slice(
      design.indexOf("<!-- contrast-table:start -->"),
      design.indexOf("<!-- contrast-table:end -->"),
    );
    expect(table).toContain("| Body text on the page | `--foreground`");
    expect(table).toContain("| available: label on fill |");
    expect(table).not.toContain("**FAIL**");
  });

  // covers: AC-1
  it("exits 1 and names the pair when a color falls below its minimum", () => {
    edit("src/styles/globals.css", (css) =>
      css.replace(/--muted-foreground: #[0-9a-f]{6};/i, "--muted-foreground: #cbd5e1;"),
    );

    const { code, stderr } = runCheck();

    expect(code).toBe(1);
    expect(stderr).toMatch(/Secondary text on the page: [\d.]+:1 is below 4\.5:1/);
    expect(readFileSync(join(dir, "design.md"), "utf8")).toContain("**FAIL**");
  });

  // covers: AC-2
  it("exits 1 and names the pattern image when a pattern color no longer matches plot-status.ts", () => {
    edit("src/styles/globals.css", (css) =>
      css.replace("--status-held-pattern: #ffd19d;", "--status-held-pattern: #ffd19e;"),
    );

    const { code, stderr } = runCheck();

    expect(code).toBe(1);
    expect(stderr).toContain("--status-held-pattern-image does not match plot-status.ts");
  });

  it("exits 1 when design.md has lost its table markers", () => {
    edit("design.md", (text) => text.replace("<!-- contrast-table:end -->", ""));

    const { code, stderr } = runCheck();

    expect(code).toBe(1);
    expect(stderr).toContain(
      "design.md is missing the <!-- contrast-table:start --> and <!-- contrast-table:end --> markers",
    );
  });

  it("fails loudly when a token is not a plain hex color", () => {
    edit("src/styles/globals.css", (css) =>
      css.replace(/--muted-foreground: #[0-9a-f]{6};/i, "--muted-foreground: oklch(0.5 0 0);"),
    );

    const { code, stderr } = runCheck();

    expect(code).not.toBe(0);
    expect(stderr).toContain("Token --muted-foreground must be a 6 digit hex");
  });
});
