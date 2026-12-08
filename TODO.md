# Nook implementation tracker

Only open work lives here. Remove an item once it is done. Shipped work is in [CHANGELOG.md](CHANGELOG.md), the docs site's [release notes](https://pankajsoni19.github.io/nook/releases.html), and `git log`.

- Plans of record: `DEVELOPMENT_PLAN.md`, `docs/plan/research/`, [reports plan](docs/plan/WAVES_45-48_REPORTS.md), [report theme](docs/plan/REPORT_THEME.md), [workspace modules](docs/plan/WORKSPACE_MODULES.md).
- Contracts: [API](docs/plan/API_CONTRACTS.md) · [Threat model](docs/plan/THREAT_MODEL.md) · [Test plan](docs/plan/TEST_PLAN.md).

**Current state (2026-12-07).**
- **v0.54.0** (2026-12-07): Messages wave MSG-D (interactive agent cards, the feed held open and streamed, bots in DMs, incoming and outgoing webhooks behind admin switches) and the README and docs refresh. Before it, **v0.53.0** (2026-12-06): Messages wave MSG-C (files and images, pins, forward, archive, delete and convert, notification levels, mute and star, search operators, formatting toolbar); **v0.52.0** (2026-12-06): Messages wave MSG-B (DMs and group DMs, @mentions, notifications, thread follows, Threads and Mentions views, message search, any-emoji reactions); **v0.51.0** (2026-12-05): Messages wave MSG-A (channels, threads, realtime, unread, reactions, agent cards, MCP/REST tools and the event feed); **v0.50.0** (2026-12-05): emoji while you write and threaded comments on notes; **v0.49.0** (2026-11-18): the new-version notice; **v0.48.1** (fixes) on **v0.48.0**: PRs #3–#12 (workspace modules, left sidebar, ⌘K search everywhere, @mentions, Tasks keys/timeline/priority, friendly URLs). Every merged PR from now on gets a GitHub release.
- Migrations: **001–123, 155, 160, 165, 172–176** are released and immutable (176 in v0.54.0, 175 in v0.53.0, 173–174 in v0.52.0, 172 in v0.51.0, 165 in v0.50.0; the rest by v0.48.0); earlier: **001–078** (045, 054, 067, 070, 071, 072, 075 unused; 054 reserved for Messages). **166–171** are unused or reserved (170 for an emoji skin-tone preference), and **177–189** stay reserved for Messages. Parallel lanes take id blocks, so check `server/migrations/` and `server/migrations/workspace/index.ts` before picking one.
- Development lands on `main` through pull requests, each after its gates pass.

## In flight (requested 2026-12-05)

- [ ] **Keep building until the weekly credits run out (operator, 2026-12-08)** — root director keeps lanes running without waiting for further input: lane MESSAGES on wave MSG-E, and lane BACKLOG (own worktree, decisions D1700–D1749, threats T860–T889, migrations 190–194, QA at backlog.localhost:22340) working through the leftovers below that need no operator decision and do not touch Messages files. Each finished wave is reviewed from screenshots, merged, gated and released as usual.
- [ ] **Messages module** (lane MESSAGES; research in docs/plan/research/2026-09-30-messages-module.md, reopened 2026-12-05 after the 2026-10-12 "not planned"; plan in docs/plan/MESSAGES.md, decision log in docs/plan/MESSAGES_DECISIONS.md; migrations 172–176 released, 177–189 reserved; D1500–D1699, T760–T859): Slack-style messaging with channels, DMs, threads, @mentions and a clean UI, and authenticated agents that send structured data in and get structured data out. All four planned waves shipped (v0.51.0–v0.54.0): **MSG-A in v0.51.0** (channels, threads, realtime, unread, reactions, agent cards and tools); **MSG-B in v0.52.0** (DMs, mentions, notifications, thread follows, search, full emoji reactions); **MSG-C in v0.53.0** (files and images, pins, archive and delete, forward, notification levels and mute, star, conversions, search operators, formatting toolbar); **MSG-D in v0.54.0** (interactive agent cards, the feed held open, bots in DMs, incoming and outgoing webhooks, each behind an admin switch). What remains is the operator's decision on the two open boundaries (below) and the leftovers.

## Leftovers (docs refresh)

