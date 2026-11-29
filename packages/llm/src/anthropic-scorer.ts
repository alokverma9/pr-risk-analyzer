import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from "@anthropic-ai/sdk";
import { RateLimitedError, UpstreamError } from "@pra/shared";
import { ZodError } from "zod";
import type { RiskEvidence } from "./evidence.js";
import { calculateCostUsd } from "./pricing.js";
import { loadPromptTemplates, renderUserPrompt } from "./prompts.js";
import {
  riskAssessmentJsonSchema,
  type ValidatedRiskAssessment,
  validateRiskAssessment,
} from "./schema.js";
import {
  type LlmAttemptRecord,
  LlmInvalidOutputError,
  type RiskScorer,
  type ScoreOptions,
  type ScoreResult,
} from "./scorer.js";

export const ANTHROPIC_PROVIDER = "anthropic" as const;
export const SCORING_TOOL_NAME = "submit_risk_assessment" as const;
const DEFAULT_TIMEOUT_MS = 30_000;

export interface AnthropicRiskScorerConfig {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  timeoutMs?: number | undefined;
  baseURL?: string | undefined;
  nowMs?: (() => number) | undefined;
  client?: Anthropic | undefined;
}

function formatValidationError(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues
      .slice(0, 10)
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "root";
        return `${path}: ${issue.message}`;
      })
      .join("; ");
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Unknown validation error";
}

function mapAnthropicError(error: unknown): Error {
  if (error instanceof LlmInvalidOutputError) {
    return error;
  }
  if (error instanceof APIConnectionTimeoutError) {
    return new UpstreamError("Anthropic request timed out", {
      retryable: true,
      cause: error,
    });
  }
  if (error instanceof APIConnectionError) {
    return new UpstreamError("Anthropic connection failed", {
      retryable: true,
      cause: error,
    });
  }
  if (error instanceof APIUserAbortError) {
    return new UpstreamError("Anthropic request aborted", {
      retryable: true,
      cause: error,
    });
  }
  if (error instanceof APIError) {
    if (error.status === 429) {
      return new RateLimitedError("Anthropic rate limit exceeded", {
        cause: error,
      });
    }
    if (error.status === 408 || error.status === 409 || error.status >= 500) {
      return new UpstreamError(`Anthropic server error (${String(error.status)})`, {
        retryable: true,
        cause: error,
      });
    }
    return new UpstreamError(`Anthropic request rejected (${String(error.status)})`, {
      retryable: false,
      cause: error,
    });
  }

  return new UpstreamError("Unexpected Anthropic scoring failure", {
    retryable: true,
    cause: error,
  });
}

function extractToolInput(message: Anthropic.Message): unknown {
  const toolUse = message.content.find(
    (block): block is Anthropic.ToolUseBlock =>
      block.type === "tool_use" && block.name === SCORING_TOOL_NAME,
  );
  if (toolUse === undefined) {
    throw new Error(`Model response did not invoke required tool '${SCORING_TOOL_NAME}'`);
  }
  return toolUse.input;
}

/**
 * Anthropic-backed `RiskScorer` using forced tool use, versioned fenced prompts,
 * zod validation with one repair retry, and per-attempt usage accounting.
 */
export class AnthropicRiskScorer implements RiskScorer {
  readonly provider = ANTHROPIC_PROVIDER;
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly maxOutputTokens: number;
  private readonly timeoutMs: number;
  private readonly nowMs: () => number;

  constructor(config: AnthropicRiskScorerConfig) {
    this.model = config.model;
    this.maxOutputTokens = config.maxOutputTokens;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.nowMs = config.nowMs ?? (() => Date.now());
    this.client =
      config.client ??
      new Anthropic({
        apiKey: config.apiKey,
        maxRetries: 0,
        timeout: this.timeoutMs,
        ...(config.baseURL !== undefined ? { baseURL: config.baseURL } : {}),
      });
  }

