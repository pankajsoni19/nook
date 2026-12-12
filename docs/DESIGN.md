# Nook design system, as built

This document describes Nook's interface rules as they are in the code on 2026-12-12 (v0.60.1). It collects rules that are otherwise spread across CSS files, decision logs in `docs/plan/`, and tests. Every value comes from a file in this repository, and every rule names its source: a file, a decision id (`D472`), a test, or a commit. Measured counts are approximate and say how they were taken. Where something is undecided, the document says so instead of choosing.

## 1. Purpose, and how to use this document

**Who reads it.** Anyone changing the interface: an agent working from a brief, a reviewer checking a change, a human designer who wants the whole picture without reading about 150 interface decisions.

**When.** Before building a new screen or component, before changing a shared style, and when reviewing screenshots.

**Status of a rule.** A rule written here is binding unless a later decision revises it. The decision logs remain the record of *why*. This file is the index of *what*. If this file and the code disagree, the code is the truth about current behaviour (`DEVELOPMENT_PLAN.md`, "Rules for implementers"), and the disagreement is a bug in one of them.

**Changing a rule.** Make all three changes in the same commit:

1. Record a decision with a new id in the plan of record for the area (`docs/plan/BACKLOG_DECISIONS.md` for cross-cutting work, or the module's own plan).
2. Update the rule here.
3. Add or update the test that enforces it, or say in section 21 that nothing enforces it.

**What this document does not cover.** Each module's own screens (see its plan), the report theme in full (`docs/plan/REPORT_THEME.md`), and the URL and history model beyond what dialogs need (`docs/ARCHITECTURE.md`, "URL routing and history").

## 2. Principles

These are the principles the repository or the operator's recorded corrections actually state. Each has a source.

1. **One way to do each thing.** Use the shared components in `src/ui/` and do not restyle them per module. A second implementation of a picker, chip, timeline or progress bar is a review blocker (`docs/plan/WORKSPACE_MODULES.md` §E.1.1, D830).
2. **Never the browser's default control.** Every dropdown is the app's own accessible component, and there is no native `<select>`, `confirm`, `alert` or `prompt` (D91, `tests/noNativeSelect.test.ts`). Forms set `noValidate`, so the browser never shows its own validation bubble (`src/ui/FormError.tsx`).
3. **The phone's Back closes what you just opened.** Every view, panel, sheet and item can be reached and unwound with Back and Forward, and Back never leaves Nook before Home at the first entry (`DEVELOPMENT_PLAN.md` operator rule 2026-09-25, D69, D478, D479).
4. **Mobile first, at 390 px, with 44 px targets** (`DEVELOPMENT_PLAN.md`, D69).
5. **References over adjectives.** Features are specified by naming a product to match, not by adjectives. In the record: "Linear-style status icons, as the operator asked" (D629), a "Linear-style filter bar" (`docs/plan/WAVE_13_TASK_CARD_UX.md` goal 10), the Slack parity ranking for Messages (D1519), and the "Outline-like block editor" (`docs/ARCHITECTURE.md`, "Apps").
6. **Group by what the person needs now.** Today was regrouped into Today, Recent work and Housekeeping after the operator said the dashboard looked like "random tiles" (commit `febdc906`, 2026-09-27).
7. **Space goes to what deserves it.** The Bin is not a launcher item (D50, commit `00e0999b`) and later moved into Settings (commit `589a2749`). Home's app tiles show only on phones, because the sidebar is the launcher on a computer (D1275).
8. **Content first, chrome quiet.** Lists are dense rows (34–40 px). Each screen has one primary action (amber, filled), and secondary actions go in the ⋯ menu (§E.1.2).
9. **Every list has an empty state** of one sentence and at most one action (§E.1.3, `src/ui/EmptyState.tsx`).
10. **Colour is never the only signal.** Status tones always come with an icon and words (§E.1.7, §E.1.9, D838).
11. **Plain words.** "Check in", "Log time", "Book"; never "entity" or "record type" (§E.1.6).
12. **A shared-style change leaves other screens identical.** Check this with `scripts/buttonMetrics.ts` diff plus lint (`TODO.md`, "Standing rules for agent briefs"; commit `bf315fad`).
13. **Screens built earlier stay as they are** unless the operator asks for a change (`TODO.md` "Watch", operator 2026-10-22).
14. **UI is validated from screenshots that people open,** at 1585, 1280 and 390 px, and covered by unit tests (D1521).

**Open: principles nobody has decided.**

- Whether new screens should copy the reports button spec, or each module's older siblings (section 7).
- How much density is too much. §E.1.2 gives row heights for lists only.
- How hierarchy is shown on a page: heading sizes, section spacing, when to use a card versus a plain list. Nothing states this.
- Whether a light theme is a goal (section 18).
- Accessibility targets beyond 44 px and colour-plus-icon (section 17).

## 3. Colour

The app is dark only. `:root` sets `color-scheme: dark` (`src/styles.css`). Nothing in `src/` sets a `data-theme` attribute on the root (checked by grep), so the light rules that do exist (section 18) never apply inside the signed-in app.

### Base tokens (`src/styles.css`, first `:root` block)

| Token | Value | Used for (from the rules that read it) | `var()` uses |
| --- | --- | --- | --- |
| (root) `background` | `#09090a` | Document background | — |
| (root) `color` | `#f5f5f4` | Default text | — |
| `--bg` | `#09090a` | Page plane: `.workspace`, `.app-frame` | about 7 |
| `--panel` | `#111113` | Card and panel surface. It is also the report card surface (`docs/plan/REPORT_THEME.md`). | about 19 |
| `--panel-raised` | `#18181b` | Raised surface (role access, report editing) | about 6 |
| `--panel-hover` | `#202024` | Hover background of icon buttons and sidebar rows | about 38 |
| `--border` | `#29292d` | Hairline borders and dividers | about 57 |
| `--muted` | `#929299` | Secondary text | about 64 |
| `--yellow` | `#f6c453` | The accent: primary and action buttons, focus ring, active nav icon, badges | about 230 |
| `--yellow-strong` | `#ffd369` | Accent hover, active sidebar label | about 16 |
| `--yellow-dim` | `#5a4315` | Accent borders on selected items, blockquote rule | about 5 |
| `--red` | `#fb7185` | Danger accent | about 18 |

The `var()` counts come from a grep over all 73 CSS files in `src/`.

### Field tokens (`src/styles.css`, second `:root` block)

| Token | Value | Used for |
| --- | --- | --- |
| `--field-border` | `#38383d` | Resting border of a field |
| `--field-bg` | `#0b0b0d` | Field background |
| `--field-radius` | `10px` | Field radius |
| `--field-font-size` | `.9rem` | Field text size |
| `--field-focus` | `#c9a14a` | Focused field border |
| `--field-ring` | `0 0 0 3px rgb(246 196 83 / 18%)` | Focused field ring |

### Status tones (`src/ui/workspace.css` `:root`)

There are six tones: `success`, `warning`, `danger`, `info`, `accent` and `neutral`, named in `shared/tones.ts`. Each tone has four tokens: text, border, fill and a quiet background. Components set `data-tone` and never a colour (`src/ui/tone.ts`, D838).

| Tone | Text | Border | Fill | Background |
| --- | --- | --- | --- | --- |
| success | `#8fd19e` | `#2f5a3a` | `#5fbf7a` | `#17251b` |
| warning | `#e2c46c` | `#5a4b25` | `#f6c453` | `#26211a` |
| danger | `#fda4af` | `#6b2f37` | `#fb7185` | `#2b1a1d` |
| info | `#9cc0ff` | `#2c4466` | `#7aa7f0` | `#1a2130` |
| accent | `#f5cf79` | `#6b572c` | `#f6c453` | `#2b261b` |
| neutral | `#b8b8be` | `#34343a` | `#8d8d94` | `#1c1c1f` |

§E.1.7 names the tones `good`, `warn`, `bad`, `info` and `neutral`. The code uses the names above, and D838 records the code's names.

### Where modules extend the tokens

| File | What it defines |
| --- | --- |
| `src/shell/sidebar.css` | `--sidebar-width` (240 px, or 56 px in the rail) on `.app-frame` |
| `src/ui/toasts.css` | `--toast-offset-bottom` (28 px; on phones `calc(74px + env(safe-area-inset-bottom))`) and `--toast-offset-side` (14 px) |
| `src/update/update.css` | `--update-notice-bottom`: the toast offset plus 72 px |
| `src/inbox/inbox.css` | On phones with an Inbox detail open, a 76 px toast offset |
| `src/tasks/timeline.css` | About 40 `--tl-*` tokens for the timeline in dark, plus a light set under `:root[data-theme="light"]` that nothing activates |
| `src/reports/reportView.css`, `src/reports/reportEdit.css` | `--rt-*` and `--report-*` tokens. The `--rt-*` values come from `reportCssVariables()` in `shared/reportTheme.ts`. |
| `src/public/public.css` | `--public-*`, the light theme of public pages (section 18) |
| `src/ui/questions/questions.css`, `src/ui/live/live.css`, `src/bookings/slots.css`, `src/forms/forms.css`, `src/calendar/calendar.css`, `src/townhall/townhall.css`, `src/chat/markdown/markdown.css` | Local custom properties, scoped to their own components |

### Hard-coded colours (measured)

A grep over the 73 CSS files in `src/` on this commit found:

- About 4,640 hex colour literals. About 200 of them are custom-property definitions. The rest are written directly into rules.
- About 660 distinct hex values.
- About 170 `rgb()`/`rgba()` literals.
- About 1,480 `var(--…)` uses of any kind.
- The token values are often written as literals instead of through the token: `#111113` (`--panel`) appears about 64 times and `#29292d` (`--border`) about 63 times.
- The most common literals have no token: `#8d8d94` (about 214), `#ededee` (about 174) and `#85858c` (about 128).

In practice, colour is mostly hard-coded greys that sit close to the tokens. Nothing checks that new CSS uses tokens.

### Contrast

**Tested:**

- Public pages: every text pair is at least 4.5:1 and the accent at least 3:1, in light and dark (`tests/workspaceUi.test.tsx`, "public pages").
- The report palette's checks (`tests/reportTheme.test.ts`, `tests/support/paletteCheck.ts`).
- Task tag colours: text is at least 4.5:1 on its fill and on the card (`tests/tasksTagColours.test.tsx`).

**Not tested:** the app's own text and border pairs. For this document I computed a few with the WCAG formula; no test does this.

| Pair | Ratio |
| --- | --- |
| `--muted` on `--panel` | 6.1:1 |
| `#85858c` on `--panel` | 5.2:1 |
| `#74747c` (`.security-note`) on `--panel` | 4.1:1, under 4.5:1 for small text |
| `#6f6f76` (`.folder-copy small`, .66rem) on `#0c0c0e` | 3.9:1, under 4.5:1 |
| `--field-border` on `--field-bg` | 1.7:1, under the 3:1 WCAG asks of a field's boundary |
| Button label `#281f0b` on `--yellow` | 10:1 |

## 4. Typography

**Families.**

- Sans: `Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif` on `:root` (`src/styles.css`). The same stack is repeated in `src/public/public.css`. No `@font-face` and no font package exist in the repo, so Inter shows only where it is installed on the device. Everywhere else the system sans is used.
- Monospace: there is no single stack. Four are in use:
  - `ui-monospace, SFMono-Regular, Menlo, monospace` (about 19 uses)
  - `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` (about 15)
  - `"SFMono-Regular", Consolas, monospace` (about 6, for example `.diff-view` in `src/styles.css`)
  - `var(--font-mono, ui-monospace, monospace)` in `src/reports/metrics.css`, where `--font-mono` is never defined
- Serif: one use, `ui-serif, Georgia, Cambria, serif`.
- Fields: monospace only where it is deliberate, namely secret values, the address allowlist, the agent prompt and a vault slug (comment above the field tokens in `src/styles.css`).

**Sizes.** There is no type scale. The CSS has about 98 distinct `font-size` values. The ten most used are all between `.72rem` and `.9rem`:

| Size | Approx. uses |
| --- | --- |
| `.8rem` | 228 |
| `.84rem` | 216 |
| `.86rem` | 152 |
| `.82rem` | 148 |
| `.78rem` | 135 |
| `.76rem` | 115 |
| `.72rem` | 114 |
| `.74rem` | 105 |
| `.9rem` | 98 |
| `.88rem` | 89 |

Steps of `.02rem` sit side by side, so in effect sizes are chosen by eye per rule. The few written rules:

- Controls are `.84rem` (`docs/plan/WORKSPACE_MODULES.md` §E intro, D472).
- Field text is `.9rem` (`--field-font-size`).
- Settings dialog labels are `.72rem`, weight 700, letter-spacing `.08em`, uppercase, in `#8d8d94` (`src/styles.css`).
- Eyebrows are `.72rem`, 700, `.12em`, uppercase, in `--yellow` (`.eyebrow`).
- Field errors are `.78rem` in `#fda4af`.
- Reports have their own scale: title 20/600, block title 14/600, body 13, axis 10–11, KPI 26/600 (`docs/plan/REPORT_THEME.md`).

**Weights.** Approximate uses: 600 (213), 650 (186), 700 (141), 500 (44), 750 (40), 400 (27), 800 (14) and 550 (11). The button spec uses 650 (D472). The base `.primary-button` uses 750.

**Figures.** Use tabular figures for durations, money and progress, and always show units (§E.1.8). In reports, `tabular-nums` is used only in table columns and on axis ticks (`docs/plan/REPORT_THEME.md`).

## 5. Spacing, radii, borders, shadows

There is no defined spacing scale, radius scale, shadow scale or z-index scale. The values below are what the CSS uses most, counted by grep.

| Property | Most common values (approx. uses) | Distinct values |
| --- | --- | --- |
| `gap` | 8px (530), 6px (491), 10px (262), 4px (182), 2px (145), 12px (132), 14px (72) | about 63 |
| `padding` | `0` (303), `0 12px` (116), `10px 12px` (76), `0 10px` (70), `0 14px` (69), `0 16px` (36) | about 478 |
| `border-radius` | 10px (223), 12px (160), 8px (144), 999px (135), 9px (82), 6px (51), 50% (48), 14px (46) | about 39 |
| `box-shadow` | `var(--field-ring)` (23), `0 18px 50px rgb(0 0 0 / 55%)` (9), `0 24px 70px rgb(0 0 0 / 60%)` (5) | about 83 |
| `z-index` | 1, 2, 60, 5, 41, 4, 20, 120, 30 … | no scale |

What is written down:

- Radii are 8–10 px (`docs/plan/WORKSPACE_MODULES.md` §E). Fields use 10 px (`--field-radius`). Spec'd buttons use 10 px (D472). The base `.secondary-button` uses 9 px. Dialogs use 16 px (`.file-dialog` in `src/files/files.css`). Public cards use 12 px (§E.6).
- Borders are 1 px solid. The most common colours are `#29292d` (also `--border`), `#242428` and `#2c2c31`.
- Report layout uses 10 px gutters, 12–14 px card padding and a 10 px card radius (`docs/plan/REPORT_THEME.md`).
- Stacking: avatar stacks are their own stacking context, and their z-index rules are scoped to the stack (D1705).

## 6. Layout and breakpoints

### The shell

One app frame and one sidebar surround every signed-in page (D1270, `src/shell/AppFrame.tsx`, `src/shell/AppSidebar.tsx`, `src/shell/sidebar.css`). The sidebar has three states (D1271, `src/shell/useSidebarState.ts`):

| Width | Sidebar |
| --- | --- |
| 1280 px and up | Expanded, 240 px (`EXPANDED_MIN = 1280`) |
| 761–1279 px | Rail, 56 px |
| 760 px and under | A drawer behind ☰, `min(300px, 86vw)` wide (`PHONE_MAX = 760`) |

The person's choice of expanded or rail overrides the window width on computer-sized windows (D1271).

- Sidebar rows are 30 px (29 px in the rail) so that 16 apps fit a 900 px window (D1279). In the drawer they are 44 px (D1728).
- The page header is one row of 52 px, or 56 px on phones (D1273, `src/shell/PageHeader.tsx`). A module home's title row is that header (D1274).
- The frame never scrolls; each page scrolls itself (`src/shell/sidebar.css` header comment).

### Panel widths in use

| Surface | Width | Source |
| --- | --- | --- |
| Notes list in the frame | 320 px (280 px at 761–1020 px) | `src/shell/sidebar.css` |
| Files preview | `clamp(380px, 42vw, 640px)`; rail 230 px | `src/files/files.css` |
| Tasks board column | 280 px | `docs/ARCHITECTURE.md`, "Apps" |
| Report side panels | full height, `clamp(480px, 40vw, 720px)` from 1024 px | D476 |
| Report Inspect | `min(1100px, 92vw)` × 88vh | D476 |
| Default dialog (`.file-dialog`) | `min(460px, calc(100vw - 32px))`, up to 640 px tall | `src/files/files.css` |
| Picker sheet | `min(620px, …)` × `min(720px, …)` | `src/ui/pickerSheet.css` |
| Quick-create sheets | at most 560 px on a computer, full screen on phones | §E.4 |
| Messages thread pane | at least 440 px; it overlays the timeline when three panes do not fit | D1517 |
| Detail page fields column | at most 360 px, beside a timeline from 1280 px | §E.4 |
| Public pages | 640 px (forms), 880 px (booking) | §E.6 |

### Breakpoints actually used

These counts come from a grep of `@media` and `@container` over `src/**/*.css`. The TypeScript code uses only 760 and 761 (15 uses).

| Query | Approx. uses | Meaning |
| --- | --- | --- |
| `(max-width: 760px)` | 175 | The phone layout: panels in sequence, sheets, bottom bars |
| `(min-width: 761px)` | 47 | Computer only |
| `(max-width: 760px), (pointer: coarse)` | 6 | Touch sizes, including tablets (D472) |
| `(pointer: coarse)` (alone or with 761 px) | 6 | Touch targets wider than a phone |
| `(min-width: 1280px)` | 4 | Expanded sidebar; detail panes (§E.2) |
| `(min-width: 1100px)` / `(max-width: 1100px)` / `(max-width: 1099px)` | 7 / 2 / 1 | Module-specific wide layouts |
| `(max-width: 1020px) and (min-width: 761px)` | 4 | Narrow computer (Notes list 280 px) |
| `(min-width: 1024px)`, `(max-width: 1023px)`, `(max-width: 767px)` | 3, 1, 3 | The report grid (12 / 6 / 1 columns) |
| `(max-width: 560px)` | 5 | Small phone adjustments |
| Others: 1370, 1180, 1025, 1000, 900, 720, 640, 600, 520, 430, 420 | 1–3 each | One-off |
| `(hover: none)`, `(hover: hover) and (pointer: fine)` | 3, 1 | Hover-only affordances (D1285 flyout) |
| `@container msg-app` 1099 / 1011 / 779 | 3 | Messages panes |
| `@container msg-composer`, `msg-edit` (max 479 px) | 3 | The narrow message box: tools on a row under the text, a format row of two lines of five (D1623) |
| `@container report-view` 768 / 1024, `report-kpi` 240 / 220 | 4 | The report grid and KPI tiles |

**The three QA widths** (`TODO.md`, "Standing rules for agent briefs"; D1521):

- 1585 px: a large computer screen, with the expanded sidebar and room to spare.
- 1280 px: the smallest width with the expanded sidebar.
- 390 px: a phone, the drawer layout.

The button lint measures at 390 and 1280 px only (`scripts/buttonMetrics.ts`). Nothing is checked at the rail widths (761–1279 px) as a matter of routine.

**Phone layout rules.**

- At 375 px toolbars are two rows with nothing hidden. There is no sideways scroll except kanban columns, timesheets and the one-row section strip (§E.1.5, D1286).
- No split panes on phones; list to detail is a route (§E.4).
- A board shows one column at a time on a scroll-snap track (`docs/ARCHITECTURE.md`, "Apps").

## 7. Buttons

### The written spec (D472)

| Property | Value |
| --- | --- |
| Classes | `.primary-button`, `.secondary-button`, `.danger-button` |
| Height | 40 px; 44 px at ≤ 760 px or on a coarse pointer |
| Side padding | 14 px |
| Text | `.84rem`, weight 650, one line (`white-space: nowrap`) |
| Icon | 16 px, 8 px from the label |
| Radius | 10 px |
| Disabled | flat grey (`#1a1a1d` background, `#6c6c73` text, `opacity: 1`), never a dimmed colour |
| Busy | `aria-busy="true"` keeps the colour, with a progress cursor |
| Focus | `2px solid var(--yellow)`, offset 2 px |
| Icon only | `.icon-only`: square (40 or 44 px) and must have an `aria-label` |
| Sheet footers | text buttons at least 64 px wide |

**Where it applies today: reports only.** The selector is `:is(.reports-app, .reports-dialog, .report-sources)`, which covers the reports pages, every reports dialog and Settings → Report data sources (`src/styles.css`). This is deliberate.

- An app-wide version (commit `d51ecd3c`) moved 126 buttons on screens outside reports and was scoped back within the hour (commit `bf315fad`).
- The operator ruled on 2026-10-22 that screens built earlier stay exactly as they are (`TODO.md`, "Watch").

### Older screens

Outside reports the base rules apply as they were:

| Class | Base rule | Source |
| --- | --- | --- |
| `.primary-button` | yellow, `#281f0b` text, 750 weight, 10 px radius. The 46 px height and 4 px top margin are for the full-width sign-in form. | `src/styles.css` |
| `.secondary-button` | `#212125` background, `#3a3a3f` border, `#e1e1e3` text, 9 px radius; no height of its own | `src/styles.css` |
| `.danger-button` | `#3a1d22` background, `#6a3039` border, `#ffc2ca` text | `src/files/files.css` |
| `.action-button` | 44 px, `.84rem`/650, 16 px icon, 16 px side padding. The "New …"/"Add …" button in a Settings section header and dialog footers; `.secondary` is the grey variant. | `src/styles.css`, commit `042d700d` |
| `.icon-button` | 36 × 36 px, 9 px radius, transparent | `src/styles.css` |
| `.ui-small-button` | 32 px (44 px on phones), 10 px sides, `.8rem`/600, 14 px icon; the compact button in about 60 places | `src/ui/workspace.css` |

Two global additions apply outside reports:

- An unpadded shared button gets `padding-inline: 14px` (D472).
- A button that starts with an icon lays the icon and label out on one line (`src/styles.css`, v0.29 L3).

Many contexts set their own heights and paddings on top. For example, Security's buttons are 42 px with 13 px sides, and the API key and MCP config buttons are 38 px with 12 px sides (`src/styles.css`).

Measured use in `className` strings: `secondary-button` about 544, `primary-button` 218, `icon-button` 279, `action-button` 104, `ui-small-button` 62, `danger-button` 14.

### The button lint

`scripts/buttonMetrics.ts lint` runs against a running instance at 390 and 1280 px over 35 default screens. It flags:

- a label that overflows, is clipped or wraps
- side padding under 12 px
- a text button narrower than 64 px
- a target under 44 px at 390 px

The limits are in `LINT_LIMITS`. Intentional exceptions live in `scripts/buttonLint.allow.json`, which has 97 entries, each with a reason. A `"*"` entry that names only shared button classes is refused (D1710). The default screens include no Bookings page and no open chat (`TODO.md`).

## 8. Form fields

- **The one field look** (commit `042d700d`, `src/styles.css`): `--field-border`, `--field-bg`, a 10 px radius, `.9rem` text, 44 px inputs and 12 px side padding. Focus is one treatment: the accent border plus one soft ring, with no outline on top. It is scoped to the Settings dialogs and forms: `.keys-input`, `.team-field`, `.file-dialog-form`, `.vault-form`, `.agents-form`, and the Select and Combobox triggers inside `.keys-dialog`, `.team-dialog`, `.file-dialog` and `.agents-form`. Fields elsewhere have their own rules. For example, sign-in inputs are 46 px with an 11 px radius and a `#35353a` border.
- **Labels in Settings dialogs** are small, uppercase and letter-spaced (section 4). Hints, errors and values inside a label keep normal case.
- **Validation.** Forms set `noValidate`, and the app says what is missing in a `FormError` line (`src/ui/FormError.tsx`). That line is an alert and scrolls into view when it changes. A field's own problem goes under it in `.field-error` (`.78rem`, `#fda4af`; A4).
  - Measured: 112 of 114 `<form` tags in `src/` carry `noValidate`. The two without are in `src/vault/VaultDialogs.tsx` and `src/tasks/BoardCalendar.tsx`. I did not check whether their inputs can trigger a browser bubble.
- **Units.** Durations, money and schedules use the shared inputs `DurationInput`, `MoneyInput` and `SchedulePicker` (D838, section 10).
- **Not enforced.** No test pins the field tokens across forms; only `tests/emojiPicker.test.tsx` reads them for one trigger.

## 9. Dropdowns, menus and pickers

- **Dropdowns** are `Select` (select-only) or `Combobox` (editable, single or multiple, with chips), both in `src/ui/` (D91, D114).
  - On a computer: a popup placed against the trigger. It flips above when room is short (`src/ui/popoverPosition.ts`) and is rendered in the owner's subtree, not a portal, so a host dialog's focus trap still covers it (`src/ui/Listbox.tsx`).
  - At ≤ 760 px: a bottom sheet with 44 px rows that is its own history layer.
  - Keyboard: type-ahead and arrow keys, following the ARIA authoring patterns for combobox.
  - Enforced: no native `<select>` outside `src/ui/`, with an empty allowlist (`tests/noNativeSelect.test.ts`). Behaviour is covered in `tests/uiSelect.test.tsx` and `tests/uiSelectPopupWidth.test.tsx`.
- **The ⋯ menu** is `MoreMenu` (`src/ui/MoreMenu.tsx`), for a screen's secondary actions (§E.1.2). Arrow keys, Home and End move; Escape and a click outside close it and return focus to the button. Rows are 36 px (44 px on phones).
  - Messages has its own menu (`src/messages/Menu.tsx`), which shows a "Loading…" row while its list loads (`TODO.md`, MSG-J).
- **Pickers** follow the same family: a popover on a computer and a bottom sheet on a phone, both history layers.
  - Examples: `EmojiPicker`, `ReactionPicker` (44 px cells), the mention list (`src/ui/mentions/`), the people picker (`src/ui/people/People.tsx`) and the link picker (`src/ui/links/WorkLinks.tsx`).
  - Larger picker sheets are a dialog on a computer and full screen at 390 px (`src/ui/pickerSheet.css`).
  - The editor's `:`, @ and `/` lists are history layers that Back closes and Forward never reopens (D1766).
- **Confirms** are `useConfirm` (`src/ui/useConfirm.tsx`), never the browser's `confirm` (D91, `tests/useConfirm.test.tsx`).

## 10. Component inventory

Use these before writing anything new (D830). The list is not exhaustive; `src/ui/` has more.

| Component | Path | What it is for | Use it instead of… |
| --- | --- | --- | --- |
| `Select` | `src/ui/Select.tsx` | Choose one value from a list | a native `<select>` or a custom popup |
| `Combobox` | `src/ui/Combobox.tsx` | Type to search; one or many values with chips; optional "Create" row | a search-plus-list widget |
| `DropdownSurface`, `Listbox` | `src/ui/Listbox.tsx` | The popup or sheet under Select, Combobox and the pickers | a new popover or sheet shell |
| `MoreMenu` | `src/ui/MoreMenu.tsx` | The ⋯ menu of secondary actions | a row of rarely used buttons |
| `ModalDialog` | `src/files/Dialog.tsx` | The app's modal: focus trap, Escape, a `sheet` variant that is full screen on phones | a hand-built dialog |
| `useConfirm` | `src/ui/useConfirm.tsx` | An awaitable confirm that is a history layer | `window.confirm` |
| `useHistoryDialogGuard`, `holdTransientLayer` | `src/ui/useHistoryDialogGuard.ts` | Make a dialog, sheet or list a history layer | your own `popstate` handling |
| `useLeaveGuard` | `src/ui/useLeaveGuard.ts` | Ask before leaving a page that holds something unsaved | `beforeunload` alone |
| `useReturnFocus` | `src/calendar/hooks.ts` | Return focus to the opener when a layer closes | ad hoc focus code |
| `focusFromScript` | `src/ui/scriptFocus.ts` | Move focus to a heading, with a ring only after a key press | `element.focus()` on headings |
| `EmptyState` | `src/ui/EmptyState.tsx` | Icon, one sentence, at most one action | a custom empty message |
| `FormError` | `src/ui/FormError.tsx` | A form's error line (alert, scrolled into view) | a browser bubble or a toast |
| `notify`, `errorText` | `src/ui/notify.ts` | Toasts (section 12) | importing Sonner |
| `AppToaster` | `src/ui/AppToaster.tsx` | The one toast stack (mounted once) | a second `<Toaster>` |
| `SearchPauseNotice` | `src/ui/SearchPauseNotice.tsx` | A refused search's countdown, in the server's words | a generic "busy" message |
| `ErrorBoundary` | `src/ui/ErrorBoundary.tsx` | The card shown when rendering throws | a blank page |
| `ModuleHome` | `src/ui/ModuleHome.tsx` | A module's home: header, tabs, filters, content (D837) | a module-specific header |
| `PageHeader` | `src/shell/PageHeader.tsx` | The one-row page header (D1273) | a page-specific top bar |
| `Avatar` | `src/ui/Avatar.tsx` | A person's picture or letters | an `<img>` |
| `IntegrationBadge` | `src/ui/IntegrationBadge.tsx` | Marks an AI client or script account (D287) | text like "(bot)" |
| `FileKindIcon` | `src/ui/FileKindIcon.tsx` | A file's kind icon with its name | picking icons by extension |
| `PersonChip`, `PersonPicker`, `CompanyChip` | `src/ui/people/People.tsx` | People and contacts | per-module chips |
| `WorkRefChip`, `LinkedItemsPanel`, `LinkPicker` | `src/ui/links/WorkLinks.tsx` | Links between items | per-module link lists |
| `MentionTextarea`, `MentionList`, `MentionChip` | `src/ui/mentions/` | @mentions in plain text boxes | a custom @ list |
| `EmojiPicker`, `EmojiInsertButton`, `ReactionPicker` | `src/ui/` | Emoji and reactions | an emoji package UI (D1411) |
| `ProgressBar`, `ProgressRing`, `HealthChip` | `src/ui/progress/Progress.tsx` | "How far along" and health, in tones | a custom bar |
| `DurationInput`, `DurationChip`, `TimerChip` | `src/ui/time/Duration.tsx` | Durations and the timer | free-text times |
| `MoneyInput`, `MoneyText` | `src/ui/money/Money.tsx` | Money | number fields |
| `SchedulePicker`, `AvailabilityEditor` | `src/ui/schedule/` | Recurring schedules, weekly availability | custom pickers |
| `ItemTimeline` | `src/ui/activity/ItemTimeline.tsx` | Comments and activity on an item | a per-module feed |
| `KanbanBoard` | `src/ui/kanban/KanbanBoard.tsx` | Columns with drag, Alt+arrows, phone strip | a new board |
| `MonthGrid`, `AgendaList` | `src/ui/calendarGrid/` | Month and agenda views | a new calendar grid |
| `AttachSheet`, `AttachmentList` | `src/ui/attachments/` | Attach and list files | a file input |
| `EmbedCard` | `src/ui/embeds/EmbedCard.tsx` | An embedded item's card | a custom embed |
| `InsightChart`, `KpiTile` | `src/ui/insights/Insights.tsx` | Module insights on the report theme | a chart library call |
| Question set components | `src/ui/questions/` | Forms, check-ins and booking questions (app or public theme) | a form builder |
| `PublicPageShell` | `src/public/PublicPageShell.tsx` | Public pages (light theme) | a public page layout |

Three gaps in the inventory:

- `ModalDialog` lives in `src/files/`, not in `src/ui/`. Its comment still says it "adds no history entry" (D18 wording), which predates D479. The history layer is added by the owner's guard, not by the dialog.
- There are two components named `KpiTile`: `src/ui/insights/Insights.tsx` and `src/reports/KpiTile.tsx`.
- §E.1.2 calls secondary actions "ghost buttons", but no ghost-button class exists in the CSS.

## 11. Dialogs, sheets and history layers

The rules come from D18, D69, D478 and D479; `docs/ARCHITECTURE.md` ("URL routing and history") has the full mechanism.

- **Every guarded dialog, sheet, dropdown sheet, phone drawer and palette is a history layer** (D479). Opening it pushes a sentinel entry at the same URL, one level deeper. Back pops it and closes only that layer. It never leaves Nook while a layer is open.
- **Layers stack** (D478). A layer opened over another pushes its own entry, and Back closes the top one first. Forward reopens a layer when its owner offered a reopen. Confirms and dropdowns offer none: Forward steps back off their entry. A layer closed with ×, Escape, the scrim or a choice leaves no reopen.
- **Busy layers refuse Back** and get a fresh sentinel (D479).
- **Moves from a layer.** A navigation made from inside a layer waits until the layer's entry is gone, then pushes from the page's own entry. Back from the new page therefore returns to the page, never to an invisible layer (D1744, D1746).
- **Shell layers.** These are all history layers: the phone drawer (D1744), ⌘K (D1746), the "?" shortcut sheet and Customize sidebar (D1767), the note comments panel (D1448), the editor's suggestion lists (D1766), and the in-app booking sheet (D1252).
- **Escape** closes the top layer. **Enter** confirms in `useConfirm` (the confirm button has focus).
- **Focus.**
  - Opening a modal moves focus inside it (`focusIntoDialog` in `src/files/Dialog.tsx`), and Tab is trapped.
  - Closing returns focus to the opener while it is still on the page, else to its namesake, else to a fallback (`useReturnFocus`, `tests/calendarFocusReturn.test.ts`). Focus is not moved back when another modal has taken it meanwhile (D1746).
  - A script that moves focus to a heading shows the ring only after a key press (`src/ui/scriptFocus.ts`, `src/styles.css`).
- **Shapes.**
  - On a computer: a centred dialog (`.file-dialog`, 16 px radius), or a side panel at full height for reports (D476). The Tasks card dialog is a full-height drawer on the right (commit `febc2721`).
  - On phones: a full-screen sheet or a bottom sheet.
  - Dialog bodies scroll under a fixed header, and the footer stays in view (`tests/dialogFooterButtons.test.tsx`, `tests/v030LayoutFixes.test.tsx`).
- **Leave guards.** A sheet with unsaved changes asks before closing (§E.4, `useLeaveGuard`).
- **Tests:**
  - `tests/historyDialogs.test.ts`
  - `tests/historyStackClient.test.tsx` (D478)
  - `tests/shellLayersHistory.test.tsx` (D1744, D1746, D1747)
  - `tests/editorListHistory.test.tsx` (D1766)
  - `tests/calendarSheetHistory.test.ts`
  - `tests/reportsVersionsChangesHistory.test.tsx`, `tests/reportsInspectForwardHistory.test.tsx`
  - `tests/uiSelect.test.tsx`, `tests/useConfirm.test.tsx`

## 12. Empty, loading, error and refused states; toasts and notices

- **Empty.** Use `EmptyState`: the module's icon, one sentence, at most one action. `compact` drops the frame inside a card or side panel, and the heading level is the caller's (§E.1.3, D830). This is checked in `tests/workspaceUi.test.tsx` ("an empty state is one sentence and one action").
- **Loading.** There is no shared loading component. Practice in the code and decisions:
  - Messages shows a skeleton only after 150 ms without a cache (D1517), and a menu opened before its list loads shows one "Loading…" row (`src/messages/Menu.tsx`).
  - Today has a skeleton list (`src/today/today.css`).
  - While a report re-runs, each block keeps its last rows dimmed with its own spinner (`docs/plan/REPORT_THEME.md`, control bar).
  - Spinners are `.spin`, `.ui-spin` and `.msg-spin`, and stop under reduced motion.
- **Errors.**
  - A form's error goes in `FormError` and a field's under the field (section 8).
  - An action's failure is `notify.error(errorText(reason, "Could not …"))`.
  - A render crash shows the `ErrorBoundary` card.
  - A part of a screen that failed to load says so in place and offers Retry; for example, Messages' "This part couldn't load." (`TODO.md`, v0.57.1 notes).
- **Refused.** When Nook refuses (no permission, a limit, a stale copy, not found), it is a `notify.warning`. A refused search says what happened in the person's own terms, with the seconds left (D1752, `src/ui/SearchPauseNotice.tsx`).

### Toasts (`docs/ARCHITECTURE.md`, "Toasts"; `src/ui/notify.ts`)

| Call | When | Duration |
| --- | --- | --- |
| `notify.success` | A change went through | 4 s |
| `notify.info` | Neutral news (`flash` is this) | 4 s |
| `notify.warning` | Refused, or only partly done | 6 s |
| `notify.error` | Something failed | Until dismissed, with a close button; `role="alert"` |

- A toast with an action stays at least 10 s. Undo is offered only where an undo already exists.
- `{ selectable: true }` is for text to copy by hand, and stays 15 s.
- Showing the same message again replaces the toast instead of stacking a copy. At most 3 toasts show at once.
- Toasts sit bottom-centre, and above the bottom bar and safe area on phones. They push no history entry.
- Sonner is imported only by `src/ui/AppToaster.tsx` and `src/ui/notify.ts` (`tests/notify.test.ts`).

### Notices

- The new-version notice is a fixed pill above the toasts, `role="status"`, and takes no focus (`src/update/UpdateNotice.tsx`, `docs/ARCHITECTURE.md`, "Update notice").
- Messages decided on no routine toasts (D1531).

## 13. Icons, avatars and file kinds

- **Icons** come from `lucide-react` (pinned in `package.json`), with about 345 imports and no other icon library. Common sizes are 16 px in spec'd buttons (D472), 17 px in sidebar rows, 18 px in `.icon-button` and 14 px in `.ui-small-button` and the 14 px priority icons (D1317). There is no icon size scale.
- **Status icons** come with words (§E.1.9). A board column's state icon is derived from its state, not stored (D629). Priority icons are bars in orange, yellow and muted blue, plus a red flame for Urgent (D1317).
- **Avatars** use the one `Avatar` component (D299). It shows the picture from Nook's own avatar route and falls back to letters, and loads no other origin (`src/ui/Avatar.tsx`).
  - The caller's class sets the size. Messages uses 36 px; the shared size is described as 24 px (D1517).
  - Avatars in stacks name the person in a tooltip, and "+N" names the rest (D1731).
  - Integration accounts draw a bot icon and carry `IntegrationBadge` (D287).
- **File kinds** come from `shared/fileKinds.ts`. There are 11 kinds: pdf, document, text, spreadsheet, presentation, archive, audio, video, code, image and other.
  - The stored MIME type wins. The extension is a fallback or tie-breaker only (D1610–D1612, D1614).
  - `FileKindIcon` (`src/ui/FileKindIcon.tsx`) draws one lucide icon per kind, in one colour set by the caller, and names it for screen readers ("PDF" … "File").
  - The kind is a label only: it never decides how a file is served or previewed (T814).

## 14. Composition and hierarchy

These rules come from the operator's recorded corrections. About one message in seven over the first month was a design correction (operator's own count, gathered outside this repository). Each rule below names the incident it came from.

