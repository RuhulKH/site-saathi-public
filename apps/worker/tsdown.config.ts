import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "./src/index.ts",
  format: "esm",
  outDir: "./dist",
  clean: true,
  deps: {
    alwaysBundle: [/@site-saathi\/.*/],
  },
  // PDF templates load their fonts relative to the bundle, so they ship next to it.
  copy: [{ from: "../../packages/api/src/modules/documents/fonts/*", to: "./dist/fonts" }],
});
