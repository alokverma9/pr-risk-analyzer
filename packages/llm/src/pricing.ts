// Verify rates against https://www.anthropic.com/pricing before production use.
export interface ModelPricing {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
}

const DEFAULT_PRICING: ModelPricing = {
  inputUsdPerMillion: 3.0,
  outputUsdPerMillion: 15.0,
};

export const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  "claude-sonnet-4-5": { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  "claude-sonnet-4-5-20250929": { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  "claude-3-7-sonnet-latest": { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  "claude-3-5-sonnet-latest": { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  "claude-3-5-haiku-latest": { inputUsdPerMillion: 0.8, outputUsdPerMillion: 4.0 },
  "claude-haiku-4-5": { inputUsdPerMillion: 1.0, outputUsdPerMillion: 5.0 },
  "claude-opus-4-1": { inputUsdPerMillion: 15.0, outputUsdPerMillion: 75.0 },
};

/**
 * Resolves per-million token pricing for a model, falling back to default Sonnet rates.
 */
export function getModelPricing(model: string): ModelPricing {
  const exact = MODEL_PRICING[model];
  if (exact !== undefined) {
    return exact;
  }

  const normalized = model.toLowerCase();
  if (normalized.includes("haiku")) {
    return { inputUsdPerMillion: 1.0, outputUsdPerMillion: 5.0 };
  }
  if (normalized.includes("opus")) {
    return { inputUsdPerMillion: 15.0, outputUsdPerMillion: 75.0 };
  }
  return DEFAULT_PRICING;
}

/**
 * Calculates USD cost formatted to 6 decimal places for `Decimal(12, 6)` storage.
 */
export function calculateCostUsd(model: string, inputTokens: number, outputTokens: number): string {
  const safeInput = Math.max(0, inputTokens);
  const safeOutput = Math.max(0, outputTokens);
  const pricing = getModelPricing(model);
  const cost =
    (safeInput / 1_000_000) * pricing.inputUsdPerMillion +
    (safeOutput / 1_000_000) * pricing.outputUsdPerMillion;
  return cost.toFixed(6);
}
