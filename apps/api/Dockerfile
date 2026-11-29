# ── Stage 1: build dashboard ──────────────────────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS dashboard-build

WORKDIR /build

RUN corepack enable

# Copy workspace manifests needed for pnpm workspace install
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/dashboard/package.json ./apps/dashboard/
COPY packages/shared/package.json ./packages/shared/
# Install only dashboard + shared deps (no token-secret env needed at build time)
RUN pnpm install --frozen-lockfile --filter @pra/dashboard --filter @pra/shared

COPY packages/shared/src ./packages/shared/src
COPY packages/shared/tsconfig.json ./packages/shared/
COPY tsconfig.base.json ./
COPY apps/dashboard ./apps/dashboard

RUN pnpm --filter @pra/dashboard build

# ── Stage 2: install production dependencies ───────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/shared/package.json   ./packages/shared/
COPY packages/db/package.json       ./packages/db/
COPY packages/queue/package.json    ./packages/queue/
COPY packages/github/package.json   ./packages/github/

# pnpm deploy prunes to prod deps only for the given filter
RUN pnpm install --frozen-lockfile --filter @pra/api... --prod

# ── Stage 3: compile TypeScript ────────────────────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json tsconfig.json ./
COPY apps/api/package.json  apps/api/tsconfig.json ./apps/api/
COPY packages/shared/package.json   packages/shared/tsconfig.json ./packages/shared/
COPY packages/db/package.json       packages/db/tsconfig.json     ./packages/db/
COPY packages/queue/package.json    packages/queue/tsconfig.json  ./packages/queue/
COPY packages/github/package.json   packages/github/tsconfig.json ./packages/github/

RUN pnpm install --frozen-lockfile

# Copy source
COPY apps/api/src      ./apps/api/src
COPY packages/shared/src ./packages/shared/src
COPY packages/db/src     ./packages/db/src
COPY packages/db/prisma  ./packages/db/prisma
COPY packages/db/prisma.config.ts ./packages/db/
COPY packages/queue/src  ./packages/queue/src
COPY packages/github/src ./packages/github/src

RUN pnpm db:generate
RUN pnpm --filter @pra/api... build

# ── Stage 4: production image ──────────────────────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime

# Security: run as non-root and strip bundled package managers from runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg && \
    addgroup -S pra && adduser -S pra -G pra

WORKDIR /app

# Copy production node_modules from deps stage (root store + workspace package links)
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps /app/packages/queue/node_modules ./packages/queue/node_modules
COPY --from=deps /app/packages/github/node_modules ./packages/github/node_modules

# Copy compiled output
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/db/dist     ./packages/db/dist
COPY --from=builder /app/packages/queue/dist  ./packages/queue/dist
COPY --from=builder /app/packages/github/dist ./packages/github/dist

# Copy generated Prisma client (needed at runtime)
COPY --from=builder /app/packages/db/src/generated ./packages/db/src/generated
COPY --from=builder /app/packages/db/prisma        ./packages/db/prisma

# Copy Prisma config and package.json files (required for prisma client resolution)
COPY --from=builder /app/packages/db/package.json         ./packages/db/package.json
COPY --from=builder /app/packages/db/prisma.config.ts     ./packages/db/prisma.config.ts
COPY --from=builder /app/packages/shared/package.json     ./packages/shared/package.json
COPY --from=builder /app/packages/queue/package.json      ./packages/queue/package.json
COPY --from=builder /app/packages/github/package.json     ./packages/github/package.json
COPY --from=builder /app/apps/api/package.json            ./apps/api/package.json
COPY --from=builder /app/package.json                     ./package.json

# Copy built dashboard
COPY --from=dashboard-build /build/apps/dashboard/dist ./apps/dashboard/dist

# No secrets in image: all sensitive config comes from env at runtime
ENV NODE_ENV=production

# Health check on the API's /readyz endpoint
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3000}/readyz || exit 1

USER pra

EXPOSE 3000

CMD ["node", "apps/api/dist/main.js"]
