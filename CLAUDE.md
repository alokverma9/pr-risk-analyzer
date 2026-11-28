@AGENTS.md

# Claude Code notes

- `AGENTS.md` is the single source of truth for conventions, commands and rules. Do not duplicate them here.
- Start every session by reading `TASKS.md` and working only on the first phase that is not ✅.
- Use plan mode for any phase that touches more than three packages, and show the plan before editing.
- Prefer running targeted checks (`pnpm --filter <pkg> test`) while iterating; run the full phase gate before declaring a phase done.
- Keep personal or experimental instructions in `CLAUDE.local.md` (git-excluded), never in this file.
