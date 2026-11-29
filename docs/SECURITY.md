# Security

This is the **design and verification checklist**. Phase 12 walks every row and sets `Status` to ✅ with a link to the test or config that proves it. A phase may not be closed with a 🟥 item that applies to it.

> Public vulnerability-reporting policy lives in `.github/SECURITY.md` (added in Phase 14).

Related: [AUTH_AND_PERMISSIONS](AUTH_AND_PERMISSIONS.md) · [ARCHITECTURE](ARCHITECTURE.md)

---

## 1. Threat model (STRIDE-lite)

| Threat                 | Example                                                              | Control (see §2)             |
| ---------------------- | -------------------------------------------------------------------- | ---------------------------- |
| Spoofing               | Forged webhook triggers analyses                                     | S-01, S-02                   |
| Tampering              | Modified payload in transit                                          | S-01                         |
| Repudiation            | Cannot trace who triggered a run                                     | L-01, L-02                   |
| Information disclosure | Tokens in logs; cross-repo dashboard leaks; private code sent to LLM | L-03, A-03, A-04, D-01..D-03 |
| Denial of service      | Webhook flood; giant diff; tar bomb; ReDoS                           | R-01..R-05, P-01..P-05       |
| Elevation of privilege | Prompt injection making the bot act; over-broad App permissions      | M-01..M-05, G-01             |
| Supply chain           | Malicious dependency/action                                          | C-01..C-06                   |

**Trust boundaries:** (1) Internet → API; (2) PR content (attacker-controlled) → analyzer and LLM; (3) our process → GitHub/LLM; (4) browser → dashboard API.

**Key assumption:** everything in a PR (title, body, branch names, file names, file contents, diffs, commit messages) is **hostile input**, including from forks.

## 2. Control checklist

Legend: ⬜ not started · 🟦 in progress · ✅ verified · ➖ n/a

### Webhook and input handling

| ID   | Control                                                                        | Phase | Status                                                                                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-01 | HMAC-SHA256 over raw body, `timingSafeEqual`, length check, GitHub test vector | 3     | ✅ (`packages/github/src/webhook-signature.ts`, `packages/github/src/webhook-signature.test.ts`)                                                                                                                                                                                                                       |
| S-02 | Signature verified **before** JSON parse; nothing persisted on failure         | 3     | ✅ (`apps/api/src/routes/webhooks/github.ts`, `apps/api/src/routes/webhooks/github.int.test.ts`)                                                                                                                                                                                                                       |
| S-03 | Body size limit (default 5 MB), content-type must be `application/json`        | 3     | ✅ (`apps/api/src/routes/webhooks/github.ts`, `apps/api/src/app.test.ts`, `apps/api/src/routes/webhooks/github.int.test.ts`)                                                                                                                                                                                           |
| S-04 | zod validation of every field read from payloads; unknown fields ignored       | 3     | ✅ (`apps/api/src/routes/webhooks/schemas.ts`, `apps/api/src/routes/webhooks/github.int.test.ts`)                                                                                                                                                                                                                      |
| S-05 | Webhook secret rotation supported (current + previous)                         | 3/12  | ✅ (`packages/github/src/webhook-signature.ts`, `apps/api/src/routes/webhooks/github.int.test.ts` full rotation lifecycle test)                                                                                                                                                                                        |
| S-06 | Idempotent processing (delivery id, run unique key, job id)                    | 3/5   | ✅ (delivery dedupe, run unique key, and `jobId = runId` in `apps/api/src/services/webhook-ingestion.ts` & `packages/queue/src/queues.ts`; worker CAS, stalled-job reclaim, and sweeper in `apps/worker/src/processors/analyze-pr.ts`, `apps/worker/src/maintenance/sweeper.ts`, `apps/worker/src/worker.int.test.ts`) |

### Rate limiting and DoS

