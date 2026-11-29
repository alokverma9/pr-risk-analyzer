# Contributing to PR Risk Analyzer

Thank you for your interest in contributing to PR Risk Analyzer.

## Prerequisites

- **Node.js** 24 LTS (see [`.nvmrc`](.nvmrc))
- **pnpm** via Corepack (`corepack enable`)
- **Docker** (required for PostgreSQL, Redis, and integration tests)
- **gitleaks** (required by `.husky/pre-commit` to prevent accidental secret leaks)

## Local setup

```bash
corepack enable
pnpm install
pnpm dev:infra
cp .env.example .env
pnpm db:migrate
pnpm build
```

## Development workflow

1. Branch from `main` using a descriptive branch name (e.g. `feat/short-description` or `fix/short-description`).
2. Follow the repository coding conventions in [`AGENTS.md`](AGENTS.md) and architecture rules in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md):
   - Strict TypeScript (`noUncheckedIndexedAccess`, ESM, no `any`, named exports only).
   - Validate all external boundaries with `zod`.
   - Keep `packages/analyzer` pure and free of database or queue imports.
   - Write unit and/or integration tests alongside your changes, covering failure paths.
   - Update the relevant spec in `docs/` when changing behavior, schemas, or security controls.
3. Run the verification suite before committing:

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:integration   # requires Docker
```

## Commit messages

This repository enforces [Conventional Commits](https://www.conventionalcommits.org/) via `commitlint`:

```text
type(scope): imperative summary in lowercase, no period, <= 72 chars
```

- **Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`
- **Scopes:** `api`, `worker`, `db`, `github`, `analyzer`, `llm`, `queue`, `shared`, `dashboard`, `infra`, `docs`, `deps`, `security`

Pre-commit hooks run `lint-staged`, `scripts/guard-staged.sh` (blocking `.env`, keys, large files, and build artifacts), and `gitleaks protect --staged`. Never use `--no-verify` to bypass hooks.

## Pull requests

- Open a pull request against `main` using `.github/pull_request_template.md`.
- Keep PRs focused and atomic; ensure all CI checks (`ci.yml` and `security.yml`) pass.
- Never commit secrets, tokens, or un-sanitized webhook/repository data.

## Reporting security issues

Do not open public issues for security vulnerabilities. Follow [`.github/SECURITY.md`](.github/SECURITY.md).

