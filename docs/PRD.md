# Product Requirements Document: PR Risk Analyzer

| | |
|---|---|
| **Status** | Draft v1 |
| **Owner** | `Alok Verma` |
| **Last updated** | 2026-11-28 |
| **Related docs** | [USER_STORIES](USER_STORIES.md) · [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [TECH_STACK](TECH_STACK.md) |

---

## 1. Summary

PR Risk Analyzer is an **event-driven GitHub App**. When a pull request is opened or updated, it:

1. verifies and ingests the webhook idempotently,
2. processes the PR asynchronously in a worker,
3. statically analyzes the code (tree-sitter, TypeScript/JavaScript and Python) to find **downstream modules impacted** by the change,
4. detects **breaking API changes** and **missing test coverage**,
5. asks an LLM for a **structured, schema-validated risk score**,
6. posts (and keeps updating) **one comment** on the PR,
7. records **latency and token spend per repository**, shown on a dashboard.

## 2. Problem

Code review tools show *what lines changed*, not *what those changes can break*. Reviewers under time pressure approve PRs without knowing:

- which other modules import the changed code (blast radius),
- whether a public function or type changed shape (breaking change),
- whether the changed logic is exercised by any test.

Existing linters answer none of these across a whole repository, and generic "AI review" bots post noisy, unstructured text with no cost visibility.

## 3. Target users

| ID | Persona | Needs |
|---|---|---|
| P1 | **Reviewer / maintainer** | A fast, trustworthy risk summary on the PR itself, with evidence (files, symbols). |
| P2 | **Repo admin** | Install the app in minutes with least-privilege permissions; confidence it will not leak secrets or spam PRs. |
| P3 | **Engineering lead** | See per-repo latency, token spend and risk trends to judge value and cost. |
| P4 | **Operator / self-hoster** | Health checks, metrics, runbooks, safe retries, no data loss on crashes. |
| P5 | **Portfolio reviewer (secondary)** | Readable code, clear ADRs, real tests, honest tradeoffs. |

## 4. Goals and non-goals

**Goals**
- G1. Surface blast radius, breaking changes and test gaps *on the PR*, within 90 seconds for a typical PR.
- G2. Never lose, duplicate or mis-order an event, even under retries, redeliveries and worker crashes.
- G3. Make LLM output **structured, validated and cost-bounded**.
- G4. Be secure by default: verified webhooks, least privilege, untrusted-input handling.
- G5. Be a showcase of clean third-party integration, queues, observability and testing.

**Non-goals**
- Replacing human review, linting, or SAST tools.
- Running or executing the analyzed repository's code (analysis is **parse-only**).
- Multi-tenant SaaS billing, orgs/teams management.

## 5. Features

### Must have (v1.0)

| ID | Feature | Story refs |
|---|---|---|
| F-01 | Webhook ingestion with `X-Hub-Signature-256` verification over the **raw body**, constant-time compare | US-01 |
| F-02 | Idempotent ingestion keyed on `X-GitHub-Delivery` (DB unique constraint) | US-02 |
| F-03 | Fast ack (`202`) and asynchronous processing via BullMQ with retries, backoff, DLQ | US-03, US-05 |
| F-04 | GitHub App auth: App JWT → installation access token, cached and refreshed | US-08 |
| F-05 | Diff fetch pinned to `base...head` SHAs; size limits and fallbacks | US-08, US-13 |
| F-06 | tree-sitter parsing (TS/JS/Python) and repository import graph | US-09 |
| F-07 | Downstream impact via reverse-dependency traversal (depth- and node-capped) | US-10 |
| F-08 | Missing test coverage detection (heuristic, graph-assisted) | US-11 |
| F-09 | Breaking change detection via exported API surface diff | US-12 |
| F-10 | Structured LLM risk scoring, schema-validated, with token accounting | US-14, US-15 |
| F-11 | Single upserted PR comment (hidden marker, no spam on every push) | US-17, US-18 |
| F-12 | Per-repo latency and token/cost metrics + dashboard | US-19, US-20, US-21 |
| F-13 | Dashboard login via GitHub OAuth, scoped to repos the user can access | US-19 |
| F-14 | Health/readiness endpoints, Prometheus metrics, structured logs | US-22 |
| F-15 | Security hardening per [SECURITY](SECURITY.md); containers; CI/CD | US-24 |

### Should have

| ID | Feature |
|---|---|
| F-16 | Per-repo daily token budget with graceful skip + notice |
| F-17 | Secret redaction on diffs before they reach the LLM |
| F-18 | Superseding stale runs when a newer commit is pushed |
| F-19 | Installation lifecycle handling (install, remove, suspend) |

### Could have (post-v1)

GitHub Check Run status, `/risk rerun` command, per-repo `.pr-risk.yml` config, Slack notifications, more languages (Go, Java), OpenTelemetry tracing, multi-provider LLM adapter, Grafana dashboards-as-code.

## 6. Non-functional requirements

| Area | Requirement |
|---|---|
| Webhook latency | p99 ack **< 500 ms** (GitHub times out at 10 s) |
| End-to-end latency | p95 **< 90 s** for PRs under ~500 changed lines on repos under ~5k source files |
| Reliability | Zero lost events across a `kill -9` of the worker mid-job; exactly one comment per head SHA |
| Idempotency | N concurrent deliveries of the same `X-GitHub-Delivery` produce exactly 1 run |
| Cost | Hard per-run input-token cap; per-repo daily budget; cost visible per repo |
| Security | See [SECURITY](SECURITY.md); no known high/critical dependency vulns at release |
| Observability | Every run traceable by `deliveryId` → `runId` in logs; stage timings stored |
| Testability | Core logic unit tested; integration tests use real Postgres and Redis |
| Portability | Runs via `docker compose up`; no vendor-locked services |

## 7. Success criteria

**Product**
- [ ] A real PR on a demo repo receives a correct, readable comment within 90 s *(pending `[OWNER]` demo repository `P14-T6`; pipeline verified end-to-end in [`apps/worker/src/worker.int.test.ts`](../apps/worker/src/worker.int.test.ts))*.
- [x] Re-pushing to the PR updates the *same* comment — verified by [`packages/github/src/comment-upsert.test.ts`](../packages/github/src/comment-upsert.test.ts) and [`apps/worker/src/pipeline/post-comment.test.ts`](../apps/worker/src/pipeline/post-comment.test.ts).
- [x] Dashboard shows p50/p95 latency and token spend per repo — verified by [`packages/db/src/repositories/stats.int.test.ts`](../packages/db/src/repositories/stats.int.test.ts), [`apps/api/src/routes/v1/stats.test.ts`](../apps/api/src/routes/v1/stats.test.ts), and [`apps/dashboard/src/pages/dashboard.test.tsx`](../apps/dashboard/src/pages/dashboard.test.tsx).

**Engineering**
- [x] CI green: lint, typecheck, unit, integration, migrations, secret scan, dependency audit, image scan — defined in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), [`.github/workflows/security.yml`](../.github/workflows/security.yml), and [`.github/workflows/release.yml`](../.github/workflows/release.yml); verified locally (48 unit/dashboard test files / 210 tests + 5 integration test files / 30 tests + `gitleaks detect` clean + Trivy `HIGH,CRITICAL` clean).
- [x] Coverage thresholds in [TESTING](TESTING.md) met — `vitest run --coverage` across unit, dashboard, and integration suites: **85.48% lines** (threshold 80%), **74.61% branches** (threshold 70%), **83.75% functions**, **85.47% statements**.
- [x] Chaos and load tests documented with real numbers — recorded in [PERFORMANCE_AND_RESILIENCE](PERFORMANCE_AND_RESILIENCE.md) (`scripts/load-test.ts`, `scripts/chaos-test.sh`).

