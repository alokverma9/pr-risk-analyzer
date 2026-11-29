import { isTestFile } from "@pra/analyzer";
import { riskAssessments, usage } from "@pra/db";
import { buildRiskEvidence, type EvidenceDiffFile, type EvidenceSignals } from "@pra/llm";
import {
  AppError,
  DEFAULT_LLM_MAX_INPUT_TOKENS,
  DEFAULT_REPO_DAILY_TOKEN_BUDGET,
  ERROR_CODES,
} from "@pra/shared";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

/**
 * Thrown when a repository has exhausted its UTC daily LLM token budget.
 */
export class BudgetExceededError extends AppError {
  constructor(message = "Repository daily LLM token budget exceeded") {
    super({
      message,
      code: ERROR_CODES.BUDGET_EXCEEDED,
      httpStatus: 429,
      retryable: false,
      title: "Repository daily token budget exceeded",
    });
  }
}

export function getUtcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function buildEvidenceFiles(ctx: PipelineContext): EvidenceDiffFile[] {
  return (ctx.parsedDiffFiles ?? []).map((file) => ({
    path: file.path,
    status: file.status,
    isBinary: file.isBinary,
    isTest: isTestFile(file.path),
    additions: file.additions,
    deletions: file.deletions,
    hunks: file.hunks.map((hunk) => ({
      header: hunk.header,
      lines: hunk.lines.map((line) => ({
        type: line.type,
        content: line.content,
      })),
    })),
  }));
}

function buildImpactedCountByFile(ctx: PipelineContext): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const finding of ctx.impactResult?.findings ?? []) {
    counts[finding.changedFile] = (counts[finding.changedFile] ?? 0) + 1;
  }
  return counts;
}

function buildEvidenceSignals(ctx: PipelineContext): EvidenceSignals {
  const signals = ctx.signals;
  if (signals !== undefined) {
    return {
      changedFilesTotal: signals.changedFiles.total,
      changedFilesSupported: signals.changedFiles.supported,
      changedTestFiles: signals.changedFiles.tests,
      ignoredFiles: signals.changedFiles.ignored,
      additions: signals.changedFiles.additions,
      deletions: signals.changedFiles.deletions,
      totalImpactedFiles: signals.impact.totalImpactedFiles,
      impactedTestFiles: signals.impact.impactedTestFiles,
      impactedSourceFiles: signals.impact.impactedSourceFiles,
      maxDepthReached: signals.impact.maxDepthReached,
      impactTruncated: signals.impact.truncated,
      diffOnlyMode: signals.flags.diffOnlyMode,
      diffOnlyReason: signals.flags.diffOnlyReason,
      breakingChanges: signals.breakingChanges,
      coverageGaps: signals.coverageGaps.gaps,
      coveredByExistingTests: signals.coverageGaps.coveredByExistingTests,
      impactedCountByFile: buildImpactedCountByFile(ctx),
    };
  }

  const files = ctx.parsedDiffFiles ?? [];
  const findings = ctx.impactResult?.findings ?? [];
  const impactedTests = new Set<string>();
  const impactedSources = new Set<string>();
  let maxDepthReached = 0;

  for (const finding of findings) {
    if (finding.depth > maxDepthReached) {
      maxDepthReached = finding.depth;
    }
    if (finding.isTest) {
      impactedTests.add(finding.impactedFile);
    } else {
      impactedSources.add(finding.impactedFile);
    }
  }

  return {
    changedFilesTotal: files.length,
    changedFilesSupported: 0,
    changedTestFiles: files.filter((file) => isTestFile(file.path)).length,
    ignoredFiles: ctx.ignoredDiffFileCount ?? 0,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    totalImpactedFiles: ctx.impactResult?.impactedFiles.length ?? 0,
    impactedTestFiles: impactedTests.size,
    impactedSourceFiles: impactedSources.size,
    maxDepthReached,
    impactTruncated: ctx.impactResult?.truncated ?? false,
    diffOnlyMode: ctx.diffOnlyMode,
    diffOnlyReason: ctx.diffOnlyReason,
    breakingChanges: [],
    coverageGaps: [],
    coveredByExistingTests: [],
    impactedCountByFile: buildImpactedCountByFile(ctx),
  };
}

