import { describe, expect, it } from "vitest";
import { createMetricsRegistry, verifyMetricsBearerToken } from "./metrics.js";

describe("createMetricsRegistry", () => {
  it("registers all required architecture metrics and renders Prometheus text", async () => {
    const metrics = createMetricsRegistry({ collectDefaultMetrics: false });

    metrics.webhookRequestsTotal.inc({ event: "pull_request", outcome: "accepted" });
    metrics.webhookAckDurationSeconds.observe(0.042);
    metrics.queueWaitSeconds.observe(0.5);
    metrics.analysisRunsTotal.inc({ status: "succeeded", skip_reason: "none" });
    metrics.analysisDurationSeconds.observe({ stage: "llm" }, 2.4);
    metrics.githubApiRequestsTotal.inc({
      route: "GET /repos/{owner}/{repo}/pulls/{pull_number}",
      status: "200",
    });
    metrics.githubRateLimitRemaining.set(4950);
    metrics.llmTokensTotal.inc({ direction: "input", model: "claude-sonnet-4-5" }, 1200);
    metrics.llmCostUsdTotal.inc({ model: "claude-sonnet-4-5" }, 0.015);
    metrics.llmRequestDurationSeconds.observe({ model: "claude-sonnet-4-5", status: "ok" }, 1.8);
    metrics.queueDepth.set({ queue: "pr-analysis", state: "waiting" }, 3);
    metrics.dlqDepth.set(1);

    const output = await metrics.metrics();

    expect(output).toContain("webhook_requests_total");
    expect(output).toContain("webhook_ack_duration_seconds");
    expect(output).toContain("queue_wait_seconds");
    expect(output).toContain("analysis_runs_total");
    expect(output).toContain("analysis_duration_seconds");
    expect(output).toContain("github_api_requests_total");
    expect(output).toContain("github_rate_limit_remaining 4950");
    expect(output).toContain("llm_tokens_total");
    expect(output).toContain("llm_cost_usd_total");
    expect(output).toContain("llm_request_duration_seconds");
    expect(output).toContain("queue_depth");
    expect(output).toContain("dlq_depth 1");
  });
});

describe("verifyMetricsBearerToken", () => {
  it("returns true for matching bearer token", () => {
    expect(verifyMetricsBearerToken("Bearer secret-metrics-token", "secret-metrics-token")).toBe(
      true,
    );
  });

  it("returns false for missing, malformed, or mismatched tokens", () => {
    expect(verifyMetricsBearerToken(undefined, "secret-metrics-token")).toBe(false);
    expect(verifyMetricsBearerToken("", "secret-metrics-token")).toBe(false);
    expect(verifyMetricsBearerToken("Basic secret-metrics-token", "secret-metrics-token")).toBe(
      false,
    );
    expect(verifyMetricsBearerToken("Bearer wrong-token", "secret-metrics-token")).toBe(false);
    expect(verifyMetricsBearerToken("Bearer secret-metrics-token", "")).toBe(false);
  });
});
