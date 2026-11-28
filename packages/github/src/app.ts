import { DEFAULT_MAX_DIFF_BYTES, GITHUB_API_BASE_URL, type Logger } from "@pra/shared";
import { App, Octokit } from "octokit";
import { createInstallationClient, type GithubInstallationClient } from "./installation-client.js";
import type { GithubMetricsHook } from "./metrics.js";
import { assertPositiveInt, normalizeGithubBaseUrl } from "./url-builder.js";

const DEFAULT_REQUEST_RETRIES = 1;
const DEFAULT_MAX_IN_PROCESS_RETRY_AFTER_SECONDS = 2;

export interface GithubAppConfig {
  appId: number;
  privateKey: string;
  baseUrl?: string | undefined;
  maxDiffBytes?: number | undefined;
  requestRetries?: number | undefined;
  maxInProcessRetryAfterSeconds?: number | undefined;
  logger?: Logger | undefined;
  metrics?: GithubMetricsHook | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface GithubAppClient {
  readonly baseUrl: string;
  getInstallationClient(installationId: number): Promise<GithubInstallationClient>;
}

function readProp(obj: object, key: string): unknown {
  for (const [entryKey, entryValue] of Object.entries(obj)) {
    if (entryKey === key) {
      return entryValue;
    }
  }
  return undefined;
}

function toHeadersRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    result[key] = val;
  }
  return result;
}

function createSafeOctokitLogger(logger?: Logger) {
  return {
    debug(message: string) {
      logger?.debug({ component: "github" }, message);
    },
    info(message: string) {
      logger?.info({ component: "github" }, message);
    },
    warn(message: string) {
      logger?.warn({ component: "github" }, message);
    },
    error(message: string) {
      logger?.error({ component: "github" }, message);
    },
  };
}

/**
 * Normalizes a GitHub request URL/route to a low-cardinality Prometheus label.
 * Replaces owner/repo/ref/number segments with placeholders so cardinality stays bounded.
 */
export function normalizeGithubRouteLabel(method: string, url: string): string {
  const pathname = url.split("?")[0] ?? url;
  const normalizedPath = pathname
    .replace(/\/repos\/[^/]+\/[^/]+/, "/repos/{owner}/{repo}")
    .replace(/\/pulls\/\d+\/files/, "/pulls/{pull_number}/files")
    .replace(/\/pulls\/\d+/, "/pulls/{pull_number}")
    .replace(/\/issues\/\d+\/comments/, "/issues/{issue_number}/comments")
    .replace(/\/issues\/comments\/\d+/, "/issues/comments/{comment_id}")
    .replace(/\/compare\/[^/]+/, "/compare/{basehead}")
    .replace(/\/tarball\/[^/]+/, "/tarball/{ref}")
    .replace(/\/contents\/.+/, "/contents/{path}")
    .replace(/\/app\/installations\/\d+\/access_tokens/, "/app/installations/{id}/access_tokens");

  return `${method.toUpperCase()} ${normalizedPath}`;
}

function emitResponseMetrics(
  metrics: GithubMetricsHook | undefined,
  method: string,
  url: string,
  status: number,
  headers: Record<string, unknown> | undefined,
): void {
  if (!metrics) {
    return;
  }

  metrics.onRequest?.({
    route: normalizeGithubRouteLabel(method, url),
    status,
  });

  if (!headers) {
    return;
  }

  const remainingRaw = headers["x-ratelimit-remaining"];
  if (remainingRaw !== undefined) {
    const remaining = Number(remainingRaw);
    if (Number.isFinite(remaining) && remaining >= 0) {
      const limitRaw = headers["x-ratelimit-limit"];
      const resetRaw = headers["x-ratelimit-reset"];
      const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
      const resetAt = resetRaw !== undefined ? Number(resetRaw) : undefined;
      metrics.onRateLimit?.({
        remaining,
        limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
        resetAt: resetAt !== undefined && Number.isFinite(resetAt) ? resetAt : undefined,
      });
    }
  }
}

/**
 * Creates a GitHub App client configured with Octokit throttling + retry plugins,
 * fixed base URL (SSRF guard G-02), and token-safe logging (G-04).
 */
export function createGithubApp(config: GithubAppConfig): GithubAppClient {
  const baseUrl = normalizeGithubBaseUrl(config.baseUrl ?? GITHUB_API_BASE_URL);
  const maxDiffBytes = config.maxDiffBytes ?? DEFAULT_MAX_DIFF_BYTES;
  const requestRetries = config.requestRetries ?? DEFAULT_REQUEST_RETRIES;
  const maxInProcessRetryAfterSeconds =
    config.maxInProcessRetryAfterSeconds ?? DEFAULT_MAX_IN_PROCESS_RETRY_AFTER_SECONDS;
  const safeLogger = createSafeOctokitLogger(config.logger);

  const ConfiguredOctokit = Octokit.defaults({
    baseUrl,
    log: safeLogger,
    retry: {
      retries: requestRetries,
    },
    throttle: {
      onRateLimit(
        retryAfter: number,
        options: { method: string; url: string; request: { retryCount: number } },
      ) {
        safeLogger.warn(
          `GitHub rate limit hit for ${options.method} ${normalizeGithubRouteLabel(options.method, options.url)}`,
        );
        return options.request.retryCount === 0 && retryAfter <= maxInProcessRetryAfterSeconds;
      },
      onSecondaryRateLimit(
        retryAfter: number,
        options: { method: string; url: string; request: { retryCount: number } },
      ) {
        safeLogger.warn(
          `GitHub secondary rate limit hit for ${options.method} ${normalizeGithubRouteLabel(options.method, options.url)}`,
        );
        return options.request.retryCount === 0 && retryAfter <= maxInProcessRetryAfterSeconds;
      },
    },
  });

  const app = new App({
    appId: config.appId,
    privateKey: config.privateKey,
    Octokit: ConfiguredOctokit,
    log: safeLogger,
  });

  return {
    baseUrl,

    async getInstallationClient(installationId: number): Promise<GithubInstallationClient> {
      const safeId = assertPositiveInt(installationId, "installationId");
      const octokit = await app.getInstallationOctokit(safeId);

      octokit.hook.after("request", (response, options) => {
        emitResponseMetrics(
          config.metrics,
          options.method,
          options.url,
          response.status,
          response.headers,
        );
      });

      octokit.hook.error("request", (error, options) => {
        const statusRaw = readProp(error, "status");
        const status = typeof statusRaw === "number" ? statusRaw : 500;
        const responseObj = readProp(error, "response");
        const headers =
          typeof responseObj === "object" && responseObj !== null
            ? toHeadersRecord(readProp(responseObj, "headers"))
            : undefined;

        emitResponseMetrics(
          config.metrics,
          options.method,
          options.url,
          Number.isFinite(status) ? status : 500,
          headers,
        );
        throw error;
      });

      return createInstallationClient({
        octokit,
        maxDiffBytes,
        nowSeconds: config.nowSeconds,
      });
    },
  };
}