| Rule | Incident | Record |
| --- | --- | --- |
| Group a dashboard by what the person needs now, in named sections. Do not lay out one tile per feature. | 2026-09-27: "dashboard looks like random tiles thrown together" | commit `febdc906` (Today, Recent work, Housekeeping) |
| Give a utility the space of a utility. The Bin is a row, not a launcher tile. | 2026-09-25: the Bin "shouldnt take so much space like a module on home" | D50, commits `00e0999b`, `589a2749` |
| Lay a dense item out in tight rows, and give its field column room. | 2026-09-27: the task card "doesnt look neatly layed out", and "left col looks squished… breathing space" | commits `febc2721`, `d65e6818` |
| One field look and one button look across a section. | 2026-10-06: "some input field get yellow border some get white" | commit `042d700d` |
| A button needs side padding, not only height. Check padding, wrapping and clipping as well as target size. | 2026-10-14: "buttons look squished", though all were 44 px | D472, commit `a663ad92` (the lint) |
| A shared-style fix must not move other screens. Measure before and after. | 2026-10-14: the app-wide spec moved 126 buttons elsewhere | commit `bf315fad`, `scripts/buttonMetrics.ts` |
| Use the screen. Side panels are full height and sized to the window, not narrow boxes. | Not recorded beyond the decision | D476 |
| Header chrome is one row; content starts high. | Sidebar phase 1: module content moved from 243 px to 151 px at 1440 | D1274, D1283 |
| On a phone, Search and Home stay in view above a scrolling list. | Backlog wave BL-3 | D1747 |
| A long title ends in "…" with the whole title one tap away. Rows in a list keep even heights. | QA on a seeded instance, 2026-12-09 | D1735 |

