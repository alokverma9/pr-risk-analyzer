# PR Risk Analyzer

[![CI](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/ci.yml)
[![Security](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/security.yml/badge.svg)](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/security.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A GitHub App that scores pull requests for architectural risk, breaking changes and missing tests, using static analysis plus structured LLM scoring.

Reviewers see what changed, not what it can break. PR Risk Analyzer verifies signed webhooks, processes each pull request asynchronously, maps downstream impact with tree-sitter import graphs, and posts one living comment with a validated risk score. A dashboard tracks latency and token spend per repository.

---

## Screenshots

### Dashboard (light & dark themes)

| Light | Dark |
|---|---|
| ![PR Risk Analyzer dashboard in light theme](docs/assets/dashboard-light.png) | ![PR Risk Analyzer dashboard in dark theme](docs/assets/dashboard-dark.png) |

### PR comment output

Each analyzed pull request receives a single living comment (updated in place on subsequent pushes via a hidden `<!-- pr-risk-analyzer:v1 -->` marker) containing the overall risk score and level, category breakdown, reasons with file references, collapsible downstream impact and test-gap lists, and suggested actions. See [docs/CONTENT.md](docs/CONTENT.md#1-pr-comment-the-main-product-surface) for the exact comment format and notice templates.

---

## Architecture

```mermaid
flowchart LR
    GH[GitHub] -- "signed webhook" --> API
    subgraph Node.js services
      API["apps/api<br/>Fastify: webhook + dashboard API + static SPA"]
      W["apps/worker<br/>BullMQ workers + maintenance jobs"]
    end
    API -- "enqueue (jobId = runId)" --> R[(Redis)]
    R -- "jobs" --> W
    API <--> PG[(PostgreSQL)]
    W <--> PG
    W -- "diff, tarball, comments (installation token)" --> GH
    W -- "structured scoring" --> LLM[LLM provider]
    PROM[Prometheus] -- scrape --> API
    PROM -- scrape --> W
    DASH["apps/dashboard<br/>React SPA"] -- "/api/v1" --> API
```

Two deployable Node.js 24 services (`apps/api` and `apps/worker`) share one PostgreSQL database and Redis instance. `apps/dashboard` is a React + Vite + Tailwind SPA compiled into the API image and served same-origin. Full details live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Features

- **Verified, idempotent webhook ingestion**: HMAC-SHA256 verification over raw request bytes (`crypto.timingSafeEqual`, zero-downtime secret rotation), `X-GitHub-Delivery` primary-key deduplication, and `UNIQUE (pull_request_id, head_sha)` run constraints.
- **Asynchronous BullMQ pipeline**: Fast `202` webhook acknowledgement, exponential backoff with jitter, dead-letter queue (`pr-analysis-dlq`), stale-run superseding, and a maintenance sweeper for crash recovery.
- **Parse-only static analysis (`web-tree-sitter`)**: Builds repository import graphs for TypeScript, JavaScript, and Python from head-SHA tarballs; computes bounded reverse-BFS downstream impact, exported API breaking changes, and test coverage gaps without ever executing target repository code.
- **Structured, cost-bounded LLM scoring**: Forced tool-use JSON schema validated with `zod`, one repair retry, server-derived risk levels, prompt-injection fencing, secret redaction, per-run input caps, and per-repo daily token budgets. Supports Anthropic (`claude-sonnet-4-5`) and OpenCode Zen.
- **Single living PR comment**: Upserts one comment per PR with sanitized markdown (no raw HTML, escaped `#` issue refs and `@` mentions).
- **Observability & dashboard**: GitHub OAuth (PKCE) login with Redis-backed `__Host-session` cookies, per-repo latency (`p50`/`p95`) and token/cost trends, Prometheus `/metrics`, and `/healthz` + `/readyz` probes.
- **Hardened containers & CI/CD**: Non-root multi-stage Docker images, read-only root filesystems, Caddy TLS reverse proxy, Trivy image scanning, gitleaks, CodeQL, and `pnpm audit`.

---

## How it works

1. **Ingestion (`apps/api`)**: GitHub sends a signed `pull_request` webhook. The API verifies `X-Hub-Signature-256` over the raw body, deduplicates on `X-GitHub-Delivery`, upserts the PR, supersedes older queued runs for the same PR, inserts a `queued` analysis run, and enqueues a BullMQ job (`jobId = runId`).
2. **Queue & claim (`apps/worker`)**: The worker atomically claims the run (`queued` → `running`) via compare-and-set and verifies the head SHA is still the latest for the PR.
3. **Static analysis (`packages/analyzer`, `packages/github`)**: Fetches the `base...head` diff and streams the `head` tarball into a capped temporary directory. Tree-sitter (WASM) extracts imports and exported symbols to compute downstream blast radius, breaking API changes, and test gaps.
4. **LLM scoring (`packages/llm`)**: Redacts secrets, compacts evidence within token caps, checks the repository's daily token budget, and requests a structured tool call from the configured LLM provider. The response is validated with `zod` and the risk level (`low`, `medium`, `high`, `critical`) is derived server-side.
5. **PR comment (`packages/github`)**: Upserts a single comment on the PR using the `<!-- pr-risk-analyzer:v1 -->` marker, then records stage timings and token usage in PostgreSQL.

---

## Quickstart (local development)

### Prerequisites

- **Node.js** 24 LTS (see [`.nvmrc`](.nvmrc))
- **pnpm** via Corepack (`corepack enable`)
- **Docker** (for PostgreSQL 17 and Redis 7)
- **gitleaks** (required by the pre-commit hook)

### 1. Install dependencies and start Postgres + Redis

```bash
corepack enable
pnpm install
pnpm dev:infra
```

### 2. Configure environment

```bash
cp .env.example .env
```

Fill in your development GitHub App credentials (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`), `METRICS_TOKEN`, and your LLM key (`ANTHROPIC_API_KEY` or `OPENCODE_API_KEY` with `LLM_PROVIDER=opencode`).

### 3. Run database migrations and build

```bash
pnpm db:migrate
pnpm build
```

Optional: seed sample data for the dashboard (`pnpm db:seed`).

### 4. Start the API, worker, and webhook tunnel

```bash
pnpm dev
```

In a second terminal, forward GitHub webhooks to your local API (set the smee channel URL as your dev GitHub App's webhook URL):

```bash
pnpm dev:smee -- --url https://smee.io/<your-channel>
```

The API listens on `http://localhost:3000` (health check: `GET /healthz`, readiness: `GET /readyz`) and serves the built dashboard SPA.

For production container deployment, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/RUNBOOK.md](docs/RUNBOOK.md).

---

## Configuration

All environment variables are validated at startup with `zod` in [`packages/shared/src/config.ts`](packages/shared/src/config.ts). See [`.env.example`](.env.example) for a template.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | No | `development` | `development`, `test`, or `production` |
| `LOG_LEVEL` | No | `info` | Pino log level (`fatal`..`trace`, `silent`) |
| `PORT` | No | `3000` | HTTP port for `apps/api` |
| `WORKER_HTTP_PORT` | No | `9101` | Health/metrics HTTP port for `apps/worker` |
| `PUBLIC_BASE_URL` | Yes | — | External base URL for OAuth callbacks and PR comment links |
| `DATABASE_URL` | Yes | — | PostgreSQL connection URL (`postgres://` or `postgresql://`) |
| `REDIS_URL` | Yes | — | Redis connection URL (`redis://` or `rediss://`) |
| `GITHUB_APP_ID` | Yes | — | GitHub App numeric ID |
| `GITHUB_APP_PRIVATE_KEY` | Yes | — | App private key (raw PEM, `\n`-escaped PEM, or base64 PEM) |
| `GITHUB_WEBHOOK_SECRET` | Yes | — | Primary webhook HMAC secret |
| `GITHUB_WEBHOOK_SECRET_PREVIOUS` | No | — | Optional previous secret during zero-downtime rotation |
| `GITHUB_CLIENT_ID` | Yes | — | GitHub App OAuth client ID (dashboard login) |
| `GITHUB_CLIENT_SECRET` | Yes | — | GitHub App OAuth client secret |
| `SESSION_TTL_HOURS` | No | `8` | Dashboard session TTL in hours |
| `METRICS_TOKEN` | Yes | — | Bearer token for `GET /metrics` |
| `LLM_PROVIDER` | No | `anthropic` | `anthropic` or `opencode` |
| `ANTHROPIC_API_KEY` | Conditional | — | Required when `LLM_PROVIDER=anthropic` |
| `OPENCODE_API_KEY` | Conditional | — | Required when `LLM_PROVIDER=opencode` |
| `OPENCODE_BASE_URL` | No | `https://opencode.ai/zen/v1` | OpenCode Zen API base URL |
| `LLM_MODEL` | No | `claude-sonnet-4-5` | Model identifier passed to the active provider |
| `LLM_MAX_INPUT_TOKENS` | No | `60000` | Per-run input token cap |
| `LLM_MAX_OUTPUT_TOKENS` | No | `2048` | Per-run output token cap |
| `REPO_DAILY_TOKEN_BUDGET` | No | `500000` | Per-repository daily token budget |
| `WORKER_CONCURRENCY` | No | `4` | Concurrent BullMQ jobs per worker |
| `JOB_ATTEMPTS` | No | `5` | Max delivery/analysis attempts before DLQ |
| `MAX_DIFF_BYTES` | No | `1048576` | Max diff size (1 MiB) before skipping as too large |
| `MAX_TARBALL_MB` | No | `100` | Max extracted tarball size in MiB |
| `MAX_GRAPH_FILES` | No | `20000` | Max source files indexed into the import graph |
| `IMPACT_MAX_DEPTH` | No | `3` | Reverse-BFS depth limit for downstream impact |
| `IMPACT_MAX_NODES` | No | `200` | Reverse-BFS node limit for downstream impact |
| `TRUST_PROXY` | No | `false` | Trust reverse-proxy `X-Forwarded-For` headers (`true` behind Caddy/nginx) |

---

## Design decisions and tradeoffs

Key architectural choices and their tradeoffs are documented in [docs/DECISIONS.md](docs/DECISIONS.md):

- **WASM `web-tree-sitter` over native bindings** ([ADR-005](docs/DECISIONS.md#adr-005-web-tree-sitter-wasm-instead-of-native-bindings)): Eliminates native C++ build toolchains in Alpine/slim containers at the cost of slightly slower parsing.
- **Head-SHA tarball snapshot over `git clone`** ([ADR-006](docs/DECISIONS.md#adr-006-repository-snapshot-via-tarball)): Streams a single archive without a `git` binary or credentialed subprocesses; huge repositories gracefully degrade to diff-only mode.
- **Four-layer idempotency + lightweight outbox** ([ADR-007](docs/DECISIONS.md#adr-007-layered-idempotency), [ADR-008](docs/DECISIONS.md#adr-008-post-commit-enqueue-with-sweeper-lightweight-outbox)): Delivery PK, unique `(pull_request_id, head_sha)`, BullMQ `jobId = runId` + DB CAS, and a 1-minute sweeper guarantee zero lost events without a separate outbox dispatcher.
- **Forced tool schema + server-derived risk level** ([ADR-009](docs/DECISIONS.md#adr-009-llm-via-forced-tool-schema--zod-validation)): Prevents free-form JSON fragility and prompt-injected severity labels.
- **Same-origin SPA + stateless user auth** ([ADR-010](docs/DECISIONS.md#adr-010-dashboard-served-by-the-api-redis-sessions-no-stored-user-tokens)): Discards the user's GitHub OAuth token immediately after resolving accessible repositories; stores only an opaque session ID in Redis.
- **PostgreSQL for per-repo metrics, Prometheus for infra** ([ADR-013](docs/DECISIONS.md#adr-013-per-repo-metrics-in-the-db-infra-metrics-in-prometheus)): Avoids unbounded repository label cardinality in Prometheus.

---

## Limitations

- **Supported languages**: Static import-graph, breaking-change, and test-gap analysis supports **TypeScript, JavaScript, and Python** only. PRs with no supported source files are recorded as `skipped` (`no_supported_files`).
- **Best-effort static analysis**: Import resolution is parse-only and does not execute code; dynamic `import()` expressions, dependency injection containers, reflection, and runtime-only coupling are not tracked.
- **Size and time caps**: Diffs larger than `MAX_DIFF_BYTES` (default 1 MiB) are skipped with a notice; repositories exceeding `MAX_TARBALL_MB` or `MAX_GRAPH_FILES` fall back to diff-only analysis; reverse-BFS impact traversal is capped at `IMPACT_MAX_DEPTH` and `IMPACT_MAX_NODES`.
- **Single-provider runtime**: One `LLM_PROVIDER` (`anthropic` or `opencode`) is configured per deployment; LLM scores are advisory.

---

## Roadmap (post-v1.0)

- GitHub Check Run status integration and `/risk rerun` slash command
- Per-repository `.pr-risk.yml` configuration overrides
- Additional language grammars (Go, Java)
- OpenTelemetry distributed tracing and Grafana dashboards-as-code
- Daily rollup tables for high-volume repositories and Slack notifications

---

## Data handling

> **What is sent where.** When a pull request is analyzed, the app reads the diff and repository files through GitHub's API using the installation's read-only contents permission. A compacted, secret-redacted excerpt of the diff plus derived analysis (changed files, impacted module names, signals) is sent to the configured LLM provider for scoring. Source code and diffs are not stored by this app; only derived results (scores, reasons, file paths, token counts, timings) are kept in PostgreSQL. Webhook payloads are retained for 30 days. The dashboard does not store your GitHub token. Check your LLM provider's data-retention terms before installing on private repositories.

---

## Documentation

Browse the full specification and operations index in [docs/README.md](docs/README.md).

## License

[MIT](LICENSE) © 2026 Alok Verma
