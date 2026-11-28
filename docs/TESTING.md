# Testing Strategy

Principle: **test behavior at the boundary that can break**, using real Postgres and Redis for anything touching persistence or queues, and mocks only for third-party HTTP (GitHub, LLM).

Related: [USER_STORIES](USER_STORIES.md) (acceptance criteria become tests) · [SECURITY](SECURITY.md)

---

## 1. Test pyramid

| Layer | Tooling | Scope | Runs |
|---|---|---|---|
| Unit | Vitest | Pure logic: signature verify, diff parser, import extractors/resolvers, graph/impact, surface diff, prompt builder, redactor, renderer, config | every commit, < 30 s total |
| Integration | Vitest + testcontainers (Postgres, Redis) + msw | API routes against a real DB/queue; worker pipeline; repository functions; sweeper | CI + `pnpm test:integration` |
| Contract | msw handlers built from recorded GitHub/LLM responses in `fixtures/` | Our clients vs. realistic API shapes, including errors (403 rate limit, 404, 422, 5xx) | integration |
| Component | Vitest + Testing Library + `vitest-axe` | Dashboard components and pages (loading/empty/error states, a11y) | CI |
| E2E smoke (optional) | Playwright | Login-bypassed seeded dashboard happy path | CI nightly / manual |
| Load | `autocannon` script | Webhook ack latency and throughput | manual, results recorded |
| Chaos | `scripts/chaos-test.sh` | Kill worker mid-job; kill Redis briefly | manual, results recorded |
| LLM eval (manual) | `pnpm eval` with live key | Sanity of scores on `fixtures/eval/*` | manual, never in CI |

CI **never calls live GitHub or LLM APIs.**

## 2. Commands

| Command | Meaning |
|---|---|
| `pnpm test` | Unit tests (fast) |
| `pnpm test:integration` | Integration tests (requires Docker) |
| `pnpm test:coverage` | Unit + integration with coverage report |
| `pnpm test:watch` | Watch mode |
| `pnpm --filter <pkg> test` | One package |

File conventions: unit `*.test.ts` next to source; integration `*.int.test.ts`; shared helpers in `test/` of each package. Vitest projects separate `unit` and `integration`.

## 3. Coverage expectations (enforced in CI)

| Scope | Lines | Branches |
|---|---|---|
| Global | 80% | 70% |
| `packages/analyzer` | 90% | 85% |
| Webhook signature + idempotent ingestion | 100% | 100% |
| `packages/llm` (validation, budgeter, redaction) | 90% | 85% |

Coverage is a floor, not a goal: a PR that raises coverage with assertion-free tests is rejected in review.

## 4. Required test cases per area

### Webhook (Phase 3)
- GitHub docs test vector passes.
- Tampered body, missing header, bad prefix, wrong length, empty signature → `401`, **zero DB rows**.
- Signature verified on raw bytes: re-serialized JSON with different whitespace must fail.
- Rotated (previous) secret accepted; unknown secret rejected.
- Duplicate delivery sequentially and **50 concurrent** → exactly 1 run and 1 job.
- Oversize body → `413`; wrong content type → `415`.
- Redis down → `503`; DB state allows later recovery.
- Ignored actions and draft PRs → `202 ignored`, no run.

### Queue and worker (Phase 5)
- CAS claim: two workers receive the same job → one executes.
- Transient error → retries with backoff; permanent error → fails immediately.
- Attempts exhausted → DLQ entry + run `failed`.
- Stale head SHA → `superseded`, **no comment**.
- Sweeper re-enqueues orphaned `queued` runs.
- SIGTERM drains active job.
- Crash recovery test (stalled job re-run).

### GitHub client (Phase 4)
- Installation token refresh; `401` triggers one retry.
- Primary/secondary rate limit handling honors `Retry-After`.
- Diff `406/422` too-large fallback path.
- No request is ever made to a URL not derived from the configured base + IDs.

