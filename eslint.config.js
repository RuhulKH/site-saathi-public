// Files outside a workspace: root configs and packages/config. Each workspace has its own
// eslint.config.js, which ESLint picks for the files under it.
import { base } from "./packages/config/eslint.js";

export default [{ ignores: [".claude/**", ".agents/**", "docs/**", "apps/native/**", ".data/**"] }, ...base];
