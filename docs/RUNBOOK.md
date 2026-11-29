# Runbook — PR Risk Analyzer

Operational procedures for running PR Risk Analyzer in production.

Related: [DEPLOYMENT](DEPLOYMENT.md) · [SECURITY](SECURITY.md) · [PERFORMANCE_AND_RESILIENCE](PERFORMANCE_AND_RESILIENCE.md)

---

## 1. Quick-reference commands

```bash
# View running containers
docker compose -f infra/compose.prod.yml ps

# Tail logs (all services)
docker compose -f infra/compose.prod.yml logs -f

# Tail logs (single service)
docker compose -f infra/compose.prod.yml logs -f api
docker compose -f infra/compose.prod.yml logs -f worker

# Health checks
curl -sf https://YOUR_DOMAIN/readyz && echo ok
curl -sf http://localhost:9101/readyz && echo ok   # worker (internal)

# Metrics (requires METRICS_TOKEN)
curl -H "Authorization: Bearer $METRICS_TOKEN" https://YOUR_DOMAIN/metrics
```

---

## 2. DLQ inspection and replay

Jobs that exhaust all retry attempts are written to the `pr-analysis-dlq` BullMQ queue.

### Inspect DLQ

```bash
# Connect to Redis (adjust URL for production)
redis-cli -u "$REDIS_URL"

# List DLQ jobs (BullMQ key format)
LRANGE bull:pr-analysis-dlq:failed 0 -1

# Count failed jobs
LLEN bull:pr-analysis-dlq:failed
```

Alternatively, use a BullMQ Board UI pointed at your Redis instance.

### Understand why a job failed

```bash
# Get job data (replace <jobId> with the run ID)
redis-cli -u "$REDIS_URL" HGET bull:pr-analysis-dlq:<jobId> failedReason
redis-cli -u "$REDIS_URL" HGET bull:pr-analysis-dlq:<jobId> stacktrace
```

Or query the database:

```sql
SELECT id, error_code, signals, updated_at
FROM analysis_runs
WHERE id = '<runId>'
  AND status = 'failed';
```

### Fix the root cause, then replay

After fixing the issue (e.g. GitHub rate limit lifted, LLM outage resolved):

```bash
# Replay a single run by run ID (re-enqueue it in the main queue)
# The idempotency key (jobId = runId) prevents duplicate processing.
node -e "
import { createProducerRedisConnection, enqueueAnalysis } from '@pra/queue';
const conn = createProducerRedisConnection({ REDIS_URL: process.env.REDIS_URL });
await enqueueAnalysis('<runId>', conn);
await conn.quit();
"
```

Or, for bulk replay after a systemic issue, use the sweeper:
the sweeper re-enqueues all `queued` runs with no active job automatically every 2 minutes.
Reset the affected runs back to `queued`:

```sql
UPDATE analysis_runs
SET status = 'queued', error_code = NULL, updated_at = NOW()
WHERE status = 'failed'
  AND error_code = '<the_error_code>'
  AND created_at > NOW() - INTERVAL '24 hours';
```

---

## 3. Webhook redelivery

GitHub delivers webhooks once; if the API returned a non-2xx (or timed out), redeliver via the GitHub App:

1. GitHub → Settings → Developer settings → GitHub Apps → your App → **Advanced**.
2. Find the failed delivery in **Recent Deliveries**.
3. Click **Redeliver**.

Idempotency is guaranteed: re-delivering the same delivery ID is a no-op (delivery deduplication by `X-GitHub-Delivery`).

---

## 4. Webhook secret rotation (zero-downtime)

Rotating the webhook secret requires a brief overlap period where both old and new secrets are accepted.

```bash
# 1. Generate a new secret
NEW_SECRET=$(openssl rand -hex 32)
echo "New secret: $NEW_SECRET"

# 2. Update env: set GITHUB_WEBHOOK_SECRET_PREVIOUS to the current value,
#    and GITHUB_WEBHOOK_SECRET to the new value.
#    Both secrets are checked during the overlap window.

# 3. Redeploy api (rolling — no downtime)
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml up -d api

# 4. Update the webhook secret in the GitHub App settings to the new value.
#    GitHub App → Settings → Webhook → Secret → update → Save.

# 5. Confirm: open a test PR or redeliver a webhook. Check logs for no 401s.

# 6. Remove GITHUB_WEBHOOK_SECRET_PREVIOUS from env and redeploy api again.
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml up -d api
```

---

## 5. Rolling deployment (new image tag)

```bash
# Pull new images and restart services one by one
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml pull
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml up -d migrate

# Wait for migrate to complete
docker compose -f infra/compose.prod.yml wait migrate

# Rolling restart: api first (stateless), then worker (drains on SIGTERM)
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml up -d --no-deps api
IMAGE_TAG=vX.Y.Z docker compose -f infra/compose.prod.yml up -d --no-deps worker
```

The worker's SIGTERM handler drains active jobs before shutting down (up to `SHUTDOWN_TIMEOUT_MS`).
Migrations are expand/contract compatible: the previous image version works against the new schema.

---

## 6. Rollback

