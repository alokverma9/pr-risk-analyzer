import { DiffTooLargeError } from "@pra/github";
import { ERROR_CODES, isAppError } from "@pra/shared";
import { UnrecoverableError } from "bullmq";

export interface JobErrorClassification {
  retryable: boolean;
  errorCode: string;
  errorMessage: string;
}

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function extractErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return undefined;
}

/**
 * Unrecoverable BullMQ error that carries a structured `errorCode` for run finalization and DLQ.
 */
export class CodedUnrecoverableError extends UnrecoverableError {
  readonly errorCode: string;

  constructor(message: string, errorCode: string, cause?: unknown) {
    super(message);
    this.name = "CodedUnrecoverableError";
    this.errorCode = errorCode;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Classifies an error thrown during job execution into retryable vs permanent (`UnrecoverableError`).
 */
export function classifyJobError(error: unknown): JobErrorClassification {
  if (error instanceof CodedUnrecoverableError) {
    return {
      retryable: false,
      errorCode: error.errorCode,
      errorMessage: error.message,
    };
  }

  if (error instanceof UnrecoverableError) {
    return {
      retryable: false,
      errorCode: ERROR_CODES.UNRECOVERABLE_JOB,
      errorMessage: error.message,
    };
  }

  if (error instanceof DiffTooLargeError) {
    return {
      retryable: false,
      errorCode: error.code,
      errorMessage: error.message,
    };
  }

  if (isAppError(error)) {
    return {
      retryable: error.retryable,
      errorCode: error.code,
      errorMessage: error.message,
    };
  }

  if (error instanceof Error) {
    const netCode = extractErrorCode(error);
    if (netCode !== undefined && TRANSIENT_NETWORK_CODES.has(netCode)) {
      return {
        retryable: true,
        errorCode: ERROR_CODES.SERVICE_UNAVAILABLE,
        errorMessage: error.message,
      };
    }

    return {
      retryable: true,
      errorCode: ERROR_CODES.INTERNAL_ERROR,
      errorMessage: error.message,
    };
  }

  return {
    retryable: true,
    errorCode: ERROR_CODES.INTERNAL_ERROR,
    errorMessage: "Unknown worker error",
  };
}

/**
 * Converts a non-retryable error into a BullMQ `UnrecoverableError`, or returns the original `Error`.
 */
export function toBullMqJobError(error: unknown): Error {
  const classification = classifyJobError(error);
  if (!classification.retryable) {
    if (error instanceof UnrecoverableError) {
      return error;
    }
    return new CodedUnrecoverableError(
      classification.errorMessage,
      classification.errorCode,
      error,
    );
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error(classification.errorMessage);
}
