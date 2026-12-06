import { base, unscopedDbOnlyIn } from "@site-saathi/config/eslint.js";

export default [
  ...base,
  // Bun serves the entry's default export ({ port, fetch }).
  { files: ["src/index.ts"], rules: { "no-restricted-exports": "off" } },
  // The HTTP access checks and their audit events.
  ...unscopedDbOnlyIn(["src/access/**"]),
];
