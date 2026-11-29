# API Specification

Base URL: `PUBLIC_BASE_URL`. All JSON. GitHub/BigInt IDs are **strings** in responses. Timestamps are ISO 8601 UTC.

Auth model: see [AUTH_AND_PERMISSIONS](AUTH_AND_PERMISSIONS.md).

| Surface         | Auth                   | Prefix                |
| --------------- | ---------------------- | --------------------- |
| GitHub webhook  | HMAC signature         | `/webhooks/github`    |
| Health          | none                   | `/healthz`, `/readyz` |
| Metrics         | bearer `METRICS_TOKEN` | `/metrics`            |
| Dashboard login | OAuth                  | `/auth/*`             |
| Dashboard API   | session cookie         | `/api/v1/*`           |

---

## 1. Errors

All errors use **RFC 9457 `application/problem+json`**:

```json
{
  "type": "https://github.com/<you>/pr-risk-analyzer/docs/errors#invalid-signature",
  "title": "Invalid webhook signature",
  "status": 401,
  "code": "invalid_signature",
  "requestId": "01HZX..."
}
```

Never include stack traces, SQL, tokens or internal paths. `requestId` matches the log line.

| Code                     | Status | Meaning                                              |
| ------------------------ | ------ | ---------------------------------------------------- |
| `invalid_signature`      | 401    | Signature missing, malformed, or mismatched          |
| `missing_header`         | 400    | Required GitHub header absent                        |
| `unsupported_media_type` | 415    | Content-Type is not `application/json`               |
| `payload_too_large`      | 413    | Body exceeds limit                                   |
| `invalid_payload`        | 400    | JSON/zod validation failed                           |
| `unauthenticated`        | 401    | No/expired session                                   |
| `not_found`              | 404    | Unknown or inaccessible resource (no existence leak) |
| `rate_limited`           | 429    | Too many requests (`Retry-After` set)                |
| `service_unavailable`    | 503    | Dependency (Redis/DB) down                           |
| `internal_error`         | 500    | Unexpected                                           |

---

## 2. Webhook

### `POST /webhooks/github`

**Required headers**

| Header                | Notes                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `X-GitHub-Event`      | e.g. `pull_request` (`400 missing_header` if absent)                                                        |
| `X-GitHub-Delivery`   | GUID; idempotency key (`400 missing_header` if absent)                                                      |
| `X-Hub-Signature-256` | `sha256=<lowercase-hex>` of the **raw body** (`401 invalid_signature` if missing, malformed, or mismatched) |
| `Content-Type`        | must be `application/json` (`415 unsupported_media_type` otherwise)                                         |

**Processing order** (do not reorder): content-type & size limit → required event/delivery headers → signature over raw bytes → JSON parse → zod validation → dedupe insert → business handling.

**Responses**

| Status            | Body                                       | When                                                                                                                                 |
| ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `200`             | `{"status":"pong"}`                        | `ping` event (after signature check)                                                                                                 |
| `202`             | `{"status":"accepted","runId":"<uuid>"}`   | PR event accepted and enqueued                                                                                                       |
| `202`             | `{"status":"accepted"}`                    | Handled `installation` or `installation_repositories` event                                                                          |
| `202`             | `{"status":"duplicate"}`                   | Delivery already seen                                                                                                                |
| `202`             | `{"status":"ignored","reason":"<reason>"}` | Irrelevant event/action/draft/inactive installation (`action_not_handled`, `draft_pr`, `event_not_handled`, `installation_inactive`) |
| `400/401/413/415` | problem+json                               | Rejected before persistence                                                                                                          |
| `503`             | problem+json                               | Redis/DB unavailable (GitHub will show failure; redelivery possible)                                                                 |

**Handled events**

| Event                       | Actions                                                 | Behavior                                             |
| --------------------------- | ------------------------------------------------------- | ---------------------------------------------------- |
| `pull_request`              | `opened`, `synchronize`, `reopened`, `ready_for_review` | upsert PR, supersede older runs, create run, enqueue |
| `pull_request`              | `closed`                                                | update PR state; supersede queued runs               |
| `installation`              | `created`, `deleted`, `suspend`, `unsuspend`            | update `installations`                               |
| `installation_repositories` | `added`, `removed`                                      | update `repositories`                                |
| `ping`                      | n/a                                                     | pong                                                 |

Example (abridged) `pull_request` payload fields actually read: `action`, `number`, `pull_request.{title,draft,state,merged,user.login,base.{ref,sha},head.{ref,sha}}`, `repository.{id,full_name,default_branch,private}`, `installation.id`. Everything else is ignored.

---

## 3. Health and metrics

| Endpoint       | Response                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `GET /healthz` | `200 {"status":"ok"}` if process alive (no dependency checks)                                      |
| `GET /readyz`  | `200 {"status":"ready","checks":{"postgres":"ok","redis":"ok"}}` or `503` with failing check names |
| `GET /metrics` | Prometheus text. Requires `Authorization: Bearer <METRICS_TOKEN>`; `401` otherwise                 |

The worker exposes the same three on `WORKER_HTTP_PORT` (default `9101`).

---

## 4. Auth (dashboard)

