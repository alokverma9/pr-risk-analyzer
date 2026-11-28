# Content

Real copy for the product so the agent never invents placeholder text. Tone: plain, specific, neutral, sentence case, no exclamation marks. Values in `{braces}` are runtime substitutions.

---

## 1. PR comment (the main product surface)

The first line is a **hidden marker** used to find and update the comment. It must be exactly this format (one per PR):

```
<!-- pr-risk-analyzer:v1 -->
```

### 1.1 Success template

```markdown
<!-- pr-risk-analyzer:v1 -->
## PR risk analysis: {LEVEL_LABEL} ({score}/100)

{summary}

| Category | Score | Level |
|---|---:|---|
| Architectural impact | {architectural.score} | {architectural.level} |
| Breaking changes | {breaking_change.score} | {breaking_change.level} |
| Test coverage | {test_coverage.score} | {test_coverage.level} |
| Security-sensitive changes | {security_sensitive.score} | {security_sensitive.level} |

### Why this score
{for each reason, max 8:}
- **{category_label}**: {explanation} (`{file}`)

<details>
<summary>Impacted downstream modules ({impactedCount}{truncatedSuffix})</summary>

{for each changed file with impact, max 10 files, max 8 impacted each:}
- `{changedFile}` is imported by:
  - `{impactedFile}` (depth {depth}){testTag}

</details>

<details>
<summary>Test coverage gaps ({gapCount})</summary>

- `{file}`: no test changes in this PR and no existing test imports it.

</details>

### Suggested actions
- {recommendation}

<sub>Commit `{shortSha}` · analyzed in {durationSeconds}s · model `{model}` · [View details]({dashboardUrl}) · Static analysis is best effort and can miss dynamic imports and runtime coupling. Scores are advisory.</sub>
```

Rules:
- `LEVEL_LABEL`: `Low risk`, `Medium risk`, `High risk`, `Critical risk`.
- `{truncatedSuffix}`: ` , truncated` when caps applied.
- `{testTag}`: ` [test]` for test files.
- Omit a `<details>` block entirely when it has zero items.
- If the evidence was truncated for the model, add after the summary: `> Note: this PR was large, so only the highest-signal files were sent for scoring.`
- Total length cap 60,000 characters (GitHub limit is 65,536); drop lowest-priority sections first, then cut the impacted list.
- Sanitization is mandatory (see [SECURITY](SECURITY.md) M-04): no raw HTML except the structural tags above, no images, `@` mentions rendered as `@\u200b{name}` (zero-width space) so they do not notify, issue refs `#123` escaped.

### 1.2 Category labels

| Key | Label |
|---|---|
| `architectural` | Architectural impact |
| `breaking_change` | Breaking changes |
| `test_coverage` | Test coverage |
| `security_sensitive` | Security-sensitive changes |

### 1.3 Notice templates (replace the comment body; keep the marker)

**Skipped: diff too large**
```markdown
<!-- pr-risk-analyzer:v1 -->
## PR risk analysis: not run

This pull request is larger than the analyzer's limits ({limitDescription}), so no score was produced. Consider splitting it into smaller pull requests for a meaningful review.

<sub>Commit `{shortSha}` · [Why was this skipped?]({docsUrl}#limits)</sub>
```

**Skipped: daily budget reached**
```markdown
<!-- pr-risk-analyzer:v1 -->
## PR risk analysis: paused

This repository reached its daily analysis budget, so this commit was not scored. Analysis resumes automatically after {resetTimeUtc} UTC.

<sub>Commit `{shortSha}`</sub>
```

**Failed**
```markdown
<!-- pr-risk-analyzer:v1 -->
## PR risk analysis: unavailable

The analysis could not be completed for this commit. It will be retried automatically on your next push. Reference: `{runId}`.

<sub>Commit `{shortSha}`</sub>
```

**No supported files**: no comment is posted (run recorded as `skipped`, `no_supported_files`).

## 2. Dashboard copy

### 2.1 Global
| Key | Text |
|---|---|
| App name | PR Risk Analyzer |
| Tagline | Know what a pull request can break before you merge it. |
| Sign-in button | Sign in with GitHub |
| Sign-out | Sign out |
| Theme toggle label | Toggle color theme |
| Skip link | Skip to main content |
| Footer | Open source · Data handling · GitHub |

### 2.2 Login page
- Heading: `Sign in to see your repositories`
- Body: `We use GitHub to check which repositories you can access. We don't store your GitHub token.`
- Link: `How your data is handled`

