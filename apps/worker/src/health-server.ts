import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type Logger, type MetricsRegistry, verifyMetricsBearerToken } from "@pra/shared";

export type ReadinessCheckFn = () => Promise<void>;

export interface WorkerReadinessChecks {
  postgres: ReadinessCheckFn;
  redis: ReadinessCheckFn;
}

export interface StartHealthServerOptions {
  port: number;
  host?: string | undefined;
  readinessChecks: WorkerReadinessChecks;
  metrics?: MetricsRegistry | undefined;
  metricsToken?: string | undefined;
  onMetricsScrape?: (() => Promise<void>) | undefined;
  logger: Logger;
}

export interface HealthServerHandle {
  server: Server;
  port: number;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(payload, "utf8"));
  res.end(payload);
}

async function runCheck(
  check: ReadinessCheckFn,
  name: "postgres" | "redis",
  logger: Logger,
): Promise<"ok" | "error"> {
  try {
    await check();
    return "ok";
  } catch (error: unknown) {
    logger.warn({ err: error, check: name }, "Worker readiness check failed");
    return "error";
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: StartHealthServerOptions,
): Promise<void> {
  const url = req.url?.split("?")[0] ?? "/";
  const method = req.method ?? "GET";

  if (method === "GET" && url === "/healthz") {
    sendJson(res, 200, { status: "ok" });
    return;
  }

  if (method === "GET" && url === "/readyz") {
    const [postgres, redis] = await Promise.all([
      runCheck(options.readinessChecks.postgres, "postgres", options.logger),
      runCheck(options.readinessChecks.redis, "redis", options.logger),
    ]);

    if (postgres === "ok" && redis === "ok") {
      sendJson(res, 200, { status: "ready", checks: { postgres, redis } });
      return;
    }

    sendJson(res, 503, { status: "not_ready", checks: { postgres, redis } });
    return;
  }

  if (method === "GET" && url === "/metrics" && options.metrics !== undefined) {
    const expectedToken = options.metricsToken ?? "";
    if (!verifyMetricsBearerToken(req.headers.authorization, expectedToken)) {
      sendJson(res, 401, {
        title: "Unauthorized",
        status: 401,
        code: "unauthenticated",
      });
      return;
    }

    if (options.onMetricsScrape !== undefined) {
      await options.onMetricsScrape().catch((error: unknown) => {
        options.logger.warn({ err: error }, "Failed to refresh worker metrics before scrape");
      });
    }

    const body = await options.metrics.metrics();
    res.statusCode = 200;
    res.setHeader("content-type", options.metrics.contentType());
    res.setHeader("content-length", Buffer.byteLength(body, "utf8"));
    res.end(body);
    return;
  }

  sendJson(res, 404, { error: "not_found" });
}

/**
 * Starts a lightweight HTTP server exposing `/healthz`, `/readyz`, and `/metrics` on `WORKER_HTTP_PORT`.
 */
export async function startHealthServer(
  options: StartHealthServerOptions,
): Promise<HealthServerHandle> {
  const host = options.host ?? "0.0.0.0";
  const server = createServer((req, res) => {
    void handleRequest(req, res, options).catch((error: unknown) => {
      options.logger.error({ err: error }, "Unhandled error in worker health server");
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : options.port;

  return {
    server,
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            reject(err);
            return;
          }
          resolve();
        });
      }),
  };
}
