export const PROBLEM_TYPE_BASE_URL = "https://github.com/alokverma9/pr-risk-analyzer/docs/errors";

export const ERROR_CODES = {
  INVALID_SIGNATURE: "invalid_signature",
  MISSING_HEADER: "missing_header",
  UNSUPPORTED_MEDIA_TYPE: "unsupported_media_type",
  PAYLOAD_TOO_LARGE: "payload_too_large",
  INVALID_PAYLOAD: "invalid_payload",
  UNAUTHENTICATED: "unauthenticated",
  NOT_FOUND: "not_found",
  RATE_LIMITED: "rate_limited",
  SERVICE_UNAVAILABLE: "service_unavailable",
  UNRECOVERABLE_JOB: "unrecoverable_job",
  DIFF_TOO_LARGE: "diff_too_large",
  LLM_INVALID_OUTPUT: "llm_invalid_output",
  BUDGET_EXCEEDED: "budget_exceeded",
  INTERNAL_ERROR: "internal_error",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const QUEUE_NAMES = {
  PR_ANALYSIS: "pr-analysis",
  PR_ANALYSIS_DLQ: "pr-analysis-dlq",
  MAINTENANCE: "maintenance",
} as const;

export const DEFAULT_NODE_ENV = "development";
export const DEFAULT_LOG_LEVEL = "info";
export const DEFAULT_PORT = 3000;
export const DEFAULT_WORKER_HTTP_PORT = 9101;
export const DEFAULT_SESSION_TTL_HOURS = 8;
export const DEFAULT_LLM_PROVIDER = "anthropic" as const;
export const DEFAULT_LLM_MODEL = "claude-sonnet-4-5";
export const DEFAULT_OPENCODE_BASE_URL = "https://opencode.ai/zen/v1";
export const DEFAULT_LLM_MAX_INPUT_TOKENS = 60_000;
export const DEFAULT_LLM_MAX_OUTPUT_TOKENS = 2_048;
export const DEFAULT_REPO_DAILY_TOKEN_BUDGET = 500_000;
export const DEFAULT_WORKER_CONCURRENCY = 4;
export const DEFAULT_JOB_ATTEMPTS = 5;
export const DEFAULT_MAX_DIFF_BYTES = 1_048_576;
export const DEFAULT_MAX_TARBALL_MB = 100;
export const DEFAULT_MAX_GRAPH_FILES = 20_000;
export const DEFAULT_MAX_FILE_BYTES = 1_048_576;
export const DEFAULT_GRAPH_TIME_BUDGET_MS = 15_000;
export const DEFAULT_IMPACT_MAX_DEPTH = 3;
export const DEFAULT_IMPACT_MAX_NODES = 200;
export const DEFAULT_MAX_SURFACE_FILES = 30;
export const DEFAULT_MAX_SURFACE_FILE_BYTES = 524_288;
export const TAR_TEMP_DIR_PREFIX = "pra-repo-";
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export const ANALYZER_VERSION = "0.1.0";
export const GITHUB_API_BASE_URL = "https://api.github.com";
export const WEBHOOK_BODY_LIMIT_BYTES = 5 * 1024 * 1024;

export const REDIS_HEALTHCHECK_TIMEOUT_MS = 1_500;
export const REDIS_PRODUCER_COMMAND_TIMEOUT_MS = 2_000;
export const QUEUE_DEFAULT_BACKOFF_DELAY_MS = 2_000;
export const QUEUE_DEFAULT_BACKOFF_JITTER = 0.5;
export const QUEUE_REMOVE_ON_COMPLETE_COUNT = 1_000;
export const QUEUE_REMOVE_ON_COMPLETE_AGE_SECONDS = 86_400;
export const QUEUE_REMOVE_ON_FAIL_COUNT = 5_000;

export const WORKER_LOCK_DURATION_MS = 60_000;
export const WORKER_STALLED_INTERVAL_MS = 30_000;
export const WORKER_MAX_STALLED_COUNT = 2;
export const WORKER_JOB_TIMEOUT_MS = 120_000;

export const SWEEPER_INTERVAL_MS = 60_000;
export const SWEEPER_ORPHAN_AGE_MS = 120_000;
export const RETENTION_INTERVAL_MS = 86_400_000;
export const RETENTION_PAYLOAD_MAX_AGE_DAYS = 30;
export const RETENTION_DELIVERY_MAX_AGE_DAYS = 90;
