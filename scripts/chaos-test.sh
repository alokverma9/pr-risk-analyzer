#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PG_CONTAINER="pra-chaos-pg-$$"
REDIS_CONTAINER="pra-chaos-redis-$$"
PG_PORT="55432"
REDIS_PORT="56379"
API_PORT="53000"
MOCK_PORT="54000"
WORKER_HTTP_PORT="59101"
WEBHOOK_SECRET="chaos-webhook-secret"

TMP_DIR="$(mktemp -d)"
WORKER_PID=""
API_PID=""
MOCK_PID=""

cleanup() {
  local exit_code=$?
  set +e
  if [[ "$exit_code" -ne 0 ]]; then
    echo "[chaos] Worker log tail:"
    tail -n 30 "${TMP_DIR}/worker.log" 2>/dev/null || true
    echo "[chaos] API log tail:"
    tail -n 20 "${TMP_DIR}/api.log" 2>/dev/null || true
  fi
  if [[ -n "$WORKER_PID" ]]; then kill -9 "$WORKER_PID" 2>/dev/null || true; fi
  if [[ -n "$API_PID" ]]; then kill -9 "$API_PID" 2>/dev/null || true; fi
  if [[ -n "$MOCK_PID" ]]; then kill -9 "$MOCK_PID" 2>/dev/null || true; fi
  docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "[chaos] Starting Postgres and Redis containers..."
docker run -d --name "$PG_CONTAINER" \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=pr_risk_analyzer_chaos \
  -p "${PG_PORT}:5432" \
  postgres:17-alpine >/dev/null

docker run -d --name "$REDIS_CONTAINER" \
  -p "${REDIS_PORT}:6379" \
  redis:7-alpine redis-server --maxmemory-policy noeviction --appendonly yes >/dev/null

for i in $(seq 1 30); do
  if docker exec "$PG_CONTAINER" pg_isready -U postgres -d pr_risk_analyzer_chaos >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

for i in $(seq 1 30); do
  if docker exec "$REDIS_CONTAINER" redis-cli ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/pr_risk_analyzer_chaos"
export REDIS_URL="redis://127.0.0.1:${REDIS_PORT}"

echo "[chaos] Running Prisma migrations..."
pnpm --filter @pra/db exec prisma migrate deploy >/dev/null

echo "[chaos] Starting local mock GitHub + LLM server on port ${MOCK_PORT}..."
MOCK_LOG="${TMP_DIR}/mock-events.jsonl"
export MOCK_PORT MOCK_LOG
node --input-type=module - <<'EOF' >"${TMP_DIR}/mock.log" 2>&1 &
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";

const port = Number(process.env.MOCK_PORT);
const logFile = process.env.MOCK_LOG;

// Build a tiny valid .tar.gz with one TypeScript file.
function createTarGz() {
  const content = Buffer.from("export const fee = 1;\n", "utf8");
  const header = Buffer.alloc(512, 0);
  const name = "repo-root/src/index.ts";
  header.write(name, 0, "utf8");
  header.write("0000644\0", 100, "utf8");
  header.write("0000000\0", 108, "utf8");
  header.write("0000000\0", 116, "utf8");
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124, "utf8");
  header.write("14000000000\0", 136, "utf8");
  header.write("        ", 148, "utf8");
  header.write("0", 156, "utf8");
  header.write("ustar\0", 257, "utf8");
  header.write("00", 263, "utf8");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
  const padded = Buffer.alloc(Math.ceil(content.length / 512) * 512, 0);
  content.copy(padded);
  const eof = Buffer.alloc(1024, 0);
  return zlib.gzipSync(Buffer.concat([header, padded, eof]));
}

