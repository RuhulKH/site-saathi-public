import { base, react, unscopedDbOnlyIn } from "@site-saathi/config/eslint.js";

export default [
  ...base,
  ...react,
  // The access and audit layers, and the procedure builders that hand each call its scoped client.
  ...unscopedDbOnlyIn(["src/access/**", "src/audit/**", "src/index.ts"]),
];
