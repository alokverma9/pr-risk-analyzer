import { describe, expect, it } from "vitest";

function formatProjectName(name: string): string {
  return name.trim().toLowerCase();
}

describe("bootstrap smoke test", () => {
  it("runs vitest with strict typescript", () => {
    expect(formatProjectName(" PR-Risk-Analyzer ")).toBe("pr-risk-analyzer");
  });
});
