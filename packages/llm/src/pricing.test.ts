import { describe, expect, it } from "vitest";
import { calculateCostUsd, getModelPricing } from "./pricing.js";

describe("pricing", () => {
  it("calculates USD cost to 6 decimal places for known models", () => {
    expect(calculateCostUsd("claude-sonnet-4-5", 1_000_000, 1_000_000)).toBe("18.000000");
    expect(calculateCostUsd("claude-haiku-4-5", 500_000, 100_000)).toBe("1.000000");
    expect(calculateCostUsd("claude-opus-4-1", 100_000, 10_000)).toBe("2.250000");
  });

  it("falls back safely for unknown models and negative token counts", () => {
    expect(getModelPricing("claude-unknown-future").inputUsdPerMillion).toBe(3.0);
    expect(getModelPricing("claude-haiku-custom").inputUsdPerMillion).toBe(1.0);
    expect(getModelPricing("claude-opus-custom").inputUsdPerMillion).toBe(15.0);
    expect(calculateCostUsd("claude-unknown-future", -10, 0)).toBe("0.000000");
  });
});