**Open: composition questions nobody has decided.**

- When a screen should be a card, a list or a table.
- How many levels of heading a page may use, and their sizes.
- How much whitespace separates sections. There is no spacing scale (section 5).
- How wide a reading column may be outside reports and public pages.
- What "wasted width" means in screenshot review (`TODO.md` names it as a review criterion without a measure).

## 15. Touch and tap targets

- **Rule.** Every feature works at 390 px with targets of at least 44 px (`DEVELOPMENT_PLAN.md`, D69). Spec'd buttons are 44 px at ≤ 760 px or on a coarse pointer (D472).
- **How it is met.**
  - Explicit 44 px heights in the phone blocks, for example `.ui-small-button`, `.search-box` and the drawer rows (D1728).
  - `::after` hit areas of `max(100%, 44px)`, for example Collections' controls (`tests/collectionsApp.test.tsx`).
  - Tablet rules under `(pointer: coarse) and (min-width: 761px)`, for example the timer button.
- **Desktop rows are smaller on purpose.** Sidebar rows are 30 px (D1279) and `.icon-button` is 36 px; the rule is a phone rule.
- **Checked by:**
  - `tests/qaTouchTargets.test.ts`: the Notes search box and the sign-in card links
  - `tests/drawerTargets.test.ts`: the drawer, D1728
  - `tests/timerBinTargets.test.ts`: the timer chip on touch, and Bin padding
  - `tests/collectionsApp.test.tsx`
  - `scripts/buttonMetrics.ts lint`: the "target" rule at 390, against a running instance