  async score(evidence: RiskEvidence, options?: ScoreOptions): Promise<ScoreResult> {
    const templates = loadPromptTemplates();
    const userPrompt = renderUserPrompt({
      repository: evidence.repository,
      pullNumber: evidence.pullNumber,
      baseSha: evidence.baseSha,
      headSha: evidence.headSha,
      truncated: evidence.truncated,
      redactionCount: evidence.redactionCount,
      title: evidence.title,
      author: evidence.author,
      baseRef: evidence.baseRef,
      headRef: evidence.headRef,
      signalsSummary: evidence.signalsSummary,
      diffEvidence: evidence.diffEvidence,
    });

    const toolDefinition: Anthropic.Tool = {
      name: SCORING_TOOL_NAME,
      description:
        "Submit the structured pull request risk assessment derived from the provided evidence.",
      input_schema: riskAssessmentJsonSchema as Anthropic.Tool.InputSchema,
    };

    const attempts: LlmAttemptRecord[] = [];
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: userPrompt }];

    let assessment: ValidatedRiskAssessment | undefined;
    let lastValidationError: unknown;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const startedMs = this.nowMs();
      let response: Anthropic.Message;

      try {
        response = await this.client.messages.create(
          {
            model: this.model,
            max_tokens: this.maxOutputTokens,
            system: templates.system,
            messages,
            tools: [toolDefinition],
            tool_choice: { type: "tool", name: SCORING_TOOL_NAME },
          },
          {
            signal: options?.signal,
            timeout: this.timeoutMs,
          },
        );
      } catch (error: unknown) {
        const latencyMs = Math.max(0, Math.round(this.nowMs() - startedMs));
        const record: LlmAttemptRecord = {
          attempt,
          provider: this.provider,
          model: this.model,
          promptVersion: templates.version,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: "0.000000",
          latencyMs,
          status: "error",
        };
        attempts.push(record);
        await options?.onAttempt?.(record);
        throw mapAnthropicError(error);
      }

      const latencyMs = Math.max(0, Math.round(this.nowMs() - startedMs));
      const inputTokens = response.usage.input_tokens;
      const outputTokens = response.usage.output_tokens;
      const costUsd = calculateCostUsd(this.model, inputTokens, outputTokens);

      try {
        const rawInput = extractToolInput(response);
        assessment = validateRiskAssessment(rawInput);

        const record: LlmAttemptRecord = {
          attempt,
          provider: this.provider,
          model: this.model,
          promptVersion: templates.version,
          inputTokens,
          outputTokens,
          costUsd,
          latencyMs,
          status: "ok",
        };
        attempts.push(record);
        await options?.onAttempt?.(record);
        break;
      } catch (validationError: unknown) {
        lastValidationError = validationError;
        const record: LlmAttemptRecord = {
          attempt,
          provider: this.provider,
          model: this.model,
          promptVersion: templates.version,
          inputTokens,
          outputTokens,
          costUsd,
          latencyMs,
          status: "invalid_output",
        };
        attempts.push(record);
        await options?.onAttempt?.(record);

        if (attempt === 1) {
          const errorSummary = formatValidationError(validationError);
          messages.push({ role: "assistant", content: response.content });
          messages.push({
            role: "user",
            content: `Your previous tool call failed schema validation: ${errorSummary}. Please call ${SCORING_TOOL_NAME} again with valid JSON matching the schema.`,
          });
        }
      }
    }

    if (assessment === undefined) {
      throw new LlmInvalidOutputError(
        `LLM output failed validation after repair retry: ${formatValidationError(lastValidationError)}`,
        { cause: lastValidationError },
      );
    }

    const totalInputTokens = attempts.reduce((sum, item) => sum + item.inputTokens, 0);
    const totalOutputTokens = attempts.reduce((sum, item) => sum + item.outputTokens, 0);
    const totalCostUsd = attempts.reduce((sum, item) => sum + Number(item.costUsd), 0).toFixed(6);

    return {
      assessment,
      provider: this.provider,
      model: this.model,
      promptVersion: templates.version,
      attempts,
      totalInputTokens,
      totalOutputTokens,
      totalCostUsd,
    };
  }
}
