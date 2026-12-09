# Nook implementation tracker

Only open work lives here. Remove an item once it is done. Shipped work is in [CHANGELOG.md](CHANGELOG.md), the docs site's [release notes](https://pankajsoni19.github.io/nook/releases.html), and `git log`.

- Plans of record: `DEVELOPMENT_PLAN.md`, `docs/plan/research/`, [reports plan](docs/plan/WAVES_45-48_REPORTS.md), [report theme](docs/plan/REPORT_THEME.md), [workspace modules](docs/plan/WORKSPACE_MODULES.md).
- Contracts: [API](docs/plan/API_CONTRACTS.md) · [Threat model](docs/plan/THREAT_MODEL.md) · [Test plan](docs/plan/TEST_PLAN.md).

**Current state (2026-12-09).**
- **v0.55.1** (2026-12-09): backlog wave BL-2 (search previews after ranking in every app, Files lists text-only matches with searching and failed states, ⌘K highlights, row counts through changedRows() incl. the rung-reminder delete and sign-out counts, card comment @Name mentions with undo/redo, phone card header and table titles, avatar tooltips, phone drawer targets, build header on Chat streams and the vault export, test stability); no migration; T860 residual open. Before it, **v0.55.0** (2026-12-09): Messages wave MSG-E (agents in conversations behind the admin switch Agents in Messages, off by default; previews of Nook links; live Threads view copies, the inline notice for a part that failed to load, outgoing webhooks refusing this instance's own address); migration 177. Before it, **v0.54.1** (2026-12-08): backlog fixes (fast Files search over large text files, notes keep the last words on Back or closing the tab, card dialog comment box and Move to… on Forward, editor list ARIA, one comment hint, button lint clean, flaky tests, docs); no migration. Before it, **v0.54.0** (2026-12-07): Messages wave MSG-D (interactive agent cards, the feed held open and streamed, bots in DMs, incoming and outgoing webhooks behind admin switches) and the README and docs refresh. Before it, **v0.53.0** (2026-12-06): Messages wave MSG-C (files and images, pins, forward, archive, delete and convert, notification levels, mute and star, search operators, formatting toolbar); **v0.52.0** (2026-12-06): Messages wave MSG-B (DMs and group DMs, @mentions, notifications, thread follows, Threads and Mentions views, message search, any-emoji reactions); **v0.51.0** (2026-12-05): Messages wave MSG-A (channels, threads, realtime, unread, reactions, agent cards, MCP/REST tools and the event feed); **v0.50.0** (2026-12-05): emoji while you write and threaded comments on notes; **v0.49.0** (2026-11-18): the new-version notice; **v0.48.1** (fixes) on **v0.48.0**: PRs #3–#12 (workspace modules, left sidebar, ⌘K search everywhere, @mentions, Tasks keys/timeline/priority, friendly URLs). Every merged PR from now on gets a GitHub release.
- Migrations: **001–123, 155, 160, 165, 172–177** are released and immutable (177 in v0.55.0, 176 in v0.54.0, 175 in v0.53.0, 173–174 in v0.52.0, 172 in v0.51.0, 165 in v0.50.0; the rest by v0.48.0); the ids missing inside 001–123 are unused (023, 024, 045, 054, 067, 070–072, 075, 084, 092, 095, 098, 101, 105, 108–110, 114, 117–119, 121; 054 is no longer needed by Messages), and so are **124–154, 156–159, 161–164**. **166–171** are unused or reserved (170 for an emoji skin-tone preference), and **178–189** stay reserved for Messages. Parallel lanes take id blocks, so check `server/migrations/` and `server/migrations/workspace/index.ts` before picking one.
- Development lands on `main` through pull requests, each after its gates pass.

## In flight (requested 2026-12-05)

- [ ] **Keep building until the weekly credits run out (operator, 2026-12-08)** — root director keeps lanes running without waiting for further input: lane MESSAGES on wave MSG-E (shipped in v0.55.0), and lane BACKLOG (wave BL-2 shipped in v0.55.1; own worktree, decisions D1700–D1749, threats T860–T889, migrations 190–194, QA at backlog.localhost:22340) working through the leftovers below that need no operator decision and do not touch Messages files. Each finished wave is reviewed from screenshots, merged, gated and released as usual.
- [ ] **Messages module** (lane MESSAGES; research in docs/plan/research/2026-09-30-messages-module.md, reopened 2026-12-05 after the 2026-10-12 "not planned"; plan in docs/plan/MESSAGES.md, decision log in docs/plan/MESSAGES_DECISIONS.md; migrations 172–177 released, 178–189 reserved; D1500–D1699, T760–T859): Slack-style messaging with channels, DMs, threads, @mentions and a clean UI, and authenticated agents that send structured data in and get structured data out. All four planned waves shipped (v0.51.0–v0.54.0): **MSG-A in v0.51.0** (channels, threads, realtime, unread, reactions, agent cards and tools); **MSG-B in v0.52.0** (DMs, mentions, notifications, thread follows, search, full emoji reactions); **MSG-C in v0.53.0** (files and images, pins, archive and delete, forward, notification levels and mute, star, conversions, search operators, formatting toolbar); **MSG-D in v0.54.0** (interactive agent cards, the feed held open, bots in DMs, incoming and outgoing webhooks, each behind an admin switch). What remains is the operator's decision on the two open boundaries (below) and the leftovers.

## Leftovers (docs refresh)

- [ ] The Settings lists in docs/USING.md were checked in the app for an admin and a member; for viewers and guests only in the code (`src/settings/hubModel.ts`): the QA instance has no viewer or guest account.

## Leftovers (lane BACKLOG; decisions in docs/plan/BACKLOG_DECISIONS.md)

- [ ] For lane MESSAGES: Messages search (`server/messages/search.ts`) still selects FTS5's `snippet()` in the ranked query, so it runs for every readable match before LIMIT and costs time quadratic in a message's hits (every other search builds previews after ranking since D1721). `server/searchSnippets.ts` (`pageSnippets` with an `FtsTextSource`) is written to be reused.
- [ ] For lane MESSAGES: the 17 `.changes` reads under `server/messages/` (17 after the merge: `agentRuns.ts` about line 464 is the new one) (and `server/migrations/176_messages_webhooks.ts`, allowlisted in `tests/changedRows.test.ts`) still use bun:sqlite's count, which also counts trigger and cascade rows (D1723). None is wrong today (their tables have no such rows, or the check is zero / non-zero), but `webhookDispatch.ts` 285 compares to 1 and `webhooks.ts` 473, `events.ts` 114, `webhookDispatch.ts` 198 / 332 and `notifications.ts` 132 return counts. Move them to `changedRows()` and drop `messages/` from the guard's exclusion.
- [ ] D1723's `changedRows()` assumes the statement runs on `server/db.ts`'s `db`; a migration (its own Database) cannot use it. A second helper taking the Database would be needed if a migration ever compares a row count to 1.
- [ ] **Product question:** in an all-day (00:00–24:00) schedule, a booking cannot cross midnight, because a slot must fit inside one day's range: a 60-minute call at 23:30 is never offered (found from the flaky test, D1703). Joining a day's 24:00 end to the next day's 00:00 start would allow it.
- [x] The ranked query of a search ran on the server's one connection (hundreds of crafted large files could block everyone for seconds): searches now run in executor child processes with a deadline (`server/searchPool.ts`; notes, Files, whiteboards, collection rows, forms, goals, standups, contacts, Time entries, Bookings, Knowledge's keyword ranking).
- [ ] Search executors (after the second review's fairness change): a fresh account is not heavy, and cannot be stopped early, until its search has run 5 s, while a waiting search is refused after 3 s, so two fresh accounts whose searches run 3 s or more, started at once, can get ordinary searches refused (`SEARCH_BUSY` 503) during their first turn (scaled by ten: 2 fresh accounts refused 2 of 27, 4 refused 5 of 27, all in their first turn; 8 fresh accounts in the fairness test refused 2 of 27 within the first second). Options: a queue wait for searches that are not heavy that outlasts the heavy threshold, a longer memory of who was heavy (beyond the 60 s window), or an early stop for any search past the queue wait while someone not heavy waits.
- [ ] Search executors: the respawn backoff after executor deaths is one counter shared by all people, so one person's crashing searches delay executor starts for everyone; and a watchdog kill (2 s past the deadline) counts as a death during a search (review L7).
- [ ] Search executors: `cooldowns` entries are removed only when that person searches again (a stale entry per person who never returns; bounded by the number of people).
- [ ] Search executors: not verified under `bun --watch` (a reload may leave executors of the old server until their watchdog sees the parent change).
- [ ] Search executors: the cost of the AsyncLocalStorage that `serveRequest` wraps every request in is not measured.
- [ ] Search executors: with `SEARCH_WORKERS=1` no executor is kept for people who are not heavy (documented); a heavy person's search is only stopped early when someone else waits.
- [ ] Search executors: Chat's own-chat step (`SELECT DISTINCT chat_id … LIMIT 500`) has no ORDER BY, so which 500 chats are kept when more match is unspecified (as before it moved); the list itself is ordered by the chats' own query.
- [ ] Idle limits: a request kept open (`keepRequestOpen`, the SSE streams and the calls that wait for an agent run) lifts its connection's idle limit to none, and nothing puts it back when it ends; on a kept-alive connection the socket may then keep no limit after the stream ends. Not verified. (A limit a search raised is put back once the request is answered, since 2026-12-10.)
- [ ] Search executors: no admin page shows that executors cannot start (only the server log, once per retry); `/api/health` no longer says so because it is public.
- [ ] FTS5 queries not yet on the search executors, still on the server's connection with no deadline: Reports' schema search (`server/reports/schemaCatalog.ts`: an admin-set catalogue of table names, not member-written text) and Messages search (lane MESSAGES). Not measured. (Chat's own-chat search and the standup feed's word filter moved on 2026-12-10.)
- [ ] A note's indexed text is not capped (2 MB of Markdown by default): previews read only its first 262,144 characters (D1721), and the ranked query's worst row is a 2 MB note rather than Files' 256 KiB (D1726 (d)). Capping it would change which words of very long notes are found and needs a reindex.
- [ ] D1714 dedupes repeated phrases for Files search only; notes, whiteboards, collections and module searches still send repeats to FTS5 (not measured slow; would change their ranking as it did Files').
- [ ] D1716: for a phrase in no window whole, the window is the best by bm25 for any of its words, so the preview can mark one word somewhere other than where the phrase is; `matched_in` is right either way. Not seen on real files.
- [ ] D1708 previews of long texts: a phrase longer than about 64 characters is only found across a window cut as single words; FTS5's snippet() marks nothing where a long phrase overlaps itself (`"a a a a"` in `a a a a …`, as the whole-row snippet() did). Measured on synthetic texts and the seeded copy, not on the MSG-C QA server's data, and not looked at in a browser.
- [ ] D1701 was measured on a seeded copy shaped like the MSG-C QA uploads, not on that QA server's own data. (⌘K and the Files page were opened in a browser on the BACKLOG QA server with 40 such files: about 0.3 s from the last keystroke to results, the 250–300 ms debounce included; the API answered in 17–61 ms.)
- [ ] The editor lists' ARIA (D1704) was read in Chrome through the DevTools protocol, not heard with a screen reader (NVDA, VoiceOver); `aria-expanded` on a text box is outside ARIA 1.2's list for that role (the textarea composers make the same choice), so a validator may flag both.
- [ ] The emoji picker's lift of the card's comment box (`:has(.emoji-insert .ui-popup) { z-index: 4 }` in `src/ui/emojiSuggest.css`) was added to cover the avatars D1705 lowered; it is harmless and was left in place, but may no longer be needed.
- [ ] The board card's avatar stack was screenshotted only after D1705 (the before data had no assignees); the overlap order was checked by hit-testing at 1585, 1280 and 390.
- [x] With "Ctrl+Enter to send" (D1707) the note comments panel's placeholder takes the box's second row at 1280: fixed by D1711 ("Comment… @ to mention · Ctrl+Enter sends", one row).
- [ ] A real screen reader pass over the editor lists, the comment boxes and the card dialog is still to do.
- [ ] D1709 sends a note's waiting draft save on pagehide with `keepalive` when its body is at most 60 KiB (D1719; an ordinary request above that or when the browser refuses keepalive, so a larger note's last words can still be lost when the tab closes); it reached the server in every headless Chrome run, but Firefox and Safari were not tried, and a save already in flight at pagehide makes the flush wait for that one PUT, not its list reload (the second request then starts as the page goes). Forms' editor (own 700 ms timer) sends on unmount and warns on beforeunload, but has no pagehide send: checked, not changed.
- [ ] D1712's press-on-the-list rule was checked on the list's edge and with the wheel; headless Chrome draws no classic scrollbar, so dragging a real scrollbar thumb, and a touch drag of the list at 390, were not exercised.
- [ ] Messages keeps its own two copies of the Apple-platform check (`src/messages/formatKeys.ts`, `webhookModel.ts`); `src/ui/platform.ts` (D1711) is the one to converge on (lane MESSAGES).
- [ ] Files search previews: a run of 80 or more combining marks that the tokenizer folds away still cuts a word before the marks, which can leave a short prefix as its own token at a window's end (the documented long-run-of-marks corner).
- [ ] Files search: the largest allowed query (4 phrases of 8 words plus 8 terms) over a page of 50 hostile 256 KiB files costs about 1 s of CPU for previews (about 19 ms a row); bounded and linear, but above the 500 ms aimed for.
- [ ] docs/ARCHITECTURE.md: the viewer and guest Settings views and the per-route gates under /api/team were checked against code only.
- [ ] "@Name" in the comment box (D1733) is on for card comments only; Notes' comment boxes and the other `MentionTextarea` hosts still show `@[Name](user:…)` after a pick. Opt each in with `friendlyMentions` after its own QA.
- [ ] The phone drawer's footer is 12 px taller with the labelled timer chip (D1728), so one less row shows before the drawer scrolls.
- [ ] For lane MESSAGES: Messages' composer shares the mention model, so there a mention edited after picking still turns into plain text without a sign (the card boxes remove it whole since D1736).
- [ ] For lane MESSAGES: the pure mention model (`src/messages/messageMentionsModel.ts`) would be better in a neutral module (`src/ui/mentions/` or `shared/`) with Messages re-exporting it: shared UI (`src/ui/mentions/MentionTextarea.tsx`, `mentionUnits.ts`) now imports a Messages file.
- [ ] Card comment boxes (D1736): names of picked people get the browser's spell-check underline; a textarea's `spellcheck` is per element, so it cannot be turned off for the names alone (a rich editor would be needed).
- [ ] D1736: after Ctrl+Z takes back a pick, the "@query" it restores does not reopen the @ list until a new "@" is typed (the query is remembered as closed).
- [ ] For lane MESSAGES: typing "@[" before a picked name when a raw `](user:<uuid>)` follows later in the text can make the Messages model read one stored mention spanning the name (the model's `findMentions`), so the card box can store that span as a mention.
- [ ] Card comment boxes: a person's display name with "[" or "]" shows as written while typing, but is stored without the brackets (the stored syntax drops them), so the comment reopens with a different name.
- [ ] D1741: a pick that would run past a box's `maxlength` is written whole (as before D1736), so the box then holds more than its limit and the host refuses it on send; a notice at pick time, as the emoji list gives, would be clearer.
- [ ] D1737: the card dialog's column name is clamped at two lines with the browser's line clamp, which may cut the second line's last word with "…" rather than ending at a word (needs a column name of about 70 characters at 390).
- [ ] The button lint cannot tell a by-design child ellipsis from real overflow (both are "overflow"), so D1735's entries are per seeded label; a rule flag for "the button does not scroll, a child ends in …" would let one entry per selector be safe.
- [ ] Boards at 390: a board name longer than about 15 characters ends in "…" beside the three row icons ("Customer onbo…"); it could wrap to two lines.
- [ ] Pre-existing (UX review), at 390: start a timer, stop it from the drawer: the "Logged 0m" toast covers Settings.
- [ ] Pre-existing (UX review): avatar tooltips (D1731) are native `title`s only: nothing on touch or for keyboard focus.
- [ ] Pre-existing (UX review): in ⌘K a file whose title matches the query has no highlight in its title (only the preview line is marked, D1734).
- [ ] Pre-existing (UX review): `bun --no-env-file test ./tests/timeClient.test.tsx ./tests/tasksCardFace.test.tsx` (with the `./`) fails 4 of 18 in one process, reported at 42d62910 and 2b8122c5 and seen again after this round (a time-badge registry leaks between the files); without the `./`, or each alone, they pass.
- [ ] For lane MESSAGES (D1742): `tests/messagesReviewB.test.ts:323` and `tests/messagesOperators.test.ts:182` read SQLite plans with `db.query(\`EXPLAIN QUERY PLAN …\`).all()` on the shared connection; a cached EXPLAIN statement stays active after its rows, so after the next write every checkpoint failed with "database table is locked" (agentsSecrets' canary, then 17 agents/chat failures from the provider it left). The test preload now runs EXPLAIN statements one-shot, so nothing to do for the suite; if those files are touched, `db.prepare(…)` + `.finalize()` states the intent.
- [ ] The shell's "?" shortcut sheet and Customize sidebar push no history entry (not a guarded layer as the drawer and ⌘K are since D1744/D1746), so on a phone Back with one open likely moves the page too; checked in code only.
- [ ] Back with the editor's `:` (or @) list open closes the list and also goes back a page (the list is not a history layer; it no longer reappears on Forward since v0.54.1). Seen at 390, 1280 and 1585 in bl3's walk; a guarded layer would make Back close only the list.
- [ ] D1744: a link inside an app's own tree in the drawer (a recent board) navigates before the drawer's entry is popped, so the new page replaces that entry instead of being pushed over the page; Back is right, but the entry does not record the page it was pushed over (`PUSHED_OVER_KEY`), which only the removed-item step-back reads.
- [ ] D1745: files uploaded for a comment that is never posted stay in the person's Files (as before); the draft keeps them only for the tab's life.
- [ ] D1746: Forward reopens ⌘K empty (the query is not kept), as the drawer's Search and ⌘K always open.
- [ ] D1743: Whiteboards and Collections were checked in code only (their popstate listeners have stable dependencies), not walked in a browser; no seeded whiteboard on the BACKLOG QA server.
- [ ] MentionTextarea hosts without `friendlyMentions` (goal comments and check-ins, CRM notes; checked in Chrome at 1280 and 390 in bl3c): after Ctrl+Z Chrome selects the restored "@Pri", so the next key replaces it; D1748 collapses it for card boxes only.
- [ ] Not walked in a browser after BL-2's pick-through-the-browser change: the standup answer box (`QuestionInput` with a mention target) and the ItemTimeline boxes of forms, Town hall and Bookings (same component and code path as the goal comments that were walked).
- [ ] Button lint at 1280 (bl3c): 8 "padding" findings on the Bin's row actions ("Restore attach-ux.txt", "Delete attach-test.txt forever") once the QA Bin holds files; 0 in bl3's run with an empty Bin. Not investigated; no Bin code changed in bl3c.
- [ ] D1749: past offset 1,000 the Files page can only say "Add words"; a text-only file ranked below about 1,050 name matches is reachable only with more words.
- [ ] D1746 (also above): Forward reopens ⌘K empty; after a reload Forward onto a layer's old entry steps back off it instead of reopening the layer (the layer's key is not kept across a reload).
- [ ] D1744/D1746: a second Forward can be a no-op after drawer → Search → Back, Back (the palette's entry stays ahead and steps back off itself).
- [ ] At 360×640 the drawer's pinned Search/Home and its footer (timer chip, Settings, account) leave about 7 rows for the list.
- [ ] The Settings drawer (phone, on a Settings page) has no pinned Search/Home; only "Back to apps".
- [ ] D1745: nothing on a card shows that a comment draft is waiting, and the card does not scroll to it when it opens.
- [ ] Files: the filter text is not part of a history entry: Back from a folder to All files keeps the filter typed in the folder.
- [ ] A card opened from the board leaves keyboard focus on the card face behind the dialog, and Tab can reach the sidebar behind a card opened by URL (the card page has no focus trap).
- [ ] A drawer or palette move waits about 80 ms when another layer is open (`afterDialogsReleased` steps until every layer has released its entry).
- [ ] `server/forms/mcp.ts` filters the key's allowed forms after LIMIT, so `search_forms` can return fewer rows than exist.
- [ ] For lane MESSAGES: the conversation and thread panes were not walked by lane BACKLOG with D1744/D1746 (no seeded channels on the QA server); Messages' Create a channel and New message dialogs were (reload and Back, bl3fix).
- [ ] Button lint at 1280: the Bin's row actions (Restore, Delete forever) have 11 px side padding, under the lint's 12 px; they show only when the Bin holds items (none in the lint's usual empty Bin). Nothing overflows (screenshot at 1280 with 4 binned files); either 12 px in `src/bin/bin.css` or an allowlist entry.
- [ ] Button lint at 390, with a timer running on the QA server: the timer chip's "Stop timer" button on Home and Today is under the 44 px target (not seen with no timer running).

## Leftovers (lane EMOJI; plan in docs/plan/EMOJI.md)

- [ ] **Operator decision:** mail splits joined emoji (👨‍👩‍👧 arrives as 👨 👩 👧) because the mail filter removes U+200D with the other zero-width characters (D1424). Keeping a joiner between two pictographs would fix it; it is a change to a security filter.
- [ ] The `:` list and the picker in the chat composer, titles, and other plain textareas (D1410); the hook binds to any textarea.
- [ ] On a fresh page the `:` list can appear one key late while the emoji chunk loads; a textarea has no native undo after a `:name:` conversion; Android keyboards that compose words may never show the list (not tested on a device).
- [ ] Raise the Unicode cap above Emoji 15.0 when systems draw the newer ones (D1402); Slack-style aliases if Messages wants them (D1403).

## Leftovers (lane NCOMMENTS)

- [ ] Undo of a deleted note comment after its note was purged re-inserts generic `item_comments` rows (review L1; pre-existing generic behaviour).
- [ ] The comments panel's Open count counts the loaded threads (at most 500), while the toolbar badge counts all of them.
- [ ] The fail-closed draft check can hide a published quote that spans numbered-list items, tables, or HTML entities.
- [ ] At 390 px the @mention chip and Reply targets are under 44 px, and the phone ⋯ menu's entries are 42 px (shared menu).
- [ ] The Access level menu cuts the longer hints at 1280 and 1585 px ("Write the draft and publish; …" for Can edit; older than the lane, shared menu). The Can comment hint fits.
- [ ] A reader who is not an editor (viewer or commenter) sees "Draft saved" in the save indicator while the owner has a draft, which reveals that a draft exists. The indicator is unchanged from before the lane (seen for a viewer in the final QA).
- [ ] The phone layout with the on-screen keyboard up, and long-press selection, were not checked on a real device.
- [ ] Not built: comment search, a per-note Follow switch, live updates.
- [ ] The @mention popover covers the composer's Send row while it is open.
- [ ] The note column is about 340 px wide at 1280 px with the comments panel docked.
- [ ] The bell popover path of a note comment notification was not clicked in the browser (sign-in rows filled the popover); it runs the same `openNotificationPath` as the Notifications page, which was.

## Leftovers (lane MESSAGES; plan in docs/plan/MESSAGES.md)

- [ ] MSG-D server (LOW): an incoming webhook's `username` is folded for case and diacritics only; look-alike letters from other scripts (Cyrillic "а" for Latin "a") can still imitate a member's name (the BOT badge always shows).
- [ ] MSG-D server (LOW): the per-webhook outgoing cap (60 a minute), the incoming 60 a minute, Send again / Test (10 a minute) and card clicks are counted in memory: a restart resets them.
- [ ] MSG-D server (LOW): outgoing deliveries go one at a time per webhook, in order, so a failing delivery holds the webhook's later ones through its retries (up to about 7 h) unless it is paused first (20 failed attempts).
- [ ] MSG-D server (LOW): a message deleted after its delivery left the 7-day log sends no `message.deleted` (deletes go only to webhooks that were sent the message within the log).
- [ ] MSG-D server (LOW): a `Content-Length` over 64 KiB on the incoming URL gets the public middleware's JSON 413 (`TOO_LARGE`), not the word `too_large` a chunked body gets.
- [ ] MSG-D server (LOW): a username override is checked against the team's names when the message is posted; a member renamed later to that name is not caught retroactively.

- [ ] The shell's `app-sidebar-foot` shifts by about 0.0005 on page load (outside Messages; not checked on older builds).
- [ ] The image viewer has a fixed height and leaves empty space under a wide image (shared `AttachmentPreview`, same outside Messages); an archived channel's intro still shows the "#" box.
- [ ] Chat's code-block Copy button is under 44 px at 390 px (shared renderer, also in Messages); intentional existing design or a fix for Chat's owner?
- [ ] Townhall's `useLiveState` EventSource may hold a connection across reloads as Messages' stream did before its pagehide fix (not checked).
- [ ] The shell's `.app-page:has(> .split-layout)` rules became the `app-page-split` class in MSG-C (D1550: the ~100 ms task after a popup closed is gone); other modules' composers were never measured for per-key recalculation and may now be cheaper too (Messages keeps its textareas uncontrolled anyway).
- [ ] Each message write wakes every open stream, which re-queries the log (bounded by 500 streams); a per-channel wake list would cut it.
- [ ] `list_message_events` without a cursor replays up to 7 days of events (paged by 100); consider starting at the head unless asked.
- [ ] The web app's 30 posts a minute does not apply to keys (the per-key MCP/REST write limits and the `message_post` daily bucket do).
- [ ] No test for the lost-wake-after-ping fix in the stream loop (a write during the ping write must not wait for the next wake).
- [ ] MSG-A UX review: a code block without a language shows a "code" label; it comes from Chat's shared Markdown renderer (`src/chat/markdown/render.tsx`), left as it is for Chat's owner to decide.
- [ ] Copy link / Copy text still confirm with a toast (the only feedback a copy has); Mark unread, channel updates and errors no longer toast in Messages. If the toaster over the composer still bothers, the shared toaster needs a bottom offset per module.
- [ ] Non-members previewing a public channel poll every 15 s instead of streaming.
- [ ] The inline edit has the `:` list but no emoji button (the edit row's buttons are below the text, so a picker there would cover it); add one if people ask.
- [ ] Opening the thread pane narrows the timeline; a channel pinned to the bottom can end a few pixels short of it after the reflow (seen once in MSG-A QA, not reproduced; MSG-B's ladder screenshots ended pinned, not re-checked specifically).
- [ ] MSG-B: the phone header's ☰ dot (`attention`) follows only the Inbox and the bell; a module badge (Messages' unread dot) shows inside the drawer but does not light the ☰ dot. Wiring it means AppFrame reading every module's badge hook outside the sidebar.
- [ ] MSG-B: the sidebar badge polls `GET /api/messages/unread` only while its row is mounted, so on a phone it fetches when the drawer opens (the drawer's sidebar is not mounted while closed).
- [ ] MSG-B: a channel evicted from the kept panes (four since the MSG-E fixes) and opened again with more than 120 cached rows still paints progressively (newest 30 first) and can shift its top day by the row-height estimate (40 px a row reserved); a first page (≤ 100 rows) never does. Measured load shift is 0 in the budget run.
- [ ] Later waves (MSG-E, docs/plan/MESSAGES.md §4): keywords, do-not-disturb and quiet hours for push, forwarding a whole thread, scheduled send, bookmarks, custom sidebar sections; from D1569: answering a webhook in its HTTP reply, select menus and modals on cards, images in webhook posts.
- [ ] MSG-D client (LOW): a card button's pending line under the buttons appears with the click and moves the rows below by one line (user-initiated: not counted as layout shift; the card's own size changes when the bot answers).
- [ ] MSG-D client (LOW): Integrations shows managers the incoming count, but members only what leaves the channel (the server sends members no webhook list, by design); a member's summary therefore never mentions incoming webhooks.
- [ ] MSG-D client (LOW): switching a direction off in Settings → Workspace does not send `channel.updated`, so an open private channel's banner goes on its next load (the server already reports no hosts while the switch is off).
- [x] MSG-D client (LOW): the Slack mapping turned an attachment's title into both a status pill and a header: fixed in the MSG-D fix round (the pill only without a title). Still open: a titled attachment's colour is not shown at all, since cards have no edge tone.
- [ ] MSG-D client (LOW): at 390 the New message chip's × is now 44 px (MSG-D fix round); Markdown links inside webhook text are still 38–39 px tall (the shared renderer, as in Chat).
- [ ] MSG-D fix round: a public channel shows its outgoing notice only in its details (no banner); decide whether public channels need the line too.
- [ ] MSG-D fix round: a member (not a manager) never sees who set a webhook up; only managers see "added by" in Integrations (a webhook's posts do show it).
- [ ] MSG-D fix round: the in-memory rate windows (incoming posts, Send again and Retry now, re-auth failures at the webhook routes, card clicks) reset when the server restarts.
- [ ] MSG-D fix round: deletes are not sent to outgoing webhooks for messages older than the 7-day delivery log (Nook no longer knows whether the receiver had them).
- [ ] MSG-D fix round: the incoming `username` check (fold, look-alikes, reserved names) and its limits are not documented for tool authors beyond USING.md; an "Unknown name was replaced" hint in the response is not offered (Slack answers `ok`).
- [ ] MSG-D fix round: a real GitHub (or other tool's own) event payload posted to an incoming webhook is refused `no_text` because it is not Slack format; a per-webhook "template" or GitHub mapping would be a feature of its own.
- [ ] MSG-D fix round: "You chose …" (D1578) lives in the tab only: a reload, another device or another tab does not show it.
- [ ] MSG-D fix round: "How to allow it" links to OPERATIONS.md on GitHub (Nook serves no docs pages); a self-hosted docs URL setting would let operators point it at their own copy.
- [ ] MSG-C server (LOW): agent cards indexed for search before migration 175 keep their Markdown in the index (and in snippets) until edited.
- [ ] MSG-C server (LOW): the names of files that did not travel with a forward ("File not shared") are visible to the target conversation's readers.
- [ ] MSG-C server (LOW): `has:pin` alone on a large instance pages through many empty windows (each page checks at most 2,000 candidates); the client keeps paging on request ("Search older messages").
- [ ] MSG-C server (LOW): an archived channel's stream frames still reach its members (harmless: it is read-only), not filtered.
- [ ] MSG-C server (LOW): a blocked user's access to message files is checked in code, not covered by an HTTP-level test.
- [ ] MSG-C server (LOW): no thumbnail route: image previews load the full original (up to the upload limit); server-side thumbnails would cut bytes on image-heavy channels.
- [ ] MSG-C client: the formatting row and its shortcuts are in the message box and the thread box, not in the inline edit (its buttons sit under the text and a row there crowded it); add them to the edit if people ask.
- [ ] MSG-C client: a group conversation has no search operator (`in:` takes a channel name or `@person` for a 1:1 DM), so the search page's Conversation picker lists channels and 1:1 DMs only; old `channel=` links still filter.
- [ ] MSG-C client: on a cold page load the Starred section appears with the list (after the skeleton), nudging the Channels heading down once (layout shift 0.003, the list column; the timeline stays at 0). The pin count appearing in the header moves the header tools a few pixels once (0.00001).
- [ ] MSG-C client: a sent message loses its reserved "Sending…" line when the server answers (as every send since MSG-A): the file boxes keep their size, the row is 17 px shorter; at the bottom the view stays pinned (no layout shift is counted).
- [ ] MSG-C review fixes: orphaned uploads from chips removed before sending stay in the uploader's Files › Attachments until the attachment sweeper bins them a day later, so they clutter "From Files" meanwhile (left to the existing sweeper on purpose).
- [ ] MSG-C review fixes: `@channel` in a large conversation shows a one-line note under the box ("@channel will notify the 33 other people here."), not a Slack-style blocking confirm; add a confirm if people ask.
- [ ] MSG-C review fixes: the formatting row (and Ctrl+Shift+U) is still missing in the inline edit.
- [ ] MSG-C review fixes: search hits show their files, but file names are not indexed: `q3-report` does not find a file-only message (only `has:file` and the words of a message do).
- [ ] MSG-C review fixes: a mention written inside a link's text (`[see @[Priya](user:…)](https://…)`) is still recorded and drawn as a chip inside the link (server and client agree); excluding link text needs the same rule in `extractMentions` and `findMentions`.
- [ ] MSG-C review fixes: a public channel a non-member reader never joined does not reach Browse live when it becomes public (non-members get no stream events): Browse reloads when it opens and when one of your own conversations changes.
- [ ] MSG-C review fixes: Ctrl/⌘+Shift+C (code) is kept but no longer advertised: Chrome and Firefox take it for their element inspector on Linux, Windows and macOS before the page sees it.
- [ ] MSG-C review fixes: under "Nothing", a direct message's ordinary messages no longer add to its yellow number (same as mute; only direct @mentions do). Revisit if people expect DMs to keep counting under Nothing.
- [ ] MSG-C client: a list row's ⋯ settings menu opens right-aligned under its button inside the list column; at the narrow list width (232 px) it fits exactly, a wider menu would be clipped by the column.
- [ ] MSG-B client: the Threads view's reply box opens the thread (no inline quick reply yet); a real reply box on each card would post from the list.
- [ ] MSG-B client: the Threads row's count comes from the first Threads page (20 threads) and is kept live from roots seen in frames; a followed thread beyond the first page with new replies is not counted until it is seen. A server count in the bootstrap would make it exact.
- [ ] MSG-B QA: search hits and ⌘K rows show an agent card's text fallback as written, so markdown in it reads raw (`**12 services**`, `[CHANGELOG](https://…`); either the card's fallback is stored as plain text or the snippet is rendered without markdown marks.
- [ ] MSG-B QA: after the reaction picker closes, focus returns to the row's Add reaction button, so that row keeps its toolbar while the pointer shows another row's toolbar: two toolbars at once on computers. Decide whether a pointer hover elsewhere should hide the focus toolbar.
- [ ] MSG-B client: the search page's person filter lists people from `/dm-candidates` (20 at a time, searched as you type), so a person you cannot DM (a guest's view) cannot be chosen as a filter; a dedicated "authors" list would be exact.
- [ ] MSG-B client: the Settings → Notifications Messages row was checked with the mail settings answered as configured (the QA server has no mail and production refuses the file transport); a check on a server with mail is still to do.
- [ ] MSG-B review: `MENTION_COUNT_SQL` walks a person's mention rows per channel; it needs `channel_id`/`seq` on `message_mentions` or one grouped pass.
- [ ] MSG-B review: the `@channel` refusal above 30 members and "Become owner" were not driven by the UX reviewer.
- [ ] MSG-B review: inline edit of a message whose mention target has since left the channel (the `@Name` token and the save) is not checked.
- [ ] MSG-B review: a just-opened DM goes to the top of Direct messages only until the list is loaded again (a reload sorts it by activity, then newest created); a server-side "opened at" would keep it.
- [ ] MSG-B review: a reaction picked from the full picker before the emoji set has loaded is added once it loads (or says "Emoji couldn't load" under the message); there is no loading state while it waits (normally milliseconds).
- [ ] MSG-B review: switching the browser's device emulation between a touch phone and a desktop remounts the whole shell, so the open channel is placed again like a new visit (at its New line); a live resize of a desktop window keeps the place across all layout steps.
- [ ] MSG-B review: Forward after closing the phone's "More emoji" sheet with Back does not reopen it (the people sheet does reopen); "More emoji" replaces the action sheet, so Back ×3 (not ×4) returns to the list.
- [ ] MSG-E QA (LOW): a failed answer for a used-up AI budget and the `BUSY` refusal were not staged in the browser (they need budget and slot settings changed); both sentences are covered by tests. File and event previews were not staged either (note, task, channel and message were).
- [ ] MSG-E server: an agent run in Messages is an `agent_runs` row with `via = 'chat'`, no chat and `label = 'messages'` (widening `via` would rebuild the Chat module's table family, as 051 did), so the Audit log (API/MCP/Reports runs) does not list it and nothing ever deletes those metadata rows (chat runs go with their chat); review E pruned them with the agent audit retention (done); listing them in the Audit log as metadata-only rows ("in Messages", no conversation) still needs a `messages` via in `AUDIT_VIAS` and the Audit log page (server list, detail, export, facets and `src/chat/AuditLog.tsx`).
- [ ] MSG-E server: the per-conversation cap is charged after the Chat module's slot and budget checks (a refused run costs no cap), so when both a full cap and a busy poster apply the poster hears `BUSY`, not `CONVERSATION_LIMIT`.
- [ ] MSG-E server: a change of Chat's `chat_roles`, a provider added or removed, or an agent unshared sends no `channel.updated`, so an open channel's `canMentionAgents` and `@` list follow only on its next load (a mention is still refused at once).
- [ ] MSG-E server (review E): conversation runs with knowledge are bounded to 3 model calls and 2,500 output tokens in all, but no test drives a knowledge run to its step bound (the scripted model searches once).
- [ ] MSG-E server (review E): link previews now lex each message with marked (the renderer's parser) instead of linear regexes; a memo by text hash (2,000 texts) keeps re-reads cheap, but a page of 100 long crafted messages costs one lex each on first read.
- [ ] MSG-E server: a reply that finishes after a follower read the thread keeps the `seq` it started with, so it is not counted unread for them then (the "Thinking…" row never counts; agents are among `replyUsers` since the MSG-E fixes).
- [ ] MSG-E (fixes): conversation runs are not listed in the agents' Audit log (ids-only `messages.agent_run_*` and `agents.run.*` audit rows exist); see the `AUDIT_VIAS` item above.
- [ ] MSG-E (fixes): no `channel.updated` when an agent's sharing, Chat's roles or providers change; the POST's refusal is the source of truth until the channel loads again.
- [ ] MSG-E (fixes) QA: a guest's view of previews, and collection and whiteboard cards, were not seen in the browser (covered by tests).
- [ ] MSG-E (fixes): a root reloaded while an answer started during a stream gap says "… is thinking…" only once a frame or the thread page shows the run (frames tracked for the thread take precedence over a root's `agentRunning`).
- [ ] MSG-E (fixes): at 390 a preview card's title stays on one line (two lines would not fit the fixed 52 px card the row reserves); the text got the room the icon and gaps gave up instead.
- [x] MSG-E (fixes): the "Agents in Messages switched off" audit row the UX reviewer saw once while only navigating to Settings → Workspace was not reproduced; the page saves only on a switch's click, with a CAS revision and the one changed key. (MSG-E closing: the one path found is a second Enter or Space on the switch right after "Switch on" (focus returns to it, switching off asks nothing); a switch that asked first now ignores a press within 600 ms of settling)
- [ ] MSG-E (closing): a hide that arrives from another device (`read.updated`) does not purge the views' `live` copies and `agentThreads` of that DM as a local hide does (no access leak: the hidden DM stays readable).
- [ ] MSG-E (closing): "This part couldn't load." is one notice per failed part in the whole app (the first place still mounted holds it), not one per screen.
- [ ] MSG-E (closing): the reserved preview height equals the rendered height by the CSS rule (a static test); no test measures a rendered card at 390.
- [ ] MSG-E (closing): `YOUR_LIMIT`'s "twice" is written in `shared/messages.ts`, not derived from `agentRunsPerPersonPerMinute`.
- [ ] MSG-E (closing): the Messages chunk is 59.8 KB gzip of its 60 KB budget after the Pins pane moved into the views' chunk; the next Messages feature needs another part split out first.
- [ ] MSG-E (closing) QA (LOW): "Try again in a minute" after `YOUR_LIMIT` can take up to ~90 s (the minute window is a sliding estimate that still weighs the previous minute's two runs).
- [ ] MSG-E (closing) QA (LOW): the Pins pane cuts a long pinned message at 9em with no fade, so an agent's code block shows half its "Copy" button (since MSG-C, any long message; 390 and 1585 seen).
- [ ] MSG-E (closing) QA (LOW): `/messages/<channel A>/t/<a message of channel B>` opens B's thread under A's name in the thread header (seen with a hand-made URL; links the app writes are always consistent).
- [x] MSG-E server: `GET /mentions` builds each hit's view (and its link previews) one message at a time (30 small batches); grouping by conversation as Threads does would make it one batch per conversation. (review E: one batch per conversation)
- [x] MSG-E server: key tools (`read_messages`, `read_thread`…) build full views and so resolve link previews that `agentMessage` then drops; passing `previews: false` there would save the work. (review E: `previews: false` in get_message, read_messages, read_thread, list_pins and the feed)
- [ ] Watch: `tests/agentsSecrets.test.ts` "the API is write-only…" fails with `SQLITE_LOCKED` on `PRAGMA wal_checkpoint` when it runs right after `tests/messagesOperators.test.ts` (also on main at f41d0ef3), and the provider it leaves behind then fails `tests/agentsChat.test.ts`; seen only when the file order puts them together.

## Leftovers (update notice, v0.49.0)

- [ ] A chunk failure in a lazy app can reach the root error boundary before a leave confirm is answered (the crash card has its own Reload).
- [ ] ⌘K "Reload to update" by Enter did nothing once in QA (likely browser-pane focus); not reproduced.

## Leftovers (test fixes, v0.48.1)

- [ ] `tests/today.test.ts` "notes and drafts: the share matrix…" timed out once (5 s) under Docker load; watch it.
- [ ] Test accounts pile up (782 active by `team.test.ts`; the Team list stops at 500). Use `retireUsersAfterFile` in the heavy files.
- [ ] "every sort the server takes opens as saved…" failed once in a 67-file subset run (passes in full runs); not investigated.

## Leftovers (lane W3-WIRE, D1049)

- [ ] `scripts/workspaceAgentEval.ts` (scripted provider: log time from a summary, check in on a goal, update a deal, answer a standup, all as proposals) and its real-model run.
- [ ] A time-entry change hook for the Goals `time` source (it refreshes on reads and the 5-minute sweep today).
- [ ] Standup answer suggestions from the calendar (D936, deferred by D1194): the answer sheet suggests cards you finished, logged time on, or have due, and last round's plan, but not the day's events from your calendars (Time's "From your day" query, D890, could be shared).

## Waiting on the operator


- [ ] **Real-model check of chat agents on data sources** (lane AGENTSQL, D592): only the scripted provider has called the data tools. On a host with a working model, give an agent a data source (Settings → Report data sources → Chat agents may use this data source) and check that it searches before it queries, aggregates in SQL rather than paging raw rows, and summarizes instead of repeating the table.

- [ ] **Real-model eval of report generation** (D488 chart kinds, D489 parameters): only the scripted provider has run. Run `bun --no-env-file scripts/reportEval.ts --clickhouse <test ClickHouse>` on a host whose Nook has a working model provider (it falls back to Settings → AI; the local instance's OpenAI key is a placeholder), or set `REPORT_EVAL_*`, or regenerate reports on the VM (docs/OPERATIONS.md "Report generation eval"). Check: the five kind cases (`onboarding_funnel`, `cohort_retention`, `quota_attainment`, `latency_spread`, `plan_flow`) get fitting chart kinds, and a doc that names a window or a dimension gets a date range or filter. Tune the prompts from the scores.

## Small fixes (lane SMALL)

- [ ] Inspect → "From the doc" (D518) needs the plan todo's `docRef` (`d2`); the scripted QA provider never sets it, so only a real model's runs show it. Check after the real-model eval.

## Leftovers (lane CLAUDE)

- [ ] Claude, checked only against a fake (lane CLAUDE, D539): on the VM, confirm Anthropic accepts `x-api-key` and `Authorization: Bearer` together on `/v1/chat/completions` and `/v1/models`, and Test tool calling reads "Tool calling works (auto)"; keys not scoped to a workspace also need `anthropic-workspace-id`, which Nook cannot send yet.

## Leftovers (lane FILT3)

- [ ] D567's plain `col BETWEEN {id_min} AND {id_max}`, already in agent-written reports, drops NULL and NaN rows even at Any (D675 proved it on 26.6); the prompts now show the guarded form, but stored reports keep theirs until regenerated or edited.
- [ ] **Show the block** (D674) was checked in headless Chrome (scrolls, focuses the block); try it with a screen reader and in a real phone browser.
- [ ] D679 only sees a date range written with a zone (`toDate(col, '<zone>')`). One added while the report's and the data source's zones agreed is written `toDate(col)`; if the schedule's zone later differs from the data source's, nothing flags it. Detecting it needs the column's zone (catalog type, or the source's `timezone()`) per condition.

## Leftovers (lane VIEWS2; plan in docs/plan/TASK_VIEWS.md)

- [ ] Cross-board swimlane rows (D665) are built from the loaded cards (200 a page), so a row's count is of loaded cards, not the whole match as lane counts are; a server row count (`rowCounts`, like `laneCounts`) would make them true.
- [ ] **Reorder pinned views…** (D667) is in a pinned view's ⋯, so a manager opens one pinned view first; the board's **View** picker could offer it from All cards too.
- [ ] On phones a swimlane page shows only the rows that have cards in that column, so its **+** reaches only those rows (New card covers the rest).

## Leftovers (lane LOCALEMB)

- [ ] Local embeddings (D544–D546) are checked against the real model only by the opt-in `LOCAL_EMBEDDINGS_MODEL_TEST=1 bun --no-env-file test tests/localEmbeddingsModel.test.ts` (and once in the image, by hand); the Docker verify stage has no model files. Run it on the VM after the 0.44.0 image lands, and index a real base there to see the CPU per passage on its cores.
- [ ] The English variant (bge-small-en-v1.5, D686) is checked against the real model by the same opt-in test (its English block, `LOCAL_EMBEDDINGS_ENGLISH_DIR`) for ranking, determinism, and windows, but against no independent reference vectors (no transformers.js or Python ONNX Runtime on the lane host); on the VM, build with `LOCAL_EMBEDDINGS_MODEL=all`, run the opt-in test in the image, and compare a few vectors with sentence-transformers' `BAAI/bge-small-en-v1.5` (CLS, normalized) to four decimals.


## Leftovers (lane BACKUP)

- [ ] Litestream and the S3 archive path are proven against the fake S3 only (tests/litestream.test.ts runs the real 0.5.17 binary when `LITESTREAM_TEST_BIN` is set). On the VM after the 0.45.0 image: set `BACKUP_TARGET`, `LITESTREAM_ENABLED=true`, check Settings → Backups reads "Replicating" with no sync errors, and run `restore-drill` and `restore-drill --from litestream` against the real bucket (R2/AWS: path-style, region `auto`, multipart, and `BACKUP_S3_SSE=required`).
- [ ] `BACKUP_S3_OBJECTS=copy` (D687) is proven against the fake S3 only (objects of a few MiB); on the VM, with a copy of the real bucket's size, time one run and the drill, and check the disk estimate against the archive's size.

## Watch (no work unless it shows up)
- Reports "Runs panel" client test failed once under full-suite load after lane CAP's rebase (passed alone, 40/40: `tests/reportsIntegrationClient.test.tsx` and `tests/reportsViewClient.test.tsx`). Not the server test D1702 fixed; untouched and not reproduced. If it recurs, give it a clock or CPU-time budget.

- Chat and agent-editor buttons the lint flags (a reply's Edit / Copy / Regenerate, the chat row, the Agents / Audit log / Settings links, the "Used N tools" toggle, the agent chip, Back and More at 390; the agent editor's emoji trigger, Save width, and Agents back link): **intentional existing design** (operator, 2026-10-22: screens built earlier stay exactly as they are). Not to be changed; add them to scripts/buttonLint.allow.json if the lint's screens ever open a chat.

- Settings → Report owners past 50,000 reports: "You can't open" counts every live report on its first page (166 ms at 200,000); a blocked co-owner of a third of all reports slows the unmanaged list (205 ms at 200,000). Fix then: count the readable set from its parts, or cache the count for a minute (D506).
- PDF worker memory: Bun 1.4.2 ignores Worker `resourceLimits` (D513); bounded by 16 MiB, 300 pages, 15 s, one at a time. Add a heap limit if Bun gains one.
- `tests/restV1.test.ts` parity flake: not reproduced since lane FTS bracketed the REST call with two MCP reads; if it recurs, the failing tool name pins the shared state.

## Standing rules for agent briefs

- **Agents and lanes.** Subagents run on Opus 5.5 at medium effort. One writer works on `main` at a time. Any parallel lane uses its own worktree, with pre-assigned ports and migration ids, and merges back promptly. Releases are serial.
- **Visual QA.**
  - UI changes need screenshots at 1585, 1280, and 390 px, which the director reviews for squished or clipped buttons, overlaps, and wasted width.
  - A shared-style change must keep screens outside its module identical. Check with `scripts/buttonMetrics.ts` (diff plus lint).
- **Processes.** Never stop processes by name or pattern (no pkill/killall); stop only your own pids. Production and QA containers run `bun server/index.ts` as the same host user.
- **Scratch files.** Each agent keeps its scratch files in its own subfolder of the scratchpad (`<scratchpad>/<lane>/`). Never delete or reuse another lane's files.
- **Browser QA.** Use your own `<lane>.localhost:<port>` origin and your own tab or profile, because the session cookie is shared across localhost ports.
- **Tests.**
  - Run with `bun --no-env-file test`.
  - Tests that spawn `bun` use `--no-env-file`.
  - The Docker verify image has no `docs/` and no `git`, so guard with `test.skipIf` / `Bun.which`. It does copy `scripts/` and `evals/`; a test that imports another repo folder needs that folder added to the Dockerfile's `verify` stage.
  - Run `docker build --target verify -t nook-verify-<lane> .` before a release (it must pass; remove the image after).
  - Use `tests/support/agentRuns.ts` and `clock.ts` for timing-sensitive tests, and `cpuTime.ts` for work budgets.
- **TODO.md.** Remove an item in the same commit that ships it.
- **Docs site (`site/`, GitHub Pages).** `index.html` is features first: a new app or module gets a section under "Using Nook" and a nav entry (`tests/docsSite.test.ts` checks every module); operator setup goes under Self-hosting or Operations.
- **Release notes on a release.** With the version bump: `CHANGELOG.md` gets the full entry and README's "What's new" its three bullets. On the docs site, add a `<section id="whats-new-X-Y-Z">` at the top of `site/releases.html` (and its link at the top of that page's "Release notes" nav), replace the `#whats-new` box on `site/index.html` with the same short notes (keep its "All release notes" link and id), and bump the `v…` badges, the footers, the "What's new in v…" nav entry, and the hero's "New in" pill. Upgrade steps go in `docs/OPERATIONS.md` and the Upgrading section. `bun --no-env-file test tests/docsSite.test.ts` checks that the two pages agree with `package.json`.