const tarball = createTarGz();
let nextCommentId = 1000;
const comments = [];
let delayFirstLlm = true;

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString("utf8");
  const url = req.url || "/";

  if (req.method === "POST" && url.includes("/access_tokens")) {
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ token: "ghs_chaos_mock_token", expires_at: "2030-01-01T00:00:00Z" }));
    return;
  }

  if (req.method === "GET" && url.includes("/tarball/")) {
    res.writeHead(200, { "content-type": "application/gzip" });
    res.end(tarball);
    return;
  }

  if (req.method === "GET" && url.includes("/compare/")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-export const fee = 0;\n+export const fee = 1;\n");
    return;
  }

  if (req.method === "GET" && /\/pulls\/\d+\/files/.test(url)) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([{ filename: "src/index.ts", status: "modified", additions: 1, deletions: 1, changes: 2 }]));
    return;
  }

  if (req.method === "GET" && /\/pulls\/\d+$/.test(url)) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ number: 12, title: "Chaos test PR", state: "open", draft: false, user: { login: "octocat" }, base: { ref: "main", sha: "0".repeat(40) }, head: { ref: "feat/chaos", sha: "1".repeat(40) } }));
    return;
  }

  if (req.method === "GET" && /\/contents\//.test(url)) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content: Buffer.from("export const fee = 0;\n", "utf8").toString("base64"), encoding: "base64" }));
    return;
  }

  if (req.method === "GET" && /\/issues\/\d+\/comments/.test(url)) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(comments));
    return;
  }

  if (req.method === "POST" && /\/issues\/\d+\/comments/.test(url)) {
    const parsed = JSON.parse(body);
    const id = nextCommentId++;
    const record = {
      id,
      body: parsed.body,
      user: { login: "pr-risk-analyzer[bot]", type: "Bot" },
      created_at: "2026-11-29T00:00:00Z",
      updated_at: "2026-11-29T00:00:00Z",
    };
    comments.push(record);
    fs.appendFileSync(logFile, JSON.stringify({ type: "comment_create", id, body: parsed.body }) + "\n");
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify(record));
    return;
  }

  if (req.method === "PATCH" && /\/issues\/comments\/\d+/.test(url)) {
    const parsed = JSON.parse(body);
    const id = Number(url.split("/").pop());
    fs.appendFileSync(logFile, JSON.stringify({ type: "comment_update", id, body: parsed.body }) + "\n");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id,
      body: parsed.body,
      user: { login: "pr-risk-analyzer[bot]", type: "Bot" },
      created_at: "2026-11-29T00:00:00Z",
      updated_at: "2026-11-29T00:00:00Z",
    }));
    return;
  }

  if (req.method === "POST" && url.endsWith("/chat/completions")) {
    fs.appendFileSync(logFile, JSON.stringify({ type: "llm_started", delayed: delayFirstLlm }) + "\n");
    if (delayFirstLlm) {
      delayFirstLlm = false;
      await new Promise((r) => setTimeout(r, 4000));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-chaos",
      model: "claude-sonnet-4-5",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          tool_calls: [{
            id: "call_1",
            type: "function",
            function: {
              name: "submit_risk_assessment",
              arguments: JSON.stringify({
                schemaVersion: 1,
                score: 25,
                level: "low",
                confidence: 0.9,
                summary: "Chaos test summary",
                categories: {
                  architectural: { score: 20, reasons: [] },
                  breaking_change: { score: 10, reasons: [] },
                  test_coverage: { score: 30, reasons: [] },
                  security_sensitive: { score: 10, reasons: [] },
                },
                reasons: [],
                recommendations: ["Add a unit test"],
              }),
            },
          }],
        },
        finish_reason: "tool_calls",
      }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    }));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Mock server listening on ${port}\n`);
});
EOF
MOCK_PID=$!
sleep 1

export NODE_ENV="test"
export LOG_LEVEL="info"
export PORT="$API_PORT"
export PUBLIC_BASE_URL="http://127.0.0.1:${API_PORT}"
export GITHUB_APP_ID="123456"
export GITHUB_APP_PRIVATE_KEY="$(node -e 'const crypto=require("node:crypto");const {privateKey}=crypto.generateKeyPairSync("rsa",{modulusLength:2048});console.log(Buffer.from(privateKey.export({type:"pkcs1",format:"pem"})).toString("base64"))')"
export GITHUB_WEBHOOK_SECRET="$WEBHOOK_SECRET"
export GITHUB_CLIENT_ID="Iv1.chaostest"
export GITHUB_CLIENT_SECRET="chaos-client-secret"
export METRICS_TOKEN="chaos-metrics-token"
export LLM_PROVIDER="opencode"
export OPENCODE_API_KEY="chaos-opencode-key"
export OPENCODE_BASE_URL="http://127.0.0.1:${MOCK_PORT}"
export WORKER_HTTP_PORT="$WORKER_HTTP_PORT"

echo "[chaos] Starting API server on port ${API_PORT}..."
node apps/api/dist/main.js >"${TMP_DIR}/api.log" 2>&1 &
API_PID=$!

for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${API_PORT}/readyz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

cat <<EOF >"${TMP_DIR}/run-worker.mjs"
import { createDb } from "${ROOT_DIR}/packages/db/dist/index.js";
import { loadConfig, createLogger } from "${ROOT_DIR}/packages/shared/dist/index.js";
import { createGithubApp } from "${ROOT_DIR}/packages/github/dist/index.js";
import { startWorkerRuntime } from "${ROOT_DIR}/apps/worker/dist/worker.js";

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const db = createDb(config);
const githubApp = createGithubApp({
  appId: config.GITHUB_APP_ID,
  privateKey: config.GITHUB_APP_PRIVATE_KEY,
  baseUrl: process.env.OPENCODE_BASE_URL,
  logger,
});

const runtime = await startWorkerRuntime({
  config,
  db,
  logger,
  getInstallationClient: (installationId) => githubApp.getInstallationClient(Number(installationId)),
  lockDurationMs: 4000,
  stalledIntervalMs: 1500,
  sweeperIntervalMs: 2000,
  sweeperOrphanAgeMs: 3000,
});

process.on("SIGTERM", () => void runtime.shutdown().then(() => process.exit(0)));
EOF

start_worker() {
  node "${TMP_DIR}/run-worker.mjs" >>"${TMP_DIR}/worker.log" 2>&1 &
  WORKER_PID=$!
}

send_webhook() {
  local sha="$1"
  local delivery_id="$2"
  node --input-type=module - "$sha" "$delivery_id" "$WEBHOOK_SECRET" "$API_PORT" <<'EOF'
import fs from "node:fs";
import crypto from "node:crypto";

const [sha, deliveryId, secret, port] = process.argv.slice(2);
const base = JSON.parse(fs.readFileSync("fixtures/webhooks/pull_request.opened.json", "utf8"));
base.pull_request.head.sha = sha;
const raw = Buffer.from(JSON.stringify(base), "utf8");
const sig = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");

const res = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-github-event": "pull_request",
    "x-github-delivery": deliveryId,
    "x-hub-signature-256": sig,
  },
  body: raw,
});
process.stdout.write(String(res.status) + "\n");
EOF
}

echo "[chaos] Starting Worker #1..."
start_worker
sleep 2

echo "[chaos] Scenario 1: Sending PR webhook sha1 and killing worker mid-job..."
SHA1="1111111111111111111111111111111111111111"
STATUS1="$(send_webhook "$SHA1" "00000000-0000-4000-8000-000000000001")"
echo "[chaos] Webhook sha1 HTTP status: ${STATUS1}"

for i in $(seq 1 30); do
  if grep -q '"type":"llm_started"' "$MOCK_LOG" 2>/dev/null; then
    break
  fi
  sleep 0.3
done

echo "[chaos] Sending SIGKILL (kill -9) to Worker #1 (PID ${WORKER_PID}) mid-job..."
kill -9 "$WORKER_PID"
wait "$WORKER_PID" 2>/dev/null || true
WORKER_PID=""

echo "[chaos] Starting Worker #2 to reclaim stalled job..."
start_worker

for i in $(seq 1 40); do
  if grep -q '"type":"comment_' "$MOCK_LOG" 2>/dev/null; then
    break
  fi
  sleep 0.5
done

echo "[chaos] Scenario 2: Stopping Redis for 30s during ingestion..."
docker stop "$REDIS_CONTAINER" >/dev/null

SHA2="2222222222222222222222222222222222222222"
SHA3="3333333333333333333333333333333333333333"
STATUS2="$(send_webhook "$SHA2" "00000000-0000-4000-8000-000000000002")"
STATUS3="$(send_webhook "$SHA3" "00000000-0000-4000-8000-000000000003")"
echo "[chaos] Ingestion while Redis down -> sha2=${STATUS2}, sha3=${STATUS3} (expected 503 with durable Postgres rows)"

sleep 30
echo "[chaos] Restarting Redis..."
docker start "$REDIS_CONTAINER" >/dev/null
for i in $(seq 1 30); do
  if docker exec "$REDIS_CONTAINER" redis-cli ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "[chaos] Waiting for sweeper to re-enqueue queued runs and worker to complete them..."
node --input-type=module - "$ROOT_DIR" <<'EOF'
import { createDb } from "./packages/db/dist/index.js";

const db = createDb({ DATABASE_URL: process.env.DATABASE_URL });
const deadline = Date.now() + 140_000;
while (Date.now() < deadline) {
  const runs = await db.client.analysisRun.findMany({
    select: { headSha: true, status: true, errorCode: true, errorMessage: true },
    orderBy: { queuedAt: "asc" },
  });
  const succeeded = runs.filter((r) => r.status === "succeeded");
  const superseded = runs.filter((r) => r.status === "superseded");
  if (runs.length === 3 && succeeded.length === 2 && superseded.length === 1) {
    process.stdout.write("[chaos] All 3 analysis_runs resolved (2 succeeded, 1 superseded): " + JSON.stringify(runs) + "\n");
    await db.disconnect();
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
const finalRuns = await db.client.analysisRun.findMany({
  select: { headSha: true, status: true, errorCode: true, errorMessage: true },
});
process.stderr.write("[chaos] Timeout waiting for runs: " + JSON.stringify(finalRuns) + "\n");
await db.disconnect();
process.exit(1);
EOF

COMMENT_CREATES="$(grep -c '"type":"comment_create"' "$MOCK_LOG" || true)"
COMMENT_UPDATES="$(grep -c '"type":"comment_update"' "$MOCK_LOG" || true)"
echo "[chaos] Mock GitHub comments: creates=${COMMENT_CREATES}, updates=${COMMENT_UPDATES}"
if [[ "$COMMENT_CREATES" -ne 1 ]]; then
  echo "[chaos] Expected exactly 1 created PR comment (updated in place for subsequent SHAs), got ${COMMENT_CREATES}"
  exit 1
fi

echo "[chaos] PASS: Zero lost events, stalled job reclaimed, and single living comment verified."
