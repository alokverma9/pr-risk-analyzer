# PR Risk Analyzer

[![CI](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/alokverma9/pr-risk-analyzer/actions/workflows/ci.yml)

A GitHub App that scores pull requests for architectural risk, breaking changes and missing tests, using static analysis plus structured LLM scoring.

> **Status:** Work in progress — repository bootstrap (Phase 0).

## Documentation

- [Product Requirements](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Tech Stack](docs/TECH_STACK.md)
- [Security](docs/SECURITY.md)
- [Testing Strategy](docs/TESTING.md)
- [Decision Log](docs/DECISIONS.md)

## Local development prerequisites

- **Node.js** 24 LTS (see `.nvmrc`)
- **pnpm** via Corepack (`corepack enable`)
- **gitleaks** (required by the pre-commit hook to prevent secret leaks):
  - macOS: `brew install gitleaks`
  - Linux: install the release binary from <https://github.com/gitleaks/gitleaks/releases> into `/usr/local/bin/gitleaks`
