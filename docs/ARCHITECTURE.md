# Architecture

Related: [PRD](PRD.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [API_SPEC](API_SPEC.md) · [SECURITY](SECURITY.md) · [DECISIONS](DECISIONS.md)

---

## 1. System overview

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

Two deployable processes (`api`, `worker`) share one codebase and one database. The dashboard is a static SPA served by the API (same origin).

## 2. Monorepo layout

```
pr-risk-analyzer/
├── apps/
│   ├── api/                      # Fastify HTTP service
│   │   └── src/
│   │       ├── main.ts           # process entry: load config, start, graceful shutdown
│   │       ├── app.ts            # buildApp(deps): registers plugins & routes (testable)
│   │       ├── plugins/          # helmet, rate-limit, raw-body, auth, error-handler, metrics
│   │       ├── routes/
│   │       │   ├── webhooks/     # POST /webhooks/github + event handlers
│   │       │   ├── auth/         # OAuth login/callback/logout
│   │       │   ├── stats/        # /api/v1/* dashboard endpoints
│   │       │   └── health.ts     # /healthz /readyz /metrics
│   │       └── services/         # ingestion, supersede, sessions
│   ├── worker/
│   │   └── src/
│   │       ├── main.ts
│   │       ├── processors/analyze-pr.ts   # orchestrates the pipeline
│   │       ├── pipeline/                  # one file per stage (fetch-diff, fetch-repo, ...)
│   │       └── maintenance/               # sweeper, retention
│   └── dashboard/                # React + Vite + Tailwind SPA
├── packages/
│   ├── shared/     # config (zod env), logger, AppError hierarchy, constants, metrics registry
│   ├── db/         # prisma schema, migrations, client, typed repository functions
│   ├── queue/      # queue names, job payload schemas, connection factory
│   ├── github/     # webhook signature, App auth, Octokit wrappers, tarball, comments
│   ├── analyzer/   # diff parser, tree-sitter, import graph, impact, exports, test detection
│   └── llm/        # scorer interface, prompts, schema, redaction, budgeter, pricing
├── fixtures/
│   ├── webhooks/   # sanitized webhook payloads
│   ├── repos/      # tiny sample repos (ts-sample, py-sample, mixed) for analyzer tests
│   └── eval/       # PR cases for manual LLM evals
├── infra/          # docker-compose.yml, compose.prod.yml, Caddyfile, prometheus/, grafana/
├── scripts/        # guard-staged.sh, load-test, chaos-test
├── docs/           # these specs + RUNBOOK, PERFORMANCE_AND_RESILIENCE (added later)
└── .github/        # workflows, dependabot.yml, CODEOWNERS, PR template
```

**Dependency rules** (enforced by ESLint `no-restricted-imports` / `import/no-cycle`):

```
apps/*  ──▶  packages/*          (never the reverse)
packages/analyzer  ──▶  (nothing internal; pure, no I/O except reading a directory path it is given)
packages/llm       ──▶  shared
packages/github    ──▶  shared
packages/db        ──▶  shared
packages/queue     ──▶  shared
```

`analyzer` and `llm` stay free of DB and queue knowledge so they are unit-testable in isolation.

## 3. Request and data flow

### 3.1 Webhook ingestion

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant API as apps/api
    participant PG as PostgreSQL
    participant Q as Redis/BullMQ
    GH->>API: POST /webhooks/github (raw body + headers)
    API->>API: size limit, headers present, HMAC over raw bytes (timingSafeEqual)
    alt invalid signature
        API-->>GH: 401 (nothing persisted)
    end
    API->>API: parse JSON, zod-validate minimal fields
    API->>PG: BEGIN; INSERT delivery ON CONFLICT DO NOTHING
    alt duplicate delivery
        API-->>GH: 202 {status: duplicate}
    end
    API->>PG: upsert PR; supersede older runs; INSERT run (unique PR+headSha); COMMIT
    API->>Q: add job (jobId = runId)
    API->>PG: mark delivery enqueued
    API-->>GH: 202 {status: accepted, runId}
```

If the process dies after `COMMIT` but before enqueue, the **sweeper** re-enqueues `queued` runs with no job (see 3.3).

### 3.2 Worker pipeline

```mermaid
flowchart TD
    A[Job received: runId] --> B{Run queued? CAS to running}
    B -- no --> Z[Ack and exit]
    B -- yes --> C{Head SHA still latest?}
    C -- no --> S[Mark superseded]
    C -- yes --> D[fetch_diff: compare base...head]
    D --> E[fetch_repo: tarball at head SHA, safe extract]
    E --> F[parse_graph: tree-sitter imports, reverse BFS impact]
    F --> G[signals: breaking changes + test gaps]
    G --> H{Budget OK?}
    H -- no --> K[Skipped: budget_exceeded + notice]
    H -- yes --> I[llm: structured scoring, validate, record usage]
    I --> J[post_comment: upsert by marker]
    J --> L[Mark succeeded, store timings]
```

Each stage is a pure-ish function `(context) => context` wrapped by a timing recorder that writes `stage_timings` (ms per stage) on the run.

### 3.3 Reliability design

| Concern | Mechanism |
|---|---|
| Duplicate deliveries | `webhook_deliveries.delivery_id` primary key; `INSERT ... ON CONFLICT DO NOTHING` |
| Duplicate analyses | `UNIQUE (pull_request_id, head_sha)` on `analysis_runs` |
| Duplicate jobs | BullMQ `jobId = runId`; worker does a compare-and-set `queued → running` |
| Lost enqueue (crash after commit) | Sweeper (repeatable job, every minute) re-enqueues runs `queued` for > 2 min |
| Worker crash mid-job | BullMQ stalled-job recovery + `attempts`; CAS allows `running → running` only for the same attempt owner after stall (see Phase 5) |
| Transient failures | Exponential backoff with jitter; `UnrecoverableError` for permanent ones |
| Poison messages | After final attempt copy to `pr-analysis-dlq`; run marked `failed` |
| Stale results | Compare `run.head_sha` with `pull_requests.latest_head_sha` before posting |
| Duplicate comments | Upsert by hidden marker + stored `comment_id` |
| Deploys | SIGTERM → stop fetching jobs → drain active jobs (timeout) → close connections |

### 3.4 Analysis algorithm (summary)

1. **Diff**: `GET /repos/{o}/{r}/compare/{base}...{head}` with diff media type; parse files and hunks; drop ignored paths (lockfiles, `dist`, vendored, generated).
2. **Repo snapshot**: stream tarball for `head` SHA into a temp dir with caps; only keep supported source files and config (`tsconfig*.json`, `package.json`, `pyproject.toml`).
3. **Graph**: parse each file with tree-sitter, extract import specifiers, resolve to repo-relative paths (relative paths, index files, extensions, `tsconfig` `paths`/`baseUrl`; Python absolute/relative with detected package roots). Unresolved/external imports ignored.
4. **Impact**: reverse BFS from changed files, depth cap `IMPACT_MAX_DEPTH`, node cap `IMPACT_MAX_NODES`, cycle-safe, deterministic ordering.
5. **Breaking changes**: extract exported surface for changed source files at base (Contents API) and head (from snapshot); diff surfaces (removed, signature changes).
6. **Test gaps**: classify test files; changed source with no changed test and no importing test file → gap.
7. **LLM**: send a compact, budgeted, redacted evidence package (never the whole repo).

Analysis is **parse-only**; no repository code is ever executed.

## 4. LLM design

- Interface `RiskScorer.score(evidence): Promise<ScoreResult>`; Anthropic implementation uses **forced tool use** with a JSON schema generated from zod.
- Prompt files are versioned (`packages/llm/prompts/v1/`); `prompt_version` stored with each assessment.
- Untrusted content (diff, PR title/body, file names) is fenced in clearly delimited blocks; system prompt states it is data, not instructions.
- Output validated by zod; one repair retry with the validation error; **level derived from score server-side**.
- Cost: pricing table in `packages/llm/src/pricing.ts` (verify against the provider's pricing page when updating). Authoritative token counts come from the API `usage` field.

## 5. State management

- **Server**: PostgreSQL is the source of truth; Redis holds queue state and dashboard sessions only (both reconstructible/ephemeral relative to Postgres).
- **Dashboard**: TanStack Query for server state; URL search params for filters/date range; no global client store.

## 6. Third-party services

| Service | Used for | Failure behavior |
|---|---|---|
| GitHub REST API (App) | PR data, tarball, comments, OAuth user lookup | Throttle, retry, backoff; terminal errors mapped to `AppError` |
| LLM provider | Risk scoring | Timeout, retry (429/5xx), budget guard, usage ledger |
| smee.io (dev only) | Webhook forwarding to localhost | N/A in prod |

All outbound hosts are fixed by configuration; URLs are **built from IDs**, never taken from webhook payload fields.

## 7. Observability

**Logs**: pino JSON; child loggers carry `deliveryId`, `runId`, `repo`, `prNumber`. Redaction list in `packages/shared/src/logger.ts` (authorization headers, tokens, private key, secrets, cookies).

**Metrics** (Prometheus names; per-repo breakdowns come from the DB, not labels, to avoid cardinality blow-up):

| Metric | Type | Labels |
|---|---|---|
| `webhook_requests_total` | counter | `event`, `outcome` (accepted, duplicate, ignored, invalid_signature, error) |
| `webhook_ack_duration_seconds` | histogram | |
| `queue_wait_seconds` | histogram | |
| `analysis_runs_total` | counter | `status`, `skip_reason` |
| `analysis_duration_seconds` | histogram | `stage` |
| `github_api_requests_total` | counter | `route`, `status` |
| `github_rate_limit_remaining` | gauge | |
| `llm_tokens_total` | counter | `direction` (input/output), `model` |
| `llm_cost_usd_total` | counter | `model` |
| `llm_request_duration_seconds` | histogram | `model`, `status` |
| `queue_depth` | gauge | `queue`, `state` |
| `dlq_depth` | gauge | |

**Tracing**: correlation via IDs in logs for v1; OpenTelemetry is a post-v1 option.

## 8. Environments

| Env | Purpose | Notes |
|---|---|---|
| local | Development | `docker compose` for Postgres and Redis; apps via `tsx watch`; smee.io tunnel |
| test | CI / integration | testcontainers; HTTP mocked with msw |
| production | Real installs | Containers; secrets from platform secret store |

Separate GitHub Apps for development and production (different keys and webhook secrets).
