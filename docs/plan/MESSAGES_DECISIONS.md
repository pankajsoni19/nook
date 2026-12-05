# Messages module: decision log (D1500–D1699)

Append-only. One entry per decision, committed with the change it governs. Plan: [MESSAGES.md](MESSAGES.md). Earlier research: [research/2026-09-30-messages-module.md](research/2026-09-30-messages-module.md) (its D301–D340 were never built; each one that matters is restated, confirmed, amended or rejected here and in MESSAGES.md §2).

Fields: **Decision** · **Date** · **Decided by** · **Context** · **Alternatives** · **Reasoning** · **Fit with repo history** · **Reversibility / status**.

---

## D1500: MESSAGES.md is the plan of record; the 2026-09-30 research is reopened and superseded

- **Date:** 2026-12-05. **Decided by:** operator (reopening), feature director (the refresh).
- **Context:** the research was marked "not planned" on 2026-10-12; since then the product gained the workspace-module framework, the left sidebar, ⌘K search, friendly URLs, mentions, integrations, REST v1 and three realtime hubs.
- **Alternatives:** (a) build from the research as written: fastest to start, but it plans its own emoji registry, mention syntax, notices table and module wiring that the product now has differently; (b) rewrite from nothing: loses the Slack/Mattermost/Zulip study, threat rows and limits; (c) keep the research as the study and write a refreshed plan that says what each decision becomes.
- **Reasoning:** (c) keeps the evidence and removes every duplicate of a shipped primitive.
- **Fit:** research D301–D340 dispositions are in MESSAGES.md §2; follows the WORKSPACE_MODULES.md habit of a plan doc per lane.
- **Status:** final.

## D1501: Messages is a workspace module with its own `channel_members` table and no access container

- **Date:** 2026-12-05. **Decided by:** internal discussion (worker A1 argued framework-native `accessContainer` on `item_members`; worker A2 argued own membership table; feature director judged).
- **Context:** the framework offers a shared ACL (`item_members`, levels view/comment/edit/manage, audiences, the shared access sheet, key reach) that did not exist when the research chose its own table (D302).
- **Alternatives:**
  - *Access container `channel`.* Pros: one reviewed access engine, no admin bypass, `all_users` already excludes guests and integrations, key reach and the key picker for free, shared access sheet. Cons (verified in `server/access/workspaceItems.ts`): member rows are deleted and ignored for any audience other than `selected`, so public-channel membership, unread position and notify level need a second table anyway; the sheet always accepts groups as principals (D302 rejected that: fan-out and unread would have to expand groups live); one owner only; the level ladder reads backwards for chat ("view" would mean "may post"); the sheet's replace-all PUT is wrong for join/leave; DMs would have to be hidden containers; needs a rebuild of `item_members`, `item_group_grants` and `mail_share_log` CHECKs on upgraded databases.
  - *Own table* (chosen). Pros: one table holds membership and per-member state, one predicate, no rebuild (039 already put `messages`/`channel` in `api_key_grants`), Slack's join/leave semantics modelled directly; per-channel key grants work the way the `agent` resource kind does (`RESOURCE_KINDS`, `SELECTOR_KINDS`, a lookup in `keyResources.ts`). Cons: bespoke member UI and routes; `MODULE_CONTAINER` must tolerate a module without a container; the key picker needs a `messages` branch; no live group sync.
- **Reasoning:** the container's audience model cannot express "joinable public channel with per-member state", so the split it forces costs more than the reuse saves, and the migration risk is avoidable. `accessContainer` is optional in `WorkspaceModuleDef`, and the agents and vault modules are precedents for module-owned sharing with per-resource key grants.
- **Fit:** confirms research D302; follows `agent_access` (039) and vault members; departs from the WORKSPACE_MODULES.md default that a module's container uses `item_members`.
- **Status:** final. Reversible only with a data migration.

## D1502: Scope pair is `messages:read` / `messages:write`; grants may name channels; 039's `post` word stays unused