```bash
# Roll back to the previous tag (e.g. v0.9.0)
PREVIOUS_TAG=v0.9.0

# No need to run migrate — rollback reuses the already-applied schema.
IMAGE_TAG=$PREVIOUS_TAG docker compose -f infra/compose.prod.yml up -d --no-deps api
IMAGE_TAG=$PREVIOUS_TAG docker compose -f infra/compose.prod.yml up -d --no-deps worker
```

> **Warning:** If the new version applied an irreversible migration, rollback may require a database restore. Always review migration files before deploying.

---

## 7. Queue backlog

A large backlog (`queue_depth` metric rising) indicates workers cannot keep up.

**Diagnosis:**

```bash
# Check queue depth via metrics endpoint
curl -H "Authorization: Bearer $METRICS_TOKEN" https://YOUR_DOMAIN/metrics | grep queue_depth

# Check GitHub rate limit remaining
curl -H "Authorization: Bearer $METRICS_TOKEN" https://YOUR_DOMAIN/metrics | grep github_rate_limit_remaining

# Check active / stalled jobs
redis-cli -u "$REDIS_URL" LLEN bull:pr-analysis:active
redis-cli -u "$REDIS_URL" LLEN bull:pr-analysis:stalled
```

**Remediation:**

1. If GitHub rate-limited: wait for the reset window (1 hour); jobs will retry with exponential backoff.
2. If LLM is slow: scale workers (`WORKER_CONCURRENCY` or replicas).
3. If DB is a bottleneck: check slow query logs; consider read-replica or connection pooling.
4. As a temporary measure: increase `WORKER_CONCURRENCY` and redeploy the worker.

---

## 8. GitHub rate-limit incident

Signs: `github_rate_limit_remaining` metric near zero; worker log lines `rate_limited retryable=true`.

**Immediate actions:**

1. BullMQ retries with `Retry-After` automatically — no manual intervention needed for a short limit.
2. If the limit persists for hours, the GitHub App may be installed on many repos. Consider:
   - Reducing `WORKER_CONCURRENCY`.
   - Deferring non-critical runs by raising the queue priority threshold.

**Prevention:** Monitor the `github_rate_limit_remaining` gauge; alert at < 500.

---

## 9. LLM outage

Signs: runs finishing with `status=failed`, `error_code=llm_error`; Anthropic status page shows incident.

**Immediate actions:**

1. Failed runs will be retried by BullMQ with exponential backoff (up to `JOB_ATTEMPTS`).
2. If the outage is long, runs will land in the DLQ. Use the replay procedure (§2) after the outage resolves.
3. No code change needed — the LLM client maps 5xx errors to `retryable=true`.

**After resolution:** Reset failed runs and replay (§2).

---

## 10. Redis loss recovery

If Redis is lost (crash, eviction, flush):

- **BullMQ queue state is lost.** No jobs will be processed until runs are re-enqueued.
- The **sweeper** re-enqueues all runs with `status=queued` and no active BullMQ job every 2 minutes automatically on worker startup.
- Sessions (dashboard logins) are invalidated — users must log in again.

**Recovery steps:**

1. Restore Redis (or provision a new instance with `noeviction` and AOF enabled).
2. Restart worker: the sweeper will re-enqueue orphaned `queued` runs within 2 minutes.
3. No data loss in PostgreSQL — all PR/run metadata is durable.

---

## 11. Postgres DB restore

```bash
# Restore from a dump (replace paths/credentials)
pg_restore --clean --if-exists -U postgres -d pr_risk_analyzer /path/to/backup.dump

# After restore, re-run migrations to bring schema to current version
docker compose -f infra/compose.prod.yml run --rm migrate

# Verify: check row counts
psql "$DATABASE_URL" -c "SELECT COUNT(*) FROM analysis_runs;"
```

> Source code and diffs are **never persisted** (D-02). The DB only contains derived findings and metadata.

---

## 12. Secret leak response

1. **Rotate immediately**: generate a new secret and deploy before anything else.
2. **Revoke old secret**: in GitHub App settings / Anthropic console / wherever it was issued.
3. **Check audit trail**: GitHub App → Advanced → Recent Deliveries; Anthropic usage dashboard.
4. **Search logs** for the leaked value (use gitleaks or grep with redaction).
5. **Git history rewrite**: only if the secret was committed; coordinate with owner before rewriting.

---

## 13. Monitoring alerts (recommended)

| Alert                    | Condition                           | Action                     |
| ------------------------ | ----------------------------------- | -------------------------- |
| API down                 | `/readyz` fails 3× in 1 min         | Restart api; check logs    |
| Worker down              | Worker `/readyz` fails              | Restart worker             |
| DLQ depth > 0            | `queue_depth{queue="dlq"} > 0`      | Inspect DLQ (§2)           |
| Queue wait p95 > 2 min   | `queue_wait_seconds` histogram      | Scale workers (§7)         |
| GitHub rate limit low    | `github_rate_limit_remaining < 500` | Reduce concurrency (§8)    |
| LLM error ratio > 5%     | `llm_errors / llm_requests > 0.05`  | Check LLM outage (§9)      |
| Daily token budget > 80% | `llm_tokens_today / budget > 0.8`   | Review usage; raise budget |
| p99 ack latency > 1 s    | Webhook ack histogram               | Investigate bottleneck     |
