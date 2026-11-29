# Deployment

> **For the agent:** deploy only when the owner explicitly asks. Until then, Phase 13 delivers _deployable artifacts_ (Dockerfiles, compose, workflows, runbook) and verifies them locally. Never create cloud resources or paste real secrets into any file.

Related: [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [AUTH_AND_PERMISSIONS](AUTH_AND_PERMISSIONS.md)

---

## 1. Components to run

| Process               | Image                                   | Port                  | Scale                             |
| --------------------- | --------------------------------------- | --------------------- | --------------------------------- |
| `api`                 | `ghcr.io/<you>/pr-risk-analyzer-api`    | 3000                  | 1+ replicas (stateless)           |
| `worker`              | `ghcr.io/<you>/pr-risk-analyzer-worker` | 9101 (health/metrics) | 1+ replicas; scale on queue depth |
| Postgres              | managed or container                    | 5432 (private)        | 1                                 |
| Redis                 | managed or container                    | 6379 (private)        | 1 (`noeviction`, AOF)             |
| Caddy (reverse proxy) | `caddy`                                 | 80/443                | 1                                 |

The dashboard SPA is built into the `api` image and served by it.

## 2. Local development setup

1. `corepack enable && pnpm install`
2. `cp .env.example .env` and fill values (see §5).
3. `pnpm dev:infra`: starts Postgres and Redis via `infra/docker-compose.yml`.
4. `pnpm db:migrate` then (optional) `pnpm db:seed`.
5. Register a **development GitHub App** (§3) and start a tunnel: `npx smee-client --url https://smee.io/<channel> --target http://localhost:3000/webhooks/github`.
6. `pnpm dev` runs api + worker (+ dashboard dev server).

## 3. GitHub App registration (dev and prod are separate Apps)

GitHub → Settings → Developer settings → GitHub Apps → New.

| Field                            | Value                                                          |
| -------------------------------- | -------------------------------------------------------------- |
| Name                             | `PR Risk Analyzer (dev)` / `PR Risk Analyzer`                  |
| Homepage URL                     | repo URL                                                       |
| Callback URL                     | `PUBLIC_BASE_URL/auth/github/callback`                         |
| Webhook URL                      | dev: smee channel URL; prod: `PUBLIC_BASE_URL/webhooks/github` |
| Webhook secret                   | `openssl rand -hex 32` → `GITHUB_WEBHOOK_SECRET`               |
| Permissions                      | Pull requests: RW · Contents: R · Metadata: R                  |
| Subscribe to events              | Pull request, Installation, Installation repositories          |
| Expire user authorization tokens | On                                                             |
| Where can it be installed        | Only on this account (dev); decide for prod                    |

Then: note **App ID**; generate a **private key** (`.pem`, keep out of the repo); note **Client ID**; generate a **client secret**. Install the App on a throwaway test repository.

## 4. Production reference deployment (single host, Docker Compose)

`infra/compose.prod.yml` (produced in Phase 13) defines `api`, `worker`, `migrate` (one-shot), `caddy`, and optionally `postgres`, `redis`, `prometheus`, `grafana`. Requirements:

- Images pulled from GHCR by **immutable tag** (`vX.Y.Z` or digest), not `latest`.
- `migrate` runs `prisma migrate deploy` before `api`/`worker` start (`depends_on: condition: service_completed_successfully`).
- `read_only: true`, `tmpfs: /tmp` (`rw,noexec,nosuid`), non-root `user: pra` (`uid=100`), `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`.
- Healthchecks on `http://127.0.0.1:<port>/readyz`; restart policy `unless-stopped`.
- Postgres/Redis not published on host ports; use an internal network (`internal: true`).
- Caddy (`infra/Caddyfile`) terminates TLS (automatic certificates) and proxies to `api:3000`; `TRUST_PROXY=1` enables Fastify `trustProxy` so rate limiting uses the real client IP from `X-Forwarded-For`.
- Verified image sizes (Alpine 3.24 + Node 24.22.3 LTS, prod deps only, `npm`/`corepack` stripped from runtime): `api` ~763 MB, `worker` ~783 MB.

Managed alternatives are fine (any container platform + managed Postgres + managed Redis). Requirement for Redis: **`maxmemory-policy noeviction`** (BullMQ), persistence enabled; verify the provider allows it and its command-volume pricing suits BullMQ polling.

## 5. Environment variables

Canonical list with descriptions: [TECH_STACK §8](TECH_STACK.md#8-environment-variables-canonical-list). Production rules:

| Rule               | Detail                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Source             | Platform secret store or Compose `secrets:`/env file with `0600` permissions outside the repo |
| Private key format | Store PEM base64-encoded to avoid newline issues; `loadConfig()` decodes                      |
| `NODE_ENV`         | `production`                                                                                  |
| `PUBLIC_BASE_URL`  | `https://...` (HTTPS required for `__Host-` cookie)                                           |
| `DATABASE_URL`     | Use `sslmode=require` (or provider equivalent)                                                |
| `REDIS_URL`        | `rediss://` with password for remote Redis                                                    |
| `LOG_LEVEL`        | `info`                                                                                        |

## 6. CI/CD

| Workflow       | Trigger                      | Does                                                                                                              |
| -------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ci.yml`       | PR, push to `main`           | install (frozen), lint, typecheck, unit, integration, migration check, build                                      |
| `security.yml` | PR, weekly                   | gitleaks, `pnpm audit --prod`, CodeQL                                                                             |
| `release.yml`  | tag `v*`                     | build images, Trivy scan (gate), push to GHCR, create GitHub Release                                              |
| `deploy.yml`   | manual (`workflow_dispatch`) | **only if owner opts in**: SSH/CLI deploy of a chosen tag using environment-scoped secrets and required reviewers |

Actions are pinned to commit SHAs; each workflow declares minimal `permissions:`.

## 7. Release procedure

1. All checks green on `main`; [SECURITY](SECURITY.md) gate run.
2. Update `CHANGELOG.md`; tag `vX.Y.Z` (see git workflow in the repo's PR process).
3. `release.yml` publishes images.
4. Deploy: pull new tag → `migrate` → rolling restart `api` then `worker` (worker drains on SIGTERM).
5. Smoke test: `/readyz`, open a test PR, confirm comment and dashboard entry.

**Rollback:** redeploy previous tag. Migrations are expand/contract so the previous version still works against the new schema for one release.

## 8. Operations

| Task             | How                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scale workers    | Increase replicas or `WORKER_CONCURRENCY`; watch `queue_depth`, `queue_wait_seconds`, GitHub rate limit                                                                                         |
| Drain DLQ        | Runbook: inspect `pr-analysis-dlq`, fix cause, replay by enqueueing run ids                                                                                                                     |
| Replay a webhook | GitHub App → Advanced → Recent deliveries → Redeliver (idempotency makes this safe)                                                                                                             |
| Rotate secrets   | Procedures in [AUTH_AND_PERMISSIONS](AUTH_AND_PERMISSIONS.md#6-secrets-inventory)                                                                                                               |
| Backups          | Postgres daily dump/PITR via provider; Redis is rebuildable (sweeper re-enqueues queued runs)                                                                                                   |
| Monitoring       | Prometheus scrape `api` and `worker` `/metrics` (bearer token); alert on: ack p99 > 1 s, `/readyz` failing, DLQ depth > 0, queue wait p95 > 2 min, LLM error ratio > 5%, daily cost over budget |

## 9. Pre-launch checklist

- [ ] Production GitHub App created; webhook secret, key, client secret stored in secret store
- [ ] `PUBLIC_BASE_URL` resolves over HTTPS; webhook "Redeliver" returns 202
- [ ] `/metrics` unreachable without token; Postgres/Redis unreachable from the internet
- [ ] Trivy and gitleaks clean; images run as non-root
- [ ] Daily token budget set; Anthropic key has a spend limit configured in the provider console
- [ ] Runbook reviewed; alerts configured
- [ ] README data-handling statement published
