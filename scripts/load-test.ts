import { execFileSync, spawn } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import autocannon from "autocannon";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB_PACKAGE_ROOT = path.join(ROOT_DIR, "packages/db");
const API_ENTRY = path.join(ROOT_DIR, "apps/api/dist/main.js");
const FIXTURE_PATH = path.join(ROOT_DIR, "fixtures/webhooks/pull_request.opened.json");

function signPayload(rawBody: Buffer, secret: string): string {
  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

async function waitFor(fn: () => Promise<boolean>, label: string): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (await fn()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface LocalHarness {
  url: string;
  secret: string;
  cleanup: () => Promise<void>;
}

async function startLocalHarness(): Promise<LocalHarness> {
  const secret = "load-test-webhook-secret";
  const pgContainerName = `pra-load-pg-${String(process.pid)}`;
  const redisContainerName = `pra-load-redis-${String(process.pid)}`;
  const apiPort = "53001";
  let startedContainers = false;

  let pgUri = process.env["DATABASE_URL"];
  let redisUri = process.env["REDIS_URL"];

  if (pgUri === undefined || redisUri === undefined) {
    startedContainers = true;
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        pgContainerName,
        "-e",
        "POSTGRES_USER=postgres",
        "-e",
        "POSTGRES_PASSWORD=postgres",
        "-e",
        "POSTGRES_DB=pr_risk_analyzer_load",
        "-p",
        "55433:5432",
        "postgres:17-alpine",
      ],
      { stdio: "pipe" },
    );
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        redisContainerName,
        "-p",
        "56380:6379",
        "redis:7-alpine",
        "redis-server",
        "--maxmemory-policy",
        "noeviction",
      ],
      { stdio: "pipe" },
    );

    await waitFor(() => {
      try {
        execFileSync(
          "docker",
          ["exec", pgContainerName, "pg_isready", "-U", "postgres", "-d", "pr_risk_analyzer_load"],
          { stdio: "ignore" },
        );
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    }, "postgres");

    await waitFor(() => {
      try {
        execFileSync("docker", ["exec", redisContainerName, "redis-cli", "ping"], {
          stdio: "ignore",
        });
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    }, "redis");

    pgUri = "postgresql://postgres:postgres@127.0.0.1:55433/pr_risk_analyzer_load";
    redisUri = "redis://127.0.0.1:56380";
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: DB_PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: pgUri },
    stdio: "pipe",
  });

  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyBase64 = Buffer.from(
    privateKey.export({ type: "pkcs1", format: "pem" }),
  ).toString("base64");

  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const apiChild = spawn("node", [API_ENTRY], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      PORT: apiPort,
      PUBLIC_BASE_URL: apiUrl,
      DATABASE_URL: pgUri,
      REDIS_URL: redisUri,
      GITHUB_APP_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: privateKeyBase64,
      GITHUB_WEBHOOK_SECRET: secret,
      GITHUB_CLIENT_ID: "Iv1.testclientid",
      GITHUB_CLIENT_SECRET: "test-client-secret",
      METRICS_TOKEN: "load-test-metrics-token",
      ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
    },
    stdio: "ignore",
  });

  await waitFor(async () => {
    try {
      const res = await fetch(`${apiUrl}/readyz`);
      return res.ok;
    } catch {
      return false;
    }
  }, "API /readyz");

  return {
    url: apiUrl,
    secret,
    cleanup: () => {
      apiChild.kill("SIGTERM");
      if (startedContainers) {
        execFileSync("docker", ["rm", "-f", pgContainerName, redisContainerName], {
          stdio: "ignore",
        });
      }
      return Promise.resolve();
    },
  };
}

async function main(): Promise<void> {
  const targetUrlEnv = process.env["TARGET_URL"];
  const secretEnv = process.env["GITHUB_WEBHOOK_SECRET"];
  const connections = Number.parseInt(process.env["LOAD_CONNECTIONS"] ?? "10", 10);
  const amount = Number.parseInt(process.env["LOAD_AMOUNT"] ?? "500", 10);

  const harness = targetUrlEnv !== undefined ? undefined : await startLocalHarness();
  const targetUrl = targetUrlEnv ?? harness?.url;
  const secret = secretEnv ?? harness?.secret ?? "load-test-webhook-secret";

  if (targetUrl === undefined) {
    throw new Error("TARGET_URL could not be resolved");
  }

  try {
    const rawBody = readFileSync(FIXTURE_PATH);
    const signature = signPayload(rawBody, secret);

    const result = await autocannon({
      url: `${targetUrl}/webhooks/github`,
      method: "POST",
      connections,
      amount,
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-hub-signature-256": signature,
      },
      body: rawBody,
      setupClient(client) {
        client.on("response", () => {
          client.setHeaders({
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": randomUUID(),
            "x-hub-signature-256": signature,
          });
        });
        client.setHeaders({
          "content-type": "application/json",
          "x-github-event": "pull_request",
          "x-github-delivery": randomUUID(),
          "x-hub-signature-256": signature,
        });
      },
    });

    const summary = {
      targetUrl,
      connections,
      amount,
      requestsTotal: result.requests.total,
      requestsPerSecAvg: result.requests.average,
      latencyMs: {
        p50: result.latency.p50,
        p90: result.latency.p90,
        p99: result.latency.p99,
        max: result.latency.max,
      },
      statusCodes: {
        "2xx": result["2xx"],
        non2xx: result.non2xx,
        errors: result.errors,
        timeouts: result.timeouts,
      },
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

    if (result.latency.p99 >= 500 || result.errors > 0 || result.timeouts > 0) {
      process.stderr.write(
        `Load test failed threshold: p99=${String(result.latency.p99)}ms, errors=${String(result.errors)}, timeouts=${String(result.timeouts)}\n`,
      );
      process.exitCode = 1;
    }
  } finally {
    if (harness !== undefined) {
      await harness.cleanup();
    }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Load test failed: ${message}\n`);
  process.exit(1);
});