- **Known under 44 px at 390 px.** These are recorded as open or accepted in `TODO.md`:
  - Chat's code-block Copy button
  - the Bookings slot picker's buttons
  - several Chat and agent-editor buttons, accepted as existing design

## 16. Motion

- **Durations** are short. The most common are `.12s` (about 19 uses), `.15s` (9) and `.16s` (5). Spinners loop at 1–1.6 s. There are about 20 `@keyframes`.
- **Reduced motion.** There are about 24 `prefers-reduced-motion: reduce` blocks. They remove:
  - the drawer and palette entrances
  - disclosure chevrons
  - progress fills and switches
  - spinners, the timer and live dots
  - the kanban ghost's tilt
  - the task card modal's entrance
  - Messages' pills and agent dots

  Script-driven smooth scrolls check the same query (`src/files/FilesApp.tsx`, `src/tasks/BoardView.tsx`, `src/tasks/BoardTimeline.tsx`, `src/tasks/home/QueryLanes.tsx`). Toasts lose their motion too (`docs/ARCHITECTURE.md`, "Toasts").
- **What does not animate.** Messages: nothing but the pills and a permalink's flash; nothing when messages or reactions arrive (D1517, `src/messages/messages.css`).
- **Not enforced.** No test checks that every animation has a reduced-motion counterpart. `tests/tasksCardDialogLayout.test.ts` pins one block.

