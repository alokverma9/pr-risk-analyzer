import { createDb } from "@pra/db";
import { createLogger, loadConfig } from "@pra/shared";
import { startWorkerRuntime } from "./worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    base: { service: "worker" },
    pretty: config.NODE_ENV === "development",
  });

  const db = createDb(config);
  const runtime = await startWorkerRuntime({
    config,
    db,
    logger,
  });

  logger.info(
    {
      concurrency: config.WORKER_CONCURRENCY,
      attempts: config.JOB_ATTEMPTS,
      httpPort: runtime.healthServer?.port,
    },
    "Worker started",
  );

  let isShuttingDown = false;
  const handleSignal = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info({ signal }, "Received shutdown signal; draining worker");
    void runtime
      .shutdown()
      .then(() => {
        logger.info("Worker shutdown complete");
        process.exit(0);
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Worker shutdown failed");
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

main().catch((error: unknown) => {
  process.stderr.write(
    `Failed to start worker: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exit(1);
});
