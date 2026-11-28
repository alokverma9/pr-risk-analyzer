import { createDb } from "@pra/db";
import type { GithubInstallationClient } from "@pra/github";
import { createLogger, loadConfig } from "@pra/shared";
import { startWorkerRuntime } from "../worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: "silent" });
  const db = createDb(config);

  const mockClient: GithubInstallationClient = {
    getPullRequest: () => Promise.reject(new Error("unused")),
    compareDiff: async () => {
      process.stdout.write("CLAIMED\n");
      // Hold the job open long enough for the parent test to send SIGKILL.
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      return { diff: "", byteLength: 0 };
    },
    listPullFiles: () => Promise.resolve([]),
    downloadTarballStream: () => Promise.reject(new Error("unused")),
    getFileContent: () => Promise.resolve(""),
    listIssueComments: () => Promise.resolve([]),
    createIssueComment: () => Promise.reject(new Error("unused")),
    updateIssueComment: () => Promise.reject(new Error("unused")),
  };

  await startWorkerRuntime({
    config,
    db,
    logger,
    getInstallationClient: () => Promise.resolve(mockClient),
    lockDurationMs: 1_500,
    stalledIntervalMs: 500,
    maxStalledCount: 2,
    enableHealthServer: false,
    enableMaintenanceWorker: false,
  });
}

void main();
