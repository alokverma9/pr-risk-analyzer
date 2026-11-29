# Decision Log (ADRs)

Short architecture decision records. **Append only**: to change a decision, add a new ADR that supersedes the old one and mark the old status `Superseded by ADR-NNN`. The agent must add an entry whenever it makes a choice not already covered by the specs (library swap, version incompatibility, deviation from a spec).

Template:

```markdown
## ADR-NNN: Title
- **Status:** Proposed | Accepted | Superseded by ADR-NNN
- **Date:** YYYY-MM-DD
- **Context:** What forces are at play?
- **Decision:** What we chose.
- **Alternatives:** What we rejected and why.
- **Consequences:** Tradeoffs we accept; follow-ups.
```

---

## ADR-001: pnpm-workspace monorepo
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Two deployable processes, a SPA and several libraries share types and logic.
- **Decision:** One repo with `apps/*` and `packages/*` under pnpm workspaces; TypeScript project references; no Turborepo/Nx initially.
- **Alternatives:** Polyrepo (slow iteration, version drift); Nx/Turbo (extra tooling for a small repo).
- **Consequences:** One CI pipeline, atomic cross-package changes. Revisit a task runner if CI time exceeds ~10 minutes.

## ADR-002: Node.js + TypeScript (strict, ESM)
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Owner chose the Node.js/TypeScript path; same language for API, worker and dashboard; Octokit and BullMQ are first-class in Node.
- **Decision:** Node 24 LTS, strict TypeScript, ESM only.
- **Alternatives:** Python (FastAPI/Celery), rejected by owner preference.
- **Consequences:** Must handle native-module friction (see ADR-005).

## ADR-003: BullMQ on Redis for the queue
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Need non-blocking processing, retries with backoff, delayed/repeatable jobs, stalled-job recovery.
- **Decision:** BullMQ with Redis (`noeviction`, AOF). `jobId = runId`. Separate queues: `pr-analysis`, `pr-analysis-dlq`, `maintenance`.
- **Alternatives:** Postgres-based queue (pg-boss/graphile-worker; simpler ops, lower throughput); SQS (cloud lock-in).
- **Consequences:** Redis is a required dependency. Postgres remains the source of truth, with a sweeper to repair Redis loss (see ADR-008).

## ADR-004: PostgreSQL + Prisma
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Relational data with strong uniqueness guarantees (idempotency) and aggregate queries for the dashboard.
- **Decision:** PostgreSQL with Prisma migrations; raw SQL (tagged templates only) for percentiles and constraints Prisma cannot express.
- **Alternatives:** Drizzle/Kysely (closer to SQL, less mature tooling for migrations at the time of writing); MongoDB (weak fit for constraints and aggregates).
- **Consequences:** Some raw SQL in migrations; BigInt serialization handled explicitly at the API boundary.

## ADR-005: `web-tree-sitter` (WASM) instead of native bindings
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Native `tree-sitter` Node bindings require compilation toolchains and break across Node versions/Alpine/slim images.
- **Decision:** Use WASM runtime + vendored grammar `.wasm` files with recorded provenance.
- **Alternatives:** Native bindings (faster, build fragility); language-specific parsers (`typescript` compiler API + Python `ast` subprocess; more code, two mechanisms).
- **Consequences:** Slightly slower parsing; must verify grammar ABI compatibility at Phase 6. If WASM proves unworkable, supersede with a new ADR.

## ADR-006: Repository snapshot via tarball
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** Impact analysis needs the whole repo's import graph, not just changed files.
- **Decision:** One tarball request at the head SHA, streamed through a safe extractor with caps; only supported source and config files are kept. Base-version contents fetched per changed file via the Contents API.
- **Alternatives:** Git trees + per-blob fetches (many requests, rate limits); `git clone` (needs git binary, credentials in subprocess, larger attack surface).
- **Consequences:** Large repos degrade to diff-only mode. Fork PR head SHAs must be verified retrievable via the base repo (Phase 6 manual check).

## ADR-007: Layered idempotency
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** Four layers: (1) `X-GitHub-Delivery` primary key; (2) `UNIQUE(pull_request_id, head_sha)` on runs; (3) BullMQ `jobId = runId` plus DB compare-and-set claim; (4) comment upsert by hidden marker.
- **Alternatives:** Redis-only dedupe (lost on flush); application-level locks (race-prone).
- **Consequences:** Redelivery from GitHub's UI is always safe.

## ADR-008: Post-commit enqueue with sweeper (lightweight outbox)
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** The DB commit and Redis enqueue are not atomic.
- **Decision:** Commit run as `queued`, enqueue, set `enqueued_at`; a repeatable sweeper re-enqueues runs still `queued` after 2 minutes. `jobId = runId` makes re-enqueue idempotent.
- **Alternatives:** Full transactional outbox table with dispatcher (more moving parts); enqueue before commit (risk of job without row).
- **Consequences:** Worst-case delay of ~2 minutes after a crash in the narrow window.

## ADR-009: LLM via forced tool schema + zod validation
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** Define the scoring schema once in zod, derive JSON Schema for a forced tool call, validate the result, one repair retry. Derive `level` server-side. Provider behind a `RiskScorer` interface; model name from env.
- **Alternatives:** Free-form JSON in text (fragile parsing); trusting model-provided level (injectable).
- **Consequences:** Provider swap requires a new adapter only.