/**
 * Pipeline stage that enforces the repository's UTC daily token budget,
 * builds redacted/budgeted evidence, scores risk via `RiskScorer`,
 * records every attempt in `llm_usage`, and persists `risk_assessments`.
 */
export const llmStage: PipelineStage = {
  name: "llm",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    if (ctx.riskScorer === undefined) {
      ctx.logger.debug({ runId: ctx.runId }, "No riskScorer configured; skipping llm stage");
      return "skipped";
    }

    const now = ctx.now?.() ?? new Date();
    const dailyBudget = ctx.dailyTokenBudget ?? DEFAULT_REPO_DAILY_TOKEN_BUDGET;

    if (ctx.db !== undefined) {
      const totals = await usage.sumTokensSince(ctx.db, {
        repositoryId: ctx.repositoryId,
        since: getUtcDayStart(now),
      });

      if (totals.totalTokens >= dailyBudget) {
        ctx.logger.info(
          {
            runId: ctx.runId,
            repositoryId: ctx.repositoryId.toString(),
            usedTokens: totals.totalTokens,
            dailyBudget,
          },
          "Repository daily token budget exceeded; skipping LLM scoring",
        );
        throw new BudgetExceededError(
          `Daily token budget (${String(dailyBudget)}) exceeded: ${String(totals.totalTokens)} tokens used`,
        );
      }
    }

    const evidence = buildRiskEvidence({
      repository: `${ctx.owner}/${ctx.repo}`,
      pullNumber: ctx.pullNumber,
      title: ctx.pullRequestTitle ?? `Pull Request #${String(ctx.pullNumber)}`,
      author: ctx.pullRequestAuthor ?? "unknown",
      baseRef: ctx.baseRef ?? "main",
      headRef: ctx.headRef ?? "head",
      baseSha: ctx.baseSha,
      headSha: ctx.headSha,
      files: buildEvidenceFiles(ctx),
      signals: buildEvidenceSignals(ctx),
      maxInputTokens: ctx.llmMaxInputTokens ?? DEFAULT_LLM_MAX_INPUT_TOKENS,
    });

    const result = await ctx.riskScorer.score(evidence, {
      signal: ctx.signal,
      onAttempt: async (record) => {
        ctx.metrics?.llmTokensTotal.inc(
          { direction: "input", model: record.model },
          record.inputTokens,
        );
        ctx.metrics?.llmTokensTotal.inc(
          { direction: "output", model: record.model },
          record.outputTokens,
        );
        const costUsdNum = Number(record.costUsd);
        if (Number.isFinite(costUsdNum)) {
          ctx.metrics?.llmCostUsdTotal.inc({ model: record.model }, costUsdNum);
        }
        ctx.metrics?.llmRequestDurationSeconds.observe(
          { model: record.model, status: record.status },
          record.latencyMs / 1000,
        );

        if (ctx.db === undefined) {
          return;
        }
        await usage.record(ctx.db, {
          runId: ctx.runId,
          repositoryId: ctx.repositoryId,
          provider: record.provider,
          model: record.model,
          promptVersion: record.promptVersion,
          attempt: record.attempt,
          inputTokens: record.inputTokens,
          outputTokens: record.outputTokens,
          costUsd: record.costUsd,
          latencyMs: record.latencyMs,
          status: record.status,
        });
      },
    });

    if (ctx.db !== undefined) {
      await riskAssessments.upsertForRun(ctx.db, {
        runId: ctx.runId,
        score: result.assessment.score,
        level: result.assessment.level,
        confidence: result.assessment.confidence,
        summary: result.assessment.summary,
        categories: result.assessment.categories,
        reasons: result.assessment.reasons,
        recommendations: result.assessment.recommendations,
        truncated: evidence.truncated,
        promptVersion: result.promptVersion,
        schemaVersion: result.assessment.schemaVersion,
        model: result.model,
      });
    }

    ctx.riskAssessment = result.assessment;
    ctx.scoreResult = result;
    ctx.evidenceTruncated = evidence.truncated;

    ctx.logger.info(
      {
        score: result.assessment.score,
        level: result.assessment.level,
        confidence: result.assessment.confidence,
        truncated: evidence.truncated,
        redactions: evidence.redactionCount,
        inputTokens: result.totalInputTokens,
        outputTokens: result.totalOutputTokens,
        costUsd: result.totalCostUsd,
      },
      "LLM risk scoring completed",
    );

    return "completed";
  },
};
