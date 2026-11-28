# UI / UX Guidelines (Dashboard)

Visual tokens: [DESIGN_SYSTEM](DESIGN_SYSTEM.md). Copy: [CONTENT](CONTENT.md). Acceptance: US-19, US-20, US-21 in [USER_STORIES](USER_STORIES.md).

---

## 1. Responsive behavior

| Breakpoint | Min width | Layout |
|---|---|---|
| `sm` | 640 | Single column; tables become horizontally scrollable containers |
| `md` | 768 | 2-column KPI grid |
| `lg` | 1024 | 12-column grid; 4 KPI cards in a row |
| `xl` | 1280 | Content max-width 1280, centered |

- Mobile-first CSS. Test at 360, 768, 1280 widths.
- The page body **never scrolls horizontally**; wide tables/charts scroll inside their own `overflow-x: auto` container with a visible focusable region (`tabindex="0"`, `role="region"`, `aria-label`).
- Tap targets >= 44×44 on touch devices.

## 2. Accessibility (WCAG 2.2 AA is the bar)

- **Semantics first:** landmarks (`header`, `nav`, `main`), one `h1` per page, ordered headings, real `button`/`a` elements.
- **Keyboard:** everything operable by keyboard; logical tab order; visible `:focus-visible`; skip-to-content link; Esc closes popovers; focus returns to trigger.
- **Color:** no information by color alone (risk always has icon + text); contrast >= 4.5:1 text, >= 3:1 UI components and focus indicators.
- **Charts:** `<figure>` + `<figcaption>`; "View as table" toggle exposing the same data; do not rely on hover for information (tooltips also appear on keyboard focus).
- **Forms:** programmatic labels, errors linked with `aria-describedby`, error summary announced with `role="alert"`.
- **Live regions:** loading and result-count changes announced politely (`aria-live="polite"`).
- **Motion:** respect `prefers-reduced-motion`.
- **Zoom/reflow:** usable at 200% zoom and 320 px width.
- **Automation:** `vitest-axe` on every page/state in both themes; zero serious/critical violations is a Phase 11 gate. Manual keyboard + screen-reader smoke test recorded in the PR description.

## 3. Information architecture

```
/login                       Sign in with GitHub
/                            Repositories (overview)
/repos/:repoId               Repository detail (KPIs + charts)
/repos/:repoId/runs          Runs list (filters)
/runs/:runId                 Run detail
*                            Not found
```

Date range and filters live in the **URL search params** (shareable, back-button friendly): `?from=2026-10-29&to=2026-11-28&status=succeeded&level=high`.

## 4. Page specs

### Login
Centered card: app name, one-sentence value statement, "Sign in with GitHub" primary button, link to data-handling statement. No other chrome.

### Repositories
Table (sortable): repo name (link), visibility, runs (30 d), avg risk (RiskBadge), cost (30 d), last run (relative time with absolute in `title`). Search box filters client-side. Empty state: explains installing the App with a link.

### Repository detail
Header: repo name, date-range picker (presets 7/30/90 days + custom).
1. KPI row: **Runs**, **Median end-to-end latency (p50)**, **p95 latency**, **Tokens (in/out)**, **Cost (USD)**, **Avg risk**.
2. Charts (2×2 on desktop): Latency p50/p95 over time · Token spend/cost per day · Risk score trend · Risk distribution (bar, not pie).
3. Recent runs table (10) with "View all runs".

### Runs
Filter bar (status, level), table: PR (#number + title), status, risk, duration, queue wait, cost, time. Cursor-based "Load more" button (no infinite scroll, which harms keyboard users and footers).

### Run detail
1. Header: PR link (opens GitHub in new tab with `rel="noopener noreferrer"`), short SHA (mono, copy button), status, risk badge with score and confidence.
2. Summary (the model's `summary`), "How this was produced" disclosure (model, prompt version, truncated flag).
3. Category cards: architectural, breaking change, test coverage, security-sensitive: score + reasons.
4. **Impacted modules**: grouped by changed file, depth indicator, test files tagged.
5. **Timings**: horizontal stacked bar of stages + table.
6. **LLM usage**: attempts, tokens, cost, latency.
7. If `failed`/`skipped`: prominent alert with the reason and what the user can do.

## 5. States (every data view implements all four)

| State | Pattern |
|---|---|
| Loading | Skeleton matching layout; no spinners for page-level loads; `aria-busy="true"` |
| Empty | Icon-free text block: what this is, why empty, next action |
| Error | Inline alert with plain message, error `requestId`, "Try again" button; keep stale data visible if available |
| Partial | e.g. truncated impact list: visible note "Showing 200 of many; analysis capped" |

Errors never show raw exceptions. `401` → redirect to `/login` preserving the intended path.

## 6. Interaction rules

- Optimistic UI is not needed (read-only app).
- TanStack Query: `staleTime` 30 s, retry network errors 2×, no retry on 4xx; show "Updated 12 s ago" with manual refresh.
- Numbers: use `Intl.NumberFormat` and `Intl.DateTimeFormat`; durations as `1.2 s` / `1 m 5 s`; tokens with thousands separators; USD to 4 decimals under $1, 2 decimals otherwise.
- Time: display in the user's locale/time zone; store/transport UTC.
- Theme: follows `prefers-color-scheme` by default, user toggle persisted in `localStorage` (try/catch guarded).
- Links to GitHub open in a new tab; internal navigation is client-side routing with proper focus management (move focus to `h1` on route change).

## 7. Performance budget

- Initial JS <= 200 KB gzip; route-level code splitting; charts lazy-loaded.
- Fonts self-hosted, `font-display: swap`, subset to Latin.
- LCP < 2.5 s on a mid-range laptop over fast 3G emulation for the repos page with seeded data.

## 8. Content security

No inline scripts/styles that require `unsafe-inline`; no third-party scripts, fonts or analytics. Render all model-generated text as **plain text or sanitized Markdown** (never `dangerouslySetInnerHTML` with unsanitized input).
