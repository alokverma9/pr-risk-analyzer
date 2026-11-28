/**
 * Metrics hook interface for observing GitHub API requests and rate-limit headroom.
 * Implemented by Prometheus metrics in Phase 10.
 */
export interface GithubRequestMetric {
  route: string;
  status: number;
}

export interface GithubRateLimitMetric {
  remaining: number;
  limit?: number | undefined;
  resetAt?: number | undefined;
}

export interface GithubMetricsHook {
  onRequest?(metric: GithubRequestMetric): void;
  onRateLimit?(metric: GithubRateLimitMetric): void;
}
