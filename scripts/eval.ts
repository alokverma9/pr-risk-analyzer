/**
 * Manual-only LLM evaluation script (NEVER run in CI).
 * Requires a live `ANTHROPIC_API_KEY` or `OPENCODE_API_KEY` (per `LLM_PROVIDER`) in the environment.
 * Usage: `pnpm eval`
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildRiskEvidence,
  type BuildEvidenceInput,
  createRiskScorer,
  type LlmProvider,
} from "../packages/llm/src/index.js";
import {
  DEFAULT_LLM_MAX_INPUT_TOKENS,
  DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  DEFAULT_LLM_MODEL,
  DEFAULT_LLM_PROVIDER,
  DEFAULT_OPENCODE_BASE_URL,
} from "../packages/shared/src/constants.js";

interface EvalCaseFile {
  name: string;
  description: string;
  input: Omit<BuildEvidenceInput, "maxInputTokens">;
}

async function collectJsonFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsonFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

async function main(): Promise<void> {
  const rawProvider = process.env["LLM_PROVIDER"] ?? DEFAULT_LLM_PROVIDER;
  const provider: LlmProvider = rawProvider === "opencode" ? "opencode" : "anthropic";
  const anthropicApiKey = process.env["ANTHROPIC_API_KEY"];
  const opencodeApiKey = process.env["OPENCODE_API_KEY"];
  const activeKey = provider === "opencode" ? opencodeApiKey : anthropicApiKey;
  const activeKeyName = provider === "opencode" ? "OPENCODE_API_KEY" : "ANTHROPIC_API_KEY";

  if (activeKey === undefined || activeKey.trim() === "" || activeKey.startsWith("replace-with-")) {
    process.stderr.write(
      `Error: Set a live ${activeKeyName} before running pnpm eval (manual-only).\n`,
    );
    process.exit(1);
  }

  const model = process.env["LLM_MODEL"] ?? DEFAULT_LLM_MODEL;
  const maxInputTokens = Number(
    process.env["LLM_MAX_INPUT_TOKENS"] ?? DEFAULT_LLM_MAX_INPUT_TOKENS,
  );
  const maxOutputTokens = Number(
    process.env["LLM_MAX_OUTPUT_TOKENS"] ?? DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  );
  const opencodeBaseUrl = process.env["OPENCODE_BASE_URL"] ?? DEFAULT_OPENCODE_BASE_URL;

  const scorer = createRiskScorer({
    provider,
    model,
    maxOutputTokens,
    anthropicApiKey,
    opencodeApiKey,
    opencodeBaseUrl,
  });

  const evalDir = path.resolve(import.meta.dirname, "../fixtures/eval");
  const files = await collectJsonFiles(evalDir);

  process.stdout.write(
    `Running manual LLM eval on ${String(files.length)} case(s) with ${model}...\n\n`,
  );

  for (const file of files) {
    const raw = await fs.readFile(file, "utf8");
    const evalCase = JSON.parse(raw) as EvalCaseFile;
    const evidence = buildRiskEvidence({
      ...evalCase.input,
      maxInputTokens,
    });

    const result = await scorer.score(evidence);
    process.stdout.write(
      [
        `Case: ${evalCase.name} (${path.relative(evalDir, file)})`,
        `  Score: ${String(result.assessment.score)} (${result.assessment.level}), Confidence: ${String(result.assessment.confidence)}`,
        `  Tokens: in=${String(result.totalInputTokens)} out=${String(result.totalOutputTokens)}, Cost: $${result.totalCostUsd}`,
        `  Summary: ${result.assessment.summary}`,
        "",
      ].join("\n"),
    );
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Eval failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
