FROM oven/bun:1.4.4 AS deps
WORKDIR /app

COPY . .
RUN --mount=type=secret,id=web_env,target=/app/apps/web/.env.local --mount=type=secret,id=server_env,target=/app/apps/server/.env.local --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
# Generating the Prisma client only reads the URL; it never connects.
RUN cd packages/db && DATABASE_URL=postgresql://build:build@localhost:5432/build MIGRATE_DATABASE_URL=postgresql://build:build@localhost:5432/build bun run db:generate

# One shot `migrate` service: carries the Prisma CLI and schema, runs before server and worker.
FROM deps AS migrate
ENV NODE_ENV=production
WORKDIR /app/packages/db
CMD ["bun", "run", "db:migrate:deploy"]

FROM deps AS builder
ENV NODE_ENV=production
RUN cd apps/server && bun run build

FROM oven/bun:1.4.4 AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app /app

EXPOSE 3000

WORKDIR /app/apps/server
CMD ["bun", "dist/index.mjs"]
