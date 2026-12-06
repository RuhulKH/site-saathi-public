import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

const webSrc = fileURLToPath(new URL("./apps/web/src/", import.meta.url));

// One project per package; test files sit beside their source.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "i18n",
          root: "./packages/i18n",
          include: ["src/**/*.test.ts"],
          environment: "node",
          // AC-6: formatters show India time on a device set to any other zone.
          env: { TZ: "America/New_York" },
        },
      },
      {
        test: {
          name: "ui",
          root: "./packages/ui",
          include: ["src/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
        },
      },
      {
        test: {
          name: "ui-scripts",
          root: "./packages/ui",
          include: ["scripts/**/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: "db",
          root: "./packages/db",
          include: ["src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, "src/**/*.pg.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "api",
          root: "./packages/api",
          include: ["src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, "src/**/*.pg.test.ts", "src/**/*.processor.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "server",
          root: "./apps/server",
          include: ["src/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "worker",
          root: "./apps/worker",
          include: ["src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, "src/**/*.pg.test.ts"],
          environment: "node",
        },
      },
      {
        // Constraint tests against real Postgres (spec 0003). Needs the dev Postgres running; the
        // global setup resets and migrates `<dev database>_test` (or TEST_DATABASE_URL) first.
        test: {
          name: "db-postgres",
          root: ".",
          include: [
            "packages/db/src/**/*.pg.test.ts",
            "packages/api/src/**/*.pg.test.ts",
            "apps/worker/src/**/*.pg.test.ts",
            // Spec 0010: the seed's price list, through the real procedures.
            "apps/server/scripts/**/*.pg.test.ts",
          ],
          environment: "node",
          globalSetup: ["./packages/db/src/test/global-setup.ts"],
          hookTimeout: 120_000,
          testTimeout: 30_000,
        },
      },
      {
        // The plan processor's `/normalize` against the running container (spec 0007). Needs
        // `bun run dev:infra`; fixtures are written into the `.data/files` folder the container reads.
        test: {
          name: "plan-processor",
          root: ".",
          include: ["packages/api/src/**/*.processor.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
      {
        resolve: {
          alias: [{ find: /^@\//, replacement: webSrc }],
        },
        test: {
          name: "web",
          root: "./apps/web",
          include: ["src/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
          env: { TZ: "America/New_York" },
        },
      },
    ],
  },
});
