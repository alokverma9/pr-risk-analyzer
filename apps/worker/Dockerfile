# ── Stage 1: install production dependencies ───────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/worker/package.json         ./apps/worker/
COPY packages/shared/package.json     ./packages/shared/
COPY packages/db/package.json         ./packages/db/
COPY packages/queue/package.json      ./packages/queue/
COPY packages/github/package.json     ./packages/github/
COPY packages/analyzer/package.json   ./packages/analyzer/
COPY packages/llm/package.json        ./packages/llm/

RUN pnpm install --frozen-lockfile --filter @pra/worker... --prod

# ── Stage 2: compile TypeScript ────────────────────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json tsconfig.json ./
COPY apps/worker/package.json  apps/worker/tsconfig.json  ./apps/worker/
COPY packages/shared/package.json   packages/shared/tsconfig.json ./packages/shared/
COPY packages/db/package.json       packages/db/tsconfig.json     ./packages/db/
COPY packages/queue/package.json    packages/queue/tsconfig.json  ./packages/queue/
COPY packages/github/package.json   packages/github/tsconfig.json ./packages/github/
COPY packages/analyzer/package.json packages/analyzer/tsconfig.json ./packages/analyzer/
COPY packages/llm/package.json      packages/llm/tsconfig.json    ./packages/llm/

RUN pnpm install --frozen-lockfile

# Copy source
COPY apps/worker/src      ./apps/worker/src
COPY packages/shared/src  ./packages/shared/src
COPY packages/db/src      ./packages/db/src
COPY packages/db/prisma   ./packages/db/prisma
COPY packages/db/prisma.config.ts ./packages/db/
COPY packages/queue/src   ./packages/queue/src
COPY packages/github/src  ./packages/github/src
COPY packages/analyzer/src ./packages/analyzer/src
COPY packages/analyzer/grammars ./packages/analyzer/grammars
COPY packages/llm/src     ./packages/llm/src
COPY packages/llm/prompts ./packages/llm/prompts

RUN pnpm db:generate
RUN pnpm --filter @pra/worker... build

# ── Stage 3: production image ──────────────────────────────────────────────────
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime

# Security: run as non-root and strip bundled package managers from runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg && \
    addgroup -S pra && adduser -S pra -G pra

WORKDIR /app

# Copy production node_modules (root store + workspace package links)
COPY --from=deps /app/node_modules             ./node_modules
COPY --from=deps /app/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=deps /app/packages/shared/node_modules   ./packages/shared/node_modules
COPY --from=deps /app/packages/db/node_modules       ./packages/db/node_modules
COPY --from=deps /app/packages/queue/node_modules    ./packages/queue/node_modules
COPY --from=deps /app/packages/github/node_modules   ./packages/github/node_modules
COPY --from=deps /app/packages/analyzer/node_modules ./packages/analyzer/node_modules
COPY --from=deps /app/packages/llm/node_modules      ./packages/llm/node_modules

# Copy compiled output
COPY --from=builder /app/apps/worker/dist    ./apps/worker/dist
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/db/dist     ./packages/db/dist
COPY --from=builder /app/packages/queue/dist  ./packages/queue/dist
COPY --from=builder /app/packages/github/dist ./packages/github/dist
COPY --from=builder /app/packages/analyzer/dist ./packages/analyzer/dist
COPY --from=builder /app/packages/llm/dist   ./packages/llm/dist

# Copy WASM grammars and LLM prompts (runtime data, not compiled)
COPY --from=builder /app/packages/analyzer/grammars ./packages/analyzer/grammars
COPY --from=builder /app/packages/llm/prompts       ./packages/llm/prompts

# Generated Prisma client
COPY --from=builder /app/packages/db/src/generated ./packages/db/src/generated
COPY --from=builder /app/packages/db/prisma        ./packages/db/prisma

# Package manifests for module resolution
COPY --from=builder /app/packages/db/package.json         ./packages/db/package.json
COPY --from=builder /app/packages/db/prisma.config.ts     ./packages/db/prisma.config.ts
COPY --from=builder /app/packages/shared/package.json     ./packages/shared/package.json
COPY --from=builder /app/packages/queue/package.json      ./packages/queue/package.json
COPY --from=builder /app/packages/github/package.json     ./packages/github/package.json
COPY --from=builder /app/packages/analyzer/package.json   ./packages/analyzer/package.json
COPY --from=builder /app/packages/llm/package.json        ./packages/llm/package.json
COPY --from=builder /app/apps/worker/package.json         ./apps/worker/package.json
COPY --from=builder /app/package.json                     ./package.json

ENV NODE_ENV=production

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${WORKER_HTTP_PORT:-9101}/readyz || exit 1

USER pra

EXPOSE 9101

CMD ["node", "apps/worker/dist/main.js"]
