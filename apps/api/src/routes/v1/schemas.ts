import { z } from "zod";

export const dateRangeQuerySchema = z.object({
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
});

export const repoIdParamsSchema = z.object({
  repoId: z.string().regex(/^\d+$/, "Repository ID must be a positive integer string"),
});

export const runIdParamsSchema = z.object({
  runId: z.uuid("Run ID must be a valid UUID"),
});

export const timeseriesQuerySchema = dateRangeQuerySchema.extend({
  metric: z.enum(["latency", "usage", "risk"]),
  granularity: z.enum(["day"]).default("day"),
});

export const runsListQuerySchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed", "skipped", "superseded"]).optional(),
  level: z.enum(["low", "medium", "high", "critical"]).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const repositoriesResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      fullName: z.string(),
      isPrivate: z.boolean(),
      runs30d: z.number().int().nonnegative(),
      avgScore30d: z.number().nullable(),
      costUsd30d: z.number().nonnegative(),
      lastRunAt: z.string().nullable(),
    }),
  ),
});

export const repositorySummaryResponseSchema = z.object({
  repository: z.object({
    id: z.string(),
    fullName: z.string(),
  }),
  range: z.object({
    from: z.string(),
    to: z.string(),
  }),
  runs: z.object({
    total: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    superseded: z.number().int().nonnegative(),
  }),
  latencyMs: z.object({
    queueWaitP50: z.number().nullable(),
    queueWaitP95: z.number().nullable(),
    durationP50: z.number().nullable(),
    durationP95: z.number().nullable(),
  }),
  tokens: z.object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
  }),
  risk: z.object({
    avgScore: z.number().nullable(),
    distribution: z.object({
      low: z.number().int().nonnegative(),
      medium: z.number().int().nonnegative(),
      high: z.number().int().nonnegative(),
      critical: z.number().int().nonnegative(),
    }),
  }),
});

export const latencyTimeseriesResponseSchema = z.object({
  metric: z.literal("latency"),
  granularity: z.literal("day"),
  points: z.array(
    z.object({
      ts: z.string(),
      p50Ms: z.number().nullable(),
      p95Ms: z.number().nullable(),
    }),
  ),
});

export const usageTimeseriesResponseSchema = z.object({
  metric: z.literal("usage"),
  granularity: z.literal("day"),
  points: z.array(
    z.object({
      ts: z.string(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
    }),
  ),
});

export const riskTimeseriesResponseSchema = z.object({
  metric: z.literal("risk"),
  granularity: z.literal("day"),
  points: z.array(
    z.object({
      ts: z.string(),
      avgScore: z.number().nullable(),
      runs: z.number().int().nonnegative(),
    }),
  ),
});

export const timeseriesResponseSchema = z.union([
  latencyTimeseriesResponseSchema,
  usageTimeseriesResponseSchema,
  riskTimeseriesResponseSchema,
]);

export const runsListResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      prNumber: z.number().int().positive(),
      prTitle: z.string(),
      headSha: z.string(),
      status: z.enum(["queued", "running", "succeeded", "failed", "skipped", "superseded"]),
      score: z.number().int().nullable(),
      level: z.enum(["low", "medium", "high", "critical"]).nullable(),
      durationMs: z.number().int().nullable(),
      queueWaitMs: z.number().int().nullable(),
      costUsd: z.number().nonnegative(),
      queuedAt: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export const runDetailResponseSchema = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "succeeded", "failed", "skipped", "superseded"]),
  skipReason: z
    .enum(["draft", "no_supported_files", "budget_exceeded", "diff_too_large", "stale"])
    .nullable(),
  attempt: z.number().int().nonnegative(),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    url: z.string(),
  }),
  headSha: z.string(),
  baseSha: z.string(),
  timings: z.object({
    queueWaitMs: z.number().int().nullable(),
    durationMs: z.number().int().nullable(),
    stages: z.record(z.string(), z.number()),
  }),
  assessment: z
    .object({
      score: z.number().int(),
      level: z.enum(["low", "medium", "high", "critical"]),
      confidence: z.number(),
      summary: z.string(),
      categories: z.unknown(),
      reasons: z.unknown(),
      recommendations: z.unknown(),
      truncated: z.boolean(),
      promptVersion: z.string(),
      model: z.string(),
    })
    .nullable(),
  impact: z.object({
    truncated: z.boolean(),
    items: z.array(
      z.object({
        changedFile: z.string(),
        impactedFile: z.string(),
        depth: z.number().int().nonnegative(),
        isTest: z.boolean(),
      }),
    ),
  }),
  usage: z.array(
    z.object({
      attempt: z.number().int().positive(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
      latencyMs: z.number().int().nonnegative(),
      status: z.enum(["ok", "invalid_output", "error"]),
    }),
  ),
});

export const meResponseSchema = z.object({
  login: z.string(),
  avatarUrl: z.string(),
  repoCount: z.number().int().nonnegative(),
});
