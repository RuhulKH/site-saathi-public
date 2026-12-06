import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type DocumentAsset = {
  name: string;
  data: Uint8Array<ArrayBuffer>;
  type: string;
};

/**
 * Fonts ship with the templates (no remote fonts). The worker's bundled build copies
 * this folder to `dist/fonts`, so the same relative URL resolves in both layouts.
 */
const FONTS_DIR = fileURLToPath(new URL("./fonts/", import.meta.url));

function assetType(name: string) {
  return name.endsWith(".css") ? "text/css" : "font/woff2";
}

let cached: Promise<DocumentAsset[]> | undefined;

/** Loads `fonts.css` and the font files once per process; templates reference them by bare file name. */
export function loadDocumentAssets() {
  cached ??= (async () => {
    const names = (await readdir(FONTS_DIR)).filter((name) => name === "fonts.css" || name.endsWith(".woff2"));
    return Promise.all(
      names.map(async (name) => ({
        name,
        data: new Uint8Array(await readFile(path.join(FONTS_DIR, name))),
        type: assetType(name),
      })),
    );
  })().catch((error: unknown) => {
    cached = undefined;
    throw error;
  });
  return cached;
}
