import path from "node:path";

import { defineConfig, env } from "prisma/config";
import "varlock/auto-load";

export default defineConfig({
  schema: path.join("prisma", "schema"),
  migrations: {
    path: path.join("prisma", "migrations"),
  },
  // Migrations run as the owner login; the app login cannot create or alter tables (spec 0006).
  datasource: {
    url: env("MIGRATE_DATABASE_URL"),
  },
});
