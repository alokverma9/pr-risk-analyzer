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
export const DEFAULT_LLM_MODEL = "claude-sonnet-4-5";
export const DEFAULT_LLM_MAX_INPUT_TOKENS = 60_000;
export const DEFAULT_LLM_MAX_OUTPUT_TOKENS = 2_048;
export const DEFAULT_REPO_DAILY_TOKEN_BUDGET = 500_000;
export const DEFAULT_WORKER_CONCURRENCY = 4;
export const DEFAULT_JOB_ATTEMPTS = 5;
export const DEFAULT_MAX_DIFF_BYTES = 1_048_576;
export const DEFAULT_MAX_TARBALL_MB = 100;
export const DEFAULT_MAX_GRAPH_FILES = 20_000;
export const DEFAULT_IMPACT_MAX_DEPTH = 3;
export const DEFAULT_IMPACT_MAX_NODES = 200;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