## 17. Accessibility

**Checked automatically (in `bun test`):**

- No native select, confirm, alert or prompt (`tests/noNativeSelect.test.ts`).
- ARIA roles and states in component tests: Select is a select-only combobox with an active descendant (`tests/uiSelect.test.tsx`), the editor lists (`tests/editorListAria.test.tsx`), ModuleHome's `aria-current` tabs (`tests/workspaceUi.test.tsx`), and others. About 190 test files mention `aria-label` or `getByRole` (grep).
- Toast announcements: errors are assertive, the rest polite (`tests/notify.test.ts`).
- Focus return and heading focus (`tests/calendarFocusReturn.test.ts`, `tests/settingsTitleFocus.test.tsx`, `tests/tasksCardFocus.test.ts`, `tests/cardDescriptionFocus.test.ts`).
- Contrast for public pages, report palettes and task tags only (section 3).
- Static touch-target sizes for named controls (section 15).

**Checked only by hand or against a running instance:**

- Screenshots at 1585, 1280 and 390 px (D1521).
- The button lint's target rule (`scripts/buttonMetrics.ts`).
- Keyboard use during QA.
- ARIA read through the DevTools protocol (D1704).

**Not checked at all:**

- No axe or other automated accessibility audit; no axe package is in `package.json`.
- No screen-reader pass. `TODO.md` records it as still to do for the editor lists, comment boxes and card dialog.
- No app-wide contrast check (section 3 lists computed pairs under 4.5:1 and a 1.7:1 field border).
- No check that every interactive element has a name, beyond the tests that cover particular components.
- No forced-colours review, except the report charts' texture fills (`docs/plan/REPORT_THEME.md`).

