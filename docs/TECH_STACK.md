# Tech Stack

> **Version rule for the agent:** do **not** guess versions. In Phase 0 run `npm view <pkg> version` for each package below, install the latest stable that satisfies the "Target" column, and record the exact version in the **Pinned** column. Lockfile is committed. If a newer major breaks compatibility between libraries (e.g. zod vs. Fastify type provider), pick the compatible set and log it in [DECISIONS](DECISIONS.md).

---

## 1. Runtime and language

| Choice          | Target                                     | Pinned                            | Notes                                                                                                                                   |
| --------------- | ------------------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js         | 24 LTS (`engines.node >= 24`)              | `24.22.1` (`@types/node@24.19.4`) | `.nvmrc` committed (`24`)                                                                                                               |
| TypeScript      | latest stable 5.x+, `strict`               | `6.0.3`                           | `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`; pinned `<6.1.0` for `typescript-eslint` (see ADR-016) |
| Module system   | ESM only (`"type": "module"`, `NodeNext`)  | `NodeNext`                        | No CommonJS in source                                                                                                                   |
| Package manager | pnpm via corepack (`packageManager` field) | `12.21.0`                         | Workspaces, `--frozen-lockfile` in CI                                                                                                   |
| Dev runner      | `tsx`                                      | `4.23.15`                         | `tsx watch` for dev; compiled `node dist/...` for prod                                                                                  |

## 2. Backend

| Purpose            | Library                                                          | Target                                   | Pinned                                                                             |
| ------------------ | ---------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| HTTP server        | `fastify`                                                        | 5.x                                      | `5.12.8`                                                                           |
| Security headers   | `@fastify/helmet`                                                | latest                                   | `13.2.0`                                                                           |
| Rate limiting      | `@fastify/rate-limit`                                            | latest                                   | `11.3.0`                                                                           |
| Cookies            | `@fastify/cookie`                                                | latest                                   | `11.1.5`                                                                           |
| Static (dashboard) | `@fastify/static`                                                | latest                                   | `11.0.0`                                                                           |
| Validation         | `zod`                                                            | latest compatible with the type provider | `4.6.7`                                                                            |
| Zod ↔ Fastify      | `fastify-type-provider-zod`                                      | verify zod major compatibility           | `7.0.0`                                                                            |
| Queue              | `bullmq` (uses `ioredis`)                                        | 5.x                                      | `5.81.6`                                                                           |
| Redis client       | `ioredis`                                                        | version required by BullMQ               | `5.11.1`                                                                           |
| ORM / migrations   | `prisma` + `@prisma/client`                                      | latest stable                            | `prisma@7.10.1`, `@prisma/client@7.10.1`, `@prisma/adapter-pg@7.10.1`, `pg@8.23.1` |
| Logging            | `pino` (+ `pino-pretty` dev only)                                | latest                                   | `pino@10.4.0`, `pino-pretty@13.2.0`                                                |
| Metrics            | `prom-client`                                                    | latest                                   | `15.1.3`                                                                           |
| GitHub             | `octokit` (App, throttling, retry, paginate)                     | latest                                   | `5.0.5`                                                                            |
| Diff parsing       | `parse-diff` (replace with own ~100-line parser if unmaintained) | latest                                   | own parser (`packages/analyzer/src/diff-parser.ts`)                                |
| Tar extraction     | `tar`                                                            | latest                                   | `8.0.2`                                                                            |
| Glob matching      | `picomatch`                                                      | latest                                   | `4.0.7` (`@types/picomatch@4.0.3`)                                                 |
| LLM                | `@anthropic-ai/sdk`                                              | latest                                   | `1.14.0`                                                                           |

## 3. Static analysis

| Purpose  | Library                                                 | Notes                                                                                                                                                                                     |
| -------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parsing  | **`web-tree-sitter`** (WASM)                            | `0.27.2`. No native compile in Docker/CI. See ADR-005.                                                                                                                                    |
| Grammars | `.wasm` for `javascript`, `typescript`, `tsx`, `python` | Vendored into `packages/analyzer/grammars/` from `tree-sitter-javascript@0.25.0`, `tree-sitter-typescript@0.23.2`, `tree-sitter-python@0.25.0` with `PROVENANCE.md` (ABI 14/15 verified). |
| Graph    | own implementation (adjacency maps)                     | No graph library needed; BFS only                                                                                                                                                         |

