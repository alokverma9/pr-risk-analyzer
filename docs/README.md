# Documentation Index

Specifications, architecture records, security controls, and operations guides for **PR Risk Analyzer**.

## Product & architecture

| Document | Purpose |
|---|---|
| [PRD.md](PRD.md) | Product requirements, goals, non-goals, features, and release success criteria |
| [USER_STORIES.md](USER_STORIES.md) | User stories and acceptance criteria (`US-01`–`US-24`) |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System overview, monorepo layout, dependency rules, request/worker flows, observability |
| [DECISIONS.md](DECISIONS.md) | Append-only Architecture Decision Records (`ADR-001`–`ADR-018`) |
| [TECH_STACK.md](TECH_STACK.md) | Pinned package versions, tool choices, and environment schema |

## Interfaces & data

| Document | Purpose |
|---|---|
| [API_SPEC.md](API_SPEC.md) | Webhook, OAuth, `/api/v1/*` dashboard, and health/metrics endpoints |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | PostgreSQL tables, indexes, `CHECK` constraints, and migrations |
| [AUTH_AND_PERMISSIONS.md](AUTH_AND_PERMISSIONS.md) | GitHub App permissions, OAuth PKCE flow, session lifecycle, and authorization rules |

## Security, testing & operations

| Document | Purpose |
|---|---|
| [SECURITY.md](SECURITY.md) | Threat model, security controls, and verification status (`W-*`, `G-*`, `M-*`, `A-*`, `D-*`, `K-*`, `C-*`, `H-*`) |
| [TESTING.md](TESTING.md) | Unit, integration, accessibility, and evaluation testing strategy and coverage thresholds |
| [PERFORMANCE_AND_RESILIENCE.md](PERFORMANCE_AND_RESILIENCE.md) | Load test, idempotency fuzz, and chaos test measurements |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Production container topology, TLS reverse proxy, and release pipeline |
| [RUNBOOK.md](RUNBOOK.md) | Incident response: DLQ replay, secret rotation, rollback, rate limits, Redis/DB recovery |

## Dashboard & copy

| Document | Purpose |
|---|---|
| [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | Color tokens (light/dark), typography, spacing, and accessible component specs |
| [UI_UX_GUIDELINES.md](UI_UX_GUIDELINES.md) | Interaction patterns, empty/error states, keyboard navigation, and chart fallbacks |
| [CONTENT.md](CONTENT.md) | PR comment templates, dashboard copy, README hero copy, and data-handling statement |

