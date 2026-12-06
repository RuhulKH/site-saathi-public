import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));
const SOURCE_ROOTS = [
  "packages/api/src",
  "packages/db/src",
  "apps/server/src",
  "apps/server/scripts",
  "apps/worker/src",
  "apps/web/src",
];

function sourceFiles(root: string): string[] {
  return readdirSync(join(REPO, root), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => relative(REPO, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
}

describe("readKycNumbers (spec 0017, AC-2)", () => {
  it("is the only full number path, and nothing in #19 calls it outside tests", () => {
    const callers = SOURCE_ROOTS.flatMap(sourceFiles).filter(
      (file) => !/\.test\.tsx?$/.test(file) && readFileSync(join(REPO, file), "utf8").includes("readKycNumbers"),
    );
    expect(callers).toEqual(["packages/api/src/modules/kyc/numbers.ts"]);
  });
});
