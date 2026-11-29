import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyError, FastifyInstance, RawServerDefault } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from "fastify-type-provider-zod";
import {
  ERROR_CODES,
  isAppError,
  type Logger,
  PROBLEM_TYPE_BASE_URL,
  RateLimitedError,
} from "@pra/shared";

export type AppFastifyInstance = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse,
  Logger
>;

const PROBLEM_JSON_CONTENT_TYPE = "application/problem+json; charset=utf-8";

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  requestId: string;
  detail?: string;
}

function buildProblemDetails(options: {
  code: string;
  title: string;
  status: number;
  requestId: string;
  detail?: string | undefined;
}): ProblemDetails {
  const body: ProblemDetails = {
    type: `${PROBLEM_TYPE_BASE_URL}#${options.code}`,
    title: options.title,
    status: options.status,
    code: options.code,
    requestId: options.requestId,
  };

  if (options.detail !== undefined) {
    body.detail = options.detail;
  }

  return body;
}

function isFastifyHttpError(error: unknown): error is FastifyError {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  );
}

function mapClientStatusToError(statusCode: number): { code: string; title: string } {
  switch (statusCode) {
    case 413:
      return { code: ERROR_CODES.PAYLOAD_TOO_LARGE, title: "Payload too large" };
    case 415:
      return { code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, title: "Unsupported media type" };
    case 429:
      return { code: ERROR_CODES.RATE_LIMITED, title: "Rate limit exceeded" };
    default:
      return { code: ERROR_CODES.INVALID_PAYLOAD, title: "Invalid request payload" };
  }
}

/**
 * Registers RFC 9457 application/problem+json error and 404 handlers on the Fastify instance.
 * Unexpected 5xx errors are logged with requestId and never expose internal messages or stack traces.
 */
export function registerErrorHandlers(
  app: AppFastifyInstance,
  options?: { skipNotFoundHandler?: boolean },
): void {
  if (!options?.skipNotFoundHandler) {
    app.setNotFoundHandler((request, reply) => {
      const problem = buildProblemDetails({
        code: ERROR_CODES.NOT_FOUND,
        title: "Route not found",
        status: 404,
        requestId: request.id,
      });

      return reply.status(404).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (isAppError(error)) {
      if (error instanceof RateLimitedError && error.retryAfterSeconds !== undefined) {
        void reply.header("Retry-After", String(error.retryAfterSeconds));
      }

      if (error.httpStatus >= 500) {
        request.log.error({ err: error, code: error.code }, "Application error");
      } else {
        request.log.warn({ code: error.code, httpStatus: error.httpStatus }, "Request rejected");
      }

      const problem = buildProblemDetails({
        code: error.code,
        title: error.title,
        status: error.httpStatus,
        requestId: request.id,
        detail: error.detail,
      });

      return reply.status(error.httpStatus).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      request.log.warn({ code: ERROR_CODES.INVALID_PAYLOAD }, "Schema validation failed");
      const problem = buildProblemDetails({
        code: ERROR_CODES.INVALID_PAYLOAD,
        title: "Invalid request payload",
        status: 400,
        requestId: request.id,
      });

      return reply.status(400).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
    }

    if (isResponseSerializationError(error)) {
      request.log.error({ err: error }, "Response serialization failed");
      const problem = buildProblemDetails({
        code: ERROR_CODES.INTERNAL_ERROR,
        title: "Internal server error",
        status: 500,
        requestId: request.id,
      });

      return reply.status(500).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
    }

    if (isFastifyHttpError(error) && error.statusCode !== undefined && error.statusCode < 500) {
      const status = error.statusCode >= 400 ? error.statusCode : 400;
      const mapped = mapClientStatusToError(status);
      request.log.warn({ code: mapped.code, httpStatus: status }, "Client HTTP error");

      const problem = buildProblemDetails({
        code: mapped.code,
        title: mapped.title,
        status,
        requestId: request.id,
      });

      return reply.status(status).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
    }

    request.log.error({ err: error }, "Unhandled request error");
    const problem = buildProblemDetails({
      code: ERROR_CODES.INTERNAL_ERROR,
      title: "Internal server error",
      status: 500,
      requestId: request.id,
    });

    return reply.status(500).type(PROBLEM_JSON_CONTENT_TYPE).send(problem);
  });
}