| Endpoint                               | Description                                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/github/login`               | Sets short-lived `state` + PKCE verifier cookie, redirects to GitHub authorize URL                                                |
| `GET /auth/github/callback?code&state` | Validates `state`, exchanges code (PKCE), fetches user and accessible repos, creates Redis session, sets cookie, redirects to `/` |
| `POST /auth/logout`                    | Deletes session, clears cookie. Requires same-origin `Origin` header. `204`                                                       |
| `GET /api/v1/me`                       | `{"login":"octocat","avatarUrl":"...","repoCount":12}`                                                                            |

---

## 5. Dashboard API (`/api/v1`, session required)

Common query params: `from`, `to` (ISO dates or ISO 8601 timestamps, default last 30 days, max range 365 days). Nullable fields (`avgScore30d`, `lastRunAt`, latency percentiles, `avgScore`, `nextCursor`, `assessment`) return `null` when no matching data exists. All repo-scoped endpoints return `404` if the repo is not in the session's accessible set.

### `GET /api/v1/repositories`

```json
{
  "items": [
    {
      "id": "123456",
      "fullName": "acme/api",
      "isPrivate": true,
      "runs30d": 120,
      "avgScore30d": 38.2,
      "costUsd30d": 4.21,
      "lastRunAt": "2026-11-27T10:12:00Z"
    }
  ]
}
```

### `GET /api/v1/repositories/:repoId/summary`

```json
{
  "repository": { "id": "123456", "fullName": "acme/api" },
  "range": { "from": "2026-10-29", "to": "2026-11-28" },
  "runs": { "total": 120, "succeeded": 112, "failed": 3, "skipped": 5, "superseded": 9 },
  "latencyMs": {
    "queueWaitP50": 420,
    "queueWaitP95": 2100,
    "durationP50": 21000,
    "durationP95": 58000
  },
  "tokens": { "input": 1840000, "output": 96000, "costUsd": 4.21 },
  "risk": {
    "avgScore": 38.2,
    "distribution": { "low": 55, "medium": 40, "high": 15, "critical": 2 }
  }
}
```

### `GET /api/v1/repositories/:repoId/timeseries?metric=latency|usage|risk&granularity=day`

```json
{
  "metric": "usage",
  "granularity": "day",
  "points": [{ "ts": "2026-11-27", "inputTokens": 61000, "outputTokens": 3100, "costUsd": 0.14 }]
}
```

`latency` points: `{ts, p50Ms, p95Ms}`; `risk` points: `{ts, avgScore, runs}`.

### `GET /api/v1/repositories/:repoId/runs?status=&level=&cursor=&limit=25`

Cursor pagination (opaque base64 of `queuedAt,id`), `limit` max 100.

```json
{
  "items": [
    {
      "id": "uuid",
      "prNumber": 42,
      "prTitle": "Refactor billing",
      "headSha": "abc123...",
      "status": "succeeded",
      "score": 71,
      "level": "high",
      "durationMs": 23100,
      "queueWaitMs": 380,
      "costUsd": 0.021,
      "queuedAt": "2026-11-27T10:12:00Z"
    }
  ],
  "nextCursor": "eyJ..."
}
```

### `GET /api/v1/runs/:runId`

```json
{
  "id": "uuid",
  "status": "succeeded",
  "skipReason": null,
  "attempt": 1,
  "pullRequest": {
    "number": 42,
    "title": "Refactor billing",
    "url": "https://github.com/acme/api/pull/42"
  },
  "headSha": "abc123...",
  "baseSha": "def456...",
  "timings": {
    "queueWaitMs": 380,
    "durationMs": 23100,
    "stages": {
      "fetch_diff": 410,
      "fetch_repo": 3200,
      "parse_graph": 5200,
      "signals": 300,
      "llm": 13500,
      "post_comment": 490
    }
  },
  "assessment": {
    "score": 71,
    "level": "high",
    "confidence": 0.78,
    "summary": "...",
    "categories": {
      "architectural": { "score": 60, "reasons": ["..."] },
      "breaking_change": { "score": 80, "reasons": ["..."] },
      "test_coverage": { "score": 70, "reasons": ["..."] },
      "security_sensitive": { "score": 10, "reasons": [] }
    },
    "reasons": [
      {
        "category": "breaking_change",
        "severity": "high",
        "file": "src/billing/index.ts",
        "explanation": "..."
      }
    ],
    "recommendations": ["..."],
    "truncated": false,
    "promptVersion": "v1",
    "model": "claude-sonnet-5-5"
  },
  "impact": {
    "truncated": false,
    "items": [
      {
        "changedFile": "src/billing/index.ts",
        "impactedFile": "src/api/invoices.ts",
        "depth": 1,
        "isTest": false
      }
    ]
  },
  "usage": [
    {
      "attempt": 1,
      "inputTokens": 12400,
      "outputTokens": 640,
      "costUsd": 0.021,
      "latencyMs": 13500,
      "status": "ok"
    }
  ]
}
```

`404` if the run's repository is not accessible to the session.

---

## 6. Rate limits

| Scope                 | Limit                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| `/webhooks/github`    | 600 req/min per IP; plus 20 **failed-signature** attempts/min per IP, then `429` |
| `/auth/*`             | 20 req/min per IP                                                                |
| `/api/v1/*`           | 300 req/min per session                                                          |
| `/healthz`, `/readyz` | not limited                                                                      |

## 7. Versioning and compatibility

`/api/v1` is stable for v1.x. Additive changes only; breaking changes ship under `/api/v2`. Request and response schemas live in `apps/api/src/routes/**/schemas.ts` (zod) and are the source of truth; update this file in the same PR as any change.
