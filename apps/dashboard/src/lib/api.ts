import type { RiskLevel, RunStatus } from "./copy.js";

export interface MeResponse {
  login: string;
  avatarUrl: string;
  repoCount: number;
}

export interface RepositoryItem {
  id: string;
  fullName: string;
  isPrivate: boolean;
  runs30d: number;
  avgScore30d: number | null;
  costUsd30d: number;
  lastRunAt: string | null;
}

export interface RepositoriesResponse {
  items: RepositoryItem[];
}

export interface RepositorySummaryResponse {
  repository: { id: string; fullName: string };
  range: { from: string; to: string };
  runs: {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    superseded: number;
  };
  latencyMs: {
    queueWaitP50: number | null;
    queueWaitP95: number | null;
    durationP50: number | null;
    durationP95: number | null;
  };
  tokens: {
    input: number;
    output: number;
    costUsd: number;
  };
  risk: {
    avgScore: number | null;
    distribution: Record<RiskLevel, number>;
  };
}

export interface LatencyPoint {
  ts: string;
  p50Ms: number;
  p95Ms: number;
}

export interface UsagePoint {
  ts: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface RiskPoint {
  ts: string;
  avgScore: number;
  runs: number;
}

export type TimeseriesResponse =
  | { metric: "latency"; granularity: string; points: LatencyPoint[] }
  | { metric: "usage"; granularity: string; points: UsagePoint[] }
  | { metric: "risk"; granularity: string; points: RiskPoint[] };

export interface RunListItem {
  id: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  status: RunStatus;
  score: number | null;
  level: RiskLevel | null;
  durationMs: number | null;
  queueWaitMs: number | null;
  costUsd: number;
  queuedAt: string;
}

export interface RunsListResponse {
  items: RunListItem[];
  nextCursor: string | null;
}

export interface RunDetailCategory {
  score: number;
  reasons: string[];
}

export interface RunDetailReason {
  category: string;
  severity: string;
  file: string;
  explanation: string;
}

export interface RunDetailResponse {
  id: string;
  status: RunStatus;
  skipReason: string | null;
  attempt: number;
  pullRequest: {
    number: number;
    title: string;
    url: string;
  };
  headSha: string;
  baseSha: string;
  timings: {
    queueWaitMs: number | null;
    durationMs: number | null;
    stages: Record<string, number>;
  };
  assessment: {
    score: number;
    level: RiskLevel;
    confidence: number;
    summary: string;
    categories: Record<string, RunDetailCategory>;
    reasons: RunDetailReason[];
    recommendations: string[];
    truncated: boolean;
    promptVersion: string;
    model: string;
  } | null;
  impact: {
    truncated: boolean;
    items: Array<{
      changedFile: string;
      impactedFile: string;
      depth: number;
      isTest: boolean;
    }>;
  };
  usage: Array<{
    attempt: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    latencyMs: number;
    status: string;
  }>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly requestId: string | undefined;

  constructor(status: number, message: string, code?: string, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers,
  });

  if (!response.ok) {
    let code: string | undefined;
    let requestId: string | undefined;
    try {
      const body = (await response.json()) as { code?: unknown; requestId?: unknown };
      if (typeof body.code === "string") {
        code = body.code;
      }
      if (typeof body.requestId === "string") {
        requestId = body.requestId;
      }
    } catch {
      // Non-JSON error body
    }
    throw new ApiError(response.status, `HTTP ${String(response.status)}`, code, requestId);
  }

  return (await response.json()) as T;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

export const api = {
  getMe: (): Promise<MeResponse> => fetchJson<MeResponse>("/api/v1/me"),

  getRepositories: (params?: { from?: string; to?: string }): Promise<RepositoriesResponse> =>
    fetchJson<RepositoriesResponse>(`/api/v1/repositories${buildQuery(params ?? {})}`),

  getRepositorySummary: (
    repoId: string,
    params?: { from?: string; to?: string },
  ): Promise<RepositorySummaryResponse> =>
    fetchJson<RepositorySummaryResponse>(
      `/api/v1/repositories/${encodeURIComponent(repoId)}/summary${buildQuery(params ?? {})}`,
    ),

  getTimeseries: (
    repoId: string,
    metric: "latency" | "usage" | "risk",
    params?: { from?: string; to?: string },
  ): Promise<TimeseriesResponse> =>
    fetchJson<TimeseriesResponse>(
      `/api/v1/repositories/${encodeURIComponent(repoId)}/timeseries${buildQuery({
        metric,
        granularity: "day",
        ...params,
      })}`,
    ),

  getRepositoryRuns: (
    repoId: string,
    params?: { status?: string; level?: string; cursor?: string; limit?: number },
  ): Promise<RunsListResponse> =>
    fetchJson<RunsListResponse>(
      `/api/v1/repositories/${encodeURIComponent(repoId)}/runs${buildQuery(params ?? {})}`,
    ),

  getRunDetail: (runId: string): Promise<RunDetailResponse> =>
    fetchJson<RunDetailResponse>(`/api/v1/runs/${encodeURIComponent(runId)}`),

  logout: async (): Promise<void> => {
    const response = await fetch("/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!response.ok && response.status !== 204) {
      throw new ApiError(response.status, "Logout failed");
    }
  },
};
