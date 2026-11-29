import { ValidationError } from "@pra/shared";
import { AnthropicRiskScorer } from "./anthropic-scorer.js";
import { OpenCodeRiskScorer } from "./opencode-scorer.js";
import type { RiskScorer } from "./scorer.js";

export type LlmProvider = "anthropic" | "opencode";

export interface CreateRiskScorerConfig {
  provider: LlmProvider;
  model: string;
  maxOutputTokens: number;
  anthropicApiKey?: string | undefined;
  opencodeApiKey?: string | undefined;
  opencodeBaseUrl?: string | undefined;
  timeoutMs?: number | undefined;
}

/**
 * Instantiates the configured `RiskScorer` implementation for `anthropic` or `opencode`.
 */
export function createRiskScorer(config: CreateRiskScorerConfig): RiskScorer {
  if (config.provider === "opencode") {
    if (config.opencodeApiKey === undefined || config.opencodeApiKey.trim() === "") {
      throw new ValidationError("OPENCODE_API_KEY is required when LLM_PROVIDER=opencode");
    }
    return new OpenCodeRiskScorer({
      apiKey: config.opencodeApiKey,
      model: config.model,
      maxOutputTokens: config.maxOutputTokens,
      baseURL: config.opencodeBaseUrl,
      timeoutMs: config.timeoutMs,
    });
  }

  if (config.anthropicApiKey === undefined || config.anthropicApiKey.trim() === "") {
    throw new ValidationError("ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic");
  }

  return new AnthropicRiskScorer({
    apiKey: config.anthropicApiKey,
    model: config.model,
    maxOutputTokens: config.maxOutputTokens,
    timeoutMs: config.timeoutMs,
  });
}
