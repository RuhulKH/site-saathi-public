# site-saathi

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines Next.js, Hono, TRPC, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **Next.js** - Full-stack React framework
- **React Native** - Build mobile apps using React
- **Expo** - Tools for React Native development
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Hono** - Lightweight, performant server framework
- **tRPC** - End-to-end type-safe APIs
- **Bun** - Runtime environment
- **Prisma** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Turborepo** - Optimized monorepo build system

## Getting Started

The stack is recorded in [spec 0001](docs/specs/_root/0001-stack-architecture/index.md). Locally, the infrastructure runs in Docker and the apps run on your machine with hot reload, behind the same Caddy routing as production.

1. Install dependencies (this also generates the env types):

   ```bash
   bun install
   ```

2. Create each app's local `.env` from its `.env.schema` (`apps/server`, `apps/web`, `apps/worker`, `packages/db`). Dev values:

   | App | Variable | Dev value |
   |---|---|---|
   | server | `BETTER_AUTH_URL`, `CORS_ORIGIN` | `http://localhost:8080` |
   | server, worker | `DATABASE_URL` | `postgresql://site_saathi_app:app_password@localhost:5432/site-saathi` |
   | server, worker | `VALKEY_URL` | `redis://localhost:6379` |
   | server, worker | `FILES_DIR` | `../../.data/files` |
   | worker | `AUDIT_DIR` | `../../.data/audit` |
   | worker | `GOTENBERG_URL` | `http://localhost:3010` |
   | worker | `PLAN_PROCESSOR_URL` | `http://localhost:8000` |
   | web | `SERVER_URL` | `http://localhost:3000` |
   | db | `MIGRATE_DATABASE_URL` | `postgresql://site_saathi_owner:owner_password@localhost:5432/site-saathi` |

   The server also needs `BETTER_AUTH_SECRET` (32 characters or more). The apps connect as `site_saathi_app`, which may read the audit trail but never change it; only migrations use the owner login (spec 0006).

3. Start the infrastructure (Postgres, Valkey, Gotenberg, the plan processor, and Caddy):

   ```bash
   bun run dev:infra
   ```

   A new Postgres volume creates both logins from `infra/postgres/init/01-roles.sql`. On a volume made before spec 0006, run it once (it is safe to run again):

   ```bash
   bun run db:roles
   ```

4. Apply the migrations (from `packages/db`):

   ```bash
   cd packages/db && bun run db:migrate:deploy
   ```

5. Run web (3001), server (3000), and worker on your machine:

   ```bash
   bun run dev
   ```