## 18. Theme

- **The app is dark only.** `:root` sets `color-scheme: dark` (`src/styles.css`), D831 says "the app stays dark", and the Messages design pass relied on it (D1517). No decision records why this palette was chosen.
- **Public pages are light** (§E.6, D831). Their values are in `src/public/publicTheme.ts` and `src/public/public.css`: background `#f6f5f2`, card `#ffffff`, text `#18181b`, muted `#6b6b72`, border `#e4e4e7`, accent `#b8860b`, accent text `#8a6408`, error `#b42318`. They follow `prefers-color-scheme: dark` with dark values close to the app's tokens.
  - The accent is 3.25:1 on white, so text and filled buttons use `#8a6408` (5.4:1). D831 records this as a deviation; the comment in `src/public/publicTheme.ts` cites D838 for it, which is the wrong id.
- **Reports have a light set.** `shared/reportTheme.ts` defines dark and light ink, series, ramps and status colours. `readChartPalette()` (`src/reports/ReportView.tsx`) picks the mode from the root's computed `color-scheme`, so inside the app it is always dark.
- **Other light rules** exist but nothing activates them: `:root[data-theme="light"]` in `src/tasks/timeline.css` and the theme rules in `src/reports/metrics.css`.
- **Email** has a light body with a dark brand band (D251).