- **Date:** 2026-12-05. **Decided by:** internal discussion (A1 for `write`, A2 for `post` with `write` as fallback) + feature director.
- **Context:** the research planned `messages:post` and 039 reserved the `post` permission word; every workspace module since uses `<module>:read` + `<module>:write`, and several lists derive that pair (`WORKSPACE_SCOPES`, the client's grant scopes, `mcpWorkTools`).
- **Alternatives:** `messages:post`: says exactly what the scope allows, but needs `post` in `KEY_PERMISSIONS`, `permissionImplies`, a client override, key-UI wording and scope-test classification. `messages:write`: uniform, half the shared edits; the name is broader than what the tools do.
- **Reasoning:** the tools define what a key can do (post and reply only), not the scope's name; uniformity keeps the key UI and role caps untouched. If edit-own or other writes arrive (MSG-D) they sit under the same scope without a rename.
- **Fit:** amends research D326/D336; follows the standing "scope pair per module" rule (DEVELOPMENT_PLAN, D70). The unused `post` word in the CHECK is harmless.
- **Status:** final (renaming a released scope would break keys).

## D1503: The v1 "authed agent" is a Nook key; a bot is an integration added to a channel by name

- **Date:** 2026-12-05. **Decided by:** internal discussion (worker B1 argued keys, integrations and a pull feed first; worker B2 argued incoming webhook URLs, push webhooks and chat agents early; feature director judged).
- **Context:** the operator's headline: authed agents send structured data in and get structured data out. Candidates for "agent": an external program with a Nook key, an incoming-webhook token, Nook's own chat agents.
- **Alternatives:**
  - *Keys and integrations first* (chosen). Pros: inside the documented key model (D261–D288): grants ∩ role ∩ policy re-checked per call, audit, rate limits, revocation, the central inventory; integrations already exist as non-session users shared with by name, with attribution flags; MCP and REST come from one tool definition. Cons: tools that only speak "Slack webhook URL" need a relay until MSG-D; only admins create integrations; agents poll.
  - *Webhook URLs, push and chat agents early.* Pros: matches what people expect from "bots in channels"; the egress guard and mail outbox make push cheap. Cons: three new security boundaries at once (a public token-only POST that writes content; outbound POSTs of channel content to manager-chosen hosts; model runs fed other people's text with replies shown to a wider audience than the runner), each needing the operator's sign-off under the escalation rule.
- **Reasoning:** the key path delivers both directions in the first wave with no new boundary, and the event log it needs is the same one push webhooks will later read, so nothing is redone.
- **Fit:** confirms research D326 and moves it from the last wave to the first; uses integrations (D287, migration 036) where the research said "service accounts cover this later" (D340). A person's key posts as the person, marked "via <key name>"; an integration shows a BOT badge (server-derived, T765).
- **Status:** final for MSG-A.

## D1504: Structured data in = `nook.blocks/v1` display blocks from the first wave, with a required text fallback

- **Date:** 2026-12-05. **Decided by:** feature director (after discussion B).
- **Context:** the research defined the schema (D328) but shipped it last, with Slack Block Kit mapping, images and action buttons.
- **Alternatives:** (a) Markdown only in MSG-A: least work, but the headline requirement waits three waves; (b) the whole D328 now: images need the unfurl image proxy and buttons need a return channel that does not exist yet; (c) display blocks now (`header`, `section` with `fields`, `divider`, `context`, `table`, `code`, `list`, `status`), versioned so `image` and `actions` can be added.
- **Reasoning:** (c) is pure validation and React rendering: no fetches, no new endpoint. `text` is mandatory so every surface that cannot render blocks (search, notifications, mail, other agents) has something safe. People do not author blocks. `status` (tone + label) is added to the research's list because agent output is mostly "what happened and did it work".
- **Fit:** confirms D328's caps (50 blocks, 64 KiB, table 20 × 100); defers its Slack mapping to the incoming-webhook wave (D1506), `image` to MSG-C/E and `actions` to MSG-D.
- **Status:** final; the schema is versioned (`nook.blocks/v1`) and additive.

## D1505: Structured data out = typed read tools plus a cursor event feed over a durable, ids-only event log

- **Date:** 2026-12-05. **Decided by:** feature director (after discussion B).
- **Context:** agents must receive messages and events as typed JSON. Options: MCP reads, a REST/event feed, signed push webhooks, interactive payloads.
- **Alternatives:** (a) read tools only: an agent cannot tell what changed without re-reading channels; (b) push webhooks now: a new outbound call class (D1506); (c) `list_message_events({cursor})` over `message_events`, the same log the browser stream resumes from.
- **Reasoning:** (c) follows the existing cursor-tool convention, is REST for free (`/api/v1/tools/list_message_events`), and stores ids only: content is resolved at read time under the key's current reach, so lost access and deletions are respected. Long-poll, key SSE and push are later consumers of the same log.
- **Fit:** amends research D336 (adds the feed) and §3 (log retention 72 h → 7 days so an agent that was down over a weekend can catch up; an expired cursor returns `CURSOR_EXPIRED`).
- **Status:** final for MSG-A; retention is a constant.

## D1506: Incoming webhook URLs, outgoing webhooks, chat agents as participants and unfurl wait for later waves and the operator's sign-off

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** each is a new security boundary under the lane's escalation rule: a public token-only POST class that writes content; outbound POSTs carrying channel content (including private channels) to hosts chosen by channel managers; model runs triggered by other people's text; server fetches of arbitrary URLs.
- **Alternatives:** build them now on defaults (fast, but not the lane's call to make) or sequence them after the key path and ask.
- **Reasoning:** nothing in MSG-A to MSG-C depends on them, so work continues on the reversible default "not built yet"; the designs are known (research D327, D329–D334; egress guard; mail-outbox pattern) and can start as soon as the operator agrees.
- **Fit:** defers research D327, D329–D334; THREAT_MODEL rows T286–T293 in the research describe the mitigations.
- **Status:** **pending operator** (question in the MSG-A report). Default until answered: planned for MSG-D/E, off.

## D1507: Realtime is SSE on a module endpoint, one stream per tab, resumed from the event log; membership is checked when each event is sent

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the research chose SSE over WebSocket when nothing in Nook was realtime; three SSE hubs now exist with shared plumbing.
- **Alternatives:** WebSocket: bidirectional, but needs its own origin/CSRF handling and a second write path, and nothing here streams client → server; reuse a chat hub: both are keyed per chat/run with no durable log; a generic `/api/events` in `server/index.ts`: lanes may not edit that file and no other module needs it yet; module endpoint `GET /api/messages/events` (chosen).
- **Reasoning:** writes stay on the hardened JSON path; `EventSource` gives `Last-Event-ID` resume for free on a GET that needs no CSRF token; `keepRequestOpen`, `SSE_TIMING` and `takeStream` are reused. Reading the log per stream and checking membership at send time removes the research's membership snapshot (and its T283 race): a removed member's next event simply is not sent.
- **Fit:** confirms research D310; amends §3 (endpoint, 7-day log, 429 over the cap as the chat streams do, no snapshot).
- **Status:** final; the transport is internal to the client.

## D1508: Access: membership is the predicate; no admin bypass; guests and integrations only by name; viewers and guests may post where they are members

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** research D302, D337, D338 and open decision M-O1 (may viewers and guests post?).
- **Alternatives for M-O1:** read-only as everywhere else: consistent, but a chat you cannot answer in is not chat; allow posting in channels they belong to through declared `readOnlyWrites` (chosen).
- **Reasoning:** the membership list already bounds reach; Town hall is the precedent for viewers and guests writing through `readOnlyWrites`. Creating and managing channels still needs `content.write` (D71 ceiling). Keys keep the role cap: a viewer's key cannot post.
- **Fit:** confirms D302 (minus the `managers_add_only` setting: in MSG-A only managers add to private channels), D337 (admins see nothing of private channels; D73, T86), D338 with M-O1's default; 404 for missing and forbidden (T5).
- **Status:** final; M-O1 is reversible by removing the `readOnlyWrites` entries.

## D1509: Migration 172 creates channels, members, messages and the event log; ids are UUIDv7; ordering is a global `seq`; the `kind` CHECK lists all four kinds now

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** research §5 planned one migration with every table for all waves.
- **Alternatives:** all tables now: unused tables for features that may change (notices, webhooks, unfurl are already redesigned); only what MSG-A uses (chosen), with later waves adding tables and columns in 173+.
- **Reasoning:** released migrations are immutable, so unused schema is a liability. The exception is `channels.kind`: a CHECK cannot be widened without a rebuild, so it lists `public, private, dm, group_dm` from the start.
- **Fit:** confirms D305 (global `seq`, keyset pages, 40,000-character body, 64 KiB blocks); follows the framework rules (length CHECKs, `short_id`, Bin columns, lane file under `server/migrations/workspace/`).
- **Status:** final once released.

## D1510: Threads are one level deep with "also send to channel"; thread follows arrive with notifications in MSG-B

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context / alternatives:** nested replies (rejected by the research with Slack and Matrix evidence) vs one level. Follows have no effect without notifications.
- **Reasoning:** Slack parity; a reply to a reply is refused with 400.
- **Fit:** confirms D306; `thread_follows` moves to MSG-B.
- **Status:** final.

## D1511: Authors edit and delete their own messages; managers delete anyone's; a delete wipes the content and leaves a tombstone only when there are replies

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** Bin for single messages (recoverable, but keeps deleted text and adds a surface that could leak); edit history (not Slack's default).
- **Reasoning:** "delete" should mean gone (T769); the confirm dialog is the guard.
- **Fit:** confirms D311. Key tools cannot edit or delete in MSG-A.
- **Status:** final.

## D1512: No read receipts, typing indicators, presence or @here

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the operator asked to lean to Slack; Slack has typing and presence (no read receipts).
- **Alternatives:** add typing and presence: familiar, but they are activity signals about people visible to others, which the product has avoided everywhere (and they need client → server streaming).
- **Reasoning:** the privacy stance outweighs parity here; unread state is private to each person (T768).
- **Fit:** confirms D309 and M-O13. Logged as the Slack departures in MESSAGES.md §3 rows 27–28.
- **Status:** final for v1; revisit on request.

## D1513: Reactions use the shared registry with the curated 12; the full emoji set and `:shortcode` come from lane EMOJI

- **Date:** 2026-12-05. **Decided by:** root director (lane assignment) + feature director.
- **Alternatives:** the research's own emoji registry and picker (D324–D325): duplicates lane EMOJI's work.
- **Reasoning:** one emoji set across the app; `registerReactionTarget({kind: "message"})` needs no migration.
- **Fit:** confirms D323, rejects D324–D325.
- **Status:** final; the full set is picked up in MSG-B.

## D1514: Messages render with Chat's Markdown renderer; the composer is a plain auto-growing textarea, not Tiptap

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** research D313 planned a new `marked`-lexer renderer (it now exists as `src/chat/markdown/render.tsx`, reused by reports) and D314 a Tiptap composer.
- **Alternatives for the composer:** Tiptap: WYSIWYG formatting like Slack's, but a heavy chunk on the most-opened screen, slower first paint, and its own mention and emoji plumbing; textarea (chosen): instant, `MentionTextarea` already gives @mention autocomplete on a textarea, and lane EMOJI is adding `:shortcode` to shared textarea composers.
- **Reasoning:** the feel budgets (D1518) and reuse of two shared lanes' work outweigh WYSIWYG; typed Markdown renders on send. A formatting toolbar that wraps the selection is planned for MSG-C.
- **Fit:** supersedes D313 (reuse, not rebuild), amends D314. The renderer builds React elements from tokens: no HTML path (T764).
- **Status:** reversible (the stored format is Markdown either way).

## D1515: URLs are `/messages`, `/messages/<name>-<shortId>`, `…/t/<messageId>` and `…/m/<messageId>`

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** the research's `/messages/c/<uuid>` (D304): stable but unreadable, against FRIENDLY_URLS.md; `/messages/<name>` alone: breaks on rename and leaks whether a private name exists; a global message number in thread links: shorter, but exposes instance-wide message volume.
- **Reasoning:** the framework convention: the slug is cosmetic and the short id is authoritative; every miss returns the same 404.
- **Fit:** amends D304; follows D773/D775 (friendly URLs) and Town hall's `slugSegment`.
- **Status:** final once released (links get shared).

## D1516: One sidebar row "Messages" with its own icon; channels are a content column inside the module; Chat stays "Chat"

- **Date:** 2026-12-05. **Decided by:** worker (UI designer) + director sign-off.
- **Context:** the global sidebar can host module sections; Chat already uses the `MessagesSquare` icon and the sidebar id `chat`.
- **Alternatives:** channels as sections in the global sidebar: one list, but in rail mode (761–1279 px, the default there) they would hide in a flyout, wrong for the most-used screen; a second column inside the module (chosen), as Chat's list is.
- **Reasoning:** LEFT_NAV.md keeps item lists as content columns (D1282, D1291). Naming: Chat = you and an AI agent; Messages = people and bots in channels; icon `Hash`.
- **Fit:** follows LEFT_NAV.md; amends research D339 (launcher tile, Today section deferred).
- **Status:** reversible.

## D1517: The UI spec from the design pass is adopted (panes, density, type scale, states, motion, scrolling)

- **Date:** 2026-12-05. **Decided by:** worker (UI designer) + director sign-off.
- **Context:** the operator asked for a design pass before code, in the app's existing visual language.
- **Choices made where the app had no precedent** (alternatives in brackets): the thread overlays the timeline when three panes do not fit at 1280 [squeeze below the 440 px minimum]; mention badge in the app's yellow [Slack's red; red is kept for the "New" line]; a 36 px message avatar [the 24 px shared size is too small for a timeline]; bots are square with a "BOT" badge in the integration-badge style; 32 px toolbar icon buttons on desktop, 44 px at 390; on touch Enter is a newline and Send sends [Slack mobile]; skeleton only after 150 ms without cache [always: flashes on fast loads]; nothing animates when messages or reactions arrive.
- **Reasoning:** each choice protects a feel requirement (no reflow, no jumps) or an existing convention. The app is dark-only (`color-scheme: dark`), so there is no light theme to check.
- **Fit:** uses tokens and classes from `src/styles.css`, `ui/workspace.css`, `chat.css`, `sidebar.css`; shared button classes unchanged (checked with `scripts/buttonMetrics.ts`).
- **Status:** reversible; summarized in MESSAGES.md §5.6.

## D1518: Feel budgets are set and measured each wave on a seeded 5,000-message channel

- **Date:** 2026-12-05. **Decided by:** operator (requirement) + feature director (numbers, from the design pass).
- **Decision detail:** cached channel switch ≤ 50 ms p95; cold ≤ 300 ms p75; send-to-echo in the same frame; echo-to-ack ≤ 400 ms locally; zero layout shift in the timeline; 0 px prepend drift; no long task over 50 ms with 400 rows mounted; chunk ≤ 60 KB gzip. Measured with `performance.mark` on the production build on the QA server.
- **Alternatives:** no numbers ("feels fast"): not checkable.
- **Fit:** new for this lane; `tests/support/cpuTime.ts` is the precedent for work budgets in tests.
- **Status:** targets are reversible; measurements are reported per wave.

## D1519: The wave cut follows the Slack parity ranking: A channels + agents core, B DMs/mentions/notifications/search, C files/pins/archive, D interactive agents and webhooks, E chat agents and unfurl

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the research put every agent feature in its last wave and the Notes tab in the third.
- **Alternatives:** the research's cut; DMs in the first wave (rank 5): they need the people picker rules for guests and are of little use without notifications, which need mentions.
- **Reasoning:** the first wave must be a usable team chat and must already show the operator's headline (agents in and out). The Notes tab drops out of the wave plan (rank 33; notes can be linked).
- **Fit:** re-cuts research §13; MESSAGES.md §3–§4.
- **Status:** reversible between waves.

## D1520: MSG-A has no archive or delete for channels

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** ship delete-to-Bin now: a Bin provider, purge, sweep and its leak checks are a wave-C-sized piece.
- **Reasoning:** rename and leaving cover mistakes for one release; the Bin columns exist in 172 so MSG-C adds no rebuild.
- **Fit:** defers D308.
- **Status:** scheduled for MSG-C.

## D1521: UI is validated by screenshots that people open, and covered by unit tests

- **Date:** 2026-12-05. **Decided by:** operator (via root director).
- **Decision detail:** every UI worker drives the real flows on the QA server and saves screenshots at 1585, 1280 and 390 px for each state; a UI claim without a screenshot path is unverified; reviewers and the director re-open them. Component and model tests cover states, keyboard, composer, grouping/unread, role-dependent controls and history; each UI bug found gets a regression test; logic lives in model files.
- **Fit:** tightens the standing Visual QA rule in TODO.md.
- **Status:** final.

## D1522: Posts are idempotent by `clientId`; pending rows are keyed by it so the ack swaps in place

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** no idempotency: a retried send after a dropped response duplicates the message.
- **Reasoning:** optimistic sending needs safe retries; a unique `(author_user_id, client_id)` returns the stored message on a repeat. The stream's `message.created` for one's own message is matched by `clientId`, so there is never a duplicate row or a re-sort.
- **Fit:** confirms research §6.2 (without its 24 h window: the uniqueness is permanent and costs one index).
- **Status:** final.
