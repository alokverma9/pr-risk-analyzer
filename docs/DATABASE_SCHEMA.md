# Database Schema

PostgreSQL 17 (>= 16), managed by Prisma migrations in `packages/db`.

> The **models below are authoritative**. The `generator` / `datasource` block syntax differs between Prisma majors; follow the installed version's docs for those two blocks only.
> GitHub IDs exceed 32 bits, so they are `BigInt`. The API serializes them as **strings** in JSON.
> All timestamps are `timestamptz`. Table and column names are `snake_case` via `@map`.

---

## 1. Entity relationship

```mermaid
erDiagram
    installations ||--o{ repositories : has
    repositories ||--o{ pull_requests : has
    pull_requests ||--o{ analysis_runs : has
    analysis_runs ||--o| risk_assessments : produces
    analysis_runs ||--o{ impact_findings : produces
    analysis_runs ||--o{ llm_usage : records
    webhook_deliveries ||--o{ analysis_runs : triggers
    repositories ||--o{ llm_usage : "spend by"
```

## 2. Enums

| Enum | Values |
|---|---|
| `InstallationStatus` | `active`, `suspended`, `deleted` |
| `DeliveryStatus` | `received`, `enqueued`, `ignored`, `processed`, `failed` |
| `RunStatus` | `queued`, `running`, `succeeded`, `failed`, `skipped`, `superseded` |
| `SkipReason` | `draft`, `no_supported_files`, `budget_exceeded`, `diff_too_large`, `stale` |
| `RiskLevel` | `low`, `medium`, `high`, `critical` (derived from score: 0-24 low, 25-49 medium, 50-74 high, 75-100 critical) |
| `LlmCallStatus` | `ok`, `invalid_output`, `error` |

## 3. Models (Prisma)

