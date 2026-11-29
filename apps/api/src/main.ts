import { createDb } from "@pra/db";
import {
  closeRedisConnection,
  createPrAnalysisQueue,
  createProducerRedisConnection,
  pingRedis,
} from "@pra/queue";
import {
  createLogger,
  createMetricsRegistry,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  loadConfig,
  type Logger,
} from "@pra/shared";
import { buildApp } from "./app.js";
import { createRedisSessionStore } from "./auth/session-store.js";

function installShutdownHandlers(closeResources: () => Promise<void>, logger: Logger): void {
  let isShuttingDown = false;

  const handleSignal = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info({ signal }, "Received shutdown signal, closing API server");

    const forceTimer = setTimeout(() => {
      logger.error("Graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, DEFAULT_SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    void closeResources()
      .then(() => {
        clearTimeout(forceTimer);
        logger.info("API server closed cleanly");
        process.exit(0);
      })
      .catch((error: unknown) => {
        clearTimeout(forceTimer);
        logger.error({ err: error }, "Failed to close API server cleanly");
        process.exit(1);
      });
  };

  process.on("SIGTERM", () => {
    handleSignal("SIGTERM");
  });
  process.on("SIGINT", () => {
    handleSignal("SIGINT");
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    pretty: config.NODE_ENV === "development",
  });
  const db = createDb(config, { logger });
  const redis = createProducerRedisConnection(config, logger);
  const queue = createPrAnalysisQueue(redis, { attempts: config.JOB_ATTEMPTS });

  const metrics = createMetricsRegistry();
  const sessionStore = createRedisSessionStore(redis);

  const app = buildApp({
    config,
    logger,
    db: db.client,
    redis,
    queue,
    metrics,
    sessionStore,
    readinessChecks: {
      postgres: () => db.ping(),
      redis: () => pingRedis(redis),
    },
  });

  installShutdownHandlers(async () => {
    await app.close();
    await queue.close();
    await closeRedisConnection(redis);
    await db.disconnect();
  }, logger);

  await app.listen({
    host: "0.0.0.0",
    port: config.PORT,
  });

  logger.info({ port: config.PORT, env: config.NODE_ENV }, "API server listening");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup error";
  process.stderr.write(`API startup failed: ${message}\n`);
  process.exit(1);
});