**What a light theme for the app would need** (inferred from the counts above, not a plan):

- Tokens that every rule reads. Today about 4,400 hex literals sit outside custom-property definitions (section 3), so a light theme would first mean replacing literals with tokens.
- A switch: the `data-theme` attribute the timeline and metrics CSS already expect, plus a preference.
- A light set of tones and field tokens.
- A contrast test over the new pairs, like the public pages' test.
- Screenshots in both modes.

## 19. Data visualisation

Reports and module insights share one theme, "Ledger". The model that writes a report picks only intents and layout slots; Nook picks every colour and size (`docs/plan/REPORT_THEME.md`; tokens in `shared/reportTheme.ts`).

- **Series.** Eight categorical series in a fixed order, amber first, never cycled. Scatter and small multiples are capped at three.
- **Ramps and status.** A blue sequential ramp, a blue–red diverging ramp, and status colours reserved for status, always with an icon and label.
- **Emphasis.** One series in amber, the rest muted.
- **Marks.** Bars at most 24 px with a 4 px rounded end. Lines are 2 px. Gridlines are horizontal only, with no dual axes.
- **Grid.** 12, 6 or 1 columns at ≥ 1024, 768–1023 and < 768 px. Chart heights are fixed by kind.
- **Tested** by `tests/reportTheme.test.ts`: the palette checks ported from the data-viz validator in `tests/support/paletteCheck.ts` (CVD separation, contrast, lightness band), plus layout and mark rules. `tests/insightsTheme.test.ts` checks that module insights take the same palette.

## 20. Voice and wording

