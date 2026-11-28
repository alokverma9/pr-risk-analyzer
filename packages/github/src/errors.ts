import {
  AppError,
  ERROR_CODES,
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  UpstreamError,
  ValidationError,
  type SubclassErrorOptions,
} from "@pra/shared";

/**
 * Raised when a PR diff exceeds GitHub's diff endpoint limits (406/422)
 * or the configured `MAX_DIFF_BYTES` cap. Non-retryable.
 */
export class DiffTooLargeError extends AppError {
  constructor(
    message = "Pull request diff exceeds size limits",
    options?: SubclassErrorOptions & { httpStatus?: number | undefined },
  ) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.DIFF_TOO_LARGE,
      httpStatus: options?.httpStatus ?? 422,
      retryable: false,
      title: options?.title ?? "Diff too large",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

export interface GithubErrorContext {
  isDiffRequest?: boolean | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface DuckRequestError {
  status?: unknown;
  message?: unknown;
  response?: {
    headers?: Record<string, unknown> | undefined;
    data?: unknown;
  };
}

function getHeader(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string") {
      return value;
    }
  }
  return undefined;
}

function parseRetryAfterSeconds(
  headers: Record<string, unknown> | undefined,
  nowSeconds: () => number,
): number | undefined {
  const retryAfter = getHeader(headers, "retry-after");
  if (retryAfter !== undefined) {
    const numeric = Number(retryAfter);
    if (Number.isFinite(numeric) && numeric >= 0) {
      return Math.ceil(numeric);
    }
    const parsedDateMs = Date.parse(retryAfter);
    if (!Number.isNaN(parsedDateMs)) {
      return Math.max(0, Math.ceil(parsedDateMs / 1000 - nowSeconds()));
    }
  }

  const resetHeader = getHeader(headers, "x-ratelimit-reset");
  if (resetHeader !== undefined) {
    const resetEpoch = Number(resetHeader);
    if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
      return Math.max(0, Math.ceil(resetEpoch - nowSeconds()));
    }
  }

  return undefined;
}

function isRateLimitResponse(
  status: number,
  headers: Record<string, unknown> | undefined,
  message: string,
): boolean {
  if (status === 429) {
    return true;
  }
  if (status !== 403) {
    return false;
  }
  if (getHeader(headers, "retry-after") !== undefined) {
    return true;
  }
  if (getHeader(headers, "x-ratelimit-remaining") === "0") {
    return true;
  }
  return /rate limit/i.test(message);
}

function isDiffTooLargeMessage(message: string, data: unknown): boolean {
  if (/too[_\s-]?large|exceeded.*maximum.*files|diff.*too large/i.test(message)) {
    return true;
  }
  if (typeof data === "object" && data !== null && "errors" in data) {
    const serialized = JSON.stringify(data);
    return /too[_\s-]?large/i.test(serialized);
  }
  return false;
}

/**
 * Maps an Octokit or network error to a typed `AppError` with explicit retryability.
 */
export function mapGithubError(error: unknown, context: GithubErrorContext = {}): AppError {
  if (error instanceof AppError) {
    return error;
  }

  const errObj: DuckRequestError = typeof error === "object" && error !== null ? error : {};
  const status = typeof errObj.status === "number" ? errObj.status : undefined;
  const message = typeof errObj.message === "string" ? errObj.message : "GitHub API request failed";
  const headers = errObj.response?.headers;
  const nowSeconds = context.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  if (status === 404) {
    return new NotFoundError("GitHub resource not found", {
      detail: message,
      cause: error,
    });
  }

  if (status === 401) {
    return new UnauthorizedError("GitHub installation authentication failed", {
      detail: message,
      cause: error,
    });
  }

  if (status === 406) {
    return new DiffTooLargeError("GitHub diff exceeds API size limits", {
      httpStatus: 406,
      detail: message,
      cause: error,
    });
  }

  if (status === 422) {
    if (context.isDiffRequest || isDiffTooLargeMessage(message, errObj.response?.data)) {
      return new DiffTooLargeError("GitHub diff exceeds API size limits", {
        httpStatus: 422,
        detail: message,
        cause: error,
      });
    }
    return new ValidationError("GitHub API rejected request parameters", {
      detail: message,
      cause: error,
    });
  }

  if (status === 403 || status === 429) {
    if (isRateLimitResponse(status, headers, message)) {
      const retryAfterSeconds = parseRetryAfterSeconds(headers, nowSeconds);
      return new RateLimitedError("GitHub API rate limit exceeded", {
        retryAfterSeconds,
        detail: message,
        cause: error,
      });
    }

    return new UpstreamError("GitHub API access forbidden", {
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      httpStatus: 403,
      retryable: false,
      title: "GitHub API forbidden",
      detail: message,
      cause: error,
    });
  }

  if (status !== undefined && status >= 500 && status <= 599) {
    return new UpstreamError(`GitHub API server error (${String(status)})`, {
      httpStatus: status,
      retryable: true,
      detail: message,
      cause: error,
    });
  }

  return new UpstreamError("GitHub API request failed", {
    httpStatus: 503,
    retryable: true,
    detail: message,
    cause: error,
  });
}