### Analyzer (Phase 6-7)
- Golden tests on `fixtures/repos/*`: exact expected graph edges and impact sets (JSON snapshots reviewed by hand).
- Import extraction for every syntax form: ES `import`/`export from`/dynamic `import("x")`/`require`, TS `import type`, Python `import`, `from x import y`, relative levels, `__init__.py` packages.
- Resolver: extension probing, `index.*`, tsconfig `paths`/`baseUrl`, Python package roots.
- Cycles, self-imports, files with syntax errors, empty files, huge files (skipped by cap).
- Tar safety: path traversal, symlink, absolute path, tar bomb, oversized file count.
- Export surface diff: removed export, added required param, removed param, rename, type-only change, private change (no finding).
- Test classification and coverage-gap logic, including "covered by existing test importing it".

### LLM (Phase 8)
- Valid output parsed; malformed → repair retry; still malformed → `llm_invalid_output` and usage recorded.
- Level derived from score regardless of model-claimed level.
- Token usage and cost computed from `usage` fields; budget guard blocks call.
- Truncation prioritization is deterministic and flags `truncated`.
- Redactor removes seeded secrets (private key block, `ghp_...`-style tokens, AWS-style keys, generic `KEY=` lines) and counts redactions.
- Prompt-injection corpus: tests assert the prompt fences content and that output sanitization neutralizes `@mentions`/HTML/images even when the model "obeys".

### PR comment (Phase 9)
- Snapshot of rendered Markdown for low/medium/high/critical and notice variants (matches [CONTENT](CONTENT.md)).
- Marker found → update; absent → create; identical body → no write.
- Length cap enforced; `@user` neutralized; HTML stripped.
- Retry after crash does not duplicate comment.

### API and auth (Phase 10-11)
- Route-table test: every `/api/v1` route returns `401` without session and `404` for a foreign repo.
- OAuth `state` mismatch rejected; PKCE verifier required.
- Cookie flags present; logout invalidates session in Redis.
- Stats queries return correct aggregates on a known seeded dataset (including p50/p95).

### Dashboard (Phase 11)
- Each page renders loading, empty, error and populated states.
- Zero `serious`/`critical` axe violations on every page in light and dark themes.
- Keyboard-only navigation reaches all interactive elements; chart has a table alternative.

## 5. Fixtures

| Path | Content |
|---|---|
| `fixtures/webhooks/` | Sanitized real-shaped payloads: `pull_request.opened.json`, `.synchronize.json`, `.draft.json`, `.closed.json`, `installation.created.json`, `installation_repositories.removed.json`, `ping.json` |
| `fixtures/repos/ts-sample`, `py-sample`, `mixed` | Tiny repos with known graphs, a cycle, tests, a tsconfig `paths` alias, a Python package with relative imports |
| `fixtures/github/` | Recorded responses: compare diff, PR, tarball (tiny), comments list (with and without marker), rate-limit 403 |
| `fixtures/llm/` | Recorded valid, malformed, and injection-style model outputs |
| `fixtures/eval/` | PR evidence packages for manual `pnpm eval` |

Sanitize fixtures: no real tokens, emails, private repo names. A test helper signs payloads with the test secret.

## 6. Determinism rules

- No real clocks: inject `now()`; use fake timers where needed.
- No real network: msw `onUnhandledRequest: "error"`.
- Each integration test uses a fresh schema or truncates tables; ports are random; containers are reused per test file via global setup.
- Tests must pass in any order and in parallel.

## 7. Definition of "tested" for a phase

A phase is complete only when: its stories' acceptance criteria are automated, coverage thresholds pass, and `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration` is green locally **and** in CI.

## 8. Performance and resilience evidence (Phase 12)

Record in `docs/PERFORMANCE_AND_RESILIENCE.md`: hardware/setup, `autocannon` command and results (req/s, p50/p99), chaos scenarios and outcomes, parse time on a large open-source repo checkout, and known limits. Real numbers only.
