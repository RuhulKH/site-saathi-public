// Shared ESLint flat configs (feature #2). Each workspace's eslint.config.js stacks the layers it
// needs: `base` for every package, `react` for packages with JSX, `next` for the web app.
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import prettier from "eslint-config-prettier/flat";
import { defineConfig } from "eslint/config";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactPlugin from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const TESTS = ["**/*.test.{ts,tsx}", "**/test/**"];

// Files whose framework loads a default export: Next route files, tool configs, the Vitest global
// setup, and next-intl's request config. Everything else uses named exports; a workspace adds its own
// entry (Bun's server entry) in its eslint.config.js.
const DEFAULT_EXPORT_FILES = [
  "**/*.config.{ts,js,mjs}",
  "**/app/**/{page,layout,template,loading,error,global-error,not-found,default,route,forbidden,unauthorized}.{ts,tsx}",
  "**/app/**/{icon,apple-icon,opengraph-image,twitter-image,sitemap,robots,manifest}.{ts,tsx}",
  "**/src/{middleware,proxy,instrumentation,instrumentation-client}.ts",
  "**/src/i18n/request.ts",
  "**/test/global-setup.ts",
];

/** TypeScript everywhere: the recommended rules, named exports only, and Prettier owning layout. */
export const base = defineConfig(
  {
    ignores: [
      "**/dist/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/prisma/generated/**",
      "**/src/env.ts",
      "**/next-env.d.ts",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // The compiler already reports unused names (noUnusedLocals, noUnusedParameters).
      "@typescript-eslint/no-unused-vars": "off",
      "no-restricted-exports": [
        "error",
        {
          restrictDefaultExports: {
            direct: true,
            named: true,
            defaultFrom: true,
            namedFrom: true,
            namespaceFrom: true,
          },
        },
      ],
    },
  },
  { files: DEFAULT_EXPORT_FILES, rules: { "no-restricted-exports": "off" } },
  prettier,
);

// `MoneyText mode="short"` rounds to lakh and crore, fine at a glance and wrong anywhere an amount
// is read or acted on (spec 0002): only plot tiles, tooltips, and dashboard tiles may use it.
const SHORT_MONEY = [
  'JSXOpeningElement[name.name="MoneyText"] > JSXAttribute[name.name="mode"][value.value="short"]',
  'JSXOpeningElement[name.name="MoneyText"] > JSXAttribute[name.name="mode"] > JSXExpressionContainer > Literal[value="short"]',
].map((selector) => ({
  selector,
  message: 'MoneyText mode="short" is only for plot tiles, tooltips, and dashboard tiles (spec 0002).',
}));

// Procedures read and write through the scoped `ctx.db` (spec 0004): the unscoped client stays in the
// access and audit layers and the procedure builders, so a forgotten tenant or site filter cannot leak.
const UNSCOPED_DB = [
  'MemberExpression[property.name="unscopedDb"]',
  'ObjectPattern > Property[key.name="unscopedDb"]',
].map((selector) => ({
  selector,
  message: "Use the scoped ctx.db; the unscoped client stays in the access and audit layers (spec 0004).",
}));

/** Fences the unscoped client into `allowed` (globs inside the workspace); tests may use it. */
export function unscopedDbOnlyIn(allowed) {
  return defineConfig({
    files: ["src/**/*.{ts,tsx}"],
    ignores: [...allowed, ...TESTS],
    // A later no-restricted-syntax replaces an earlier one, so the short money rule is restated.
    rules: { "no-restricted-syntax": ["error", ...SHORT_MONEY, ...UNSCOPED_DB] },
  });
}

/** React packages: hooks, accessibility, and no user visible text outside the message files. */
export const react = defineConfig(
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      reactPlugin.configs.flat.recommended,
      reactPlugin.configs.flat["jsx-runtime"],
      reactHooks.configs.flat.recommended,
      jsxA11y.flatConfigs.recommended,
    ],
    languageOptions: { globals: { ...globals.browser } },
    settings: { react: { version: "19.2" } },
    rules: {
      // TypeScript checks props.
      "react/prop-types": "off",
      // UI text comes from packages/i18n (spec 0002 AC-5, AC-10). Symbols are not words: the rupee
      // sign, the required field star, the India dialing code. The brand name lives in Wordmark.
      "react/jsx-no-literals": ["error", { noStrings: true, ignoreProps: true, allowedStrings: ["₹", "*", "+91"] }],
      "no-restricted-syntax": ["error", ...SHORT_MONEY],
      // `role` on a component is the user's site role, not an ARIA role.
      "jsx-a11y/aria-role": ["error", { ignoreNonDOM: true }],
      // A region that scrolls or takes keyboard tools must be focusable (WCAG 2.1.1).
      "jsx-a11y/no-noninteractive-tabindex": [
        "error",
        { tags: [], roles: ["tabpanel", "region"], allowExpressionValues: true },
      ],
    },
  },
  {
    files: ["**/*tile*.tsx", "**/*tooltip*.tsx", "**/app/dev/**", ...TESTS],
    rules: { "no-restricted-syntax": "off" },
  },
  { files: ["**/wordmark.tsx", ...TESTS], rules: { "react/jsx-no-literals": "off" } },
  // An opening dialog moves focus to its first field (the WAI-ARIA dialog pattern).
  { files: ["**/*-dialog.tsx"], rules: { "jsx-a11y/no-autofocus": "off" } },
  prettier,
);

/** The Next.js web app: Next's own rules, including Core Web Vitals. */
export const next = defineConfig({
  files: ["**/*.{ts,tsx}"],
  extends: [nextPlugin.configs["core-web-vitals"]],
  rules: {
    // The app uses the App Router only; there is no pages directory to check links against.
    "@next/next/no-html-link-for-pages": "off",
  },
});
