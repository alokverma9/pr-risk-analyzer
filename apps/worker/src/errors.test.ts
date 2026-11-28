import { DiffTooLargeError } from "@pra/github";
import {
  ERROR_CODES,
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  UnrecoverableJobError,
  UpstreamError,
  ValidationError,
} from "@pra/shared";
import { UnrecoverableError } from "bullmq";
import { describe, expect, it } from "vitest";
import { CodedUnrecoverableError, classifyJobError, toBullMqJobError } from "./errors.js";

describe("worker error classification", () => {
  it("classifies 404 NotFoundError as non-retryable UnrecoverableError", () => {
    const err = new NotFoundError("PR not found");
    const classified = classifyJobError(err);

    expect(classified).toEqual({
      retryable: false,
      errorCode: ERROR_CODES.NOT_FOUND,
      errorMessage: "PR not found",
    });

    const bullErr = toBullMqJobError(err);
    expect(bullErr).toBeInstanceOf(UnrecoverableError);
    expect(bullErr).toBeInstanceOf(CodedUnrecoverableError);
    if (bullErr instanceof CodedUnrecoverableError) {
      expect(bullErr.errorCode).toBe(ERROR_CODES.NOT_FOUND);
    }
  });

  it("classifies ValidationError, UnauthorizedError, and UnrecoverableJobError as non-retryable", () => {
    for (const err of [
      new ValidationError("bad input"),
      new UnauthorizedError("bad auth"),
      new UnrecoverableJobError("permanent"),
    ]) {
      const classified = classifyJobError(err);
      expect(classified.retryable).toBe(false);
      expect(toBullMqJobError(err)).toBeInstanceOf(UnrecoverableError);
    }
  });

  it("classifies RateLimitedError and UpstreamError (5xx) as retryable", () => {
    const rateLimited = new RateLimitedError("slow down", { retryAfterSeconds: 30 });
    const upstream = new UpstreamError("GitHub 502", { httpStatus: 502, retryable: true });

    expect(classifyJobError(rateLimited).retryable).toBe(true);
    expect(classifyJobError(upstream).retryable).toBe(true);

    expect(toBullMqJobError(rateLimited)).toBe(rateLimited);
    expect(toBullMqJobError(upstream)).toBe(upstream);
  });

  it("classifies DiffTooLargeError as non-retryable", () => {
    const err = new DiffTooLargeError("too big");
    expect(classifyJobError(err)).toEqual({
      retryable: false,
      errorCode: ERROR_CODES.DIFF_TOO_LARGE,
      errorMessage: "too big",
    });
  });

  it("classifies transient network error codes as retryable SERVICE_UNAVAILABLE", () => {
    const err = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    expect(classifyJobError(err)).toEqual({
      retryable: true,
      errorCode: ERROR_CODES.SERVICE_UNAVAILABLE,
      errorMessage: "socket hang up",
    });
  });

  it("classifies generic unknown values safely as retryable INTERNAL_ERROR", () => {
    expect(classifyJobError("unexpected")).toEqual({
      retryable: true,
      errorCode: ERROR_CODES.INTERNAL_ERROR,
      errorMessage: "Unknown worker error",
    });
    expect(toBullMqJobError("unexpected")).toBeInstanceOf(Error);
  });
});
