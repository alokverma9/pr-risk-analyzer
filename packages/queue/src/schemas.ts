import { z } from "zod";
import { ERROR_CODES, ValidationError } from "@pra/shared";

/**
 * Schema for `pr-analysis` queue job payloads.
 * Validated on both enqueue (API / sweeper) and dequeue (worker).
 */
export const prAnalysisJobSchema = z.object({
  runId: z.uuid(),
});

export type PrAnalysisJobPayload = z.infer<typeof prAnalysisJobSchema>;

/**
 * Validates and parses a `pr-analysis` job payload.
 * Throws a `ValidationError` when the payload does not match the expected schema.
 */
export function parsePrAnalysisJob(payload: unknown): PrAnalysisJobPayload {
  const parsed = prAnalysisJobSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ValidationError("Invalid PR analysis job payload", {
      code: ERROR_CODES.INVALID_PAYLOAD,
      detail: parsed.error.issues.map((issue) => issue.message).join("; "),
    });
  }

  return parsed.data;
}

/**
 * Schema for `pr-analysis-dlq` dead-letter queue payloads.
 */
export const prAnalysisDlqSchema = z.object({
  runId: z.uuid(),
  jobId: z.string().min(1),
  attemptsMade: z.number().int().nonnegative(),
  errorCode: z.string().min(1),
  errorMessage: z.string(),
  failedAt: z.iso.datetime(),
});

export type PrAnalysisDlqPayload = z.infer<typeof prAnalysisDlqSchema>;

/**
 * Validates and parses a `pr-analysis-dlq` payload.
 */
export function parsePrAnalysisDlq(payload: unknown): PrAnalysisDlqPayload {
  const parsed = prAnalysisDlqSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ValidationError("Invalid PR analysis DLQ payload", {
      code: ERROR_CODES.INVALID_PAYLOAD,
      detail: parsed.error.issues.map((issue) => issue.message).join("; "),
    });
  }

  return parsed.data;
}
