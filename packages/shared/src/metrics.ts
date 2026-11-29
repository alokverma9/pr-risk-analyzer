import { createHash, timingSafeEqual } from "node:crypto";
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

export interface MetricsRegistry {
  readonly registry: Registry;
  readonly webhookRequestsTotal: Counter<"event" | "outcome">;
  readonly webhookAckDurationSeconds: Histogram<never>;
  readonly queueWaitSeconds: Histogram<never>;
  readonly analysisRunsTotal: Counter<"status" | "skip_reason">;
  readonly analysisDurationSeconds: Histogram<"stage">;
  readonly githubApiRequestsTotal: Counter<"route" | "status">;
  readonly githubRateLimitRemaining: Gauge<never>;
  readonly llmTokensTotal: Counter<"direction" | "model">;
  readonly llmCostUsdTotal: Counter<"model">;
  readonly llmRequestDurationSeconds: Histogram<"model" | "status">;
  readonly queueDepth: Gauge<"queue" | "state">;
  readonly dlqDepth: Gauge<never>;
  metrics(): Promise<string>;
  contentType(): string;
}

export interface CreateMetricsRegistryOptions {
  /** Whether to register Node.js default process metrics. Defaults to true. */
  collectDefaultMetrics?: boolean | undefined;
  /** Optional prefix for default process metrics. */
  defaultMetricsPrefix?: string | undefined;
}

const DURATION_BUCKETS_SECONDS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 60, 120];
const FAST_DURATION_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

/**
 * Creates an isolated Prometheus registry containing all application metrics
 * specified in docs/ARCHITECTURE.md §7.
 */
export function createMetricsRegistry(options: CreateMetricsRegistryOptions = {}): MetricsRegistry {
  const registry = new Registry();

  if (options.collectDefaultMetrics !== false) {
    collectDefaultMetrics({
      register: registry,
      ...(options.defaultMetricsPrefix !== undefined
        ? { prefix: options.defaultMetricsPrefix }
        : {}),
    });
  }

  const webhookRequestsTotal = new Counter({
    name: "webhook_requests_total",
    help: "Total GitHub webhook requests processed by event and outcome",
    labelNames: ["event", "outcome"] as const,
    registers: [registry],
  });

  const webhookAckDurationSeconds = new Histogram({
    name: "webhook_ack_duration_seconds",
    help: "Duration of webhook request acknowledgment in seconds",
    buckets: FAST_DURATION_BUCKETS_SECONDS,
    registers: [registry],
  });

  const queueWaitSeconds = new Histogram({
    name: "queue_wait_seconds",
    help: "Time spent waiting in the analysis queue before worker claim in seconds",
    buckets: DURATION_BUCKETS_SECONDS,
    registers: [registry],
  });

  const analysisRunsTotal = new Counter({
    name: "analysis_runs_total",
    help: "Total analysis runs by terminal status and skip reason",
    labelNames: ["status", "skip_reason"] as const,
    registers: [registry],
  });

  const analysisDurationSeconds = new Histogram({
    name: "analysis_duration_seconds",
    help: "Duration of analysis pipeline stages in seconds",
    labelNames: ["stage"] as const,
    buckets: DURATION_BUCKETS_SECONDS,
    registers: [registry],
  });

  const githubApiRequestsTotal = new Counter({
    name: "github_api_requests_total",
    help: "Total outbound GitHub API requests by route and HTTP status",
    labelNames: ["route", "status"] as const,
    registers: [registry],
  });

  const githubRateLimitRemaining = new Gauge({
    name: "github_rate_limit_remaining",
    help: "Remaining GitHub API rate limit quota observed on responses",
    registers: [registry],
  });

  const llmTokensTotal = new Counter({
    name: "llm_tokens_total",
    help: "Total LLM tokens consumed by direction and model",
    labelNames: ["direction", "model"] as const,
    registers: [registry],
  });

  const llmCostUsdTotal = new Counter({
    name: "llm_cost_usd_total",
    help: "Total estimated LLM spend in USD by model",
    labelNames: ["model"] as const,
    registers: [registry],
  });

  const llmRequestDurationSeconds = new Histogram({
    name: "llm_request_duration_seconds",
    help: "Duration of LLM scoring requests in seconds by model and status",
    labelNames: ["model", "status"] as const,
    buckets: DURATION_BUCKETS_SECONDS,
    registers: [registry],
  });

  const queueDepth = new Gauge({
    name: "queue_depth",
    help: "Current BullMQ queue job counts by queue and state",
    labelNames: ["queue", "state"] as const,
    registers: [registry],
  });

  const dlqDepth = new Gauge({
    name: "dlq_depth",
    help: "Current number of jobs in the dead-letter queue",
    registers: [registry],
  });

  return {
    registry,
    webhookRequestsTotal,
    webhookAckDurationSeconds,
    queueWaitSeconds,
    analysisRunsTotal,
    analysisDurationSeconds,
    githubApiRequestsTotal,
    githubRateLimitRemaining,
    llmTokensTotal,
    llmCostUsdTotal,
    llmRequestDurationSeconds,
    queueDepth,
    dlqDepth,
    metrics: () => registry.metrics(),
    contentType: () => registry.contentType,
  };
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Verifies a `Bearer <token>` Authorization header against `expectedToken`
 * using constant-time digest comparison (SECURITY A-05).
 */
export function verifyMetricsBearerToken(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (authorizationHeader === undefined || expectedToken.length === 0) {
    return false;
  }

  const match = /^Bearer\s+(\S+)$/.exec(authorizationHeader.trim());
  if (match === null) {
    return false;
  }

  const providedToken = match[1];
  if (providedToken === undefined || providedToken.length === 0) {
    return false;
  }

  return timingSafeEqual(sha256Digest(providedToken), sha256Digest(expectedToken));
}