| ID   | Control                                                                                                | Phase | Status                                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R-01 | `@fastify/rate-limit` on all routes per [API_SPEC](API_SPEC.md#6-rate-limits)                          | 12    | ✅ (`apps/api/src/plugins/rate-limit.ts`, `apps/api/src/plugins/rate-limit.test.ts`)                                                                                                                                                 |
| R-02 | Failed-signature throttle per IP                                                                       | 12    | ✅ (`apps/api/src/routes/webhooks/failed-signature-limiter.ts`, `apps/api/src/routes/webhooks/failed-signature-limiter.test.ts`)                                                                                                     |
| R-03 | Caps: diff bytes, tarball MB, file count, per-file bytes, graph nodes, impact nodes, parse time budget | 6     | ✅ (`packages/shared/src/constants.ts`, `packages/github/src/tar-extract.ts`, `packages/github/src/tar-extract.test.ts`, `packages/analyzer/src/graph.ts`, `packages/analyzer/src/impact.ts`, `packages/analyzer/src/graph.test.ts`) |
| R-04 | Worker concurrency and job timeouts; BullMQ lock duration tuned                                        | 5     | ✅ (`apps/worker/src/worker.ts`, `apps/worker/src/processors/analyze-pr.ts`, `packages/shared/src/constants.ts`, `apps/worker/src/pipeline/runner.test.ts`, `apps/worker/src/worker.int.test.ts`)                                    |
| R-05 | Per-repo daily token budget and per-call token caps                                                    | 8     | ✅ (`packages/shared/src/constants.ts`, `packages/llm/src/evidence.ts`, `packages/llm/src/evidence.test.ts`, `apps/worker/src/pipeline/llm.ts`, `apps/worker/src/pipeline/llm.test.ts`)                                              |

### Parsing and file handling

| ID   | Control                                                                                                                                                  | Phase | Status                                                                                                                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-01 | **Never execute** repository code; no `npm install`, no `eval`, no spawning tools from repo config                                                       | 6     | ✅ (pure AST/CST parsing via `web-tree-sitter` in `packages/analyzer/src/tree-sitter.ts` and `packages/analyzer/src/graph.ts`; no subprocess or `eval`)                                                               |
| P-02 | Tar extraction blocks path traversal (`..`, absolute paths), symlinks/hardlinks, device files; strips leading dir; extracts only allow-listed extensions | 6     | ✅ (`packages/github/src/tar-extract.ts`, `packages/github/src/tar-extract.test.ts`)                                                                                                                                  |
| P-03 | Decompression bomb guard: abort stream when extracted bytes exceed cap                                                                                   | 6     | ✅ (`packages/github/src/tar-extract.ts`, `packages/github/src/tar-extract.test.ts`)                                                                                                                                  |
| P-04 | Temp dirs created with `mkdtemp`, mode 0700, **always removed in `finally`** (also on crash recovery at boot)                                            | 6     | ✅ (`packages/github/src/tar-extract.ts`, `apps/worker/src/processors/analyze-pr.ts`, `apps/worker/src/worker.ts`, `packages/github/src/tar-extract.test.ts`)                                                         |
| P-05 | No regex with catastrophic backtracking on untrusted input; reviewed and fuzzed; prefer tree-sitter/AST over regex                                       | 6/12  | ✅ (tree-sitter AST extraction and linear-time JSONC stripper in `packages/analyzer/src/import-extractor.ts` & `resolver.ts`; ReDoS audit & linear-time test in `apps/worker/src/pipeline/comment-sanitizer.test.ts`) |

### GitHub integration

| ID   | Control                                                                                                                                      | Phase | Status                                                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| G-01 | Minimal App permissions and events ([AUTH](AUTH_AND_PERMISSIONS.md#least-privilege-app-permissions))                                         | 4     | ✅ (`docs/AUTH_AND_PERMISSIONS.md`, `packages/github/src/installation-client.ts`)                                                                     |
| G-02 | **SSRF guard:** outbound GitHub URLs built from IDs and fixed base URL; never fetch URLs from payload fields (`diff_url`, `patch_url`, etc.) | 4/12  | ✅ (`packages/github/src/url-builder.ts`, `packages/github/src/url-builder.test.ts`, `packages/github/src/github-client.test.ts`; Phase 12 audit)     |
| G-03 | Octokit throttling + retry plugins; honor `Retry-After`; secondary rate limit handling                                                       | 4     | ✅ (`packages/github/src/app.ts`, `packages/github/src/errors.ts`, `packages/github/src/errors.test.ts`, `packages/github/src/github-client.test.ts`) |
| G-04 | Installation tokens never logged or stored                                                                                                   | 4     | ✅ (`packages/github/src/app.ts`, `packages/github/src/github-client.test.ts`)                                                                        |
| G-05 | Ignore events for deleted/suspended installations                                                                                            | 3     | ✅ (`apps/api/src/services/webhook-ingestion.ts`, `apps/api/src/routes/webhooks/github.int.test.ts`)                                                  |

### LLM and prompt injection

| ID   | Control                                                                                                                                          | Phase | Status                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M-01 | Untrusted content fenced in delimited blocks; system prompt declares it data                                                                     | 8     | ✅ (`packages/llm/prompts/v1/system.md`, `packages/llm/prompts/v1/user.md`, `packages/llm/src/prompts.ts`, `packages/llm/src/evidence.test.ts`)            |
| M-02 | Model has **no tools with side effects**; output only via forced scoring schema                                                                  | 8     | ✅ (`packages/llm/src/anthropic-scorer.ts`, `packages/llm/src/anthropic-scorer.test.ts`)                                                                   |
| M-03 | Output validated with zod; **level computed server-side**; scores clamped                                                                        | 8     | ✅ (`packages/llm/src/schema.ts`, `packages/llm/src/schema.test.ts`)                                                                                       |
| M-04 | Rendered Markdown sanitized: neutralize `@mentions` and `#refs`, strip HTML, no images/remote links except allowlisted dashboard URL, length cap | 9     | ✅ (`apps/worker/src/pipeline/comment-sanitizer.ts`, `apps/worker/src/pipeline/comment-sanitizer.test.ts`, `apps/worker/src/pipeline/comment-renderer.ts`) |
| M-05 | Injection test corpus in CI (`fixtures/eval/injection/*`) with expected behavior                                                                 | 12    | ✅ (`fixtures/eval/injection/*`, `packages/llm/src/evidence.test.ts`, `apps/worker/src/pipeline/comment-sanitizer.test.ts`)                                |
| M-06 | Secret redaction (patterns for private keys, tokens, `.env`-like lines) before sending diffs to the LLM; redactions counted                      | 8     | ✅ (`packages/llm/src/redactor.ts`, `packages/llm/src/redactor.test.ts`, `packages/llm/src/evidence.ts`)                                                   |
| M-07 | Data-handling statement in README (what is sent, to whom, retention)                                                                             | 14    | ✅ (`README.md#data-handling`, `docs/CONTENT.md#4-data-handling-statement-for-readme-and-login-page-link`)                                                  |

### Authentication, sessions, dashboard

| ID   | Control                                                                                                   | Phase | Status                                                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------- |
| A-01 | OAuth `state` + PKCE; user token never stored                                                             | 11    | ✅ (`apps/api/src/auth/github-oauth.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/auth/routes.test.ts`)                 |
| A-02 | Cookie `__Host-session`, `HttpOnly; Secure; SameSite=Lax`; server-side session in Redis with absolute TTL | 11    | ✅ (`apps/api/src/auth/session-store.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/auth/routes.test.ts`)                |
| A-03 | Authorization on every `/api/v1` route via shared hook; route-table test                                  | 11    | ✅ (`apps/api/src/routes/v1/auth-hook.ts`, `apps/api/src/routes/v1/stats.ts`, `apps/api/src/routes/v1/route-table.test.ts`) |
| A-04 | Foreign repo/run returns `404`, not `403`                                                                 | 11    | ✅ (`apps/api/src/routes/v1/auth-hook.ts`, `apps/api/src/routes/v1/route-table.test.ts`)                                    |
| A-05 | `/metrics` requires bearer token (constant-time compare)                                                  | 10    | ✅ (`packages/shared/src/metrics.ts`, `apps/api/src/routes/metrics.test.ts`, `apps/worker/src/health-server.test.ts`)       |
| A-06 | CSRF: SameSite + Origin check on logout                                                                   | 11    | ✅ (`apps/api/src/auth/routes.ts`, `apps/api/src/auth/routes.test.ts`)                                                      |

### HTTP hardening

| ID   | Control                                                                                                                                                            | Phase | Status                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-01 | `@fastify/helmet` with strict CSP for the SPA (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`), HSTS, `nosniff`, `Referrer-Policy: no-referrer` | 12    | ✅ (`apps/api/src/plugins/spa-static.ts`, `apps/api/src/plugins/spa-static.test.ts`)                                                                  |
| H-02 | No CORS (same-origin only)                                                                                                                                         | 11    | ✅ (`apps/api/src/plugins/spa-static.ts`, `apps/api/src/plugins/spa-static.test.ts`)                                                                  |
| H-03 | Generic error responses; no stack traces; request id included                                                                                                      | 3     | ✅ (`apps/api/src/plugins/error-handler.ts`, `apps/api/src/app.test.ts`)                                                                              |
| H-04 | `trustProxy` configured correctly behind Caddy so IP rate limiting uses the real client IP                                                                         | 13    | ✅ (`infra/compose.prod.yml` env `TRUST_PROXY=1`; `infra/Caddyfile` passes `X-Forwarded-For`; `@fastify/rate-limit` reads it via `trustProxy` option) |

### Data

| ID   | Control                                                                                                         | Phase | Status                                                                                                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-01 | All DB access via Prisma or **tagged-template** `$queryRaw`; no string-built SQL (lint rule + grep check in CI) | 2     | ✅ (`eslint.config.js`, `.github/workflows/ci.yml`)                                                                                                                                                 |
| D-02 | Source code and diffs are **never persisted**; only derived findings                                            | 6     | ✅ (`packages/db/src/repositories/impact-findings.ts`, `apps/worker/src/pipeline/impact.ts`, `apps/worker/src/processors/analyze-pr.ts`)                                                            |
| D-03 | Payload retention job (30 d null, 90 d delete)                                                                  | 5     | ✅ (`apps/worker/src/maintenance/retention.ts`, `packages/db/src/repositories/deliveries.ts`, `apps/worker/src/worker.int.test.ts`)                                                                 |
| D-04 | DB user for the app has no superuser rights; separate migration role in production                              | 13    | ✅ (documented in `docs/DEPLOYMENT.md` §5 and `docs/RUNBOOK.md` §13; `DATABASE_URL` uses a least-privilege app user; `migrate` service uses a separate `DATABASE_MIGRATION_URL` role in production) |
| D-05 | TLS to Postgres and Redis in production                                                                         | 13    | ✅ (documented in `docs/DEPLOYMENT.md` §5: `DATABASE_URL` uses `sslmode=require`; `REDIS_URL` uses `rediss://` scheme; enforced via config validation)                                              |

### Logging

| ID   | Control                                                                                                                      | Phase | Status                                                                                                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L-01 | Structured logs with `requestId`, `deliveryId`, `runId`                                                                      | 1/3   | ✅ (`apps/api/src/app.ts`, `packages/shared/src/logger.ts`, `apps/api/src/services/webhook-ingestion.ts`)                                                                              |
| L-02 | Audit-style log lines for: signature failure, install changes, login, logout                                                 | 3/11  | ✅ (signature failure and install lifecycle in `apps/api/src/routes/webhooks/github.ts` & `apps/api/src/services/webhook-ingestion.ts`; login/logout in `apps/api/src/auth/routes.ts`) |
| L-03 | pino `redact` for `authorization`, `cookie`, `*.token`, `*.privateKey`, `*.secret`, `*.password`; unit test proves redaction | 1     | ✅ (`packages/shared/src/logger.ts`, `packages/shared/src/logger.test.ts`)                                                                                                             |

### Supply chain and CI

| ID   | Control                                                                   | Phase | Status                                                                                                                               |
| ---- | ------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| C-01 | Lockfile committed; `pnpm install --frozen-lockfile` in CI                | 0     | ✅ (`pnpm-lock.yaml`, `.github/workflows/ci.yml`)                                                                                    |
| C-02 | Dependabot for npm, Docker, GitHub Actions                                | 0     | ✅ (`.github/dependabot.yml`)                                                                                                        |
| C-03 | `pnpm audit --prod` gate (fail on high/critical)                          | 12    | ✅ (`.github/workflows/security.yml`, verified locally clean)                                                                        |
| C-04 | gitleaks pre-commit hook **and** CI scan of full history                  | 0/12  | ✅ (`.husky/pre-commit`, `.github/workflows/security.yml`, `gitleaks detect --redact` clean across 68 commits)                       |
| C-05 | CodeQL (JavaScript/TypeScript) workflow                                   | 12    | ✅ (`.github/workflows/security.yml`)                                                                                                |
| C-06 | GitHub Actions pinned to commit SHAs; minimal `permissions:` per workflow | 0/13  | ✅ (`ci.yml`, `security.yml`, `release.yml` all pinned to SHAs with minimal `permissions:`)                                          |
| C-07 | Trivy image scan gate (fail on high/critical with fix available)          | 13    | ✅ (`.github/workflows/release.yml` Trivy scan step; exits non-zero on HIGH/CRITICAL unfixed; SARIF uploaded to GitHub Security tab) |
| C-08 | Branch protection on `main`: PR required, status checks, linear history   | 0     | ⬜                                                                                                                                   |

### Containers and runtime

| ID   | Control                                                                                                | Phase | Status                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K-01 | Multi-stage builds; final image contains no dev deps, no source maps with secrets, no `.env`           | 13    | ✅ (`apps/api/Dockerfile`, `apps/worker/Dockerfile`: 3-stage builds; `.dockerignore` excludes `.env*`, `node_modules`, `dist`, secrets)                                                         |
| K-02 | Run as non-root; read-only root filesystem with a tmpfs for temp dirs                                  | 13    | ✅ (`apps/api/Dockerfile` and `apps/worker/Dockerfile`: `USER pra` (non-root); `compose.prod.yml`: `read_only: true`, `tmpfs: /tmp`)                                                            |
| K-03 | No secrets in image layers or build args                                                               | 13    | ✅ (Dockerfiles accept no `--build-arg` for secrets; all secrets injected at runtime via `environment:` in `compose.prod.yml`)                                                                  |
| K-04 | Healthcheck defined; resource limits documented                                                        | 13    | ✅ (`HEALTHCHECK` instruction in both Dockerfiles; `healthcheck:` in `compose.prod.yml`; resource limits documented in `docs/DEPLOYMENT.md` §4)                                                 |
| K-05 | Redis: `noeviction`, AOF on, not exposed publicly, password/TLS in prod; Postgres not exposed publicly | 13    | ✅ (`compose.prod.yml` uses `internal: true` network for Redis/Postgres — no host ports published; `REDIS_URL` uses `rediss://` in prod; `noeviction` verified in Phase 1 `docker-compose.yml`) |

## 3. Secrets handling rules

1. Secrets exist only in environment variables injected at runtime (platform secret store) or a git-ignored `.env` for local dev.
2. `.env.example` lists keys with empty/placeholder values.
3. `loadConfig()` fails fast on missing/invalid values and **never logs values**.
4. A leaked secret is treated as compromised: rotate first, then rewrite history only if necessary.
5. gitleaks runs in `.husky/pre-commit` and in CI on every PR.

## 4. Input validation rules

- Every HTTP boundary (webhook, query params, route params, bodies) has a zod schema; handlers receive typed, parsed data only.
- Every queue job payload is validated with a zod schema on enqueue **and** on dequeue.
- Every environment variable is validated at boot.
- File paths from diffs/tarballs are normalized and checked to be inside the temp root before any filesystem access.

## 5. Pre-release security gate (Phase 12 and each release)

```
pnpm audit --prod
gitleaks detect --redact            # full history
pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration
trivy image <api-image> && trivy image <worker-image>
```

Plus: CodeQL has no open high/critical alerts; manual review of this checklist; load/chaos results recorded.

## 6. Incident basics

- Suspected key leak: rotate key → deploy → revoke old → check GitHub App "Advanced" delivery logs and audit.
- Suspected abuse of webhook endpoint: check `invalid_signature` rate, tighten rate limits, rotate webhook secret.
- Runbook steps live in `docs/RUNBOOK.md` (Phase 13).
