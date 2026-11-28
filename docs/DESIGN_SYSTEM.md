# Design System (Dashboard)

**Personality:** minimal, precise, developer-tool. Dense but calm, like a good observability UI. Dark theme is the default; light theme is fully supported. No gradients, no decorative illustrations, no emoji in the UI chrome.

Implement these as CSS variables in `apps/dashboard/src/styles/tokens.css` and map them in Tailwind's theme. **Never hard-code hex values in components.**

> Contrast values below are targets. Phase 11 verifies them with `vitest-axe` and a manual check; adjust a token (and note it in [DECISIONS](DECISIONS.md)) if a pairing fails WCAG 2.2 AA.

---

## 1. Color tokens

### Dark theme (default)

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#0B0F14` | App background |
| `--surface` | `#121821` | Cards, tables |
| `--surface-raised` | `#18202B` | Popovers, hovered rows |
| `--border` | `#243041` | Dividers, outlines |
| `--text` | `#E6EAF0` | Primary text |
| `--text-muted` | `#9AA6B8` | Secondary text |
| `--primary` | `#4F46E5` | Primary buttons, active nav |
| `--primary-hover` | `#4338CA` | Hover |
| `--primary-fg` | `#FFFFFF` | Text on primary |
| `--link` | `#A5B4FC` | Links on dark |
| `--focus` | `#93C5FD` | Focus ring (2 px + 2 px offset) |

### Light theme

| Token | Hex |
|---|---|
| `--bg` | `#F7F8FA` |
| `--surface` | `#FFFFFF` |
| `--surface-raised` | `#F1F3F7` |
| `--border` | `#D9DEE7` |
| `--text` | `#0F172A` |
| `--text-muted` | `#475569` |
| `--primary` | `#4F46E5` |
| `--primary-hover` | `#4338CA` |
| `--primary-fg` | `#FFFFFF` |
| `--link` | `#4338CA` |
| `--focus` | `#1D4ED8` |

### Semantic: risk levels (never rely on color alone: always pair with icon + label)

| Level | Dark `fg` | Light `fg` | Tinted bg (dark / light) | Icon (lucide) |
|---|---|---|---|---|
| Low | `#34D399` | `#047857` | `#34D3991A` / `#ECFDF5` | `check-circle` |
| Medium | `#FBBF24` | `#B45309` | `#FBBF241A` / `#FFFBEB` | `alert-circle` |
| High | `#FB923C` | `#C2410C` | `#FB923C1A` / `#FFF7ED` | `alert-triangle` |
| Critical | `#F87171` | `#B91C1C` | `#F871711A` / `#FEF2F2` | `octagon-alert` |

### Semantic: status

| Status | Color token | Icon |
|---|---|---|
| succeeded | `--risk-low` | `check` |
| running | `--link` | `loader` (spins; static under reduced motion) |
| queued | `--text-muted` | `clock` |
| failed | `--risk-critical` | `x-circle` |
| skipped | `--text-muted` | `skip-forward` |
| superseded | `--text-muted` | `layers` |

### Chart series (colorblind-safe, in order)
`#6366F1`, `#14B8A6`, `#F59E0B`, `#EC4899`, `#38BDF8`. Distinguish series additionally via line dash patterns and legend text.

## 2. Typography

| Role | Font | Notes |
|---|---|---|
| UI | Inter Variable (self-hosted via fontsource) | `font-feature-settings: "cv11","ss01"` optional |
| Code, SHAs, file paths, numbers in tables | JetBrains Mono Variable | `font-variant-numeric: tabular-nums` |
| Fallbacks | `ui-sans-serif, system-ui, sans-serif` / `ui-monospace, monospace` | |

| Style | Size / line height | Weight |
|---|---|---|
| Display (page title) | 24 / 32 | 600 |
| H2 (section) | 18 / 28 | 600 |
| H3 (card title) | 15 / 24 | 600 |
| Body | 14 / 22 | 400 |
| Small / meta | 12 / 18 | 400 |
| Mono | 13 / 20 | 400 |
| KPI number | 28 / 36 | 600 (tabular) |

## 3. Spacing, radius, elevation

- **Spacing scale (4 px base):** 4, 8, 12, 16, 24, 32, 48, 64.
- **Page padding:** 16 (mobile), 24 (tablet), 32 (desktop). **Max content width:** 1280.
- **Card padding:** 16-24. **Gap between cards:** 16.
- **Radius:** `--radius-sm 6px` (inputs, badges) · `--radius-md 8px` (buttons, cards) · `--radius-lg 12px` (modals).
- **Elevation:** use borders, not shadows, for structure. Popovers/modals: `0 8px 24px rgba(0,0,0,.35)` (dark) / `0 8px 24px rgba(15,23,42,.12)` (light).

## 4. Components

### Button
| Variant | Style |
|---|---|
| Primary | `--primary` bg, `--primary-fg` text, radius md, height 36 (32 compact), padding 0 16 |
| Secondary | transparent bg, `--border` outline, `--text` |
| Ghost | no border, hover `--surface-raised` |
| Danger | only if a destructive action exists (none in v1) |

States: hover darkens; **focus-visible** 2 px `--focus` ring with 2 px offset; disabled 50% opacity + `aria-disabled`; loading shows spinner and keeps width. Min touch target 40×40 (mobile 44).

### Inputs (date range, select, search)
Height 36, radius sm, 1 px `--border`, bg `--surface`; focus ring as buttons; visible label above (never placeholder-only); error text below in `--risk-critical` with icon and `aria-describedby`.

### Card
`--surface` bg, 1 px `--border`, radius md. Header: H3 + optional muted description + right-aligned actions.

### KPI card
Label (small, muted) → value (KPI style) → delta/sub-label (small). Contains a visually hidden full sentence for screen readers ("Median latency 21 seconds, up 3 percent").

### Table
Sticky header, 40 px rows, mono for ids/SHAs, right-aligned numeric columns, zebra off, row hover `--surface-raised`. Sortable headers are buttons with `aria-sort`. Whole-row links implemented with an anchor in the first cell (not `onClick` on `<tr>`).

### Badges
- **RiskBadge:** tinted bg + fg color + icon + text ("High · 71"). Height 24, radius sm.
- **StatusBadge:** icon + text, neutral bg.

### Charts (Recharts)
Axis text 12 px `--text-muted`; gridlines `--border` at 50%; tooltip uses `--surface-raised`; always include `<figure>` with `<figcaption>` and a "View as table" toggle.

### Toast / inline alerts
Inline alerts preferred (`role="status"` or `role="alert"` for errors). Toasts only for transient success.

### Skeleton
`--surface-raised` blocks matching final layout; shimmer animation disabled under `prefers-reduced-motion`.

## 5. Iconography

`lucide-react`, 16 px inline / 20 px standalone, 1.5 px stroke, `aria-hidden` unless it is the sole label.

## 6. Motion

Durations 120-200 ms, easing `cubic-bezier(.2,.0,.0,1)`. Only opacity/transform transitions. Respect `prefers-reduced-motion: reduce` (disable all non-essential motion). No parallax, no auto-playing animation.

## 7. Layout

- App shell: top bar (logo, repo switcher, theme toggle, user menu) + content. No permanent sidebar in v1.
- Grid: 12-col at ≥1024, 4-col at <1024 with stacked cards.
- Breakpoints: see [UI_UX_GUIDELINES](UI_UX_GUIDELINES.md#1-responsive-behavior).

## 8. Voice for UI text

Plain, specific, neutral. Sentence case. No exclamation marks, no jargon without a tooltip. Copy lives in [CONTENT](CONTENT.md).
