import { type Logger } from "@pra/shared";
import { type Database } from "./client.js";
import {
  type LlmCallStatus,
  type Prisma,
  type RiskLevel,
  type RunStatus,
  type SkipReason,
} from "./generated/prisma/client.js";
import * as installations from "./repositories/installations.js";
import * as pullRequests from "./repositories/pull-requests.js";
import * as repositories from "./repositories/repositories.js";

const SEEDED_INSTALLATIONS = [
  { id: 100_001n, accountLogin: "acme", accountType: "Organization" },
  { id: 100_002n, accountLogin: "octo-dev", accountType: "User" },
] as const;

const SEEDED_REPOSITORIES = [
  {
    id: 200_001n,
    installationId: 100_001n,
    fullName: "acme/api",
    defaultBranch: "main",
    isPrivate: true,
    dailyTokenBudget: 500_000,
    runCount: 90,
  },
  {
    id: 200_002n,
    installationId: 100_001n,
    fullName: "acme/web-dashboard",
    defaultBranch: "main",
    isPrivate: false,
    dailyTokenBudget: 500_000,
    runCount: 70,
  },
  {
    id: 200_003n,
    installationId: 100_002n,
    fullName: "octo-dev/ml-pipeline",
    defaultBranch: "main",
    isPrivate: false,
    dailyTokenBudget: 250_000,
    runCount: 40,
  },
] as const;

const SAMPLE_FILES = [
  "src/billing/invoice-service.ts",
  "src/auth/session-store.ts",
  "src/routes/webhooks.ts",
  "src/workers/job-runner.ts",
  "src/components/risk-badge.tsx",
  "pipeline/features/embeddings.py",
  "pipeline/scoring/ranker.py",
] as const;

const SAMPLE_IMPACTED_FILES = [
  "src/api/checkout-controller.ts",
  "src/api/billing-routes.ts",
  "src/services/subscription-sync.ts",
  "src/pages/repository-detail.tsx",
  "pipeline/serving/predict.py",
  "tests/billing/invoice-service.test.ts",
  "tests/test_ranker.py",
] as const;

const SAMPLE_AUTHORS = ["alice", "bob", "charlie", "dana", "evan"] as const;

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1_664_525 * state + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

function deterministicUuid(prefix: number, index: number): string {
  const p = prefix.toString(16).padStart(8, "0");
  const idx = index.toString(16).padStart(12, "0");
  return `${p}-0000-4000-8000-${idx}`;
}

function deterministicSha(seed: number): string {
  const hex = seed.toString(16).padStart(8, "0");
  return hex.repeat(5);
}

function deriveRiskLevel(score: number): RiskLevel {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "medium";
  return "low";
}

function pickRunOutcome(roll: number): {
  status: RunStatus;
  skipReason: SkipReason | null;
  errorCode: string | null;
} {
  if (roll < 0.8) {
    return { status: "succeeded", skipReason: null, errorCode: null };
  }
  if (roll < 0.85) {
    return { status: "failed", skipReason: null, errorCode: "llm_invalid_output" };
  }
  if (roll < 0.92) {
    const reasons: readonly SkipReason[] = [
      "budget_exceeded",
      "diff_too_large",
      "no_supported_files",
    ];
    const reason = reasons[Math.floor((roll * 100) % reasons.length)] ?? "no_supported_files";
    return { status: "skipped", skipReason: reason, errorCode: null };
  }
  return { status: "superseded", skipReason: null, errorCode: null };
}

/**
 * Throws if invoked in production so dev fixtures can never pollute production data.
 */
export function assertNotProduction(nodeEnv: string | undefined = process.env["NODE_ENV"]): void {
  if (nodeEnv === "production") {
    throw new Error("Refusing to execute development seed script when NODE_ENV=production");
  }
}

export interface SeedResult {
  repositories: number;
  pullRequests: number;
  runs: number;
  assessments: number;
  usageRecords: number;
}

/**
 * Populates 3 repositories, ~200 analysis runs, risk assessments, impact findings, and LLM usage rows.
 */