Open the app at [http://localhost:8080](http://localhost:8080). Always use this address, not 3001: Caddy sends `/api/auth/*`, `/trpc/*`, `/events/*`, `/files/*`, and `/health` to the server and everything else to Next.js, so cookies and live streams behave as in production.

`bun run dev:replica` starts a second server on 3002, which Caddy also balances to. `bun run dev:infra:stop` stops the containers.

**On Windows:** set `DO_NOT_TRACK=1` in your user environment. Varlock sends anonymous telemetry when it loads env, and on Windows the process can then crash on exit (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`), which stops `bun install`, the dev servers, and Prisma.

### Working examples

From `apps/worker`, with the worker running:

- `bun run publish-test-event <siteId>`: publishes a `test.ping` live event. Watch it at [/dev/events](http://localhost:8080/dev/events) (development only, sign in first).
- `bun run schedule-delayed-ping`: a delayed job 10 seconds out; the worker logs how late it ran.
- `bun run render-sample-pdf`: renders a sample receipt through Gotenberg and saves it; open `/files/<id>` signed in.
- `bun run detect-plan <fileId>`: calls the plan processor for a file uploaded with `POST /files?kind=layout_plan`.

## Database

Schema changes ship as Prisma migrations in `packages/db/prisma/migrations`. Create one with `bun run db:migrate`. In Docker, the one shot `migrate` service applies them before the server and worker start. Use `bun run db:push` only on your own machine, never against a shared database.

Migrations run as `site_saathi_owner` (`MIGRATE_DATABASE_URL`); everything else connects as `site_saathi_app` (`DATABASE_URL`). Every new domain table gets `<table>_audit` and `<table>_stamp_actor` triggers in its migration, and every write runs in a transaction that names who made it: `ctx.db.$transaction` in procedures, `auditedTransaction` in jobs and scripts (spec 0006). The Postgres tests fail if a table has no audit trigger or a write has no context.

The worker copies every audit entry into a hash chained file in `AUDIT_DIR`. To check that file against Postgres (exit 1 on any break, change, or gap):

```bash
bun run audit:verify -- [--since YYYY-MM-DD]
```

Generate the Prisma client again after changing the schema (`bun run check-types` and `bun run build` also do this for you):

```bash
bun run db:generate
```

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@site-saathi/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation; run `bun run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`; the framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

Production and staging each run on one VM with Docker Compose (spec 0001). Only Caddy publishes ports (80 and 443); every other service stays on the internal Docker network.

On the VM, once:

1. Copy `.env.example` to `.env` in the repo root and fill it in, the three Postgres passwords included. It sets `COMPOSE_FILE`, so plain `docker compose` uses `docker-compose.prod.yml` too.
2. Create the data folders on the data disk: `mkdir -p $DATA_DIR/{postgres,valkey,files,audit,caddy-data,caddy-config}`.
3. Put each app's production `.env` in `apps/server`, `apps/web`, and `apps/worker` (root owned, mode 600).

Each deploy (outside launch windows; take a disk snapshot before any migration):

```bash
git pull
docker compose build
docker compose up -d
```

The `migrate` service runs first; the server and worker wait for it. On a database created before spec 0006, run `bun run db:roles` once (with the new passwords in `.env` and the postgres service up) before the first deploy of that version; the `audit_trail` migration stops with a clear message until the logins exist. Check the audit file any time with `docker compose exec worker bun run audit:verify`. Check the published ports with `bun run prod:config` (or `docker compose config`). Roll back by checking out the previous tag and rebuilding.

## Project Structure

```
site-saathi/
├── apps/
│   ├── web/         # Frontend application (Next.js)
│   ├── native/      # Mobile application (React Native, Expo), parked for v1
│   ├── server/      # Backend API (Hono, TRPC), live events, files
│   ├── worker/      # Background jobs (BullMQ on Valkey), PDFs
│   └── plan-processor/  # Python FastAPI plan detection, internal only
├── infra/caddy/     # Caddyfile for every environment
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── api/         # API layer / business logic
│   ├── auth/        # Authentication configuration & logic
│   └── db/          # Database schema & queries
```

## Available Scripts

- `bun run dev`: Start web, server, and worker in development mode
- `bun run dev:infra`: Start Postgres, Valkey, Gotenberg, the plan processor, and Caddy in Docker
- `bun run dev:infra:stop`: Stop those containers
- `bun run dev:replica`: Start a second server on port 3002
- `bun run build`: Build all applications
- `bun run check-types`: Check TypeScript types across all apps
- `bun run dev:web`, `bun run dev:server`, `bun run dev:worker`: Start one app
- `bun run dev:native`: Start the React Native/Expo development server
- `bun run db:migrate`: Create and apply a migration (development)
- `bun run db:roles`: Create the owner and app database logins and hand everything to the owner (safe to run again)
- `bun run audit:verify`: Check the audit trail's hash chained file against Postgres
- `bun run db:push`: Push schema changes to your own database (development only)
- `bun run db:generate`: Generate the Prisma client
- `bun run db:studio`: Open database studio UI
- `bun run prod:config`: Print the resolved production compose config

## Better Auth Schema Generation

After changing auth plugins or schema options, run `bun run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.
