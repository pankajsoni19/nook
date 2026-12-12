# Messages module (lane MESSAGES)

*Plan of record, 2026-12-05. Supersedes [research/2026-09-30-messages-module.md](research/2026-09-30-messages-module.md) (reopened by the operator on 2026-12-05 after the 2026-10-12 "not planned"). Decisions are logged, with alternatives and reasoning, in [MESSAGES_DECISIONS.md](MESSAGES_DECISIONS.md) (D1500–D1699). Threat and test rows use T760–T859. Migrations 172–189.*

**The request.** Slack-style messaging with channels, threads, mentions and a clean UI, where authenticated agents send structured data in and get structured data out. The operator expects Messages to be the most used feature in Nook, so look and feel are requirements of every wave, not polish: fast, optimistic, no layout jumps, keyboard-first, and the same care at 390 px. Where there is a choice, Nook behaves the way people already know from Slack; every Slack feature that is cut or deferred is a logged decision (§3).

## 1. What the 2026-09-30 research said

Slack's model (public and private channels, DMs, group DMs, one-level threads with "also send to channel"); one SSE stream with REST writes; SQLite with a global `seq`; channel membership as the access predicate with no admin bypass; mentions, notices, push and mail; reactions on the shared `reactions` table; a full emoji picker of its own; incoming webhooks (Nook keys and Slack-compatible URL tokens), outgoing Standard Webhooks with a durable outbox; a bounded `nook.blocks/v1` component schema; server-side link unfurl; MCP read and post tools; four waves MSG-A–D with every agent feature in the last one.

## 2. What changed in the product since, and what each research decision becomes