## 4. Dashboard (`apps/dashboard`)

| Purpose               | Library                                                             | Pinned / Target                                                                                                          |
| --------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| UI                    | `react` + `react-dom`                                               | `19.3.1` (`@types/react@19.3.3`, `@types/react-dom@19.3.0`)                                                              |
| Build                 | `vite` + `@vitejs/plugin-react`                                     | `vite@8.4.0`, `@vitejs/plugin-react@6.3.0`                                                                               |
| Styling               | `tailwindcss` + `@tailwindcss/vite`                                 | `4.3.5` (tokens from [DESIGN_SYSTEM](DESIGN_SYSTEM.md))                                                                  |
| Routing               | `react-router`                                                      | `8.5.3`                                                                                                                  |
| Data fetching         | `@tanstack/react-query`                                             | `5.108.4`                                                                                                                |
| Charts                | `recharts`                                                          | `3.11.3`                                                                                                                 |
| Accessible primitives | `@radix-ui/*` (only the ones used)                                  | — (custom accessible primitives used)                                                                                    |
| Fonts                 | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` | `5.3.0` (self-hosted, no CDN)                                                                                            |
| Icons                 | `lucide-react`                                                      | `1.84.0`                                                                                                                 |

## 5. Data and infrastructure

| Component                 | Choice                                     | Notes                                                          |
| ------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Database                  | PostgreSQL 17 (>= 16)                      | `timestamptz` everywhere                                       |
| Queue store               | Redis 7.x                                  | `maxmemory-policy noeviction`, AOF on. **Required by BullMQ.** |
| Containers                | Docker + Compose                           | multi-stage, non-root                                          |
| Reverse proxy (prod ref.) | Caddy                                      | automatic TLS                                                  |
| Metrics                   | Prometheus + Grafana (optional dashboards) |                                                                |
| CI/CD                     | GitHub Actions                             |                                                                |
| Registry                  | GHCR                                       |                                                                |
| Dev webhook tunnel        | smee.io (`smee-client`)                    | `5.0.0` (root devDependency, `pnpm dev:smee`)                  |

## 6. Quality tooling

| Purpose              | Tool                                                                             | Pinned                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lint                 | ESLint flat config + `typescript-eslint` (type-aware) + `eslint-plugin-import-x` | `eslint@10.16.0`, `@eslint/js@10.0.1`, `typescript-eslint@8.74.0`, `eslint-plugin-import-x@4.18.1`, `eslint-import-resolver-typescript@4.4.5`, `eslint-config-prettier@10.1.9` |
| Format               | Prettier 3                                                                       | `prettier@3.10.1`                                                                                                                                                              |
| Tests                | Vitest + `@vitest/coverage-v8`                                                   | `vitest@5.1.2`, `@vitest/coverage-v8@5.1.2`                                                                                                                                    |
| Integration infra    | `testcontainers` (`@testcontainers/postgresql`, `@testcontainers/redis`)         | `testcontainers@12.2.2`, `@testcontainers/postgresql@12.2.2`, `@testcontainers/redis@12.2.2`                                                                                   |
| HTTP mocking         | `msw` (Node)                                                                     | `3.0.8`                                                                                                                                                                        |
| Component tests      | `@testing-library/react`, `vitest-axe`                                           | `@testing-library/react@16.3.3`, `@testing-library/jest-dom@8.0.0`, `@testing-library/user-event@14.6.13`, `vitest-axe@0.1.0`, `axe-core@4.14.1`, `jsdom@31.0.1` |
| E2E smoke (optional) | Playwright                                                                       |                                                                                                                                                                                |
| Load                 | `autocannon`                                                                     | `9.0.0` (`@types/autocannon@7.12.7`)                                                                                                                                           |
| Git hygiene          | `husky`, `lint-staged`, `@commitlint/cli` + `@commitlint/config-conventional`    | `husky@9.1.7`, `lint-staged@17.6.2`, `@commitlint/cli@21.2.4`, `@commitlint/config-conventional@21.2.4`                                                                        |
| Secret scan          | `gitleaks` (hook + CI)                                                           | `8.30.1` (local)                                                                                                                                                               |
| Static security      | CodeQL, `pnpm audit`, Trivy (images), Dependabot                                 |                                                                                                                                                                                |

## 7. Libraries to **avoid**

| Avoid                                     | Use instead                                           | Reason                                      |
| ----------------------------------------- | ----------------------------------------------------- | ------------------------------------------- |
| `express`, `koa`, `body-parser`           | Fastify                                               | Consistency, schema-first, raw body control |
| `axios`, `node-fetch`, `request`          | Octokit / global `fetch`                              | Fewer deps                                  |
| `jest`, `mocha`                           | Vitest                                                | One test runner                             |
| `ts-node`, `nodemon`                      | `tsx`                                                 | Faster, ESM-friendly                        |
| `bull` (legacy)                           | `bullmq`                                              | Maintained                                  |
| `winston`, `bunyan`                       | `pino`                                                | Speed, redaction                            |
| `moment`, full `lodash`                   | native / small utils                                  | Bundle and maintenance                      |
| `typeorm`, `sequelize`, `mongoose`        | Prisma                                                | One data layer                              |
| native `tree-sitter` bindings             | `web-tree-sitter`                                     | Native build pain in CI/Docker              |
| `dotenv` at runtime in prod               | env injected by platform; `--env-file` in dev         | Avoid hidden config                         |
| NestJS, GraphQL, microservice frameworks  | plain Fastify modules                                 | Scope control                               |
| UI kits (MUI, Chakra), CSS-in-JS runtimes | Tailwind + Radix primitives                           | Weight and control                          |
| `any`, `// @ts-ignore`                    | `unknown` + narrowing, `@ts-expect-error` with reason | Type safety                                 |
| `console.log`                             | `logger` from `packages/shared`                       | Structured logs                             |

