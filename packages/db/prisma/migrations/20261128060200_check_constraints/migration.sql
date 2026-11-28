-- Check constraints from docs/DATABASE_SCHEMA.md §4 (not expressible in Prisma schema)
ALTER TABLE "analysis_runs" ADD CONSTRAINT "analysis_runs_head_sha_hex" CHECK ("head_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "analysis_runs" ADD CONSTRAINT "analysis_runs_base_sha_hex" CHECK ("base_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_sha_hex" CHECK ("latest_head_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_score_range" CHECK ("score" BETWEEN 0 AND 100);
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_conf_range" CHECK ("confidence" BETWEEN 0 AND 1);
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_tokens_nonneg" CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0);
