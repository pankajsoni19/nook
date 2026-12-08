# Backlog lane: decision log (D1700–D1749)

Append-only. One entry per decision, committed with the change it governs. The lane works through TODO.md leftovers that need no operator decision and do not touch Messages files (TODO.md, "In flight").

Fields: **Decision** · **Date** · **Decided by** · **Context** · **Alternatives** · **Reasoning** · **Fit with repo history** · **Status**.

---

## D1700: wave BL-1 is cut into three serial writers

- **Date:** 2026-12-08. **Decided by:** feature director.
- **Context:** wave BL-1 takes six leftovers: the slow Files search, two flaky tests, the button lint, avatars in the card dialog, the editor list's ARIA, and the ARCHITECTURE / OPERATIONS / USING refresh. One writer works in a worktree at a time.
- **Alternatives:**
  - *One worker for all six.* Pros: one handover, one QA server. Cons: a diff across server, client and docs is too broad to review well, and one stuck item holds the rest.
  - *Parallel worktrees, one per part.* Pros: wall-clock time. Cons: three merges and three QA setups for small changes; the parts would still be reviewed one by one.
  - *Three serial writers in one worktree* (chosen): server (files search and flaky tests), UI (button lint, card dialog avatars, editor list ARIA), docs (ARCHITECTURE / OPERATIONS / USING refresh). Pros: one writer per worktree, each diff reviewable on its own, no merge between them. Cons: the parts run one after another.
- **Reasoning:** the three parts share no files, so nothing is gained by running them together, and serial writers keep the one-writer-per-worktree rule.
- **Fit:** the standing rule "one writer works on `main` at a time; parallel lanes use their own worktree" (TODO.md); lane EMOJI and lane NCOMMENTS were cut the same way.
- **Status:** final for BL-1.

## D1701: Files search ranks and checks access first, then builds snippets for the returned page only; past 200 hits, from an excerpt