**Portfolio**
- [x] README with architecture diagram, demo screenshots and honest limitations — see [`README.md`](../README.md) and [`docs/assets/`](assets/).
- [x] ADR log ([DECISIONS](DECISIONS.md)) explaining key tradeoffs — `ADR-001` through `ADR-018` in [DECISIONS](DECISIONS.md).
- [x] Clean, atomic, conventional commit history; no secrets in history — enforced by `commitlint` + `gitleaks`; `gitleaks detect --redact` clean across 81 commits.

## 8. Out of scope (v1)

- Executing, building or testing the target repository.
- Auto-approving, blocking merges, or modifying PR code.
- Languages other than TypeScript, JavaScript, Python.
- GitHub Enterprise Server support (cloud github.com only).
- Billing, quotas per user, multi-region deployment.
- Training or fine-tuning models.

## 9. Assumptions and risks

| Risk / assumption | Mitigation |
|---|---|
| Heuristic graph is incomplete (dynamic imports, DI, reflection) | State limitations in README and in the comment; label findings as "static, best effort" |
| LLM returns malformed or manipulated output | Forced tool schema, zod validation, one repair retry, server-derived level, output sanitization |
| PR content is attacker-controlled (prompt injection) | Treat as data, fence it, no tool actions, sanitize output |
| Large monorepos / huge diffs | Caps on bytes, files, nodes, time; graceful "partial analysis" mode |
| GitHub rate limits / outages | Throttling plugin, `Retry-After`, backoff, DLQ |
| LLM cost spikes | Input caps, budgets, usage ledger, cost metrics |
| Private code sent to a third-party LLM | Document data handling; opt-in install; redaction; configurable provider |

## 10. Release plan

| Release | Contents | After phase |
|---|---|---|
| `v0.1.0` | Verified ingestion, queue, worker skeleton, DB | P5 |
| `v0.5.0` | Full analysis + LLM scoring + PR comment | P9 |
| `v1.0.0` | Metrics, dashboard, hardening, deployment, docs | P14 |

## 11. Glossary

- **Blast radius**: set of modules that transitively import the changed modules.
- **Delivery**: one webhook HTTP request from GitHub, identified by `X-GitHub-Delivery`.
- **Run**: one analysis of one PR at one head SHA.
- **Installation**: the GitHub App installed on an account/org.