```prisma
model Installation {
  id           BigInt             @id                       // GitHub installation id
  accountLogin String             @map("account_login")
  accountType  String             @map("account_type")      // User | Organization
  status       InstallationStatus @default(active)
  createdAt    DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt    DateTime           @updatedAt @map("updated_at") @db.Timestamptz(6)
  repositories Repository[]

  @@map("installations")
}

model Repository {
  id               BigInt        @id                         // GitHub repository id
  installationId   BigInt        @map("installation_id")
  fullName         String        @map("full_name")           // owner/name (can change on rename)
  defaultBranch    String        @map("default_branch")
  isPrivate        Boolean       @map("is_private")
  isActive         Boolean       @default(true) @map("is_active")
  dailyTokenBudget Int?          @map("daily_token_budget")  // null = use global default
  createdAt        DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt        DateTime      @updatedAt @map("updated_at") @db.Timestamptz(6)
  installation     Installation  @relation(fields: [installationId], references: [id])
  pullRequests     PullRequest[]
  usage            LlmUsage[]

  @@index([installationId])
  @@index([fullName])
  @@map("repositories")
}

model WebhookDelivery {
  deliveryId     String         @id @map("delivery_id") @db.Uuid   // X-GitHub-Delivery
  event          String                                           // X-GitHub-Event
  action         String?
  installationId BigInt?        @map("installation_id")
  repositoryId   BigInt?        @map("repository_id")
  payloadSha256  String         @map("payload_sha256") @db.Char(64)
  payload        Json?                                            // nulled by retention job after 30 days
  status         DeliveryStatus @default(received)
  errorMessage   String?        @map("error_message")
  receivedAt     DateTime       @default(now()) @map("received_at") @db.Timestamptz(6)
  processedAt    DateTime?      @map("processed_at") @db.Timestamptz(6)
  runs           AnalysisRun[]

  @@index([receivedAt])
  @@index([status, receivedAt])
  @@map("webhook_deliveries")
}

model PullRequest {
  id            String        @id @default(uuid()) @db.Uuid
  repositoryId  BigInt        @map("repository_id")
  number        Int
  title         String
  authorLogin   String        @map("author_login")
  baseRef       String        @map("base_ref")
  headRef       String        @map("head_ref")
  latestHeadSha String        @map("latest_head_sha") @db.Char(40)
  state         String                                            // open | closed | merged
  isDraft       Boolean       @map("is_draft")
  createdAt     DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt     DateTime      @updatedAt @map("updated_at") @db.Timestamptz(6)
  repository    Repository    @relation(fields: [repositoryId], references: [id])
  runs          AnalysisRun[]

  @@unique([repositoryId, number])
  @@map("pull_requests")
}

model AnalysisRun {
  id                String             @id @default(uuid()) @db.Uuid
  pullRequestId     String             @map("pull_request_id") @db.Uuid
  repositoryId      BigInt             @map("repository_id")        // denormalized for dashboard queries
  headSha           String             @map("head_sha") @db.Char(40)
  baseSha           String             @map("base_sha") @db.Char(40)
  triggerDeliveryId String?            @map("trigger_delivery_id") @db.Uuid
  status            RunStatus          @default(queued)
  skipReason        SkipReason?        @map("skip_reason")
  attempt           Int                @default(0)
  errorCode         String?            @map("error_code")
  errorMessage      String?            @map("error_message")
  queuedAt          DateTime           @default(now()) @map("queued_at") @db.Timestamptz(6)
  enqueuedAt        DateTime?          @map("enqueued_at") @db.Timestamptz(6)
  startedAt         DateTime?          @map("started_at") @db.Timestamptz(6)
  finishedAt        DateTime?          @map("finished_at") @db.Timestamptz(6)
  queueWaitMs       Int?               @map("queue_wait_ms")
  durationMs        Int?               @map("duration_ms")           // started -> finished
  stageTimings      Json?              @map("stage_timings")         // { fetch_diff: 120, ... } in ms
  signals           Json?                                            // versioned AnalysisSignals (Phase 7)
  analyzerVersion   String             @map("analyzer_version")
  commentId         BigInt?            @map("comment_id")
  pullRequest       PullRequest        @relation(fields: [pullRequestId], references: [id])
  delivery          WebhookDelivery?   @relation(fields: [triggerDeliveryId], references: [deliveryId])
  assessment        RiskAssessment?
  impact            ImpactFinding[]
  usage             LlmUsage[]

  @@unique([pullRequestId, headSha])
  @@index([repositoryId, queuedAt(sort: Desc)])
  @@index([status, queuedAt])
  @@map("analysis_runs")
}

model ImpactFinding {
  id           BigInt      @id @default(autoincrement())
  runId        String      @map("run_id") @db.Uuid
  changedFile  String      @map("changed_file")
  impactedFile String      @map("impacted_file")
  depth        Int
  isTest       Boolean     @default(false) @map("is_test")
  run          AnalysisRun @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@index([runId])
  @@map("impact_findings")                                           // capped at IMPACT_MAX_NODES per run
}

model RiskAssessment {
  id              String      @id @default(uuid()) @db.Uuid
  runId           String      @unique @map("run_id") @db.Uuid
  score           Int                                                // CHECK 0..100 (raw SQL migration)
  level           RiskLevel                                          // derived server-side
  confidence      Decimal     @db.Decimal(3, 2)
  summary         String
  categories      Json                                               // {architectural,breaking_change,test_coverage,security_sensitive}
  reasons         Json
  recommendations Json
  truncated       Boolean     @default(false)
  promptVersion   String      @map("prompt_version")
  schemaVersion   Int         @map("schema_version")
  model           String
  createdAt       DateTime    @default(now()) @map("created_at") @db.Timestamptz(6)
  run             AnalysisRun @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@map("risk_assessments")
}

model LlmUsage {
  id            BigInt        @id @default(autoincrement())
  runId         String        @map("run_id") @db.Uuid
  repositoryId  BigInt        @map("repository_id")
  provider      String
  model         String
  promptVersion String        @map("prompt_version")
  attempt       Int                                                  // 1 = first call, 2 = repair retry
  inputTokens   Int           @map("input_tokens")
  outputTokens  Int           @map("output_tokens")
  costUsd       Decimal       @map("cost_usd") @db.Decimal(12, 6)
  latencyMs     Int           @map("latency_ms")
  status        LlmCallStatus
  createdAt     DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)
  run           AnalysisRun   @relation(fields: [runId], references: [id], onDelete: Cascade)
  repository    Repository    @relation(fields: [repositoryId], references: [id])

  @@index([repositoryId, createdAt])
  @@index([runId])
  @@map("llm_usage")
}
```