- **Date:** 2026-12-08. **Decided by:** worker (server), from a reproduction.
- **Context:** `GET /api/search?scope=files` took about 12 s on the MSG-C QA data (TODO.md). Reproduced on a seeded copy (1,500 varied ~105 KB text files, 60 files shaped like the QA uploads, `review C upload N` repeated 6,000 times, 1,500 name-only files, four people): the owner's search for `review` took 13.5 s of CPU, a sharee's 7.9 s; ordinary words took 25–80 ms. Cause, measured: the query selected `snippet(document_fts, 1, …)`, which SQLite evaluates for every row that matches and passes the access check, before ORDER BY and LIMIT; and FTS5's snippet() costs time quadratic in the row's hits (it scores a window at every hit by walking every hit: 4 ms at 500 hits, 45 ms at 2,000, 395 ms at 6,000 on SQLite 3.53.2). Forty readable QA-shaped files cost 40 × 0.35 s. Even with the snippet moved after LIMIT, a page of 20 such files would cost 7 s, so both halves needed a fix.
- **Alternatives:**
  - *Move snippet() after LIMIT only.* Pros: exact output, small change. Cons: still 20 × 0.35 s for a page of files with many hits.
  - *Write snippets in JavaScript from `highlight()`.* Pros: no FTS5 snippet cost. Cons: highlight() is also superlinear (its output is rebuilt per hit: 20 ms at 6,000 hits); choosing 16-token windows needs FTS5's tokenizer and sentence rules reimplemented; every snippet would change.
  - *Store a shorter snippet source (a second column or table).* Pros: bounded cost. Cons: a migration and a reindex; hits after the cut would lose their snippet.
  - *Two stages, FTS5's own snippet() for few hits, an excerpt for many* (chosen). Stage 1 is the same ranked query with the same access predicate, minus the snippet column (it returns the FTS rowid instead). Stage 2 runs only for the page's rows: a quick count in JavaScript of where a query phrase may start (substring at a word start, diacritics folded, a phrase by its longest word: never fewer than FTS5's hits); at most 200 places → FTS5's snippet() on the indexed row, the same call as before; more → snippet() on an excerpt of the text (up to the 200th place, or the stretch around where the last phrase first appears, plus 512 characters each side, cut between words), indexed in a private in-memory FTS5 table with the same tokenizer and matched with the phrases joined by OR; "…" added where the excerpt cut the text and the window reaches the cut. When the excerpt has no hit after all, the whole-text snippet() is used. Pros: no migration; the usual case is byte-identical; bounded cost. Cons: for a file with more than 200 hits the window is chosen among the excerpt's hits only.
- **Reasoning:** the result list, its order and its access come from the unchanged query, so who sees what cannot change; the second stage reads only rows the first returned, by rowid. Results on the seeded data were byte-identical before and after for all 32 query/person pairs (the QA-shaped files' snippets included, as their text is uniform). The owner's 13.5 s search takes 40 ms; what remains is building the 20 snippets (about 1.5 ms each: reading and tokenizing a ~105 KB text); the ranked match itself is 1–5 ms. The quick count can undercount only where unicode61 folds a letter NFD does not (ø, ł, æ): such a file takes the exact, slower path.
- **Fit:** keeps D35 (segments, never HTML), the Files listing access of lane FTS (`readableDocumentPredicate` inside the query, before LIMIT) and the snippet length of 16 tokens; MCP/REST `search_documents` and "Pick from Nook" share the function and get the same fix. No migration (190–194 stay free). Regression test: `tests/documentSearch.test.ts` "snippets of files with many hits" (a CPU-time budget of 1 s for 17 QA-shaped files, 6.7 s before; access for owner, other and binned; snippets equal FTS5's whole-text ones).
- **Status:** final. Reversible by putting snippet() back in the SELECT.

## D1702: the Runs panel test's 12,001 ms was the test's two clock reads, not the product

- **Date:** 2026-12-08. **Decided by:** worker (server).
- **Context:** `tests/reportsRunHistory.test.ts` "the Runs panel > lists every run newest first…" failed once under load with `durationMs` 12001 instead of 12000 (TODO.md, Watch). The seed wrote `started_at` from `Date.now() - 60_000` and `finished_at` from a second `Date.now() - 48_000`; the product computes `finished_at - started_at` from the stored values (server/reports/runHistory.ts).
- **Alternatives:** widen the assertion to 12,000–12,050 ms (hides nothing real, but tests a tolerance instead of the value); freeze the clock for the test (touches the shared server's clock); read the clock once in the seed (chosen).
- **Reasoning:** the product reports exactly what was stored; only the seed was racy. With a clock that advances 1 ms per read the old seed gives 12001 every time and the new one 12000.
- **Fit:** the repo's habit of fixed timestamps over tolerances (tests/support/clock.ts).
- **Status:** final; the Watch line is removed.

## D1703: the started-booking cancel test failed by time of day; the test picks a half hour that is always a slot

- **Date:** 2026-12-08. **Decided by:** worker (server).
- **Context:** `tests/bookingsAudit2.test.ts` "the booker cannot cancel a booking under way; the host can" books a 60-minute call at the half hour starting 10 to 40 minutes ago on an all-day (00:00–24:00 UTC) schedule. With the clock set to 23:45 or 00:05 UTC it fails with "That time was just taken": a slot must fit inside one day's range (`computeSlots`, D1000), so a 60-minute call from 23:30 UTC is no slot. It failed every day from 23:40 to 00:10 UTC, about 2 % of runs at random times.
- **Alternatives:** freeze the shared clock with `setSystemTime` (the public manage route reads `Date.now()` too, and the harness's sessions share the clock); change `computeSlots` to join a day's 24:00 end to the next day's 00:00 start (a product change to slot rules that the test does not ask for); pick the current half hour, or 23:00 when that half hour is 23:30 (chosen), so the call is under way and inside one day.
- **Reasoning:** the cancel rule under test (D1126) is right; the test's choice of start was not valid at every time of day. With the clock forced to 12:05, 23:15, 23:30, 23:45, 23:59:59, 00:00 and 00:05 UTC the new test passes; the old one failed at 23:45 and 00:05.
- **Fit:** slots that cross midnight in an all-day schedule are a product question, recorded in TODO.md leftovers.
- **Status:** final.

## D1704: the rich editor's `:` and @ lists point at themselves as the textarea's do, on a role-less editable

- **Date:** 2026-12-08. **Decided by:** worker (UI), from the code and a browser check.
- **Context:** TODO (EMOJI leftovers): while the rich editor's `:` emoji list or @mention list is open, the editable element carries no `aria-expanded`, `aria-controls` or `aria-activedescendant`, so a screen reader is not told that a list opened or which row Enter would pick. The textarea versions (`emojiTextarea.tsx`, `MentionTextarea.tsx`) set `aria-autocomplete="list"` always and the other three while a list is open, on a `<textarea>` (implicit role textbox) with no `role="combobox"` and no `aria-haspopup`. Read in Chrome over the DevTools protocol at 1585, 1280 and 390 px, typing `:sm` and `@` in a note and a card's description: none of the attributes before; the card's comment textarea already had them all.
- **Alternatives:**
  - *`role="combobox"` on the editor.* Pros: the attributes are all valid on a combobox. Cons: a whole multi-line rich text editor announced as a combobox misleads more than it helps; the textarea versions do not do it; it would change the editor's role, which the brief keeps.
  - *Announce through a live region instead.* Pros: no attributes on the editor. Cons: a second, different pattern from the textarea one; nothing to follow with the arrow keys.
  - *Follow the textarea* (chosen): the editable element (a contenteditable, exposed as a text box; no role added) gets `aria-autocomplete="list"` while it can be edited, and while a list is open `aria-expanded="true"`, `aria-controls` = the listbox's id, `aria-activedescendant` = the active option's id (none when no row can be picked, as a mention list whose people cannot read the item); all three go when the list closes. No `aria-haspopup`, as the textarea. Pros: one pattern for both composers; screen readers that follow active descendants on text boxes read the row. Cons: `aria-expanded` is not in ARIA 1.2's list for a textbox (the textarea has the same choice); validators may flag it.
- **Reasoning:** the brief asks to match the textarea; its choice is kept so both kinds of composer behave alike. The attributes are set on the view's DOM by the suggestion renderers (`src/editor/suggestionAria.ts`): ProseMirror ignores attribute mutations on its root and only rewrites the attributes its `attributes` props name, so they survive editor updates; `aria-autocomplete` is such a prop, from an unkeyed plugin each list adds (merged into one). A list clears only attributes that still point at itself, so the `:` list opening over an @ query (the nearer trigger wins, EMOJI review R4) is never undone by the other list closing. The list ids now come from the renderer, which needs them, instead of from inside the list component.
- **Fit:** D1414 (listbox of options, `aria-selected`, textarea `aria-activedescendant`), D1320–D1322 (the @ picker), T725/T734. Tests: `tests/editorListAria.test.tsx` (open, arrows, Escape, pick, for both lists; read-only). Browser readout: `:sm` then ArrowDown moves `aria-activedescendant` from `…-option-0` (":smile:") to `…-option-1` (":smirk:"); `@` then ArrowDown from Daniel Kim to Lena Fischer; Escape removes all three; screenshots of the open lists at the three widths are unchanged.
- **Status:** final.

## D1705: avatar stacking is scoped to the avatar stack, which is its own stacking context

- **Date:** 2026-12-08. **Decided by:** worker (UI), from a reproduction.
- **Context:** TODO (EMOJI leftovers, not from that lane): in the Tasks card dialog, comment avatars paint over the sticky comment composer when a comment scrolls under it. Reproduced on QA (a card with 14 comments by four people, 1585 and 1280 px; at 390 the composer is not sticky): at the avatar's centre, under the composer's top edge, `elementFromPoint` returned the comment's avatar, z-index 3. Cause: `.task-avatar:nth-child(1) { position: relative; z-index: 3 }` (and 2 → 2, 3 → 1) was written for the assignee stacks on card faces (earlier avatars over later ones), but matched every avatar that is the first child of anything; a comment's avatar is its header's first child, so it outranked the composer's `z-index: 1`. The same rule lifted picker avatars in menus, harmlessly.
- **Alternatives:**
  - *Raise the composer* (z-index 4 or more, as the emoji picker's `:has()` rule does while the picker is open). Pros: one line. Cons: an arms race with any other lifted descendant; the avatars would still escape every other sticky bar they meet (a board's sticky column tabs at 390, for example).
  - *`z-index: auto` on `.task-comment-avatar` only.* Pros: smallest. Cons: leaves the over-broad rule for the next avatar placed first in a container.
  - *Scope the rule to the stacks, and make the stack its own stacking context* (chosen): `.task-card-people > .task-avatar:nth-child(n)`, and `.task-card-people { isolation: isolate }` as the table view already had (`boardViews.css`). Pros: the rule says what it is for; a stack's z-indexes can no longer reach anything outside it; lone avatars (comments, pickers) are plain again. Cons: a selector a little longer.
- **Reasoning:** every avatar stack is a `.task-card-people` (`CardFace.tsx`, `boardViewParts.tsx`); nothing else used the z-index (`grep task-avatar`: comments, pickers, the stacks; note comments and other shared comment components do not use it). Checked in the browser after the change: the composer is what paints at the avatar's centre at 1585 and 1280; the board card's stack (four assignees: AA, PP, DK, +1) still has each earlier avatar on top in every overlap, at all three widths.
- **Fit:** the repo's sticky bars use small z-indexes (1–2) inside their scrollers and rely on content not being lifted; the table view's `isolation: isolate` on the same stack. Test: `tests/tasksCardDialogLayout.test.ts` asserts the scoped rules, the isolation, and that no other rule gives an avatar or comment a z-index; `tests/emojiFixes.test.tsx` follows the new selector.
- **Status:** final.

## D1706: the button lint's 111 side-padding findings are row and chip designs, allowlisted with their reasons; no padding changed

- **Date:** 2026-12-08. **Decided by:** worker (UI), from screenshots and measured metrics.
- **Context:** TODO (EMOJI leftovers): `scripts/buttonMetrics.ts lint` reported 111 findings on a fresh instance, all side padding under 12 px. Recorded on this head (fresh instance, 35 default screens, 390 and 1280 px): 35 × the sidebar account row (8 px), 35 × the sidebar timer chip (10 / 12 px), 23 × Back to apps and 12 × Search in the sidebar (10 px, the `.app-sidebar-link` row padding), 4 × Today's Time card Start timer (`.ui-small-button`, 10 px; Home and Today, 390 and 1280), 2 × Reports' New folder / New list sidebar rows (14 / 8 px). A seeded instance (a board, a card, a note) adds the Boards list's row (`.task-board-open`, 10 px sides, two lines) at 390 and 1280. No Messages screen is in the default list, and no Chat or agent-editor button was flagged.
- **Alternatives:**
  - *Pad them to 12 px.* Pros: the lint passes without exceptions. Cons: the sidebar rows are full-width, left-aligned icon + label rows whose 8–10 px padding puts every icon in one column with the `<a>` nav links around them (which the lint does not measure); padding only the `<button>` rows would push their icons 2–4 px out of that column. `.ui-small-button` is the shared compact button in 60+ places; widening it moves layouts on screens the operator accepted. Nothing looked cramped in the screenshots at 1585, 1280 and 390.
  - *Change the rule (skip left-aligned or full-width buttons).* Pros: no entries. Cons: the rule is right for text buttons; a left-aligned, cramped button would slip through. Not plainly wrong for a class, so left as is.
  - *Allowlist each, with the specific reason* (chosen): eight entries, padding only (the Boards row also wrap, as Reports' rows). Pros: no visual change; the reasons say why; every other rule still applies to these buttons.
- **Reasoning:** the brief's test is whether the button looks cramped or differs from its siblings; none did, and each matches its siblings' geometry. `buttonMetrics.ts diff` before/after on the fresh instance: 0 of 139 buttons changed. Lint after: 0 findings, exit 0, on the fresh instance (819 buttons) and the seeded one (906 buttons); before: 111 (fresh) and 115 (seeded: also the Boards row's wrap and padding at both widths), exit 1.
- **Fit:** the Watch rule (screens built earlier stay as they are); earlier entries for two-line list rows (`reports-row-open`, `report-run-head`). New entries carry their reasons instead of "accepted as built". Test: `tests/buttonLint.test.ts` checks the file's shape (sorted classes, known rules, a reason, no duplicates) and that these buttons are allowed for padding only.
- **Status:** final.

## D1707: the shared comment box names the platform's send keys, and none on a touch screen

- **Date:** 2026-12-08. **Decided by:** worker (UI).
- **Context:** TODO (NCOMMENTS leftovers, review L5): the shared comment box (`CommentBox` in `ItemTimeline.tsx`: note comments, goals, contacts and other workspace items) always said "Write a comment… @ to mention, ⌘ Enter to send", on phones too and on Windows and Linux, where the keys are Ctrl+Enter (the handler accepts either).
- **Alternatives:** leave it (wrong on two of three kinds of device); drop the key hint everywhere (loses a useful hint on computers); *name the keys by platform and none on a coarse pointer* (chosen): "⌘ Enter" on Apple systems, "Ctrl+Enter" elsewhere, nothing on a touch screen (`(pointer: coarse)`, as the attach sheet and chat composer decide touch), which sends with the Comment button.
- **Reasoning:** small, local, and the same detection the sidebar uses for its ⌘/Ctrl labels. Read once per box. In the browser: Linux desktop at 1585 and 1280 shows "Ctrl+Enter to send" (the placeholder takes its second row at 1280 in the docked panel; the box has two rows), 390 with touch shows "Write a comment… @ to mention".
- **Fit:** `paletteShortcutLabel` / `toggleShortcutLabel` (⌘ on Apple systems, Ctrl elsewhere). Test: `tests/itemTimelineHistory.test.tsx` (the four combinations, and a coarse pointer's rendered placeholder).
- **Status:** final.
