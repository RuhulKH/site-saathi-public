// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Repository checks from spec 0002 (AC-5, AC-10). They stand in for the lint rule #2 adds.
const webSrc = fileURLToPath(new URL("..", import.meta.url));
const uiSrc = fileURLToPath(new URL("../../../../packages/ui/src", import.meta.url));

/** Source files under `dir`, leaving out tests and test helpers. */
function sourceFiles(dir: string, extensions: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "test" ? [] : sourceFiles(path, extensions);
    }
    const isTest = /\.test\.[jt]sx?$/.test(entry.name);
    return !isTest && extensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

/** `file:line: text` for every line matching `pattern`. */
function matches(files: string[], pattern: RegExp, root: string, ignore = (_text: string) => false) {
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .flatMap((line, index) => {
        const found = line.match(pattern);
        return found && !ignore(found[0]) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [];
      }),
  );
}

describe("message sourcing", () => {
  // covers: AC-10 (the raw JSX text search: `rg '>\s*[A-Za-z][^<{]*<' apps/web/src`)
  it("has no raw text in apps/web JSX, apart from the brand name", () => {
    const files = sourceFiles(webSrc, [".tsx"]);
    const raw = matches(files, />\s*[A-Za-z][^<{]*</, webSrc, (text) => /^>\s*SiteSaathi\s*<$/.test(text));

    expect(files.map((file) => relative(webSrc, file).replaceAll("\\", "/"))).toContain(
      "components/domain/plot-tile.tsx",
    );
    expect(raw).toEqual([]);
  });

  // covers: AC-5
  it("never builds a message key from a template string", () => {
    const templated = matches(
      sourceFiles(webSrc, [".ts", ".tsx"]),
      /\bt(?:\.rich|\.markup|\.raw|\.has)?\(\s*`/,
      webSrc,
    );

    expect(templated).toEqual([]);
  });

  // covers: AC-5
  it("keeps the locale out of every URL", () => {
    const routes = readdirSync(join(webSrc, "app"), { recursive: true, encoding: "utf8" });

    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((path) => /\[{1,2}\.{0,3}locale\]{1,2}/.test(path))).toEqual([]);
  });
});

describe("light only app theme", () => {
  // covers: AC-10
  it("has no theme switching or dark variants in apps/web or packages/ui", () => {
    const files = [...sourceFiles(webSrc, [".ts", ".tsx", ".css"]), ...sourceFiles(uiSrc, [".ts", ".tsx", ".css"])];

    expect(files.some((file) => file.endsWith("globals.css"))).toBe(true);
    expect(matches(files, /next-themes|ThemeProvider|\bdark:/, join(webSrc, "..", ".."))).toEqual([]);
  });

  // covers: AC-10
  it("has deleted the unused chat components from packages/ui", () => {
    const left = ["attachment", "bubble", "marker", "message", "message-scroller"].filter((name) =>
      existsSync(join(uiSrc, "components", `${name}.tsx`)),
    );

    expect(left).toEqual([]);
  });
});
