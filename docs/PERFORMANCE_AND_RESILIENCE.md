# Performance and Resilience Evidence

Measured on **2026-11-29** on branch `phase-12/hardening`. All numbers below are real observed outputs from local runs; nothing is extrapolated or synthetic.

---

## 1. Test environment

- **OS / Kernel:** Linux `7.0.0-44-generic` (`x86_64`)
- **CPU / Memory:** 8 vCPU cores, 14 GiB RAM (+ 4 GiB swap)
- **Runtime:** Node.js `v24.22.1`, pnpm `12.21.0`
- **Backing services:** Local Docker containers (`postgres:17-alpine` with default `fsync`, `redis:7-alpine` with `--maxmemory-policy noeviction --appendonly yes`)

---

## 2. Webhook ingestion load test (`autocannon`)

Tooling: `scripts/load-test.ts` (spawns the built `apps/api/dist/main.js` process against Docker Postgres + Redis and sends `POST /webhooks/github` `pull_request.opened` payloads with valid HMAC-SHA256 signatures and unique `X-GitHub-Delivery` UUIDs per request).

### Run A — 2 concurrent connections, 200 requests (target < 500 ms p99)

Command:

```bash
LOAD_CONNECTIONS=2 LOAD_AMOUNT=200 pnpm exec tsx scripts/load-test.ts
```

Observed results:

| Metric | Measured value |
| --- | --- |
| Total requests | 200 |
| HTTP `2xx` (`202 Accepted`) | 200 |
| Non-`2xx` / errors / timeouts | 0 / 0 / 0 |
| Throughput (avg) | `33.34 req/s` |
| Latency p50 | `49 ms` |
| Latency p90 | `80 ms` |
| **Latency p99** | **`136 ms`** (target `< 500 ms`) |
| Latency max | `257 ms` |

### Run B — 10 concurrent connections, 500 requests (single-node saturation)

Command:

```bash
pnpm exec tsx scripts/load-test.ts
```

Observed results:

| Metric | Measured value |
| --- | --- |
| Total requests | 500 |
| HTTP `2xx` (`202 Accepted`) | 500 |
| Non-`2xx` / errors / timeouts | 0 / 0 / 0 |
| Throughput (avg) | `38.47 req/s` |
| Latency p50 | `167 ms` |
| Latency p90 | `528 ms` |
| Latency p99 | `957 ms` |
| Latency max | `1236 ms` |

**Analysis:** Every `pull_request` webhook executes a PostgreSQL transaction (`webhook_deliveries`, `installations`, `repositories`, `pull_requests`, `analysis_runs`) plus a Redis BullMQ `queue.add` and `enqueued_at` update. At 10 concurrent connections contending on the same `repository` and `pull_request` row locks against a single local Docker Postgres instance with `fsync=on`, row-lock serialization pushes p99 to `957 ms`. At 2 concurrent connections (typical webhook burst concurrency), p99 is `136 ms`.

---

## 3. Idempotency fuzz verification

Suite: `apps/api/src/routes/webhooks/idempotency-fuzz.int.test.ts` (Testcontainers `postgres:17-alpine` + `redis:7-alpine`).

Command:

```bash
pnpm exec vitest run --project integration apps/api/src/routes/webhooks/idempotency-fuzz.int.test.ts
```

Observed results (`2 passed (2)`):

1. **100 concurrent identical deliveries** (`Promise.all`, same `X-GitHub-Delivery` + same `head_sha`):
   - All 100 returned HTTP `202`
   - Database state: `1` `webhook_deliveries` row, `1` `analysis_runs` row, `1` BullMQ job
2. **100 concurrent distinct deliveries for same PR/SHA + 50 interleaved deliveries across 5 distinct SHAs**:
   - All 150 returned HTTP `202`
   - Database state: `150` `webhook_deliveries` rows, `6` `analysis_runs` rows, `6` BullMQ jobs
   - **Hardening fix discovered during fuzzing:** 100-way row-lock contention on the same `repository`/`pull_request` exceeded Prisma's default 5 s interactive transaction timeout; raised the ingestion transaction timeout to `15_000 ms` in `apps/api/src/services/webhook-ingestion.ts`.

---

## 4. Chaos resilience verification (`scripts/chaos-test.sh`)

Command:

```bash
./scripts/chaos-test.sh
```

Scenarios executed against real `apps/api/dist/main.js`, real `startWorkerRuntime` processes, Docker Postgres (`postgres:17-alpine`), Docker Redis (`redis:7-alpine` with AOF), and a local mock GitHub/OpenCode HTTP server:

1. **Worker `kill -9` (`SIGKILL`) mid-job:**
   - Sent `pull_request.opened` (`sha1`), waited for LLM request to begin, then sent `SIGKILL` to Worker #1.
   - Started Worker #2; BullMQ stalled-job recovery reclaimed and completed the job.
   - Outcome: `sha1` reached `status = "succeeded"`, and mock GitHub recorded `1` created PR comment.
2. **Redis stopped for 30 s during webhook ingestion:**
   - Stopped Redis container (`docker stop`), sent `sha2` and `sha3` webhooks during outage.
   - API returned HTTP `503` (graceful degradation via `skipOnError: true` in `@fastify/rate-limit` and fail-open Redis error handling in `failed-signature-limiter.ts`), while persisting `queued` `analysis_runs` rows in PostgreSQL.
   - Restarted Redis (`docker start`); the maintenance sweeper re-enqueued `sha3` (which superseded `sha2`), and Worker #2 completed it.
   - Outcome: `[chaos] All 3 analysis_runs resolved (2 succeeded, 1 superseded)`, `Mock GitHub comments: creates=1, updates=1`, `PASS: Zero lost events, stalled job reclaimed, and single living comment verified.`

---

## 5. Static analysis parse time

Measured `buildModuleGraphFromDirectory(".")` (`web-tree-sitter` WASM) on this repository's checkout (`packages/`, `apps/`, `scripts/`, `test/`):

- **Modules in graph (`forwardSize`):** `480`
- **Elapsed wall time:** `5,544 ms` (~`5.54 s`, within `DEFAULT_GRAPH_TIME_BUDGET_MS = 15,000 ms`)

---

## 6. Known limits

- **Single-node Postgres row-lock contention:** High-concurrency bursts targeting the exact same `(repository_id, number)` serialize on row locks; horizontal scaling of API replicas helps CPU/HMAC throughput, while single-PR burst latency remains bounded by PostgreSQL transaction commit latency.
- **Webhook rate limit:** `POST /webhooks/github` is capped at `600 req/min` per IP (`20 failed-signature attempts/min` per IP) per `docs/API_SPEC.md` §6.
- **Sweeper recovery delay:** When Redis is unavailable during webhook ingestion and GitHub does not redeliver, the maintenance sweeper re-enqueues orphaned `queued` runs after `SWEEPER_ORPHAN_AGE_MS` (`120_000 ms`).
- **Static analysis caps:** Repositories exceeding `DEFAULT_MAX_TARBALL_MB` (`100 MB`), `DEFAULT_MAX_GRAPH_FILES` (`20,000`), or `DEFAULT_GRAPH_TIME_BUDGET_MS` (`15,000 ms`) degrade to diff-only mode.

