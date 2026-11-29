# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-11-29

### Added

- **Observability & metrics (`apps/api`, `apps/worker`, `packages/shared`)**: Prometheus `/metrics` endpoint protected by bearer token (`METRICS_TOKEN`), stage-level latency histograms, queue/DLQ gauges, and `/api/v1/*` repository & run analytics endpoints with cursor pagination and percentile aggregations.
- **Dashboard (`apps/dashboard`)**: React 19 + Vite + Tailwind SPA served same-origin by `apps/api` with GitHub OAuth (PKCE) login, Redis-backed `__Host-session` cookies, accessible light/dark themes, lazy-loaded Recharts visualizations with table toggles, and zero-violation `axe-core` accessibility.
- **Security hardening**: `@fastify/rate-limit` per-endpoint limits, per-IP failed-signature throttling, HSTS/CSP headers via `@fastify/helmet`, pino canary secret redaction, ReDoS-safe comment sanitization, dual-secret webhook rotation (`GITHUB_WEBHOOK_SECRET_PREVIOUS`), expanded prompt-injection test corpus, concurrency idempotency fuzz tests, load/chaos verification scripts, and `.github/workflows/security.yml` (gitleaks, `pnpm audit`, CodeQL).
- **Containers & deployment**: Hardened multi-stage `Dockerfile`s for `api` and `worker` (non-root `pra` user, pinned `node:24-alpine` digest, `HEALTHCHECK`), `infra/compose.prod.yml` with read-only root filesystems and Caddy TLS (`TRUST_PROXY`), `.github/workflows/release.yml` (GHCR + Trivy gate + draft release), and `docs/RUNBOOK.md`.
- **Documentation**: Complete `README.md`, `CONTRIBUTING.md`, `.github/SECURITY.md`, issue templates, `docs/README.md` index, and `docs/PERFORMANCE_AND_RESILIENCE.md`.

## [0.5.0] - 2026-11-29

### Added

- **Static analysis (`packages/analyzer`)**: Parse-only `web-tree-sitter` (WASM) AST parsing for TypeScript, JavaScript, and Python; repository import graph builder with `tsconfig` path resolution; bounded reverse-BFS downstream impact traversal; exported API breaking-change detection; and graph-assisted test-coverage gap detection.
- **LLM risk scoring (`packages/llm`)**: Forced tool-use `RiskScorer` interface (`AnthropicRiskScorer` and `OpenCodeRiskScorer`), `zod`-validated scoring schema with one repair retry, server-derived risk levels, prompt-injection fencing, secret redaction, evidence compaction, per-run token caps, and per-repo daily token budgets.
- **PR comment upsert (`packages/github`, `apps/worker`)**: Single living PR comment managed via the `<!-- pr-risk-analyzer:v1 -->` marker, notice templates (oversized diff, budget exceeded, failure), and markdown sanitization escaping `@` mentions and `#` issue references.

## [0.1.0] - 2026-11-28

### Added

- **Monorepo & guardrails**: `pnpm` workspace with strict TypeScript 6, ESLint 10, Prettier, Husky, `commitlint`, `gitleaks`, Vitest unit/integration projects, and GitHub Actions CI.
- **Database (`packages/db`)**: PostgreSQL + Prisma 7 schema (`installations`, `repositories`, `pull_requests`, `webhook_deliveries`, `analysis_runs`, `risk_assessments`, `llm_usage`) with SQL `CHECK` constraints and typed repositories.
- **Webhook ingestion (`apps/api`, `packages/queue`)**: Raw-body HMAC-SHA256 `X-Hub-Signature-256` verification (`crypto.timingSafeEqual`), `X-GitHub-Delivery` idempotency, BullMQ `pr-analysis` queue (`jobId = runId`), and `/healthz` + `/readyz` probes.
- **GitHub App client (`packages/github`)**: App JWT + cached installation access token provider, throttled Octokit wrapper, `base...head` diff fetcher, and safe tarball extractor.
- **Worker pipeline (`apps/worker`)**: Atomic `queued` → `running` compare-and-set claim, stale-run superseding, exponential backoff with jitter, `pr-analysis-dlq`, maintenance sweeper, retention cleanup, and graceful `SIGTERM` shutdown.

[Unreleased]: https://github.com/alokverma9/pr-risk-analyzer/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/alokverma9/pr-risk-analyzer/releases/tag/v1.0.0
[0.5.0]: https://github.com/alokverma9/pr-risk-analyzer/releases/tag/v0.5.0
[0.1.0]: https://github.com/alokverma9/pr-risk-analyzer/releases/tag/v0.1.0

