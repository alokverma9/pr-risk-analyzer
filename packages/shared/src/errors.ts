import { ERROR_CODES } from "./constants.js";

export interface AppErrorOptions {
  message: string;
  code: string;
  httpStatus: number;
  retryable: boolean;
  title: string;
  detail?: string | undefined;
  cause?: unknown;
}

/**
 * Base application error mapped to RFC 9457 problem+json at HTTP boundaries
 * and retry/DLQ decisions in workers.
 */
export class AppError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly title: string;
  readonly detail?: string | undefined;

  constructor(options: AppErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable;
    this.title = options.title;
    this.detail = options.detail;
  }
}

export interface SubclassErrorOptions {
  code?: string | undefined;
  title?: string | undefined;
  detail?: string | undefined;
  cause?: unknown;
}

/** Input, header, or configuration validation failure (HTTP 400, non-retryable). */
export class ValidationError extends AppError {
  constructor(message: string, options?: SubclassErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.INVALID_PAYLOAD,
      httpStatus: 400,
      retryable: false,
      title: options?.title ?? "Invalid request payload",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

/** Missing or inaccessible resource (HTTP 404, non-retryable). */
export class NotFoundError extends AppError {
  constructor(message = "Resource not found", options?: SubclassErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.NOT_FOUND,
      httpStatus: 404,
      retryable: false,
      title: options?.title ?? "Resource not found",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

/** Missing or invalid authentication/signature (HTTP 401, non-retryable). */
export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required", options?: SubclassErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.UNAUTHENTICATED,
      httpStatus: 401,
      retryable: false,
      title: options?.title ?? "Authentication required",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

export interface RateLimitedErrorOptions extends SubclassErrorOptions {
  retryAfterSeconds?: number | undefined;
}

/** Rate limit exceeded (HTTP 429, retryable). */
export class RateLimitedError extends AppError {
  readonly retryAfterSeconds?: number | undefined;

  constructor(message = "Rate limit exceeded", options?: RateLimitedErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.RATE_LIMITED,
      httpStatus: 429,
      retryable: true,
      title: options?.title ?? "Rate limit exceeded",
      detail: options?.detail,
      cause: options?.cause,
    });
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export interface UpstreamErrorOptions extends SubclassErrorOptions {
  httpStatus?: number | undefined;
  retryable?: boolean | undefined;
}

/** Failure communicating with an upstream dependency such as GitHub, LLM, DB, or Redis. */
export class UpstreamError extends AppError {
  constructor(message = "Upstream service error", options?: UpstreamErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.SERVICE_UNAVAILABLE,
      httpStatus: options?.httpStatus ?? 503,
      retryable: options?.retryable ?? true,
      title: options?.title ?? "Upstream service unavailable",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

/** Permanent job failure that should move directly to DLQ without retry. */
export class UnrecoverableJobError extends AppError {
  constructor(message: string, options?: SubclassErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.UNRECOVERABLE_JOB,
      httpStatus: 500,
      retryable: false,
      title: options?.title ?? "Unrecoverable job error",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

/** Type guard for AppError instances. */
export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