- [ ] docs/OPERATIONS.md still carries internal ids in older sections (decision numbers, "Wave 24/27/34/40–44", "lane BACKUP/AGENTSQL/…"), mostly in the Agent chat, Vault, Backups and pre-0.48 upgrade notes. Reword them in plain language.
- [ ] docs/ARCHITECTURE.md predates most modules: its migration table stops at 022, the API surface list has no workspace modules, Vault, Chat, Reports or REST v1 routes, the Bin's `type=` list is partial, "UI → Apps" still describes the Today launcher before the sidebar, and there are no sections for Vault, Chat and agents, the workspace module framework, or the Inbox. Note comments, Emoji and Messages were added in the refresh.
- [ ] docs/USING.md → Settings lists the Account sections without Backups, Report data sources and Report owners (admins).
- [ ] README "Workspace modules" still says seven modules: Messages registers through the same framework but has no Insights or access container, so it got its own README section instead of joining the list. Decide whether the README should call it the eighth.
- [ ] The refresh was checked against the code and the as-built plans; the running app was not opened for it.

## Leftovers (lane EMOJI; plan in docs/plan/EMOJI.md)

- [ ] **Operator decision:** mail splits joined emoji (👨‍👩‍👧 arrives as 👨 👩 👧) because the mail filter removes U+200D with the other zero-width characters (D1424). Keeping a joiner between two pictographs would fix it; it is a change to a security filter.
- [ ] The `:` list and the picker in the chat composer, titles, and other plain textareas (D1410); the hook binds to any textarea.
- [ ] The rich editor's `:` list sets no `aria-activedescendant` / `aria-expanded` on the editor (the textarea does); the @mention list has the same gap.
- [ ] On a fresh page the `:` list can appear one key late while the emoji chunk loads; a textarea has no native undo after a `:name:` conversion; Android keyboards that compose words may never show the list (not tested on a device).
- [ ] Raise the Unicode cap above Emoji 15.0 when systems draw the newer ones (D1402); Slack-style aliases if Messages wants them (D1403).
- [ ] Not from this lane: in the card dialog, comment avatars (`z-index: 3`) paint over the sticky comment composer when a comment scrolls under it.
- [ ] The button lint (`scripts/buttonMetrics.ts lint`) reports 111 padding findings on a fresh instance, the same on v0.49.0 and v0.50.0 (sidebar account, Search and Back buttons, the timer, Today's Start timer): allowlist them or fix the side padding. The v0.50.0 release diff against v0.49.0 changed no button.

## Leftovers (lane NCOMMENTS)

- [ ] Undo of a deleted note comment after its note was purged re-inserts generic `item_comments` rows (review L1; pre-existing generic behaviour).
- [ ] The shared comment composer's placeholder says "⌘ Enter" on phones (review L5).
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

- [ ] Found in MSG-C QA, belongs to Files: `GET /api/search?scope=files` took about 12 s on the QA data (many 105 KB text files), before and after the wave, so ⌘K shows "Searching your apps…" that long. Not caused by Messages; needs a look by the Files owner.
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
- [ ] MSG-B: a channel evicted from the three kept panes and opened again with more than 120 cached rows still paints progressively (newest 30 first) and can shift its top day by the row-height estimate (40 px a row reserved); a first page (≤ 100 rows) never does. Measured load shift is 0 in the budget run.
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
- [ ] MSG-E client (LOW): the thread summary's agent tile and "… is thinking…" come from live frames and loaded thread pages; after a reload, a thread whose answer is still running shows the plain "N replies" until the answer's frame (the root's view carries no agent, and `replyUsers` are user ids).
- [ ] MSG-E client (LOW): a mention inside a thread whose summary already shows avatars: the agent's tile joins them when its "Thinking…" row arrives and moves "1 reply" right by one tile in the timeline (layout shift 0.0001; 0 in the thread pane itself).
- [ ] MSG-E client (LOW): the "Agents can't be asked in direct messages." hint was not built: the server lists no agents in a DM, so knowing whether a typed name matches an agent would need a request that reveals agent names where they must not show.
- [ ] MSG-E client (LOW): with nothing typed the Agents group comes after the conversation's people (and before people outside it): in a large channel it is below the list's fold until you type a letter or scroll.
- [ ] MSG-E QA (LOW): a failed answer for a used-up AI budget and the `BUSY` refusal were not staged in the browser (they need budget and slot settings changed); both sentences are covered by tests. File and event previews were not staged either (note, task, channel and message were).
- [ ] MSG-E server: an agent run in Messages is an `agent_runs` row with `via = 'chat'`, no chat and `label = 'messages'` (widening `via` would rebuild the Chat module's table family, as 051 did), so the Audit log (API/MCP/Reports runs) does not list it and nothing ever deletes those metadata rows (chat runs go with their chat); review E pruned them with the agent audit retention (done); listing them in the Audit log as metadata-only rows ("in Messages", no conversation) still needs a `messages` via in `AUDIT_VIAS` and the Audit log page (server list, detail, export, facets and `src/chat/AuditLog.tsx`).
- [ ] MSG-E server: the per-conversation cap is charged after the Chat module's slot and budget checks (a refused run costs no cap), so when both a full cap and a busy poster apply the poster hears `BUSY`, not `CONVERSATION_LIMIT`.
- [ ] MSG-E server: a change of Chat's `chat_roles`, a provider added or removed, or an agent unshared sends no `channel.updated`, so an open channel's `canMentionAgents` and `@` list follow only on its next load (a mention is still refused at once).
- [ ] MSG-E server (review E): conversation runs with knowledge are bounded to 3 model calls and 2,500 output tokens in all, but no test drives a knowledge run to its step bound (the scripted model searches once).
- [ ] MSG-E server (review E): link previews now lex each message with marked (the renderer's parser) instead of linear regexes; a memo by text hash (2,000 texts) keeps re-reads cheap, but a page of 100 long crafted messages costs one lex each on first read.
- [ ] MSG-E client (review E): show the new refusal `YOUR_LIMIT` and failure `NO_LONGER_ALLOWED` sentences (from `AGENT_REFUSAL_TEXT` / `agentErrorText`), and add to the owner's knowledge warning: "If this channel has an outgoing webhook, the answer, including any knowledge passages in it, is also sent outside Nook."
- [ ] MSG-E server: an agent's done reply is not among its thread's `replyUsers` (they are user ids; showing the agent there needs an agent entry in the summary and the client's avatar stack). Review E: the "Thinking…" row no longer counts as an unread reply (only `done` replies count); a reply finishing after a follower read the thread keeps the `seq` it started with, so it is not counted unread then.
- [x] MSG-E server: `GET /mentions` builds each hit's view (and its link previews) one message at a time (30 small batches); grouping by conversation as Threads does would make it one batch per conversation. (review E: one batch per conversation)
- [x] MSG-E server: key tools (`read_messages`, `read_thread`…) build full views and so resolve link previews that `agentMessage` then drops; passing `previews: false` there would save the work. (review E: `previews: false` in get_message, read_messages, read_thread, list_pins and the feed)
- [ ] Watch: `tests/agentsSecrets.test.ts` "the API is write-only…" fails with `SQLITE_LOCKED` on `PRAGMA wal_checkpoint` when it runs right after `tests/messagesOperators.test.ts` (also on main at f41d0ef3), and the provider it leaves behind then fails `tests/agentsChat.test.ts`; seen only when the file order puts them together.

## Leftovers (update notice, v0.49.0)

- [ ] `chatApi.ts` and `vaultApi.ts` use their own `fetch` and don't read `X-Nook-Build` (focus and the 10-minute check still cover them).
- [ ] A chunk failure in a lazy app can reach the root error boundary before a leave confirm is answered (the crash card has its own Reload).
- [ ] ⌘K "Reload to update" by Enter did nothing once in QA (likely browser-pane focus); not reproduced.

## Leftovers (test fixes, v0.48.1)

- [ ] Audit the ~80 `changes === 1` / `!== 1` checks in `server/`: in Bun 1.4.2 `.run().changes` also counts rows removed by `ON DELETE CASCADE` and triggers, so any such check on a table with children or FTS/search triggers wrongly reports not-found or conflict. Use `RETURNING id` (done for `removeFeed` and `cancelSchedules`).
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
- Reports "Runs panel" client test failed once under full-suite load after lane CAP's rebase (passed alone, 40/40). If it recurs, give it a clock or CPU-time budget.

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
