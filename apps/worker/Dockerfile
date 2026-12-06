FROM oven/bun:1.4.4 AS builder
WORKDIR /app

COPY . .
RUN --mount=type=secret,id=web_env,target=/app/apps/web/.env.local --mount=type=secret,id=server_env,target=/app/apps/server/.env.local --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
# Generating the Prisma client only reads the URL; it never connects.
RUN cd packages/db && DATABASE_URL=postgresql://build:build@localhost:5432/build MIGRATE_DATABASE_URL=postgresql://build:build@localhost:5432/build bun run db:generate

ENV NODE_ENV=production
RUN cd apps/worker && bun run build

FROM oven/bun:1.4.4 AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app /app

WORKDIR /app/apps/worker
CMD ["bun", "dist/index.mjs"]
