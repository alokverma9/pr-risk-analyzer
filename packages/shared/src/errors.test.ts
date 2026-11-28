import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "./constants.js";
import {
  AppError,
  isAppError,
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  UnrecoverableJobError,
  UpstreamError,
  ValidationError,
} from "./errors.js";

describe("AppError hierarchy", () => {
  it("constructs each subclass with expected status, code, and retryability", () => {
    const validation = new ValidationError("Bad input", { detail: "missing field" });
    expect(validation).toBeInstanceOf(AppError);
    expect(validation.httpStatus).toBe(400);
    expect(validation.code).toBe(ERROR_CODES.INVALID_PAYLOAD);
    expect(validation.retryable).toBe(false);
    expect(validation.detail).toBe("missing field");

    const notFound = new NotFoundError();
    expect(notFound.httpStatus).toBe(404);
    expect(notFound.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(notFound.retryable).toBe(false);

    const unauthorized = new UnauthorizedError("Invalid signature", {
      code: ERROR_CODES.INVALID_SIGNATURE,
      title: "Invalid webhook signature",
    });
    expect(unauthorized.httpStatus).toBe(401);
    expect(unauthorized.code).toBe(ERROR_CODES.INVALID_SIGNATURE);
    expect(unauthorized.title).toBe("Invalid webhook signature");
    expect(unauthorized.retryable).toBe(false);

    const rateLimited = new RateLimitedError("Slow down", { retryAfterSeconds: 60 });
    expect(rateLimited.httpStatus).toBe(429);
    expect(rateLimited.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(rateLimited.retryable).toBe(true);
    expect(rateLimited.retryAfterSeconds).toBe(60);

    const upstream = new UpstreamError("GitHub unavailable", { httpStatus: 502 });
    expect(upstream.httpStatus).toBe(502);
    expect(upstream.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(upstream.retryable).toBe(true);

    const rootCause = new Error("bad json");
    const unrecoverable = new UnrecoverableJobError("Permanent failure", { cause: rootCause });
    expect(unrecoverable.httpStatus).toBe(500);
    expect(unrecoverable.code).toBe(ERROR_CODES.UNRECOVERABLE_JOB);
    expect(unrecoverable.retryable).toBe(false);
    expect(unrecoverable.cause).toBe(rootCause);
  });

  it("distinguishes AppError instances from generic errors", () => {
    expect(isAppError(new NotFoundError())).toBe(true);
    expect(isAppError(new Error("plain"))).toBe(false);
    expect(isAppError("string-error")).toBe(false);
    expect(isAppError(null)).toBe(false);
  });
});
