import { DEFAULT_OPENCODE_BASE_URL, RateLimitedError, UpstreamError } from "@pra/shared";
import { z, ZodError } from "zod";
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

export const OPENCODE_PROVIDER = "opencode" as const;
const SCORING_TOOL_NAME = "submit_risk_assessment" as const;
const DEFAULT_TIMEOUT_MS = 30_000;

export interface OpenCodeRiskScorerConfig {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  baseURL?: string | undefined;
  timeoutMs?: number | undefined;
  nowMs?: (() => number) | undefined;
  fetchFn?: typeof fetch | undefined;
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

const chatCompletionResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().optional(),
                type: z.string().optional(),
                function: z.object({
                  name: z.string(),
                  arguments: z.string(),
                }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

type ChatCompletionResponse = z.infer<typeof chatCompletionResponseSchema>;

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

function mapHttpError(status: number): Error {
  if (status === 429) {
    return new RateLimitedError("OpenCode rate limit exceeded");
  }
  if (status === 408 || status === 409 || status >= 500) {
    return new UpstreamError(`OpenCode server error (${String(status)})`, {
      retryable: true,
    });
  }
  return new UpstreamError(`OpenCode request rejected (${String(status)})`, {
    retryable: false,
  });
}

function extractToolCall(response: ChatCompletionResponse): {
  id: string;
  argumentsRaw: string;
} {
  const choice = response.choices[0];
  const toolCall = choice?.message.tool_calls?.find(
    (call) => call.function.name === SCORING_TOOL_NAME,
  );
  if (toolCall === undefined) {
    throw new Error(`Model response did not invoke required tool '${SCORING_TOOL_NAME}'`);
  }
  return {
    id: toolCall.id ?? "call_1",
    argumentsRaw: toolCall.function.arguments,
  };
}

/**
 * OpenCode-backed `RiskScorer` using the OpenAI-compatible Chat Completions endpoint
 * with forced function calling, zod validation, one repair retry, and usage accounting.
 */
export class OpenCodeRiskScorer implements RiskScorer {
  readonly provider = OPENCODE_PROVIDER;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly maxOutputTokens: number;
  private readonly baseURL: string;
  private readonly timeoutMs: number;
  private readonly nowMs: () => number;
  private readonly fetchFn: typeof fetch;

  constructor(config: OpenCodeRiskScorerConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.maxOutputTokens = config.maxOutputTokens;
    this.baseURL = (config.baseURL ?? DEFAULT_OPENCODE_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.nowMs = config.nowMs ?? (() => Date.now());
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private async postChatCompletion(
    messages: readonly ChatMessage[],
    signal: AbortSignal | undefined,
  ): Promise<ChatCompletionResponse> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal =
      signal !== undefined ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: this.maxOutputTokens,
          messages,
          tools: [
            {
              type: "function",
              function: {
                name: SCORING_TOOL_NAME,
                description:
                  "Submit the structured pull request risk assessment derived from the provided evidence.",
                parameters: riskAssessmentJsonSchema,
              },
            },
          ],
          tool_choice: {
            type: "function",
            function: { name: SCORING_TOOL_NAME },
          },
        }),
        signal: combinedSignal,
      });
    } catch (error: unknown) {
      throw new UpstreamError("OpenCode request failed or timed out", {
        retryable: true,
        cause: error,
      });
    }

    if (!response.ok) {
      throw mapHttpError(response.status);
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch (error: unknown) {
      throw new UpstreamError("OpenCode returned non-JSON response body", {
        retryable: true,
        cause: error,
      });
    }

    const parsed = chatCompletionResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new UpstreamError(
        `OpenCode response shape invalid: ${formatValidationError(parsed.error)}`,
        { retryable: false, cause: parsed.error },
      );
    }
    return parsed.data;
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

    const attempts: LlmAttemptRecord[] = [];
    const messages: ChatMessage[] = [
      { role: "system", content: templates.system },
      { role: "user", content: userPrompt },
    ];

    let assessment: ValidatedRiskAssessment | undefined;
    let lastValidationError: unknown;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const startedMs = this.nowMs();
      let response: ChatCompletionResponse;

      try {
        response = await this.postChatCompletion(messages, options?.signal);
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
        throw error;
      }

      const latencyMs = Math.max(0, Math.round(this.nowMs() - startedMs));
      const inputTokens = response.usage?.prompt_tokens ?? 0;
      const outputTokens = response.usage?.completion_tokens ?? 0;
      const costUsd = calculateCostUsd(this.model, inputTokens, outputTokens);

      try {
        const toolCall = extractToolCall(response);
        const parsedArgs: unknown = JSON.parse(toolCall.argumentsRaw);
        assessment = validateRiskAssessment(parsedArgs);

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
          const firstChoice = response.choices[0];
          const firstToolCall = firstChoice?.message.tool_calls?.[0];
          if (firstToolCall !== undefined) {
            const callId = firstToolCall.id ?? "call_1";
            messages.push({
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: callId,
                  type: "function",
                  function: firstToolCall.function,
                },
              ],
            });
            messages.push({
              role: "tool",
              tool_call_id: callId,
              content: `Schema validation failed: ${errorSummary}. Call ${SCORING_TOOL_NAME} again with valid JSON matching the schema.`,
            });
          } else {
            messages.push({
              role: "assistant",
              content: firstChoice?.message.content ?? null,
            });
            messages.push({
              role: "user",
              content: `Your previous response failed validation: ${errorSummary}. Please call ${SCORING_TOOL_NAME} with valid JSON matching the schema.`,
            });
          }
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
