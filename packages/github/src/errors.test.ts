import {
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  UpstreamError,
  ValidationError,
} from "@pra/shared";
import { describe, expect, it } from "vitest";
import { DiffTooLargeError, mapGithubError } from "./errors.js";

describe("mapGithubError", () => {
  it("returns existing AppError instances unchanged", () => {
    const original = new NotFoundError("already mapped");
    expect(mapGithubError(original)).toBe(original);
  });

  it("maps 404 to non-retryable NotFoundError", () => {
    const mapped = mapGithubError({ status: 404, message: "Not Found" });
    expect(mapped).toBeInstanceOf(NotFoundError);
    expect(mapped.retryable).toBe(false);
    expect(mapped.httpStatus).toBe(404);
  });

  it("maps 401 to non-retryable UnauthorizedError", () => {
    const mapped = mapGithubError({ status: 401, message: "Bad credentials" });
    expect(mapped).toBeInstanceOf(UnauthorizedError);
    expect(mapped.retryable).toBe(false);
  });

  it("maps 406 and diff-related 422 to DiffTooLargeError", () => {
    const err406 = mapGithubError({ status: 406, message: "Diff too large" });
    expect(err406).toBeInstanceOf(DiffTooLargeError);
    expect(err406.retryable).toBe(false);
    expect(err406.code).toBe("diff_too_large");

    const err422Diff = mapGithubError(
      {
        status: 422,
        message: "Validation Failed",
        response: { data: { errors: [{ code: "too_large" }] } },
      },
      { isDiffRequest: true },
    );
    expect(err422Diff).toBeInstanceOf(DiffTooLargeError);
    expect(err422Diff.retryable).toBe(false);

    const err422Other = mapGithubError({ status: 422, message: "Unprocessable Entity" });
    expect(err422Other).toBeInstanceOf(ValidationError);
    expect(err422Other.retryable).toBe(false);
  });

  it("maps 429 and rate-limit 403 to retryable RateLimitedError with Retry-After", () => {
    const err429 = mapGithubError({
      status: 429,
      message: "Too many requests",
      response: { headers: { "Retry-After": "45" } },
    });
    expect(err429).toBeInstanceOf(RateLimitedError);
    expect(err429.retryable).toBe(true);
    if (err429 instanceof RateLimitedError) {
      expect(err429.retryAfterSeconds).toBe(45);
    }

    const err403Reset = mapGithubError(
      {
        status: 403,
        message: "API rate limit exceeded",
        response: {
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "1700000120",
          },
        },
      },
      { nowSeconds: () => 1700000000 },
    );
    expect(err403Reset).toBeInstanceOf(RateLimitedError);
    expect(err403Reset.retryable).toBe(true);
    if (err403Reset instanceof RateLimitedError) {
      expect(err403Reset.retryAfterSeconds).toBe(120);
    }
  });

  it("maps non-rate-limit 403 to non-retryable UpstreamError", () => {
    const mapped = mapGithubError({
      status: 403,
      message: "Resource not accessible by integration",
      response: { headers: { "x-ratelimit-remaining": "4999" } },
    });
    expect(mapped).toBeInstanceOf(UpstreamError);
    expect(mapped.httpStatus).toBe(403);
    expect(mapped.retryable).toBe(false);
  });

  it("maps 5xx and network errors to retryable UpstreamError", () => {
    const err502 = mapGithubError({ status: 502, message: "Bad Gateway" });
    expect(err502).toBeInstanceOf(UpstreamError);
    expect(err502.httpStatus).toBe(502);
    expect(err502.retryable).toBe(true);

    const netErr = mapGithubError(new Error("ECONNRESET"));
    expect(netErr).toBeInstanceOf(UpstreamError);
    expect(netErr.httpStatus).toBe(503);
    expect(netErr.retryable).toBe(true);
  });
});