## ADR-010: Dashboard served by the API; Redis sessions; no stored user tokens
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** Vite SPA built into the API image and served same-origin; GitHub OAuth (PKCE) at login computes accessible repo ids, then the user token is discarded; opaque session id in Redis.
- **Alternatives:** Separate frontend host + CORS + JWTs (more attack surface); storing user tokens for live permission checks (token custody burden).
- **Consequences:** Repo access is refreshed on login, not continuously (8 h absolute TTL bounds staleness).

## ADR-011: Custom webhook verification (no helper library)
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** ~20 lines using `node:crypto`, covered by the GitHub documentation test vector and negative tests, to keep it auditable and dependency-free.
- **Alternatives:** `@octokit/webhooks-methods` (fine, but hides the behavior being showcased).

## ADR-012: Single living PR comment
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** One comment per PR found via hidden marker and bot author, edited on each analysis; stored `comment_id` as a fast path.
- **Alternatives:** New comment per push (spam); Check Runs only (less visible); both (post-v1).

## ADR-013: Per-repo metrics in the DB, infra metrics in Prometheus
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** Prometheus labels exclude repo to avoid unbounded cardinality; per-repo latency and spend are SQL aggregates over `analysis_runs` and `llm_usage`.
- **Consequences:** Dashboard queries must stay indexed; add rollups if needed.

## ADR-014: Agent progress ledger and private process docs are not published
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** The repo is public and reviewed by recruiters; per-session checklists and process notes add noise.
- **Decision:** `TASKS.md` and `GIT_WORKFLOW.md` stay local (git-excluded). Product, architecture, security and testing docs are published under `docs/`; `AGENTS.md` is published at the root.
- **Consequences:** Back up `TASKS.md` privately (e.g. a private gist or private repo).

## ADR-015: PR-per-phase, conventional commits, rebase merge
- **Status:** Accepted · **Date:** 2026-11-28
- **Decision:** Each phase is a branch and a pull request into `main` with atomic Conventional Commits; merge with **rebase** to keep a linear, readable history; tags at v0.1.0, v0.5.0, v1.0.0.
- **Alternatives:** Squash merges (hide the incremental story); direct commits to `main` (no review trail).

<!-- Agent: append new ADRs below this line -->

## ADR-016: Pin TypeScript 6.0.3 (below 7.x) for ESLint tooling compatibility
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** `typescript@7.0.2` is published as `latest`, while `typescript-eslint@8.74.0` declares `peerDependencies.typescript: ">=4.8.4 <6.1.0"`.
- **Decision:** Pin `typescript@6.0.3` (with `@types/node@24.19.4`), satisfying the spec's `5.x+` target and `typescript-eslint` peer constraints.
- **Alternatives:** Upgrade to an alpha/canary `typescript-eslint` (unstable) or stay on `5.9.3` (older than `6.0.3`).
- **Consequences:** Clean type-aware ESLint support without peer dependency overrides; revisit once `typescript-eslint` supports TypeScript 7.x.

## ADR-017: Webhook signature precedence, lowercase hex, and installation ack shape
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** During Phase 3 implementation, three edge cases needed clarification across `API_SPEC.md`, `USER_STORIES.md` (US-01), and `TESTING.md`: (1) whether a missing `X-Hub-Signature-256` header returns `401 invalid_signature` or `400 missing_header`, (2) whether uppercase hex in `X-Hub-Signature-256` should be accepted or rejected, and (3) what `202` response body handled `installation` and `installation_repositories` events return when no `runId` is created.
- **Decision:** (1) Return `401 invalid_signature` when `X-Hub-Signature-256` is absent, malformed, or mismatched (matching US-01 and `TESTING.md` §4), while missing `X-GitHub-Event` or `X-GitHub-Delivery` returns `400 missing_header`; (2) reject uppercase hex in `X-Hub-Signature-256` by comparing UTF-8 bytes of `sha256=${hmac.digest("hex")}` with `crypto.timingSafeEqual`; (3) return `202 {"status":"accepted"}` (without `runId`) for processed `installation` and `installation_repositories` events.
- **Alternatives:** Returning `400 missing_header` for absent signature headers (rejected because US-01 explicitly requires `401`); case-normalizing hex before comparison (rejected to match GitHub's official Node verification algorithm and enforce lowercase hex strictly); returning `{"status":"ok"}` (rejected to keep `202` acceptance consistent with `pull_request`).
- **Consequences:** Updated `docs/API_SPEC.md` §2 to match; `webhookResponseSchema` uses `runId: z.uuid().optional()` on `{ status: "accepted" }`.

## ADR-018: Selectable OpenCode Zen provider via OpenAI-compatible Chat Completions
- **Status:** Accepted · **Date:** 2026-11-28
- **Context:** The owner wants to use an `OPENCODE_API_KEY` in addition to (or instead of) `ANTHROPIC_API_KEY` for risk scoring, including non-Claude models hosted on OpenCode Zen.
- **Decision:** Add `LLM_PROVIDER` (`"anthropic"` default or `"opencode"`), `OPENCODE_API_KEY`, and `OPENCODE_BASE_URL` (default `https://opencode.ai/zen/v1`). Require only the key for the active `LLM_PROVIDER`. Implement `OpenCodeRiskScorer` behind `RiskScorer` using Node 24's built-in `fetch` against `/chat/completions` with forced tool calling, `zod` validation, one repair retry, and per-attempt usage accounting.
- **Alternatives:** Adding the `openai` npm package (rejected per `docs/TECH_STACK.md` §7 to avoid extra dependencies when `fetch` suffices); routing only through Anthropic-compatible endpoints (rejected because it restricts model selection).
- **Consequences:** Zero new dependencies; `createRiskScorer()` selects the active adapter at worker/eval startup.