- **Plain words.** Name things by what people do, not what the system is: "Check in", "Log time", "Respond", "Book", "Link work"; never "OKR instance", "entity" or "record type" (§E.1.6). `docs/USING.md` shows the product's register: second person, short sentences, bold for UI names (**Settings → About**), and no marketing.
- **Errors** start "Could not …": about 684 string literals in `src/` against 4 "Couldn't …" and none "Failed to …". `errorText(reason, "Could not …")` is the pattern (`src/ui/notify.ts`). About 12 literals say "Something went wrong".
- **Refusals** say what happened in the person's own terms and what to do. For example, search is paused "for about N seconds. Try more specific words." (D1752).
- **Toasts** name the change ("Link copied. Only people the report is shared with can open it.", D476). Messages avoids routine toasts (D1531).
- **Empty states** are one sentence plus one action ("No goals in Q1 2027." **New goal**; §E.1.3).
- **Docs.** New ARCHITECTURE sections name their plan of record and migrations, not decision or wave ids (D1718).

## 21. Enforcement map

| Rule | Enforced by | Runs in |
| --- | --- | --- |
| No native select, confirm, alert or prompt (D91) | `tests/noNativeSelect.test.ts` | `bun test` |
| Reports button spec; older screens' base rules unchanged (D472) | `tests/buttonSpec.test.ts` | `bun test` |
| Button lint rules and allowlist shape (D1706, D1710) | `tests/buttonLint.test.ts` | `bun test` (rules on synthetic data) |
| Buttons on real screens: overflow, wrap, padding, width, 390 px targets | `scripts/buttonMetrics.ts lint` | Script against a running instance only |
| A shared-style change leaves other screens identical | `scripts/buttonMetrics.ts record` + `diff` | Script against a running instance only |
| Dialog footer and scrolling body contract | `tests/dialogFooterButtons.test.tsx`, `tests/v030LayoutFixes.test.tsx` | `bun test` |
| Dropdown behaviour and phone sheet | `tests/uiSelect.test.tsx`, `tests/uiSelectPopupWidth.test.tsx` | `bun test` |
| History layers and stack (D478, D479, D1744, D1746, D1766, D1767) | `tests/historyDialogs.test.ts`, `tests/historyStackClient.test.tsx`, `tests/shellLayersHistory.test.tsx`, `tests/editorListHistory.test.tsx`, and the other `*History*` tests | `bun test` |
| Confirms are history layers (C1) | `tests/useConfirm.test.tsx` | `bun test` |
| Focus return | `tests/calendarFocusReturn.test.ts`, `tests/settingsTitleFocus.test.tsx`, `tests/tasksCardFocus.test.ts` | `bun test` |
| Toast types, durations, one Toaster, Sonner only via notify | `tests/notify.test.ts` | `bun test` |
| Empty state and ModuleHome scaffold (§E.1.3, D1274) | `tests/workspaceUi.test.tsx` | `bun test` |
| Public page contrast (D831) | `tests/workspaceUi.test.tsx` | `bun test` |
| Report palette, marks, layout | `tests/reportTheme.test.ts`, `tests/insightsTheme.test.ts`, `tests/reportsDesign.test.ts` | `bun test` |
| Task tag contrast | `tests/tasksTagColours.test.tsx` | `bun test` |
| 44 px targets for named controls | `tests/qaTouchTargets.test.ts`, `tests/drawerTargets.test.ts`, `tests/timerBinTargets.test.ts`, `tests/collectionsApp.test.tsx` | `bun test` (CSS text, not layout) |
| Global stylesheet loads before module stylesheets | `tests/cssOrder.test.ts` and the build's `cssOrder()` | `bun test` and `vite build` |
| Screenshots at 1585, 1280, 390 px (D1521) | Director and reviewer review | Nowhere automatic |
| Use tokens, not hex literals | — | Nowhere |
| Type, spacing, radius, shadow, z-index scales | — | Nowhere (no scale exists) |
| App-wide contrast | — | Nowhere |
| Reduced-motion counterpart for every animation | — | Nowhere (one block pinned in `tests/tasksCardDialogLayout.test.ts`) |
| Field look outside the Settings forms | — | Nowhere |
| Plain words, "Could not …" | — | Nowhere (review only) |
| Accessibility audit (axe) and screen-reader pass | — | Nowhere |

## 22. Open decisions for the operator

1. **Extend the button spec app-wide, or keep it reports-only?** Today D472 applies to reports only, and older screens keep their buttons by your 2026-10-22 ruling. New modules copy their neighbours. Cheapest option: apply the spec to new screens only, by adding each new module's root class to the selector, and leave every existing screen as it is.
2. **One monospace stack?** Today four stacks are in use, and one refers to a `--font-mono` that is never defined. Cheapest option: define `--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` on `:root` and point the existing rules at it. This changes no layout on systems that have the first font.
3. **Ship Inter, or name the system font as the face?** Today Inter is first in the stack but never loaded, so most devices show the system sans. Cheapest option: drop the claim and keep the system stack. The alternative is to bundle Inter, which adds a font file under the CSP.
4. **A type scale?** Today there are about 98 font sizes, mostly `.02rem` apart. Cheapest option: write down the five or six sizes already most used (`.72`, `.78`, `.84`, `.9`, `1`, `1.35rem`) as tokens for new code only, without migrating old rules.
5. **A spacing and radius scale?** Today there are about 63 gap values, about 478 paddings and about 39 radii. Cheapest option: tokens for 4/6/8/12/16 px spacing and 8/10/16 px radius, for new code only.
6. **Colour tokens for the common greys?** Today about 4,400 hex literals sit outside token definitions, and the panel and border colours are often written as literals. Cheapest option: add tokens for the three most used greys (`#8d8d94`, `#ededee`, `#85858c`) and a lint that refuses new hex literals in changed lines.
7. **A light theme for the app?** Today the app is dark only. Light palettes exist for public pages and reports, and two light CSS rules wait for a `data-theme` switch that nothing sets. Cheapest option: decide "not planned" and remove the dead light rules. The alternative is item 6 first, then a switch.
8. **Accessibility targets?** Today there is 44 px at 390, colour plus icon, and contrast tests for public pages and charts only. There is no axe run, no screen-reader pass and no app-wide contrast check. Cheapest option: adopt WCAG 2.2 AA as the stated target, add one test over the token pairs (including the 1.7:1 field border and the 3.9–4.1:1 small greys), and schedule one screen-reader pass per release.
9. **Add Bookings and an open chat to the button lint's default screens?** Today neither is measured by default, and a seeded run reports 396 findings on Bookings (`TODO.md`). Cheapest option: add the screens with allowlist entries for what you accept as built.
10. **Rail widths (761–1279 px) in QA?** Today screenshots are taken at 390, 1280 and 1585 px, so the rail layout and the 1020 px Notes breakpoint are never routinely seen. Cheapest option: add 1024 px to the screenshot set for changes to the shell or to list and detail layouts.
11. **Composition rules beyond section 14?** Today nothing says when to use a card, a list or a table, how many heading levels a page may have, or what "wasted width" means. Cheapest option: record the next correction of each kind as a decision with a screenshot pair, and add it to section 14.
12. **Move `ModalDialog` into `src/ui/` and merge the two `KpiTile` components?** Today the app's modal lives in `src/files/Dialog.tsx` with a comment that predates D479, and two different components share the name `KpiTile`. Cheapest option: move the file and fix the comment in one refactor commit with no behaviour change; rename one `KpiTile`.
