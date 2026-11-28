# AGENTS.md: Instructions for AI coding agents

You are building **PR Risk Analyzer**, a production-grade, public portfolio project. Read this file fully at the start of **every** session.

## 1. Read order (every session)

1. `TASKS.md` (local file): find the first phase that is not ✅. That is the **only** phase you work on.
2. `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/TECH_STACK.md` (skim if already known).
3. Docs relevant to the current phase (the phase block in `TASKS.md` lists them under **Specs**).
4. `docs/DECISIONS.md` for prior choices; `docs/SECURITY.md` for controls tagged with your phase.

If a spec is ambiguous or contradicts another, **stop and ask the owner**; do not guess. After the owner answers, record the outcome in `docs/DECISIONS.md`.

## 2. Phase protocol (strict)

```
1. Create branch from latest main:      git switch -c phase-NN/<slug>
2. Mark the phase 🟦 in TASKS.md
3. Implement tasks IN ORDER. After each task: run its verification, tick it [x] in TASKS.md
4. Commit in small atomic units (see "Commits")
5. Run the phase gate (all commands listed in the phase block)
6. Allowlist check: git status --short; git diff --cached --name-only must match the phase's "Files to commit"
7. Mark the phase ✅ in TASKS.md, write a 5-line summary under the phase ("Done / Deviations / Follow-ups")
8. STOP. Report to the owner. Do not start the next phase until told to.
```

Never skip, merge or reorder phases. Never work on two phases at once. If you finish early, stop.

## 3. Commands

Defined in Phase 0/1 and kept stable. Never invent new top-level scripts without documenting them here.

| Command | Purpose |
|---|---|
| `corepack enable && pnpm install` | Install deps (CI uses `--frozen-lockfile`) |
| `pnpm dev:infra` | Start local Postgres + Redis (Docker) |
| `pnpm dev` | Run api + worker (+ dashboard once it exists) |
| `pnpm build` | Build all packages and apps |
| `pnpm lint` / `pnpm lint:fix` | ESLint |
| `pnpm format` / `pnpm format:check` | Prettier |
| `pnpm typecheck` | `tsc -b` across the workspace |
| `pnpm test` | Unit tests |
| `pnpm test:integration` | Integration tests (needs Docker) |
| `pnpm test:coverage` | Coverage with thresholds |
| `pnpm db:generate` / `db:migrate` / `db:seed` | Prisma |
| `pnpm eval` | Manual LLM evaluation (live key, never in CI) |

## 4. Coding conventions

**TypeScript**
- `strict`, `noUncheckedIndexedAccess`, ESM. **No `any`**, no `@ts-ignore` (use `@ts-expect-error` with a reason comment only when unavoidable).
- Named exports only (no default exports) except where a framework requires one.
- Explicit return types on exported functions. Prefer `type` for data shapes, `interface` for extensible contracts.
- Use `unknown` + zod parsing at every boundary (HTTP, queue, env, GitHub/LLM responses).
- Prefer pure functions; isolate I/O at the edges; inject dependencies (db, redis, github, clock, logger) via parameters so tests can substitute them.
- Errors: throw subclasses of `AppError` (`code`, `httpStatus`, `retryable`). Never swallow errors; never throw strings.
- Async: no floating promises (lint enforced); always await or `void` with a comment.
- No `console.*`; use the shared `logger` with structured fields.
- No magic numbers: constants in `packages/shared/src/constants.ts` or config.

**Naming**
- Files: `kebab-case.ts`. Tests: `name.test.ts` / `name.int.test.ts`.
- Types/classes `PascalCase`; functions/variables `camelCase`; constants `SCREAMING_SNAKE_CASE`; DB columns `snake_case`; env vars `SCREAMING_SNAKE_CASE`.
- Boolean names read as questions: `isDraft`, `hasMarker`.
- Packages import via workspace names `@pra/shared`, `@pra/db`, `@pra/queue`, `@pra/github`, `@pra/analyzer`, `@pra/llm`.

**Structure**
- Follow `docs/ARCHITECTURE.md` folder layout and dependency rules exactly. `packages/analyzer` must not import DB/queue code.
- One responsibility per file; keep files under ~300 lines; split when larger.
- Comments explain **why**, not what. Public functions get a short TSDoc. No commented-out code, no TODOs without an issue reference or a `TASKS.md` follow-up.