## 4. Constraints added in raw SQL migration

```sql
ALTER TABLE analysis_runs      ADD CONSTRAINT analysis_runs_head_sha_hex  CHECK (head_sha ~ '^[0-9a-f]{40}$');
ALTER TABLE analysis_runs      ADD CONSTRAINT analysis_runs_base_sha_hex  CHECK (base_sha ~ '^[0-9a-f]{40}$');
ALTER TABLE pull_requests      ADD CONSTRAINT pull_requests_sha_hex       CHECK (latest_head_sha ~ '^[0-9a-f]{40}$');
ALTER TABLE risk_assessments   ADD CONSTRAINT risk_assessments_score_range CHECK (score BETWEEN 0 AND 100);
ALTER TABLE risk_assessments   ADD CONSTRAINT risk_assessments_conf_range  CHECK (confidence BETWEEN 0 AND 1);
ALTER TABLE llm_usage          ADD CONSTRAINT llm_usage_tokens_nonneg      CHECK (input_tokens >= 0 AND output_tokens >= 0);
```

## 5. Idempotency queries

```sql
-- Delivery dedupe (rows affected = 0 means duplicate)
INSERT INTO webhook_deliveries (delivery_id, event, action, payload_sha256, payload)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (delivery_id) DO NOTHING;

-- Run dedupe per PR + head SHA
INSERT INTO analysis_runs (pull_request_id, repository_id, head_sha, base_sha, trigger_delivery_id, analyzer_version)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (pull_request_id, head_sha) DO NOTHING
RETURNING id;

-- Compare-and-set claim by worker (0 rows = someone else owns it or it is not queued)
UPDATE analysis_runs
SET status = 'running', started_at = now(), attempt = attempt + 1
WHERE id = $1 AND status = 'queued'
RETURNING id;
```

Prisma implementations may use `createMany({ skipDuplicates: true })`, `upsert`, or `$executeRaw` with tagged templates (never string concatenation).

## 6. Dashboard query patterns

```sql
-- p50/p95 end-to-end latency per repo and day
SELECT date_trunc('day', finished_at) AS day,
       percentile_cont(0.5)  WITHIN GROUP (ORDER BY duration_ms + queue_wait_ms) AS p50_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms + queue_wait_ms) AS p95_ms
FROM analysis_runs
WHERE repository_id = $1 AND status = 'succeeded' AND finished_at >= $2 AND finished_at < $3
GROUP BY 1 ORDER BY 1;

-- token spend per repo and day
SELECT date_trunc('day', created_at) AS day,
       sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens, sum(cost_usd) AS cost_usd
FROM llm_usage
WHERE repository_id = $1 AND created_at >= $2 AND created_at < $3
GROUP BY 1 ORDER BY 1;
```

Verify with `EXPLAIN (ANALYZE)` on a seeded dataset (Phase 10) that these use the listed indexes. If aggregation becomes slow, add a daily rollup table (post-v1).

## 7. Retention

| Data | Policy | Mechanism |
|---|---|---|
| `webhook_deliveries.payload` | null after 30 days | maintenance job (daily) |
| `webhook_deliveries` rows | delete after 90 days | maintenance job |
| `analysis_runs` and children | keep (metrics value); optional delete after 365 days | configurable |
| Diff/source content | **never stored** | analysis is in-memory/temp dir; temp dirs always removed in `finally` |

## 8. Migration rules

- Every schema change = a new migration; **never edit an applied migration**.
- Migrations must be backward compatible with the previous app version for one release (expand → migrate → contract).
- CI runs `prisma migrate deploy` on an empty database and `prisma migrate diff` to detect drift.
- Dev seed (`packages/db/prisma/seed.ts`) generates fake repos/runs for dashboard development; **never runs in production**.
