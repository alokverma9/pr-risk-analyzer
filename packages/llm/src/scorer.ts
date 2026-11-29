import { AppError, ERROR_CODES, type SubclassErrorOptions } from "@pra/shared";
import type { RiskEvidence } from "./evidence.js";
import type { ValidatedRiskAssessment } from "./schema.js";

export type LlmAttemptStatus = "ok" | "invalid_output" | "error";

export interface LlmAttemptRecord {
  attempt: number;
  provider: string;
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  latencyMs: number;
  status: LlmAttemptStatus;
}

export interface ScoreOptions {
  signal?: AbortSignal | undefined;
  onAttempt?: ((record: LlmAttemptRecord) => Promise<void> | void) | undefined;
}

export interface ScoreResult {
  assessment: ValidatedRiskAssessment;
  provider: string;
  model: string;
  promptVersion: string;
  attempts: LlmAttemptRecord[];
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: string;
}

/**
 * Thrown when the LLM fails schema validation on both the initial call and the repair retry.
 */
export class LlmInvalidOutputError extends AppError {
  constructor(message = "LLM output failed schema validation", options?: SubclassErrorOptions) {
    super({
      message,
      code: options?.code ?? ERROR_CODES.LLM_INVALID_OUTPUT,
      httpStatus: 502,
      retryable: false,
      title: options?.title ?? "Invalid LLM output",
      detail: options?.detail,
      cause: options?.cause,
    });
  }
}

export interface RiskScorer {
  readonly provider: string;
  score(evidence: RiskEvidence, options?: ScoreOptions): Promise<ScoreResult>;
}