## 8. Environment variables (canonical list)

Validated at startup by `packages/shared/src/config.ts` (zod); process exits on invalid config. Mirror in `.env.example` (no real values).

| Variable                                    | Used by     | Description                                              |
| ------------------------------------------- | ----------- | -------------------------------------------------------- |
| `NODE_ENV`                                  | all         | `development` / `test` / `production`                    |
| `LOG_LEVEL`                                 | all         | `info` default                                           |
| `PORT`                                      | api         | default `3000`                                           |
| `PUBLIC_BASE_URL`                           | api         | external URL (OAuth callback, comment links)             |
| `DATABASE_URL`                              | api, worker | Postgres connection string                               |
| `REDIS_URL`                                 | api, worker | Redis connection string                                  |
| `GITHUB_APP_ID`                             | api, worker | numeric App ID                                           |
| `GITHUB_APP_PRIVATE_KEY`                    | worker, api | PEM (supports `\n`-escaped or base64)                    |
| `GITHUB_WEBHOOK_SECRET`                     | api         | current webhook secret                                   |
| `GITHUB_WEBHOOK_SECRET_PREVIOUS`            | api         | optional, for rotation                                   |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | api         | App's OAuth credentials (dashboard login)                |
| `SESSION_TTL_HOURS`                         | api         | default `8`                                              |
| `METRICS_TOKEN`                             | api, worker | bearer token for `/metrics`                              |
| `LLM_PROVIDER`                              | worker      | `anthropic` (default) or `opencode`                      |
| `ANTHROPIC_API_KEY`                         | worker      | Anthropic key (required when `LLM_PROVIDER=anthropic`)   |
| `OPENCODE_API_KEY`                          | worker      | OpenCode Zen key (required when `LLM_PROVIDER=opencode`) |
| `OPENCODE_BASE_URL`                         | worker      | default `https://opencode.ai/zen/v1`                     |
| `LLM_MODEL`                                 | worker      | e.g. `claude-sonnet-4-5` (verify availability)           |
| `LLM_MAX_INPUT_TOKENS`                      | worker      | per-call cap                                             |
| `LLM_MAX_OUTPUT_TOKENS`                     | worker      | per-call cap                                             |
| `REPO_DAILY_TOKEN_BUDGET`                   | worker      | default per-repo daily budget                            |
| `WORKER_CONCURRENCY`                        | worker      | default `4`                                              |
| `JOB_ATTEMPTS`                              | worker      | default `5`                                              |
| `MAX_DIFF_BYTES`                            | worker      | default 1 MB                                             |
| `MAX_TARBALL_MB`                            | worker      | default 100                                              |
| `MAX_GRAPH_FILES`                           | worker      | default 20000                                            |
| `IMPACT_MAX_DEPTH` / `IMPACT_MAX_NODES`     | worker      | defaults 3 / 200                                         |