export async function seedDatabase(
  db: Database,
  logger: Logger,
  now: Date = new Date(),
): Promise<SeedResult> {
  assertNotProduction();

  const rng = createSeededRng(2026_11_28);
  const seededRepoIds = SEEDED_REPOSITORIES.map((repo) => repo.id);

  const summary = await db.client.$transaction(async (tx) => {
    await tx.llmUsage.deleteMany({ where: { repositoryId: { in: seededRepoIds } } });
    await tx.analysisRun.deleteMany({ where: { repositoryId: { in: seededRepoIds } } });
    await tx.pullRequest.deleteMany({ where: { repositoryId: { in: seededRepoIds } } });

    for (const installation of SEEDED_INSTALLATIONS) {
      await installations.upsert(tx, {
        id: installation.id,
        accountLogin: installation.accountLogin,
        accountType: installation.accountType,
        status: "active",
      });
    }

    const runRows: Prisma.AnalysisRunCreateManyInput[] = [];
    const impactRows: Prisma.ImpactFindingCreateManyInput[] = [];
    const assessmentRows: Prisma.RiskAssessmentCreateManyInput[] = [];
    const usageRows: Prisma.LlmUsageCreateManyInput[] = [];

    let totalPrs = 0;
    let globalIndex = 1;

    for (const repo of SEEDED_REPOSITORIES) {
      await repositories.upsert(tx, {
        id: repo.id,
        installationId: repo.installationId,
        fullName: repo.fullName,
        defaultBranch: repo.defaultBranch,
        isPrivate: repo.isPrivate,
        isActive: true,
        dailyTokenBudget: repo.dailyTokenBudget,
      });

      const prCount = Math.ceil(repo.runCount / 3);
      const prIds: string[] = [];

      for (let prIdx = 1; prIdx <= prCount; prIdx += 1) {
        const headSha = deterministicSha(globalIndex * 17 + prIdx);
        const author = SAMPLE_AUTHORS[prIdx % SAMPLE_AUTHORS.length] ?? "alice";
        const pr = await pullRequests.upsert(tx, {
          repositoryId: repo.id,
          number: 100 + prIdx,
          title: `PR #${String(100 + prIdx)}: Refine module boundaries in ${repo.fullName}`,
          authorLogin: author,
          baseRef: "main",
          headRef: `feat/change-${String(prIdx)}`,
          latestHeadSha: headSha,
          state: prIdx % 5 === 0 ? "merged" : "open",
          isDraft: false,
        });
        prIds.push(pr.id);
        totalPrs += 1;
      }

      for (let runIdx = 0; runIdx < repo.runCount; runIdx += 1) {
        const prId = prIds[runIdx % prIds.length];
        if (prId === undefined) {
          continue;
        }

        globalIndex += 1;
        const runId = deterministicUuid(Number(repo.id), globalIndex);
        const headSha = deterministicSha(globalIndex * 31);
        const baseSha = deterministicSha(globalIndex * 31 + 1);
        const daysAgo = Math.floor(rng() * 30);
        const hoursOffset = Math.floor(rng() * 24);
        const queuedAt = new Date(
          now.getTime() - daysAgo * 86_400_000 - hoursOffset * 3_600_000 - runIdx * 1_000,
        );
        const queueWaitMs = 150 + Math.floor(rng() * 2_200);
        const durationMs = 7_500 + Math.floor(rng() * 52_000);
        const enqueuedAt = new Date(queuedAt.getTime() + 40);
        const startedAt = new Date(queuedAt.getTime() + queueWaitMs);
        const finishedAt = new Date(startedAt.getTime() + durationMs);
        const outcome = pickRunOutcome(rng());

        const fetchDiffMs = Math.floor(durationMs * 0.08);
        const fetchRepoMs = Math.floor(durationMs * 0.22);
        const parseGraphMs = Math.floor(durationMs * 0.28);
        const signalsMs = Math.floor(durationMs * 0.04);
        const llmMs = Math.floor(durationMs * 0.34);
        const postCommentMs = Math.max(
          50,
          durationMs - fetchDiffMs - fetchRepoMs - parseGraphMs - signalsMs - llmMs,
        );

        runRows.push({
          id: runId,
          pullRequestId: prId,
          repositoryId: repo.id,
          headSha,
          baseSha,
          status: outcome.status,
          skipReason: outcome.skipReason,
          attempt: 1,
          errorCode: outcome.errorCode,
          errorMessage:
            outcome.errorCode !== null ? "Model response failed schema validation" : null,
          queuedAt,
          enqueuedAt,
          startedAt,
          finishedAt,
          queueWaitMs,
          durationMs,
          stageTimings: {
            fetch_diff: fetchDiffMs,
            fetch_repo: fetchRepoMs,
            parse_graph: parseGraphMs,
            signals: signalsMs,
            llm: llmMs,
            post_comment: postCommentMs,
          },
          analyzerVersion: "0.1.0",
        });

        if (outcome.status === "succeeded") {
          const score = Math.min(100, Math.max(0, Math.floor(Math.pow(rng(), 1.35) * 100)));
          const level = deriveRiskLevel(score);
          const confidence = (0.65 + rng() * 0.34).toFixed(2);
          const changedFile = SAMPLE_FILES[runIdx % SAMPLE_FILES.length] ?? SAMPLE_FILES[0];
          const impactedFile =
            SAMPLE_IMPACTED_FILES[runIdx % SAMPLE_IMPACTED_FILES.length] ??
            SAMPLE_IMPACTED_FILES[0];

          impactRows.push(
            {
              runId,
              changedFile,
              impactedFile,
              depth: 1,
              isTest: impactedFile.includes("test"),
            },
            {
              runId,
              changedFile,
              impactedFile:
                SAMPLE_IMPACTED_FILES[(runIdx + 1) % SAMPLE_IMPACTED_FILES.length] ??
                SAMPLE_IMPACTED_FILES[1],
              depth: 2,
              isTest: false,
            },
          );

          assessmentRows.push({
            runId,
            score,
            level,
            confidence,
            summary: `Changes to ${changedFile} impact downstream callers with ${level} overall risk.`,
            categories: {
              architectural: { score: Math.min(100, score + 5), reasons: ["Cross-module import"] },
              breaking_change: {
                score: Math.max(0, score - 10),
                reasons: score >= 50 ? ["Public export signature modified"] : [],
              },
              test_coverage: {
                score: Math.min(100, score + 10),
                reasons: score >= 40 ? ["Changed source lacks updated tests"] : [],
              },
              security_sensitive: { score: Math.floor(score * 0.3), reasons: [] },
            },
            reasons: [
              {
                category: "architectural",
                severity: level,
                file: changedFile,
                explanation: `Impacts ${impactedFile} via transitive dependency.`,
              },
            ],
            recommendations: [
              `Review downstream callers in ${impactedFile} before merging.`,
              `Add targeted unit tests covering ${changedFile}.`,
            ],
            truncated: runIdx % 11 === 0,
            promptVersion: "v1",
            schemaVersion: 1,
            model: "claude-sonnet-4-5",
            createdAt: finishedAt,
          });

          const inputTokens = 4_000 + Math.floor(rng() * 24_000);
          const outputTokens = 350 + Math.floor(rng() * 900);
          const costUsd = ((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(6);

          usageRows.push({
            runId,
            repositoryId: repo.id,
            provider: "anthropic",
            model: "claude-sonnet-4-5",
            promptVersion: "v1",
            attempt: 1,
            inputTokens,
            outputTokens,
            costUsd,
            latencyMs: llmMs,
            status: "ok",
            createdAt: finishedAt,
          });
        } else if (outcome.status === "failed") {
          const failStatus: LlmCallStatus = "invalid_output";
          usageRows.push({
            runId,
            repositoryId: repo.id,
            provider: "anthropic",
            model: "claude-sonnet-4-5",
            promptVersion: "v1",
            attempt: 1,
            inputTokens: 8_200,
            outputTokens: 180,
            costUsd: "0.027300",
            latencyMs: llmMs,
            status: failStatus,
            createdAt: finishedAt,
          });
        }
      }
    }

    await tx.analysisRun.createMany({ data: runRows });
    await tx.impactFinding.createMany({ data: impactRows });
    await tx.riskAssessment.createMany({ data: assessmentRows });
    await tx.llmUsage.createMany({ data: usageRows });

    return {
      repositories: SEEDED_REPOSITORIES.length,
      pullRequests: totalPrs,
      runs: runRows.length,
      assessments: assessmentRows.length,
      usageRecords: usageRows.length,
    };
  });

  logger.info(summary, "Seeded development database");
  return summary;
}