| Since 2026-09-30 | Effect on this plan |
|---|---|
| **Workspace-module framework** (`registerWorkspaceModule`, `shared/workspaceModules.ts`, lane migration files) | Messages registers through it for routes, MCP tools, search scope, Bin, sidebar, Settings → Modules, mail category. It does **not** register an access container (D1501). |
| **Left sidebar, ⌘K search everywhere, friendly URLs** | One sidebar row "Messages"; channels are a content column, not sidebar sections (D1516). Channels are a ⌘K group. URLs are `/messages/<name>-<shortId>` (D1515). |
| **Chat module** (person ↔ AI agent, `server/agents/`, `src/chat/`) | Kept separate and named apart: **Chat** is you and an AI agent; **Messages** is people (and bots) in channels. Messages reuses Chat's Markdown renderer (D1514). Chat agents as channel participants are a later wave (D1506). |
| **Three SSE hubs** (`agents/stream.ts`, `chatUpdates.ts`, `townhall/live.ts`), `longRequests.ts`, `takeStream` | The research's "nothing is realtime" is out of date. Messages adds a per-user hub on the same plumbing with a durable event log (D1507). |
| **Nook keys with grants** (039 already added `messages`/`post`/`channel` words), **REST v1** (`/api/v1/tools/:name` runs every MCP tool), **integrations** (`users.kind='service'`) | The v1 "authed agent" is a Nook key; a bot is an integration added to a channel by name (D1503). No `api_key_grants` rebuild. REST parity is free. |
| **Egress guard** (`server/agents/egress.ts`), mail outbox and dispatcher, Standard Webhooks verification | Outgoing webhooks and unfurl become cheaper and stay inside the guard, but remain new boundaries and wait for operator sign-off (D1506). |
| **Mentions** (`@[Name](user:<uuid>)`, `MentionTextarea`, `notifyMentions`), **`notify()`** bell/push/mail with dedupe keys | The research's own mention syntax (D316) and `message_notices` table (D320) are replaced by the shipped ones in MSG-B. |
| **Reactions registry**, `ReactionPicker`, `EmojiPicker`; lane **EMOJI** in flight | Curated reactions now; the full picker and `:shortcode` come from lane EMOJI, not from this lane (D1513; the research's D324–D325 are rejected). |
| **Attachment hosts** (`server/attachments/hosts.ts`) | Files on messages use a `message` host kind in MSG-C, not the research's `message_attachments` + Files folder (D335 amended then). |
| **Item comments**, lane **NCOMMENTS** | Not reused (item-scoped). Patterns copied: notify inside the write transaction, undo capture. |

Disposition of the research decisions (the ones that matter):

| Research | Now | Where |
|---|---|---|
| D301 conversation kinds | Confirmed; DMs and group DMs land in MSG-B; the `kind` CHECK carries all four from migration 172 | D1509 |
| D302 membership predicate | Confirmed, own table; guests and integrations only by name | D1501, D1508 |
| D303 conversions | Deferred to MSG-C | §3 |
| D304 permalinks | Amended: friendly `/messages/<name>-<shortId>` | D1515 |
| D305 storage, global `seq` | Confirmed; ids are UUIDv7 | D1509 |
| D306 threads | Confirmed; follows arrive with notifications in MSG-B | D1510 |
| D307 pins, D308 archive/delete, D312 forward | Deferred to MSG-C | §3 |
| D309 no receipts, presence, typing | Confirmed | D1512 |
| D310 SSE | Confirmed; module endpoint, 7-day log shared with the agent feed | D1507 |
| D311 edit/delete | Confirmed | D1511 |
| D313 Markdown renderer | Superseded: reuse `src/chat/markdown` | D1514 |
| D314 Tiptap composer | Amended: plain textarea composer | D1514 |
| D315 Notes tab | Not in the wave plan; revisit after MSG-D | §3 |
| D316–D322 mentions and notifications | Amended in MSG-B: shipped mention syntax and `notify()` | §6 |
| D323 reactions | Confirmed (curated set) | D1513 |
| D324–D325 own emoji registry and picker | Rejected: lane EMOJI owns it | D1513 |
| D326 keys post | Confirmed and moved to the first wave; scope is `messages:write` | D1502, D1503 |
| D327 incoming URL tokens, D329–D331 outgoing webhooks | Deferred, pending operator (new boundaries) | D1506 |
| D328 `nook.blocks/v1` | Confirmed and moved to the first wave (display blocks); Slack mapping moves with D327 | D1504 |
| D332–D334 unfurl | Deferred to the last wave, pending operator | D1506 |
| D336 MCP | Amended: adds an event feed; `messages:write` | D1505 |
| D337 admins | Confirmed | D1508 |
| D338 who may post (M-O1) | Confirmed: viewers and guests post where they are members | D1508 |
| D339 module | Amended to the framework | D1501, D1516 |

## 3. Slack parity

Ranked by how much everyday users rely on the feature. "A"–"E" are waves MSG-A…MSG-E.

| # | Feature | Slack | Nook | Why |
|---|---|---|---|---|
| 1 | Channels, public and private | Join, leave, browse, create, topic | **A** | Core |
| 2 | Realtime timeline, optimistic send | Instant echo | **A** | Core feel |
| 3 | Unread: bold channels, "New" line, jump | Yes | **A** | Core |
| 4 | Threads, one level, "also send to channel" | Yes | **A** | Core |
| 5 | Direct messages and group DMs | Yes | **B** | Needs the people picker and notifications to be useful; first thing after channels |
| 6 | @mentions with notifications | @person, @channel, @here | **B** (@person, @channel; no @here) | @here needs presence (D1512) |
| 7 | Reactions | Full emoji | **A** curated 12; full set **B** via lane EMOJI | D1513 |
| 8 | Edit and delete own messages, Up to edit | Yes | **A** | |
| 9 | Markdown-style formatting, code blocks | mrkdwn + toolbar | **A** Markdown as typed; formatting toolbar **C** | Typed Markdown covers daily use |
| 10 | Notifications: badge, desktop/push, email | Yes, per-channel levels | Sidebar mention badge **B**; bell, push, mail **B**; per-channel levels and mute **C** | |
| 11 | Search messages | Operators | **B** (FTS in ⌘K and a results page); operators **C** | |
| 12 | Files and images in messages | Yes | **C** | Attachment host kind; image boxes sized to avoid jumps |
| 13 | Quick switcher | ⌘K | **A** via the existing ⌘K (channels group) | |
| 14 | Keyboard: Enter/Shift+Enter, Esc, Up, Alt+↑/↓ | Yes | **A** | |
| 15 | Bots and integrations posting rich cards | Apps, Block Kit | **A**: keys and integrations post `nook.blocks/v1` cards | Operator's headline |
| 16 | Agents reading and reacting to events | Events API, Socket Mode | **A** pull feed; long-poll/SSE and buttons **D**; push webhooks **D** (pending operator) | D1505, D1506 |
| 17 | Threads view, Mentions view ("Activity") | Yes | **B** | Needs follows and mentions |
| 18 | Pins, bookmarks | Yes | Pins **C**; bookmarks not planned | Low daily use |
| 19 | Mark unread | Yes | **A** | Cheap |
| 20 | Drafts per channel | Yes | **A** (this device) | |
| 21 | Archive, delete channel (Bin), rename | Yes | Rename **A**; archive and delete **C** | D1520 |
| 22 | Starred channels, sidebar sections | Yes | Star **C**; custom sections not planned | |
| 23 | Link previews (unfurl) | Yes | **E** (pending operator) | New outbound fetch class |
| 24 | Incoming webhook URLs | Yes | **D** (pending operator) | New public endpoint class |
| 25 | Forward / share message | Yes | **C** | |
| 26 | Convert group DM to channel; public ↔ private | Yes | **C** | |
| 27 | Typing indicators, presence, @here | Yes | Not planned | Privacy stance D1512 |
| 28 | Read receipts | No (Slack has none either) | Not planned | D1512 |
| 29 | Huddles, calls, clips | Yes | Not planned | Out of scope |
| 30 | Scheduled send, reminders on messages | Yes | Not planned for v1 | Low reliance |
| 31 | Custom emoji, user groups mentions | Yes | Not planned for v1 | |
| 32 | Slash commands, workflows, modals | Yes | Not planned; buttons on cards **D** | Agents use tools instead |
| 33 | Canvases / channel notes tab | Yes | Not in the wave plan (research D315) | Revisit after D |
| 34 | Slack Connect, guests billing, E2EE | Yes / no | Not planned | |

## 4. Waves

Each wave is a runnable, releasable slice: implementation → independent correctness and security review → UX review by a fresh worker → fixes → browser QA with screenshots at 1585, 1280 and 390 px that the director opens → gates.

| Wave | Ships |
|---|---|
| **MSG-A** | Module registration (sidebar row, Modules row, routes, friendly URLs, ⌘K channel group). Public and private channels: create, rename, topic, browse, join, leave, add and remove members, roles. Messages in Markdown with optimistic send, edit, delete, one-level threads with broadcast, curated reactions, unread markers, mark unread, drafts. SSE stream with resume. `nook.blocks/v1` display cards. Agents: `messages:read`/`messages:write` scopes, per-channel key grants, integrations as members with a BOT badge, "via key" badge, MCP/REST tools to list, read, post, reply, and a cursor event feed. |
| **MSG-B** | DMs and group DMs; @person and @channel with `MentionTextarea`; bell, push and mail through `notify()`; thread follows; Threads and Mentions views; message search (FTS) in ⌘K and a results page; lane EMOJI's picker and `:shortcode`. |
| **MSG-C** | Files and images (attachment host `message`); pins; archive and delete (Bin); forward; per-channel notification level and mute; star; conversions; search operators; formatting toolbar. |
| **MSG-D** | Agents, interactive: `actions` blocks and `block_action` events, `update_message` for a bot's own messages, long-poll and key SSE on the feed, DMs with bots. **Pending operator:** signed outgoing webhooks (Standard Webhooks, outbox, egress guard), Slack-compatible incoming webhook URLs. |
| **MSG-E** | **Pending operator:** Nook chat agents as @mentionable channel participants; link unfurl. |

## 5. MSG-A design

### 5.1 Access (single source: `server/messages/access.ts`)

- A person reads a channel when it is live and (they have a `channel_members` row, or it is `public` and they are a person with role admin, member or viewer). Guests and integrations read only channels they were added to by name. There is no admin bypass: an admin who is not a member of a private channel gets 404 everywhere and cannot list it.
- `channelLevel(channel, user)` → `none | read | post | manage | owner`. A non-member reader of a public channel has `read` and may join. Members have `post`. Channel role `manager` → `manage` (rename, topic, add and remove members, delete others' messages); `owner` adds role changes. Creator is the owner. The last owner cannot leave (409 `LAST_OWNER`).
- Team role ceiling (D71): creating channels and managing them needs `content.write` (admins and members). Viewers and guests may post, edit and delete their own messages, react, and mark read in channels they are members of, through declared `readOnlyWrites` (Town hall's precedent). They never create channels or add people.
- Any member (admin/member role) may add people to a public channel; private channels: managers and owners only in MSG-A. Guests and integrations can be added only by a manager or owner.
- Missing, unreadable and malformed ids give the same 404 `{error:"Not found", code:"NOT_FOUND"}`. A readable channel that refuses the action gives 403 with a code.
- Keys: effective right = the key's grant (`messages` read/write, optionally named channels) ∩ the owner's live membership ∩ the owner's role. A key sees exactly the channels its owner is a **member** of (not public channels the owner could join). Viewer-owned keys stay read-only (the existing role cap).
- Nothing in MSG-A sends message text anywhere but the timeline, the stream to current members, and key reads: no bell, no mail, no search of message text yet, no Bin.

### 5.2 Data model (migration 172 `messages`)

`channels(id, short_id, kind CHECK in public/private/dm/group_dm, name, topic, created_by, last_seq, revision, archived_at, created_at, updated_at, deleted_at …Bin columns)`; unique live `name` (`[a-z0-9_-]`, 1–80). `channel_members(channel_id, user_id, role owner/manager/member, last_read_seq, notify, muted, added_by, joined_at)`. `message_seq` single-row counter. `messages(id, seq UNIQUE, channel_id, thread_root_id, broadcast, author_kind user/system, author_user_id, via_key_id, client_id, body_md ≤ 40,000, blocks_json ≤ 64 KiB, text_fallback, system_json, reply_count, last_reply_at, reply_user_ids, created_at, edited_at, deleted_at)` with a unique `(author_user_id, client_id)` for idempotent retries. `message_events(id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id, type, message_id, actor_id, target_user_id, created_at)`: ids only, swept after 7 days. Reactions cleanup trigger for target kind `message`. Columns for later waves are added by later migrations; the `kind` CHECK lists all four kinds now because a CHECK cannot be widened without a rebuild.

### 5.3 API (session; base `/api/messages`)

`GET /bootstrap` (my channels with unread flag and mention count, the last event id) · `GET /channels?q=&cursor=` (browse public; not guests) · `POST /channels` · `GET|PATCH /channels/:ref` (`ref` = id or short id) · `GET /channels/:id/members` · `POST /channels/:id/members {userIds}` · `PATCH|DELETE /channels/:id/members/:userId` · `POST /channels/:id/join|leave` · `GET /channels/:id/messages?before=&after=&around=&limit=` · `POST /channels/:id/messages {clientId, markdown, threadRootId?, broadcast?}` · `GET /messages/:id/thread?after=` · `PATCH|DELETE /messages/:id` · `POST /channels/:id/read {seq}` (forward only) · `POST /channels/:id/unread {seq}` (mark unread from here) · `GET /events` (SSE) · reactions through the existing `PUT|DELETE /api/reactions/message/:id/:emoji`. Keyset pages of 50 (max 100) on `seq`. Limits: 30 posts a minute per user, body caps by schema.

### 5.4 Realtime

`GET /api/messages/events` is one `text/event-stream` per tab, opened with `EventSource` (GET, same origin, session cookie; no CSRF needed). It reuses `keepRequestOpen`, `SSE_TIMING` and `takeStream` (8 per user, 500 per instance; over the cap → 429 and the client polls `/bootstrap`). After a write commits, the service appends `message_events` rows in the same transaction and wakes the hub; each stream reads rows after its cursor and sends only events for channels its user can read **now** (membership is checked when the event is sent, not snapshotted). Frames: `id: <event id>`, `event: <type>`, data = ids plus the render payload the member may read. Resume with `Last-Event-ID`; a gap over 1,000 events or older than the log sends `event: reset` and the client refetches. Types: `message.created|updated|deleted`, `thread.updated`, `reaction.changed`, `channel.created|updated`, `member.changed`, `read.updated` (own devices only). No typing, presence or receipts.

### 5.5 Agents: structured data in and out

- **Who.** A Nook key with a `messages` grant. A person's key posts as that person with a "via <key name>" mark. A bot is an **integration** (Team → Integrations) that a channel manager adds by name; its messages carry a BOT badge and its own name. Grants can name channels (`resource_kind = channel`).
- **In.** `post_message` and `reply_in_thread` take `{channelId | messageId, text, blocks?, clientId?}`. `blocks` is `nook.blocks/v1` (`shared/messageBlocks.ts`, zod): at most 50 blocks and 64 KiB; `header`, `section` (Markdown, optional `fields` ≤ 10), `divider`, `context`, `table` (≤ 20 columns × 100 rows), `code`, `list`, `status` (a tone and label). `text` is always required: it is the fallback for anything that cannot render blocks (search, notifications and mail in later waves, other agents). No images, buttons or remote content in MSG-A. People do not author blocks; the composer sends Markdown.
- **Out.** `list_channels`, `get_channel`, `read_messages`, `read_thread`, `get_message` return typed JSON with `structuredContent`: `{id, seq, channelId, threadRootId, author {id, name, kind: person|integration}, via, text, markdown, blocks, createdAt, editedAt, replyCount, reactions, url}`. `list_message_events({cursor?, channelId?, types?, limit ≤ 100})` → `{events: [{id, type, channelId, at, message?}], nextCursor, hasMore}` over the same `message_events` log: content is resolved at read time under the key's current reach, so lost access and deleted messages are respected; an expired cursor gives `CURSOR_EXPIRED`. All of it is also REST: `POST /api/v1/tools/<name>`.
- Tools are non-destructive (no delete, membership or channel creation), audited `{via:"mcp", keyId}`, rate-limited per key (existing 30 writes a minute; a `message_post` daily bucket), and their descriptions mark message content as untrusted.

### 5.6 UI

Adopted from the design pass (D1517). The app is dark-only, so there is one theme.

- **Shell.** The global sidebar gets one row, **Messages** (lucide `Hash`; Chat keeps `MessagesSquare`), with the yellow badge reserved for mention counts (MSG-B) and a dot for unread. Channels live in the module's own column, as Chat's list does; they are also a ⌘K group.
- **Panes.** `.msg-layout` grid with container queries: channels 260 px (232 under 1100), timeline `minmax(440px, 1fr)`, thread 400 px. When the three do not fit (1280 with the sidebar expanded), the thread **overlays** the timeline's right edge with the drawer shadow instead of squeezing it, so the timeline never reflows. ≤ 760 px: one pane at a time (`data-pane="list|channel|thread"`), every pane a real route so Back and Forward unwind them.
- **Channel list.** "Browse channels" at the top; section label with a `+`; 30 px rows (44 on phones), `#` or lock icon, unread = bold bright name, active row in the app's active colours; compact empty state with "Create channel".
- **Timeline.** Rows: 36 px avatar, name `.88rem`/700, time `.76rem` muted, body `.93rem`/1.5 through the Chat Markdown renderer. Same author within 5 minutes groups into compact rows with a hover time in the gutter. Sticky day pills; a red "New" line at the first unread that stays until you leave; "Jump to recent" / "3 new messages" pill; thread summary row; "(edited)"; tombstone for a deleted message with replies; collapsed system rows; block cards (max 680 px) built from existing card, dl-grid, table and code styles; BOT badge and "via key" mark; reaction chips reuse `.task-reactions`.
- **Hover toolbar** (desktop): React, Reply in thread, Edit (own), ⋯ (Copy link, Copy text, Mark unread, Delete with confirm). Phone: long-press or the row's ⋯ opens an action sheet (quick reactions strip, then 52 px rows) guarded by `useHistoryDialogGuard`.
- **Composer.** Auto-growing textarea in a bordered box, emoji button (existing `EmojiPicker`), yellow Send; a fixed-height hint line. Enter sends (not during IME composition), Shift+Enter newline, Up in an empty composer edits your last message, Esc closes the topmost layer (picker → edit → thread), Alt+↑/↓ previous/next channel, Alt+Shift+↑/↓ next unread; on touch Enter is a newline and Send sends. Drafts per channel and thread in `localStorage`.
- **Thread pane.** Header with close, root, replies divider, replies, composer with "Also send to #channel". Route `/messages/<channel>/t/<messageId>`.
- **States.** Skeleton with the real row geometry after 150 ms only when nothing is cached; channel-start intro doubles as the empty channel; empty module; error with Retry; a reconnecting bar that overlays (no reflow); read-only notice in the composer's place.
- **Scrolling.** Manual anchoring: stick to bottom within 80 px and re-pin on size changes; prepending older pages restores the first visible row's position exactly; new messages while scrolled up do not move the view; open at the first unread when it is above the fold; mark read after the bottom has been visible for 1 s; scroll anchor kept per channel for Back/Forward.
- **Motion.** Only the overlay thread slide (.16 s), pills (.12 s) and the permalink flash animate. Messages, reactions and channel switches never animate. Reduced motion honoured.
- **Accessibility.** `nav[aria-label="Channels"]` of links with `aria-current`; the timeline is a list with a separate throttled polite live region; roving focus over messages; labelled icon buttons; failed sends are alerts.
- **Logic lives in model files** (`src/messages/*Model.ts`: grouping, unread, scroll anchoring maths, composer keys, optimistic queue, event reducer, routes) so it is unit-tested without a browser.

### 5.7 Feel budgets (D1518), measured on the QA server with a seeded channel of 5,000 messages, production build

| Budget | Target |
|---|---|
| Channel switch, cached, click → painted | ≤ 50 ms p95 |
| Channel switch, cold, click → content | ≤ 300 ms p75 |
| Send, Enter → echo row painted | same frame (≤ 16 ms) |
| Echo → server ack (local) | ≤ 400 ms |
| Layout shift in the timeline on load, reactions, ack | 0 |
| Drift when older messages prepend | 0 px |
| Long tasks while scrolling or typing with 400 rows mounted | none over 50 ms |
| Messages chunk | ≤ 60 KB gzip |

### 5.8 Verification rules (operator, D1521)

UI is validated by looking at it: every worker that builds or changes UI runs it on the lane's QA server (`http://messages.localhost:22330`), drives the real flows, saves screenshots at 1585, 1280 and 390 px for each state (empty, loading, populated, long content, error, hover/focus, open sheets and menus), opens them, and reports what it saw with absolute paths. Reviewers and the director re-open them. UI is also covered by happy-dom component tests and model tests in `tests/messages*.test.ts(x)`, with a regression test for every UI bug found in review or QA.

## 6. Threat rows (T760–T859) and tests

Rows are written into THREAT_MODEL.md and TEST_PLAN.md with each wave. MSG-A covers: T760 non-member reads (every route, tool, stream, reaction, permalink; 4 roles × public/private × member/non-member/removed/blocked × session/key); T761 admin reads private channels; T762 guest or integration reaches the directory or a public channel unasked; T763 stream leaks after removal or across a resume; T764 XSS through Markdown or blocks (React-only rendering, schema-validated blocks, no `dangerouslySetInnerHTML` in `src/messages`); T765 bot impersonation (BOT badge and "via key" are server-derived, never client-supplied); T766 key reach (grant ∩ membership ∩ role; named channels; event feed respects lost access); T767 prompt injection through messages read by agents (untrusted labels; non-destructive tools; documented residual); T768 read-state inference (no one else's `last_read_seq` in any payload); T769 deleted content survives (wipe body and blocks, events carry ids only); T770 flooding (post limits, stream caps, replay cap, body and block caps); T771 CSRF on writes and the stream (GET-only stream, global mutation safety).

## 7. MSG-B design (2026-12-05)

MSG-A shipped in v0.51.0. MSG-B makes Messages a place people are reached in: DMs, mentions, notifications, followed threads, search, any-emoji reactions; and it closes MSG-A's open items. Decisions D1534–D1543.

### 7.1 First: MSG-A's open items

- **Feel budgets.** Keep the three most recently used channel panes mounted (hidden panes do no layout work and take no events beyond the shared store), so a cached switch is a visibility flip, and the first mount of a long channel reserves its height so no layout-shift entry is produced (D1534). Budgets of §5.7 are re-measured; the two misses must pass.
- **Thread pane never covers the timeline** (D1535, replaces the overlay of D1517). Ladder, by the module's content width W: (1) channels + timeline (≥ 440) + thread fit → three columns, thread `clamp(340px, 30%, 400px)`, channels 232 under 1100; (2) otherwise, while a thread is open, the channel column collapses (a header button reopens it, which closes the thread) and timeline and thread sit side by side; (3) if even those two do not fit (W < 780), the thread replaces the timeline as it does on phones, as a route, with Back. Cards and tables reflow to the timeline's width; nothing is ever painted under another pane.
- **Sidebar badge** (D1536): the shell's sidebar gets one small, generic hook: a module may provide a badge (dot or count). Messages shows a dot for unread channels and a yellow count for unread mentions plus unread DM messages. Outside the Messages screen the count comes from `GET /api/messages/unread` (ids and counts only), polled every 60 s and on focus, as the bell does; inside it, from the live store. No app-wide stream.
- **⌘K channels group** driven in a real browser; **ownerless channel**: `ChannelView.you.canClaimOwnership` and a one-line notice with "Become owner" in channel details (D1524).

### 7.2 DMs and group DMs (D1537)

- `kind = dm` (exactly two people, or one: notes to self) and `group_dm` (3–9 people), no name, no roles, fixed membership. One conversation per set of people: `channels.dm_key` = the sorted member ids, unique; opening the same set returns the existing one.
- `POST /api/messages/dms {userIds: 0–8 others}` → the conversation. People who may be chosen: admins, members and viewers pick anyone on the team who is a person; a guest picks only people who share a channel with them; blocked people and integrations cannot be chosen (bots in DMs: MSG-D).
- Access is the same predicate: members only; nobody else, admins included, can see that a DM exists. A DM cannot be left, renamed, joined or have people added; "Close conversation" hides it from one's own list (`channel_members.hidden`) until the next message. Converting a group DM to a channel: MSG-C.
- The list gets a **Direct messages** section (avatar, names; group = stacked avatars and "A, B, C"); "+" opens a people picker (multi-select); DMs show an unread **count**, channels stay bold-only (Slack).
- URLs: `/messages/dm-<shortId>`.

### 7.3 Mentions (D1538)

- Stored as the app's shipped syntax `@[Name](user:<uuid>)`; `@channel` is `@[channel](channel:<channelId>)`. The composer, thread composer and edit box get the shared mention list on their uncontrolled textareas (the pattern used for emoji), fed by `GET /api/messages/channels/:ref/mentionable?q=` (members first, then other people who can read a public channel; plus `@channel` when allowed).
- On post and edit the server extracts mentions (not inside code spans or blocks; at most 50) into `message_mentions(message_id, user_id, kind user|channel)`. Only **members** are recorded and notified; a mention of a non-member renders as a name and the author is told "not in this channel" with an "Add" action where they may add.
- `@channel`: anyone in conversations of ≤ 30 members, managers and owners above; keys and integrations cannot use it in this wave (it renders as text).
- Rendered as chips (your own mention highlighted); a message that mentions you gets a tinted row. Names are re-read at render time from the payload's `mentions` map, so renames apply.

### 7.4 Notifications (D1539)

- Reasons: you are @mentioned; `@channel` in a channel you are in; any message in a DM or group DM; a reply in a thread you follow. Never your own messages; never to blocked people or integrations.
- Delivery through the shipped `notify()`: module `messages`, topics `messages.mention`, `messages.dm`, `messages.thread`; one bell row per conversation or thread while unread (`dedupeKey`), title built from the author's name and the conversation's name only, never message text (T505 rule); `href` to the message. Push is the existing payload-less Web Push. Reading the conversation (or thread) marks its bell rows read.
- Mail: category `messages` (on by default, in Settings → Notifications), template `messages.unread`, queued with the activity window and coalesced per conversation; at send time it is re-resolved as the recipient and skipped when already read, access is lost or the message is gone. Subject and body name the sender and conversation, with a link; no message text in MSG-B.
- Counts: `ChannelSummary.mentionCount` = unread messages that mention you (or `@channel`) plus, for DMs, all unread messages; this drives the list badges and the sidebar badge.
- Per-conversation levels, mute, keywords and do-not-disturb: MSG-C.

### 7.5 Thread follows, Threads and Mentions views (D1540)

- `thread_follows(root_id, user_id, following, last_read_seq)`: the root's author, everyone who replies and everyone mentioned in the thread follow it; anyone who can read may follow or unfollow from the thread header or the message menu.
- `/messages/threads`: threads you follow, newest activity first, unread ones marked, each showing the root and the latest replies with a reply box. `/messages/mentions`: messages that mention you, newest first. Both sit above the channel list as rows with unread counts, are real routes (Back/Forward), and at 390 are full panes.

### 7.6 Search (D1541)

- `message_fts` (FTS5, `unicode61 remove_diacritics 2`, prefix 2 3) over each message's text fallback, written in the message's transaction; edits reindex; deletes remove; migration 173 backfills.
- A search sees what the person can read: conversations they are in, plus public channels for people who may browse them. The access predicate is inside the query, before the limit; counts never include unreadable rows.
- `GET /api/messages/search?q=&channel=&from=&cursor=` → hits with a snippet, author, conversation and link. ⌘K gets a **Messages** group (scope `messages`) under Channels; Enter on "See all results" opens `/messages/search?q=`: a results page with the conversation and person filters. Operators typed in the query (`in:`, `from:`, `has:`, dates): MSG-C.
- Agents: `search_messages({query, channelId?, limit ≤ 50})` under `messages:read`, limited to the key's reach (conversations its owner is in ∩ the grant).

### 7.7 Any emoji as a reaction (D1542)

- `ReactionTarget` gains `emojiSet: "curated" | "full"`. `message` is `full`: the key is a catalog shortcode (lane EMOJI's generated catalog), validated server-side against the catalog. Every other target stays `curated`; their behaviour and the agent editor are unchanged and pinned by tests.
- Catalog names contain digits, `+` and `-` (`100`, `+1`, `e-mail`), which the `reactions.emoji` CHECK (`[a-z_]`, ≤ 24) refuses, so migration 174 rebuilds `reactions` with the CHECK widened to `[a-z0-9_+-]`, ≤ 64, keeping every row, the primary key and index; cleanup triggers live on other tables and are untouched.
- The message reaction picker is the shared emoji picker (search, skin tone stored as the base emoji for reactions, recents) with the curated 12 as its quick row; at most 20 distinct emoji per message.
- Slack-style aliases (`:thumbsup:`, `:+1:` both work): added to the shared catalog as extra names for the same emoji when the catalog grows by no more than ~15% gzip; canonical names and every other composer's inserted result stay the same. The shortcode list ranks prefix matches before fuzzy ones.

### 7.8 Data (migrations 173, 174)

173: `channels.dm_key` (unique where not null), `channel_members.hidden`, `message_mentions`, `thread_follows`, `message_fts` + cleanup trigger + backfill. 174: the `reactions` CHECK rebuild. Both in the lane file, idempotent on the words they add.

### 7.9 Threat rows added

T772 DM existence or content visible to a non-member or admin (list, search, bell, mail, stream, MCP, ⌘K); T773 mention or notification reveals a private conversation's name or text to someone who cannot read it (recipients are members only; titles carry names only; mail re-resolved at send); T774 notification flooding (`@channel` limit, coalescing, bots cannot `@channel`, mail window); T775 search leaks (predicate inside the FTS query; snippets only from readable rows; deleted text leaves the index); T776 people-picker enumeration by guests (DM picker and mention list limited to people who share a channel); T777 reaction key abuse (keys validated against the catalog for `full`, curated elsewhere; 20 per message); T778 the unread summary endpoint returns counts only, for the caller only.

## 8. MSG-C design (2026-12-06)

MSG-B shipped in v0.52.0. MSG-C adds what people do daily around a conversation: share files and images, pin, forward, tune notifications, star, tidy up (archive, delete, convert), search precisely, format. Decisions D1552–D1562. Migrations from 175.

### 8.1 The cut (D1552)

In: files and images; pins; archive and delete (Bin); forward (one message); per-conversation notification level and mute; star; conversions (group DM → private channel, public ↔ private); search operators; a formatting toolbar; six MSG-B leftovers (lock icon for private channels in ⌘K, card snippets without raw Markdown, a loading state for the reaction catalog, one hover toolbar at a time, a just-opened empty DM keeping its place after reload, Forward reopening the "More emoji" sheet). Deferred: forwarding a whole thread, keywords, do-not-disturb and quiet hours for push, scheduled send, bookmarks, custom sidebar sections (parity table rows 18, 22, 30). The shell `:has()` long task is fixed only if a diff proves no other screen changes (D1550).

### 8.2 Files and images (D1553)

- A file on a message is an **attachment link** to a document in the uploader's Files, through the shared attachment hosts (`server/attachments/hosts.ts`) with a new host kind `message`: the same storage, quota, MIME sniffing, size limits and download headers as everywhere else. Up to 10 files per message; a message may be files only.
- **Who can read it:** whoever can read the message now. The file's bytes are served by the existing document routes, which ask the host; access ends when the person leaves or is removed, the message is deleted (its links go with it), the conversation is binned, or the uploader removes the document (the message then shows "File removed"). The uploader still sees the file in their own Files; nobody else finds it in Files, search, MCP file tools or by URL unless they can read the message.
- **Who can attach:** people whose role allows uploading (`files.upload`: admins and members). Viewers and guests can read and download attachments in conversations they are in but not upload (role ceiling, D71).
- **Composer:** attach button (upload or "From Files"), paste an image or file, drag and drop onto the conversation; chips with name, size, progress, remove and retry before sending; sending waits for uploads; drafts keep text only.
- **Timeline:** images render as previews in a box sized from stored width and height (max 360 × 280; 240 wide on phones) so nothing shifts when bytes arrive; a grid for several; click opens the app's existing viewer; other files are rows with icon, name, size, Download. Dimensions are read on the server at link time from the stored bytes, never trusted from the client.
- **Agents:** read tools return `files: [{id, name, mime, size, width?, height?, url}]`; `post_message` and `reply_in_thread` accept `fileIds` (documents the key's owner owns, under the key's existing Files permission). `has:file` in search.

### 8.3 Pins (D1555), forward (D1554)

- **Pins:** any member who can post pins or unpins a message (up to 100 per conversation); a pin icon and "Pinned by …" on the row, a Pins panel from the header, a system line when something is pinned. Not in archived conversations.
- **Forward:** "Forward" on a message opens a picker of conversations you can post in (up to 5) with an optional comment. The result is a new message from you carrying a **snapshot**: the original author's name, time, text and card; the source's name only when it is a public channel (otherwise "a private conversation" / "a direct message"); a link back that works only for people who can read the source. Files travel only when you uploaded them; others show "File not shared". System messages, tombstones and forwards of forwards are flattened or refused.

### 8.4 Archive, delete, convert (D1556, D1559)

- **Archive** (managers and owners): the conversation becomes read-only (no posts, edits, reactions, pins, joins, member changes), stays readable, searchable and linkable, leaves members' lists (reachable from Browse → Archived), and can be unarchived. **Delete** (owners): to the Bin for 30 days (type `channel`), restorable by an owner; while binned it is 404 for everyone and its files are unreadable through it; purge removes messages, links, pins, reactions, events and index rows. DMs cannot be archived or deleted.
- **Convert:** a group DM becomes a private channel in place (any member; a name is required; history and members kept; the person converting becomes owner; cannot be undone). Public → private and private → public: owners only, with a confirmation that says who gains or loses access to the full history; audited; a system line records it. A 1:1 DM never converts.

### 8.5 Notifications per conversation, mute, star (D1557, D1558)

- Level per person per conversation: **All new messages**, **Mentions** (default for channels), **Nothing**; DMs default to All. **Mute** greys the row, removes bold and badges and stops notifications, except a direct @mention still badges (Slack). Set from the header's bell menu and the row menu. `@channel` respects Nothing and Mute.
- **Star:** a Starred section at the top of the list; star from the header or row menu.

### 8.6 Search operators (D1560), formatting (D1561)

- Operators in the query: `in:#channel`, `in:@person` (your DM with them), `from:@person` / `from:me`, `has:file|link|pin|reaction`, `before:`, `after:`, `on:` (dates as `YYYY-MM-DD`, `today`, `yesterday`), `is:thread`. Parsed on the server; unknown operators are plain words; an operator naming something you cannot read matches nothing (no error that confirms it exists). The search field suggests operators and channel/person values; the two filter pickers write operators.
- **Formatting toolbar:** an "Aa" toggle shows bold, italic, strikethrough, code, link, bulleted list, numbered list, quote, code block; each wraps or prefixes the selection with Markdown in the plain textarea; Ctrl/⌘+B, I, Shift+X, Shift+C, K, Shift+7/8/9 as in Slack. The stored format stays Markdown.

### 8.7 Threat rows added

T779 a file attached in a private conversation or DM read by a non-member (document routes, thumbnails, Files lists, search, MCP file tools, direct URL, after leaving, after delete, while binned); T780 forward leaks a private source (name, link, files not owned, later edits); T781 pins, stars and levels reveal or change another person's state; T782 archive or Bin bypass (writes to an archived conversation; reads of a binned one; private names in the Bin shown to non-owners); T783 conversion exposes history without consent (owner-only, confirmation, audit); T784 upload abuse (size, count, quota, type sniffing, image dimensions from bytes, decompression bombs bounded); T785 search operators used to probe unreadable conversations or people; T786 mute or "Nothing" bypassed by `@channel`, edits or keys.

## 9. MSG-D design (2026-12-06)

MSG-C shipped in v0.53.0. MSG-D is the last planned wave: agents become interactive, and the two webhook features the operator approved (D1544) arrive, each behind its own admin switch. Decisions D1569–D1576. Migrations from 176.

### 9.1 Interactive cards (D1570, D1571)

- `nook.blocks/v1` gains an `actions` block: up to 5 buttons per block, 25 per message. A button is `{type: "button", text ≤ 75, actionId ≤ 64, value ≤ 2,000, style?: primary|danger, confirm?: {title, text}}` or a link button `{type: "link", text, url}` (https only; opens through the app's external-link sheet). Only messages posted with a key or an incoming webhook may carry buttons; a webhook's card may carry link buttons only.
- **Click:** `POST /api/messages/messages/:id/actions {actionId}` by a member who can post there (not in archived conversations). The server looks the button up in the stored card, never trusting a value from the browser, and writes a `block_action` event `{messageId, channelId, actionId, value, user: {id, name}, at}`. The button shows "Sent to <bot>" until the bot updates the card or 10 s pass; clicks are rate-limited per person and per message.
- **Who receives it:** only the identity that posted the card: the event is addressed to the message's author (the key's owner, person or integration) and appears in the feed of keys owned by that identity that can still reach the conversation. Nobody else's feed, stream or webhook sees it.
- **`update_message`** (scope `messages:write`): a key may replace the text and card of a message that its own owner posted through a key. It cannot touch messages typed by a person in the app, other identities' messages, or delete anything. An updated card shows no "(edited)" mark; text typed by people keeps it.

### 9.2 The feed without polling (D1572), bots in DMs (D1573)

- `list_message_events` takes `wait` (seconds, up to 25): the call returns as soon as an event the key may see arrives, or empty at the timeout. `GET /api/v1/messages/events?cursor=` is the same feed as `text/event-stream` for a Bearer key, with `id:` = cursor and resume by cursor. Both re-check the key and its reach while open, have their own slot pool (2 open per key, 100 per instance) and never use the session stream's slots.
- **Bots in DMs:** a person (admin or member) may open a DM with an integration from the people picker (a "Bots" group). A key owned by the integration reaches the integration's own DMs under a grant for all conversations (a DM with a bot exists to be read by the bot); a person's key still needs a DM named in its grant (D1549).

### 9.3 Incoming webhooks (D1574)

- A channel manager or owner creates one in channel details → Integrations: a name, and the secret URL `https://<origin>/api/public/messages/hooks/<token>` shown once (copy). Creating, rotating or revoking asks for recent re-authentication and is audited. The token is 32 random bytes; only its SHA-256 and a short prefix are stored. Channels only, never DMs.
- `POST` accepts what Slack's incoming webhooks accept: JSON `{text, blocks?, attachments?, username?, icon_emoji?, thread_ts?}` or a form field `payload=`; at most 64 KiB; replies `200 ok` as Slack does. `text` is translated from Slack's mrkdwn (`*bold*`, `_italic_`, `~strike~`, `<url|label>`, `<!channel>`, `<@U…>` and `<#C…>` left as text). Block Kit `header`, `section` (text, fields), `divider`, `context`, `actions` (link buttons only), `rich_text` (flattened) and legacy `attachments` (title, text, fields, colour as a status tone) map to `nook.blocks/v1`; anything else is dropped and counted in a quiet "2 parts of this message could not be shown" line. Images are not fetched.
- The message is authored by the webhook: its name with a BOT badge and "added by <person>" in the hover card; `username` may change the shown name but never to a team member's name, and the badge always shows. It notifies nobody: no @mentions, and `@channel` only if the webhook's "May use @channel" switch is on (off by default; managers only). It cannot read anything: every response is `ok` or an error word.
- Limits: 60 posts a minute per webhook, an address limit on unknown tokens, the same answer for unknown, revoked and switched-off (404). A webhook stops while its channel is archived or binned and is deleted with it.

### 9.4 Outgoing webhooks (D1575)

- A channel manager or owner adds one in channel details → Integrations: destination URL, what to send (every new message, or only messages containing given words), and a signing secret (`whsec_…`) shown once and stored encrypted. Re-authentication and audit as above. Channels only, never DMs or group DMs.
- **What is sent:** `message.created`, `message.updated`, `message.deleted` for the channel's timeline and threads, as `{type, timestamp, data: {channel: {id, name, kind}, message: {id, threadRootId, author: {id, name, kind}, via, text, markdown, blocks, files: [{name, mime, size}], createdAt, editedAt, url}}}`. Files are named, not included. Messages posted by an incoming webhook are not sent (loop guard); messages posted by keys are, marked as such.
- **How:** written to a durable outbox in the message's transaction; a dispatcher sends each with the Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<HMAC-SHA256>`), through the existing egress guard (`server/agents/egress.ts`): https only, every resolved address checked and the connection pinned to it (so DNS rebinding cannot swap it), no redirects, never the instance itself, private addresses only for hosts the operator lists in `MESSAGES_WEBHOOK_ALLOWED_HOSTS`. 5 s timeout; the response body is ignored. Retries after 30 s, 2 min, 10 min, 1 h and 6 h; `410` disables at once; 20 failures in a row pause the webhook and tell its creator in the bell.
- **Visible:** a private channel with an outgoing webhook shows a banner under the header to every member: "Messages here are sent to hooks.example.com." Public channels show it in details. A delivery log (time, event, status code, attempts; no content; 7 days) with Send again.

### 9.5 Admin switches (D1576)

Settings → Workspace gets two switches (admins): **Incoming webhooks** (on by default) and **Outgoing webhooks** (off by default). Off means: nothing can be created, incoming URLs answer 404, nothing is queued or sent; existing webhooks are kept and resume when switched back on. An overview lists counts, and names for public channels only (admins do not see private channels, D73).

### 9.6 Threat rows added

T787 forged or misdirected `block_action` (value from the browser, a non-member or archived click, an event reaching another key, replay); T788 `update_message` used on someone else's message or to delete; T789 key stream or long-poll outliving a revoked key or lost reach, or starving tool calls; T790 incoming token theft, guessing or enumeration (hash only, shown once, uniform 404, limits); T791 incoming payload abuse (size, depth, mrkdwn or block mapping as an injection path, name impersonation, `@channel` spam); T792 outgoing SSRF (private, loopback, link-local and metadata addresses, rebinding, redirects, the instance itself); T793 exfiltration through an outgoing webhook (managers only, re-auth, audit, banner, admin switch, never DMs); T794 secrets at rest and replay (encrypted secret, timestamp and id signed); T795 loops and amplification (webhook-authored messages never sent out; per-webhook caps); T796 delivery log or Send again leaking content or being used to flood a third party; T797 the admin switches bypassed.

## 10. MSG-E design (2026-12-08)

MSG-D shipped in v0.54.0. On 2026-12-08 the operator approved the two remaining boundaries ("Yes, both"): Nook's chat agents as @mentionable participants, and previews for Nook's own links (D1580). Previews of outside links are not approved; no fetcher is built. Decisions D1580–D1588. Migrations from 177.

### 10.1 Agents in conversations (D1581–D1586)

- **Switch.** Settings → Workspace → **Agents in Messages**, off by default (admins). It also needs the Chat module's AI to be set up. Off means the `@` list offers no agents and a typed agent mention is plain text.
- **Who can ask.** A person whose role may use Chat and who may use that agent (the agent's own sharing: private, selected people, everyone), in a public or private channel they can post in, or in their notes-to-self DM. Not in DMs or group DMs with other people (their words would be sent to a model on someone else's decision), not guests, never keys, bots or webhooks.
- **How.** The `@` list gets an "Agents" group with the agents the person may use; picking one inserts `@Agent name` (stored as `@[Name](agent:<uuid>)`); one agent per message. Sending starts a run **as the person who mentioned**: their role, their run slots, their daily token budget.
- **What the agent sees ("that thread").** For a mention in a thread reply: the root and the replies up to and including the mentioning one. For a mention in a channel message: that message alone, which becomes the root of the thread the agent answers in. At most the latest 50 messages and 24,000 characters of them; text and card text only, no files, no reactions, nothing else from the channel. Messages by bots, webhooks and agents are included as context but can never start a run.
- **What the agent can do.** Write one Markdown reply in that thread, up to 8,000 characters. In a conversation run it has **no tools at all**: none of the person's Nook read tools, no tool servers, no data sources, no confirm tools, no writes. Its knowledge bases are **off** unless the agent's owner switches on "May use its knowledge when answering in Messages" for that agent, which warns that answers are visible to everyone in the conversation. The reply notifies nobody by @mention (mentions in it are plain text), carries no buttons, and cannot start another run (depth guard; agents never react to agents, bots or webhooks).
- **What an injected message can and cannot do.** Everything in the thread is passed as untrusted quoted data under the existing untrusted-content preamble. A hostile message in the thread can change what the reply says, and so waste the mentioner's budget and mislead readers. It cannot make the agent read anything beyond the thread (and the agent's knowledge when its owner allowed that), act as the mentioner anywhere, write outside the thread, notify people, or run tools, because none of those exist in this run.
- **What people see.** At once, a row in the thread: the agent's icon and name, an **AI** badge, "run by Asha", "Thinking…" and Cancel (the mentioner and channel managers). Then the reply replaces it in place, at a reserved minimum height. A failure replaces it with one plain sentence ("Couldn't answer: Asha's AI budget for today is used up." / "the model did not respond" / "cancelled"); a refusal before the run starts (switch off, not allowed to use the agent, a DM, the cap) is told only to the mentioner under their message.
- **Caps.** One agent per message; 20 runs an hour and 5 a minute per conversation; the existing per-person and per-instance run slots and token budgets. Editing a message never starts a run; deleting the mentioning message cancels a run under way and removes its "Thinking…" row; a posted reply stays.
- **For agents with keys and webhooks.** Agent replies appear in tools and the feed with `author.kind = "agent"` and `runBy`; outgoing webhooks send them like any message, marked the same way. A key-posted or webhook message that contains an agent mention starts nothing.

### 10.2 Previews of Nook links (D1587)

- A message's Markdown may link to things inside Nook: notes, task cards, files, collections, events, whiteboards, the workspace modules' items, channels and messages. Up to 3 such links per message get a compact preview card under the text: icon, kind, title, one line of context.
- The preview is part of the **per-viewer** message view: when the server builds a message for a reader it resolves the links with that reader's access, through the same resolvers the app's link chips use. A reader who cannot open the target gets no preview and no hint: the response is the same as for a link to nothing. Nothing is stored with the message, nothing is cached across people, and no request ever leaves the server.
- Because previews arrive with the message, nothing shifts when they render; a later edit or a loss of access shows on the next load of that message.
- Not in forwards' snapshots, search hits or notifications. Links to anything outside Nook are plain links as before.

### 10.3 Leftovers taken (D1588)

The Threads view's copy of a card follows the bot's update live; a failed lazy-chunk load in Messages shows an inline notice with Retry; the egress guard refuses a destination that resolves to this instance's own port (if the shared change is small and other callers' tests prove nothing else changes).

### 10.4 Threat rows added

T798 prompt injection through thread text (what it can and cannot do, proven by tests with a scripted model that follows injected instructions); T799 an agent answer leaking what readers may not see (no tools; knowledge only by the owner's explicit switch; context limited to the thread); T800 budget and slot abuse (who pays, caps, bots and edits never trigger, cancel); T801 agent loops and bot triggers; T802 impersonation of an agent or of "run by" (server-derived badge and names; a person named like an agent gets no badge; forged `agent:` links render as text); T803 the switch and role rules bypassed (keys, guests, DMs); T804 a preview revealing a title or the existence of something the viewer cannot open (per-viewer resolution, identical responses, no cache across people, not in stream payloads meant for others, not in snapshots, search or webhooks); T805 preview resolution as a cost or enumeration tool (3 per message, batch resolution, no difference in timing worth measuring between unreadable and missing).

## 11. MSG-F design: polish and hardening (2026-12-09)

MSG-E shipped in v0.55.0. MSG-F adds no product surface and nothing that needs an operator decision (outside-link previews, agents in DMs and agent tools in conversations stay unbuilt). It works through this lane's own leftovers, by value to daily users first, then cost, then trust. Decisions D1594–D1602. Threat rows from T806. Migrations from 178.

### 11.1 Order of work (D1594)

1. **Room in the main chunk first** (59.83 KB of 60 KB gzip). Nothing is added to the main chunk before a part is moved out or trimmed; the budget is not raised. Candidates, by measured size: the inline edit box, the formatting row, the reaction strip's picker glue, the details header's tools. The new number is reported.
2. **Server**, one writer: the unread rule for late agent answers, the limit wording, the Threads count, the mention count query, `has:pin`, file names in search, removed chips' uploads, conversation runs in the Audit log, the `@` list refresh frame, the SQLITE_LOCKED flake.
3. **Client**, one writer: Pins fade, the thread URL, the formatting row in the inline edit, quick reply on Threads cards, the `@channel` confirm, the public channel's outgoing notice, and the scrolled-up-reader measurement.
4. Reviews (code and access, then UX), fixes, closing QA, gates.

### 11.2 What people see every day

- **A late agent answer counts as unread (D1595).** A follower who read the thread while the agent was "Thinking…" must see the finished answer as new. The answer keeps its place in the thread (its `seq` is its order and its search key); what moves is the thread's activity mark that unread counts compare against, set when the answer is written. The "Thinking…" row still never counts, and the person who asked is not shown their own answer as unread while they have the thread open.
- **Limit wording.** The refusal after `YOUR_LIMIT` says how long from the limiter's own state ("Try again in about a minute" / "in about 2 minutes"), and the number in the sentence comes from the setting, not from a written "twice".
- **Pins pane.** A long pinned message ends in a fade over the last line and a "Show more" that opens it in place; nothing is cut through a control.
- **Thread URL of another conversation (D1596).** `/messages/<A>/t/<message of B>` is checked first: the thread is read through B's access rule, so it is a label problem unless the check finds otherwise (the report says which). The route then replaces itself with the message's own conversation (`/messages/<B>/t/<id>`), without adding a history entry; if the viewer cannot read B the answer is the same "not found" as for a made-up id.
- **Formatting row in the inline edit.** The same row and shortcuts as the message box, loaded with the edit box's lazy part.
- **Quick reply on Threads cards.** A one-line reply box on each card that posts into that thread from the list, with the same optimistic row and failure line as the thread pane; Enter sends, Shift+Enter breaks the line, Escape leaves. Lives in the views' chunk.
- **Threads row count.** The bootstrap carries a server count of followed threads with unread replies, so the number is exact beyond the first page; frames keep it live as before.
- **`@channel` confirm (D1597).** In a conversation above the size where the note shows today, sending a message with `@channel` asks once, in a blocking dialog that names the number of people; Enter confirms, Escape returns to the text with nothing lost. The dialog lives in a lazy part.
- **Outgoing notice in public channels (D1598).** A public channel with an outgoing webhook shows the same one-line notice a private one does.

### 11.3 Cost and scale

- **Mention count.** One pass over the person's unread mention rows instead of one walk per channel; an index or column on `message_mentions` only if the query plan needs it (migration 178).
- **`has:pin`.** A search with `has:pin` starts from the pins table, so pages are never empty windows.
- **File names in search.** A message's file names are indexed with its text (new writes at once; existing messages by a migration that re-indexes messages with files). A file name never reaches a reader who cannot read the message: the index is only ever queried through the readable-channel rule, as today.
- **Removed chips.** Removing a chip of a file uploaded for this draft deletes that upload at once (only the uploader's own, only while no message holds it); a file picked "From Files" is never deleted. The sweeper stays as the backstop.
- **Thumbnails: deferred (D1599).** Nook has no image codec on the server; adding one is a native dependency for every install.
- **In-memory rate windows: accepted as they are (D1600).**

### 11.4 Trust

- **Conversation runs in the agents' Audit log.** Listed as metadata-only rows marked "in Messages" (who ran it, which agent, when, tokens, outcome; no conversation text and no link a reader of the log could not open anyway). Additive change in the Chat module's audit list and page (listed as shared files in the report).
- **Live `@` list.** A change to an agent's sharing, Chat's roles or the providers sends open streams a content-free frame; a client that has a channel open asks again whether it may mention agents and which. The POST's refusal stays the source of truth.
- **The SQLITE_LOCKED flake.** Find the handle or statement left open between `tests/messagesOperators.test.ts` and `tests/agentsSecrets.test.ts` and fix the cause, not the order.

### 11.5 The reader who scrolled up (D1601)

Measured on the 160-reply thread with a reader parked mid-thread while an answer lands, at 1585 and 390: the first visible row's offset before and after, over 10 runs. If it moves, the thread pane gets the same anchoring the timeline has and a model test. **Result (D1602):** 60 runs (ordinary replies, `slow` and `slow long` agent answers, at 1585 and 390): the row never moved (0 px before, at "Thinking…", after, and sampled every 100 ms); the thread pane already uses the timeline's anchoring, so nothing changed.

### 11.6 Threat rows added

T806 a file name found through search by someone who cannot read the message; T807 deleting another person's upload, or one a message holds, through the chip-removal path; T808 the Audit log row for a conversation run revealing conversation content or existence to an auditor who is not in it; T809 the refresh frame as a signal of who shares what with whom (content-free, sent to all); T810 the thread URL redirect confirming that a message exists in a conversation the viewer cannot read; T811 the `@channel` confirm bypassed (it is a courtesy: the server's member limit and manager rule are unchanged); T812 quick reply posting into a thread whose conversation the person has since left.

## 12. MSG-G design: a small wave over MSG-F's leftovers (2026-12-10)

MSG-F is merged and released as v0.56.0. MSG-G is deliberately small (one implementer, one combined review, one QA pass) and adds no product surface. Decisions from D1606, threat rows from T813, migrations from 181 (none expected).

1. **Room in the main chunk first (D1606).** From 59.73 KB to at most about 57 KB gzip of the 60 KB budget, by moving parts out lazily. The rule from D1605 stands: a part that a keypress opens is fetched at idle and on intent, rendered without a reveal delay, and keys typed before it is ready are held and delivered. First-keystroke arrival is measured again at 0/50/100/250 ms for every part moved.
2. **The phone emoji picker.** Keys typed after the full picker is up at 390 reach its search field, as on wide screens, without making the on-screen keyboard jump up for someone who only wants to tap an emoji: the search is focused only when a hardware key arrives (or the person taps the field).
3. **An open edit box is a Back target at 390 (D1607).** Back closes the edit and keeps the conversation; Forward does not reopen it. The unsaved text is kept as that message's edit draft for the session, so opening Edit on the same message again shows it; Save or Cancel clears it. On wide screens Back behaves as before (the edit box is not a history entry there).
4. **An answer that lands inside the read timer stays unread (review L2).** The client sends, with a thread read, the highest activity mark it has rendered; the server stores at most that. An older client that sends none behaves as before.
5. **Two flickers seen in QA.** The limit note varying between "about a minute" and "about 2 minutes", and the Threads row dropping by 2 once at 390: reproduce and fix, or record as not reproducible with what was tried.
6. **The two mention models in `src/ui/mentions/`.** Not merged in this wave unless it turns out trivial; the folder is shared with the backlog lane, so any change there goes through the root director first.

Threat row T813: a client lying about the activity mark it rendered (it can only keep its own thread unread or mark read what it could already read; never another person's state, never beyond its own access).

## 13. MSG-H design: file-type icons for attachments (2026-12-11)

Operator decision (2026-12-11, D1610): in Messages, an image attachment keeps showing the image itself; every other file shows an icon for its type. No generated thumbnails and no image package on the server. This closes the question D1599 left open.

- **Kinds:** PDF, document/text, spreadsheet, presentation, archive, audio, video, code, other. The kind comes from the stored MIME type, with the file name's extension as the fallback (and as the tie-breaker for generic types such as `application/octet-stream`); anything unknown is "other" with the generic file icon. Ambiguous types (`text/plain` and any other unmapped `text/*`, a zip, XML, `text/x-…`, `video/mp2t`) let the extension pick only among the kinds they can honestly be (D1611, D1612).
- **One mapping.** The Files app's existing type mapping and icon set are looked at first; the mapping lives once, in a neutral module both use. Files' behaviour stays identical.
- **Where:** everywhere a non-image attachment shows in Messages: composer chips, message file rows, the thread pane, pins, search hits, forwarded messages (including "File not shared" entries, which keep their own look). Threads cards and Mentions show no files, so no icons there (D1611).
- **Accessible names:** each icon has a name for its kind ("PDF", "Spreadsheet"…) read with the file name; decorative duplication is avoided.
- **No layout change:** the icon takes the box the generic icon has today; rows keep their size, so nothing shifts.
- **Trust (T814):** the kind is a label only. It is derived from what the server stored at upload and the name; it never changes how a file is served or opened (downloads keep their existing content-type and disposition rules), so a file named `invoice.pdf.exe` or a mislabelled type cannot gain anything beyond a misleading icon; the full name stays visible, and the extension wins over a generic MIME type but a specific stored type is not overridden by a friendlier-looking extension.
- **Chunk:** the main chunk is at 58.94 KB of 60 KB; the icons and mapping must not push it over. Icons already in the bundle are reused; the mapping (`shared/fileKinds.ts`) and the icon landed in their own small shared chunk that the Messages chunk and the composer parts import statically (D1611). A composer chip and its sent row show the same kind (D1612).

## 14. MSG-I design: low-hanging leftovers first (2026-12-12)

The operator lifted the usage stop on 2026-12-12 and asked for the leftovers to be ranked, with low-hanging, high-benefit items built first (D1616). All 118 open lines of the MESSAGES, EMOJI and NCOMMENTS sections were triaged (25 build now, 52 later, 10 for the operator, 31 to drop); MSG-I takes the top of the Messages part, small items first. Decisions D1613–D1616, threat rows from T815, no migration expected (181 is next).

**Small items first (each under about an hour, fits the current chunk headroom):**
1. The Threads card header at 390 no longer truncates the agent's name or breaks "run by" over two lines.
2. Text files and documents look different (D1614): plain text (txt, md, rtf, log) is its own kind, **Text**; word-processor files stay **Document** with a different icon. Ten kinds. T814 unchanged.
3. Pasting the stored syntax `@[channel](channel:<id>)` asks the `@channel` confirm like a picked one (T811).
4. A mention written inside a link's text is not a mention: not recorded, no notification, no chip (one rule on the server and the client).
5. A junk thread segment in the address shows "This thread is not available" instead of falling back silently.
6. An archived channel's intro shows no "#" box.
7. A file row's Download link is named "Download" and tied to the file name once for screen readers.

**Then:**
8. **Chunk room.** Card (blocks) rendering and the agent parts leave the main chunk, under the D1605 rule (fetched at idle and on intent, no reveal delay, reserved space so nothing shifts). Target at most 57 KB after the whole wave (58.97 KB of 60 KB now).
9. **The message box at narrow widths (D1615).** When the box is narrower than a set width its tools move to a row under the text (attach, Aa, emoji on the left; Send on the right); wide boxes are unchanged; the box's height is reserved so the timeline does not jump.
10. **If time allows:** files on Threads cards and Mentions (the compact file line search hits have; T815); when the edit box's code cannot load, focus goes to its Retry and Escape closes it; the failed-`@`-list notice at 390 sits directly above the box.

Not in this wave: scroll restore for the views, the phone format row's overflow menu, the phone header's dot for Messages (a shell file), a visual mention token, merging the mention models, the note-comment items (another lane's files).

Threat row T815: a file line on a Threads card or mention row showing the name of a file the viewer cannot read (the line is built from the same per-viewer message view as the row; "File not shared" and removed files show as in the timeline; no new query).

## 15. MSG-J design: closing what MSG-I left (2026-12-12)

A small wave on top of MSG-I, in the root director's order (D1619). Decisions from D1619, threat row T815, no migration expected (181 is next).

1. `tests/messagesMentionCount.test.ts` ran 4.91 s alone against a 5 s limit and failed once under load: the test gets cheaper (preferred) or an honest timeout.
2. MSG-I's review fixes (the `@` in front of a link, `@channel` inside a link's text, the quick reply's `@channel` confirm) get a browser pass; the forward note's `@channel` gets the same confirm as the message box.
3. Files on Threads cards and in Mentions: a message that is only a file showed as an empty row; cards and mention rows get the compact file line search hits have (kind icon, first name, "+N"). T815: the line is built from the same per-viewer message view as the row; "File not shared" and removed files show as in the timeline; an unreadable file's name never appears.
4. When the edit box's code cannot load, focus goes to its Retry and Escape closes the edit; the failed-`@`-list notice at 390 sits directly above the box.
5. If time remains: the first-paint hold for card code ends after about 1.5 s; a menu opened by keyboard shows a loading row until its list arrives, and Escape closes it.

## 16. MSG-K design: small items from the ranked list (2026-12-12)

The last small wave of the week, small items only, in the root director's order (D1622). Decisions from D1622, threats from T816, no migration expected (181 is next).

1. Trace the 1.2 KB the Messages chunk grew after MSG-I's review (55.78 → 57.63 KB gzip) and take back what is cheap, under the D1605 rules.
2. Cheap guard tests: a wake lost after a ping on the stream; a blocked user's file access over HTTP; a knowledge run stopping at its step bound; the audit sweep keeping Messages runs; an inline edit whose mention target has left the conversation (fix only if it breaks).
3. The format row at 390 no longer scrolls sideways.
4. Only if time clearly allows: scroll restore for Threads, Mentions, Search and Pins.

## 17. MSG-L design: the review MSG-K did not get (2026-12-12)

The week's last wave, in the root director's scope (D1624). Decisions from D1624, threats from T816, no migration.

1. An independent read-only review of MSG-K, above all the phone format row and scroll restore for the views; findings at MEDIUM or above are fixed with tests, the rest go to TODO.md.
2. `tests/messagesReviewE.test.ts` probe P3 (T800) failed once in a full run (a per-minute bucket read 1, expected 2): if the probe can cross a minute boundary between its asks and its read, it is made robust without weakening what it proves.
3. Two leftovers are recorded in TODO.md: the format row sits below the text in the edit box and above it in the message box; a lazy part must not import from `composerModel` (it pulls the module into the main chunk).