**Dashboard**
- Tokens only from `docs/DESIGN_SYSTEM.md`; copy only from `docs/CONTENT.md`; behavior per `docs/UI_UX_GUIDELINES.md`.

## 5. Always do

- Verify package versions with `npm view` before installing; record pinned versions in `docs/TECH_STACK.md`.
- Write tests **with** the code (same commit or immediately preceding); cover failure paths, not just the happy path.
- Validate all external input with zod. Verify the webhook signature before parsing.
- Keep secrets out of code, logs, tests and fixtures; use `.env.example` placeholders.
- Update the relevant spec (`API_SPEC`, `DATABASE_SCHEMA`, `SECURITY` status column, etc.) in the **same commit** as the change it describes.
- Tick the matching rows in the `docs/SECURITY.md` status column when you implement and verify a control (with a link to the test).
- Run lint, typecheck and tests before every commit that touches code.
- Log decisions that deviate from or extend the specs in `docs/DECISIONS.md`.

## 6. Never do

- Never run `git add .`, `git add -A` or `git commit -a`. **Stage explicit paths only.**
- Never commit: `.env*` (except `.env.example`), `*.pem`, `*.key`, `TASKS.md`, `GIT_WORKFLOW.md`, `CLAUDE.local.md`, `scratch/`, `*.log`, `node_modules`, `dist`, `coverage`, local databases, editor files.
- Never push, force-push, rewrite history, create tags/releases, or touch remotes. **The owner pushes.**
- Never use `--no-verify` to bypass hooks.
- Never execute code from analyzed repositories or PR content.
- Never call live GitHub or LLM APIs from automated tests or CI.
- Never put real secrets, tokens or personal data anywhere (even in tests or docs).
- Never add a dependency not in `docs/TECH_STACK.md` without logging an ADR first.
- Never disable lint/type rules or lower coverage thresholds to make a check pass.
- Never use `localStorage`/`sessionStorage` for anything sensitive (dashboard).
- Never create cloud resources or deploy unless the owner explicitly asks (see `docs/DEPLOYMENT.md`).
- Never fabricate results (benchmarks, coverage numbers, test outcomes). Record real output only.

## 7. Commits (summary; full rules in `GIT_WORKFLOW.md`)

- Conventional Commits: `type(scope): imperative summary` (<= 72 chars, lowercase, no period).
- Types: `feat fix docs test refactor perf build ci chore`. Scopes: `api worker db github analyzer llm queue shared dashboard infra docs deps security`.
- Atomic: each commit builds and passes tests on its own, and contains one logical change with its tests and doc updates.
- Body (when non-trivial) explains **why** and tradeoffs, wrapped at 72 columns. Footer: `Refs: US-02` where relevant.
- Suggested commit messages appear in each phase block. Adapt them to what you actually did.
- Make commits **only if the owner has asked you to commit**; otherwise leave changes staged and described, and stop at step 6 of the phase protocol.

## 8. Definition of done (per phase)

- [ ] All tasks ticked in `TASKS.md`
- [ ] Phase gate commands pass (lint, typecheck, unit, integration, plus phase-specific checks)
- [ ] New/changed behavior covered by tests tied to user-story acceptance criteria
- [ ] No new `any`, lint disables, or skipped tests
- [ ] Specs updated (API, schema, security status, tech-stack pins, decisions)
- [ ] Staged files exactly match the phase allowlist; no secrets (gitleaks clean)
- [ ] CI would pass (run the same commands as `.github/workflows/ci.yml`)
- [ ] Summary written under the phase in `TASKS.md`

## 9. Ask the owner before

- Changing the stack, a spec's behavior, or a security control.
- Anything that spends money (API keys with usage, cloud resources).
- Registering the GitHub App, adding secrets, pushing, tagging, releasing, or deploying (these are owner actions; you provide step-by-step instructions).
- Adding a non-trivial dependency not listed in `docs/TECH_STACK.md`.

## 10. Owner-only manual steps (marked `[OWNER]` in TASKS.md)

Registering GitHub Apps, creating the GitHub repo, setting branch protection, creating tokens/keys, `git push`, tags, releases, deployment, and adding repository secrets. When a phase needs one, output exact instructions, then continue with everything that does not depend on it.