### 2.3 Repositories page
- Heading: `Repositories`
- Search placeholder (with visible label "Filter repositories"): `owner/name`
- Columns: `Repository`, `Visibility`, `Runs (30 days)`, `Average risk`, `Cost (30 days)`, `Last run`
- Empty state title: `No repositories yet`
- Empty state body: `Install the GitHub App on a repository and open a pull request. Results appear here within a minute or two.`
- Empty state action: `Install the GitHub App`

### 2.4 Repository detail
- KPI labels: `Runs`, `Median latency`, `95th percentile latency`, `Tokens (input / output)`, `Cost`, `Average risk`
- Chart titles: `Latency over time`, `Token spend per day`, `Risk score trend`, `Risk level distribution`
- Table-view toggle: `View as table` / `View as chart`
- Date presets: `Last 7 days`, `Last 30 days`, `Last 90 days`, `Custom range`
- Empty (no runs in range): title `No analyses in this period`, body `Try a wider date range, or open a pull request to generate one.`

### 2.5 Runs page
- Heading: `Analyses`
- Filters: `Status`, `Risk level` (options: `All`, plus values)
- Columns: `Pull request`, `Status`, `Risk`, `Duration`, `Queue wait`, `Cost`, `Started`
- Button: `Load more`
- Empty: title `No matching analyses`, body `Clear a filter to see more results.`

### 2.6 Run detail
- Sections: `Summary`, `Risk by category`, `Impacted modules`, `Timings`, `Model usage`
- Disclosure: `How this was produced`
- Fields: `Model`, `Prompt version`, `Confidence`, `Input truncated`
- Failed alert title: `This analysis did not complete`
- Failed alert body: `{errorCodeHumanReadable}. The analysis is retried automatically on the next push.`
- Skipped alert titles: `Skipped: pull request too large`, `Skipped: daily budget reached`, `Skipped: draft pull request`

### 2.7 Status labels
`Queued`, `Running`, `Succeeded`, `Failed`, `Skipped`, `Superseded`

### 2.8 Errors
| Situation | Text |
|---|---|
| Generic load error | `We couldn't load this page.` + `Try again` + `Reference: {requestId}` |
| 401 | Redirect to login, no message |
| 404 | Title `Not found`, body `This page doesn't exist, or you don't have access to it.`, action `Back to repositories` |
| Rate limited | `Too many requests. Wait a moment and try again.` |
| Offline | `You appear to be offline.` |

### 2.9 Human-readable error codes
| Code | Text |
|---|---|
| `llm_invalid_output` | The scoring model returned an unusable response |
| `llm_unavailable` | The scoring service was unavailable |
| `github_rate_limited` | GitHub rate limits were reached |
| `github_not_found` | The pull request or commit is no longer available |
| `repo_too_large` | The repository exceeds analysis limits |
| `internal_error` | An unexpected error occurred |

## 3. README hero copy

- **Title:** PR Risk Analyzer
- **One-liner:** A GitHub App that scores pull requests for architectural risk, breaking changes and missing tests, using static analysis plus structured LLM scoring.
- **Pitch (3 sentences):** Reviewers see what changed, not what it can break. PR Risk Analyzer verifies signed webhooks, processes each pull request asynchronously, maps downstream impact with tree-sitter import graphs, and posts one living comment with a validated risk score. A dashboard tracks latency and token spend per repository.
- **Resume bullet:** Built an event-driven GitHub App (TypeScript, Fastify, BullMQ, PostgreSQL) with signed-webhook verification, idempotent ingestion, tree-sitter impact analysis for TS/JS/Python, and schema-validated LLM risk scoring, with per-repo latency and token-spend dashboards.

## 4. Data-handling statement (for README and login page link)

> **What is sent where.** When a pull request is analyzed, the app reads the diff and repository files through GitHub's API using the installation's read-only contents permission. A compacted, secret-redacted excerpt of the diff plus derived analysis (changed files, impacted module names, signals) is sent to the configured LLM provider for scoring. Source code and diffs are not stored by this app; only derived results (scores, reasons, file paths, token counts, timings) are kept in PostgreSQL. Webhook payloads are retained for 30 days. The dashboard does not store your GitHub token. Check your LLM provider's data-retention terms before installing on private repositories.

## 5. Commit/PR text conventions

See the repository's `GIT_WORKFLOW` process (local doc) and [AGENTS.md](../AGENTS.md).
