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

---

*Entries below were made while building MSG-A (2026-12-05).*

## D1523: Only members get stream events; a non-member previewing a public channel polls

- **Date:** 2026-12-05. **Decided by:** worker (server implementer) + director sign-off.
- **Context:** every admin, member and viewer can read every public channel, so "readers" of a public channel is the whole team.
- **Alternatives:** stream to all readers: every person would receive every public channel's traffic, joined or not (cost, and noise in the client cache); stream to members only and let the preview poll every 15 s until Join (chosen).
- **Reasoning:** Slack also treats a preview as a lesser state; joining is one click. The same rule bounds what keys see (D1503).
- **Fit:** narrows MESSAGES.md §5.4 ("channels its user can read") to "is a member of"; listed in TODO leftovers as a possible later improvement.
- **Status:** reversible.

## D1524: A channel with no live owner can be claimed by its longest-standing manager, else member

- **Date:** 2026-12-05. **Decided by:** worker (server fix) + director sign-off, after the independent review.
- **Context:** the review found that LAST_OWNER refused removing a blocked co-owner, and that a channel whose only owner is blocked had nobody who could change roles; D1508 forbids an admin bypass.
- **Alternatives:** let admins take over any channel: breaks "admins never read private channels" (D73); automatic promotion on block: silent role changes; a claim by exactly one eligible member (chosen): the longest-standing live person with team role admin or member, managers before members, via the normal role route on themselves; audited `messages.owner_claimed`.
- **Reasoning:** the claimant is already a member, so nothing new becomes readable; the re-check runs inside the write so two people cannot both win. "Last owner" now means "no other live owner".
- **Fit:** amends research D302's LAST_OWNER rule; no admin bypass kept.
- **Status:** reversible. The UI for it is a leftover (the server route works).

## D1525: A repeated `clientId` is a duplicate only from the surface that sent it

- **Date:** 2026-12-05. **Decided by:** worker (server fix) + director sign-off, after review.
- **Context:** idempotency was keyed on the author alone, so two keys of one owner (or a key and the web app) reusing an id would get each other's message back.
- **Alternatives:** document it; widen the unique index to include the key (a schema change); keep the index and compare the stored key on a repeat (chosen): a different surface gets 409 `CLIENT_ID_REUSED`, and the web app retries once under a new id.
- **Reasoning:** no schema change, and a caller never receives a message it did not send.
- **Fit:** refines D1522.
- **Status:** final.

## D1526: Web posts and edits are not audited; key posts, structural changes and a manager deleting someone else's message are

- **Date:** 2026-12-05. **Decided by:** worker (server implementer) + director sign-off.
- **Context:** the audit log records who did what across the product; chat produces far more events than any other module.
- **Alternatives:** audit every message: the audit log would be mostly chat; audit nothing: loses the `{via, keyId}` trail the MCP rule requires.
- **Reasoning:** the message row is its own record of who posted what; the audit log keeps what a reviewer asks about (agents, membership, roles, moderation). Entries carry ids only, never text.
- **Fit:** follows the MCP audit rule (D70) and the "ids only" audit convention.
- **Status:** reversible.

## D1527: Admins managing an integration's keys see and grant only channels they can read themselves

- **Date:** 2026-12-05. **Decided by:** feature director, after both reviews.
- **Context:** integration keys are managed by admins (T212). The picker, the grant check and the key detail resolved channel names as the integration, so an admin outside a private channel could see its name and grant a key read access to it.
- **Alternatives:** accept it as the integration precedent; filter by the acting admin (chosen): the picker lists, the grant accepts, and responses name only channels the admin can read; anything else answers like an unknown id.
- **Reasoning:** "no admin bypass … everywhere" (D1508, T761) has to include the key screens, or the rule is not true.
- **Fit:** tightens T212's behaviour for the `channel` kind only; touches `server/team/serviceAccounts.ts` and a few lines of `integrationRoutes.ts`.
- **Status:** final.

## D1528: Instance-wide message `seq` and event ids are an accepted residual

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the review noted that gaps in the global counters let any user or key infer how much is being written elsewhere, including in private channels (volume and timing, never content or names).
- **Alternatives:** per-channel sequences plus an opaque global cursor: a second ordering scheme and more complex resume for a weak signal.
- **Reasoning:** the simplicity of one ordering (D1509) is worth more; recorded under T760 in THREAT_MODEL.md.
- **Fit:** keeps D1509 as designed.
- **Status:** accepted residual; revisit if a deployment needs it.

## D1529: Messages uses lane EMOJI's shared `:shortcode` list and picker; reactions stay the curated 12; Slack-style aliases are not enabled

- **Date:** 2026-12-05. **Decided by:** root director (use the shared pieces) + feature director (the rest).
- **Context:** lane EMOJI merged mid-wave with a shared hook, picker and generated catalog, and left "Slack-style aliases if Messages wants them" (D1403).
- **Decision detail:** the composer, thread composer and inline edit call the shared hook's lower-level functions so the textareas stay uncontrolled (D1530); the picker opens above the whole composer box through a virtual anchor so it never covers the text or Send. With the list open, Enter and Tab pick and never send.
- **Alternatives for aliases:** enable them: Slack users' muscle memory (`:+1:`, `:thumbsup:`); but there is no switch on the shared piece: it means regenerating the catalog, which changes every composer in the app. Not enabled; GitHub names already cover the common ones.
- **Reasoning:** one emoji set across the app matters more than Slack's spellings; any-emoji reactions need a validated free-form key in the shared reactions service, planned for MSG-B with lane EMOJI's owner.
- **Fit:** carries out D1513; amends the parity table row 7 (the full reaction set is MSG-B).
- **Status:** reversible; aliases are a request to lane EMOJI's owner, logged in TODO.

## D1530: Composer and edit textareas are uncontrolled, and a channel paints its newest 30 rows first

- **Date:** 2026-12-05. **Decided by:** worker (client implementer) + director sign-off.
- **Context:** measuring the feel budgets showed 40–78 ms per keystroke with 450 rows mounted: React rewriting a controlled textarea's text triggered the shell's `:has()` rules and a whole-page style recalculation. Switches into long channels were slow to first paint.
- **Alternatives:** change the shell's CSS (shared, other lanes' screens); virtualize the timeline (large, risky for scroll anchoring); keep panes alive (more memory, more state). Chosen: uncontrolled textareas with a mirrored draft, and a progressive first frame.
- **Reasoning:** the smallest change that brought typing to no long tasks and cold switch to p75 about 90 ms. The cost: a 0.013 layout-shift entry on first mount and a cached-switch p95 of 77 ms (D1532).
- **Fit:** serves D1518; the `:has()` cost is recorded in TODO for the shell's owner.
- **Status:** reversible.

## D1531: Slack behaviours chosen where the first build differed: open at "New", stable reaction order, send jumps to latest, no routine toasts

- **Date:** 2026-12-05. **Decided by:** worker (UX reviewer) proposed; feature director decided.
- **Context:** the independent UX review drove the first build and listed what a daily Slack user would trip over.
- **Decision detail:** (1) a channel with unread messages opens at the "New" line even over a saved scroll position, and a pill shows whenever the view is not at the bottom; (2) reaction chips keep their place and new ones append, never re-sorting by count under the cursor; (3) sending from a scrolled-back window first loads the newest page, so history never shows a hidden gap; (4) "Also send to #channel" unticks after each send; (5) Messages shows no toast for routine actions (mark unread, channel updated) and puts errors inline; copy actions still toast, having no other feedback; (6) "Mark unread" is offered on every message; (7) a previewed public channel gets a temporary row in the list.
- **Alternatives:** keeping the saved position (1) hides new messages; ordering by count (2) moves targets; inserting after a gap (3) silently drops history.
- **Reasoning:** the operator's "lean to Slack" rule.
- **Fit:** each has a regression test in `tests/messagesUi.test.tsx` or `tests/messagesReviewFixes.test.ts`.
- **Status:** reversible.

## D1532: MSG-A ships with two feel budgets missed but not visible: cached switch p95 77 ms (target 50) and a 0.013 load layout shift (target 0)

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** measured on the production build against the 5,000-message channel by the builder, and again by the independent UX reviewer, who judged neither visible (no blank frame, no jump between captured frames). All other budgets pass: send-to-echo 3 ms, echo-to-ack 22 ms, prepend drift 0 px, reaction and ack shift 0, chunk 25.5 KB gzip.
- **Alternatives:** hold the wave for keep-alive panes (the likely fix for both): a structural change to the pane lifecycle late in the wave, with scroll-restoration risk.
- **Reasoning:** the misses are measurable, not perceivable; the fix deserves its own review. Both are in TODO "Leftovers (lane MESSAGES)" as the first items for MSG-B.
- **Fit:** D1518 says measurements are reported per wave, including misses.
- **Status:** open leftover.

## D1533: Smaller rules settled while building

- **Date:** 2026-12-05. **Decided by:** workers (server and client implementers) + director sign-off.
- **Context:** details the plan left open.
- **Decision detail:**
  - A person who joins a channel starts with its history marked read; posting marks the channel read; unread counts only other people's timeline messages, never system rows.
  - Only people with team role admin or member can be channel owner or manager; guests can be added only when the instance's share-with-guests policy is on; integrations only by a manager or owner.
  - `via` is empty for an integration's own posts (it speaks under its own name with the BOT badge); the key id is still stored.
  - A tombstone loses its reactions; removing the last reply under a tombstone removes the tombstone.
  - Messages has no mail category and no Today section until notifications exist (MSG-B); the `channels` search scope matches names and topics only.
  - Edits are rate limited like posts (30 a minute); the message text projection uses only linear-time patterns (the review found a quadratic one, T770).
  - The browser stream closes on `pagehide` and reopens on `pageshow`, so a reload never strands one of the browser's six connections.
- **Alternatives / reasoning:** each is the simpler or safer of two obvious options; none adds a surface.
- **Fit:** details under D1503, D1507, D1508 and D1511.
- **Status:** reversible, each one.

---

*Wave MSG-B (2026-12-05). MSG-A was merged to main and released as v0.51.0.*

## D1534: Keep the three most recent channel panes mounted to meet the switch and layout-shift budgets

- **Date:** 2026-12-05. **Decided by:** feature director (the approach was the client implementer's and the UX reviewer's recommendation in MSG-A).
- **Context:** D1532 shipped MSG-A with cached switch p95 77 ms (target 50) and a 0.013 layout-shift entry on first mount; the cost is remounting and laying out a long channel on every switch.
- **Alternatives:** virtualize the timeline: removes most layout cost, but scroll anchoring, sticky day bands and find-in-page all get harder, and it is the riskiest change to the best part of the screen; lower the budget: the numbers are not visible to a person, but the operator set them; keep panes alive (chosen): a cached switch becomes a visibility flip; costs memory (three timelines of at most 400 rows) and care that hidden panes neither mark channels read nor steal keys.
- **Reasoning:** smallest change that removes the measured cause. Hidden panes are inert (no read marking, no observers, no key handlers) and are dropped when access is lost.
- **Fit:** resolves D1532; serves D1518.
- **Status:** reversible; the budgets are re-measured in this wave.

## D1535: The thread pane never covers the timeline: it reflows, collapsing the channel column when needed

- **Date:** 2026-12-05. **Decided by:** root director raised it from the MSG-A screenshots; feature director decided.
- **Context:** D1517 chose an overlay at 1280 so the timeline would not reflow; in practice the overlay hides the right side of wide cards and tables ("CHANG…", a table's last column), which reads as clipped.
- **Alternatives:** keep the overlay and justify it: no screenshot can show a covered card as not cut; squeeze all three columns below their minimums: unreadable timeline; reflow with a ladder (chosen): three columns when they fit (thread 340–400 px), else collapse the channel column while a thread is open, else the thread replaces the timeline as a route, as on phones.
- **Reasoning:** Slack reflows; content that is fully visible at a narrower width beats content that keeps its width and is half hidden. At 1280 with the sidebar expanded (content 1040 px) all three columns fit with the thread at 340–360 px, so the common case keeps the channel list.
- **Fit:** supersedes the overlay part of D1517 and MESSAGES.md §5.6 "Panes"; the reading position is kept across the reflow (the MSG-A reviewer measured that at 1585).
- **Status:** final for MSG-B.

## D1536: The sidebar gets a generic module-badge hook; Messages feeds it from a counts-only endpoint polled like the bell

- **Date:** 2026-12-05. **Decided by:** feature director (root director asked for the badge).
- **Context:** the shell had no way for a module to show unread state on its sidebar row, so MSG-A shipped without it.
- **Alternatives:** open the Messages stream app-wide: live everywhere, but one more long-lived connection per tab on every screen (HTTP/1.1 allows six per origin) and the store loaded outside the module; hard-code Messages in the sidebar: not reusable; a small optional `badge` provider on the client module type, rendered by the sidebar with its existing badge class, with Messages polling `GET /api/messages/unread` every 60 s and on focus outside the module and using the live store inside it (chosen).
- **Reasoning:** matches how the bell works today; the endpoint returns counts for the caller only (T778). A dot means unread channels; the yellow count is unread mentions plus unread DM messages.
- **Fit:** additive edit to the shell (`src/shell`, `src/workspaceModules/types.ts`); other modules render exactly as before (`scripts/buttonMetrics.ts` diff).
- **Status:** reversible.

## D1537: DMs and group DMs are channels of kind `dm` / `group_dm`: one per set of people, fixed membership, hidden rather than left

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** research D301 and D303; rank 5 in the Slack parity table.
- **Alternatives:** a separate conversations table: two timelines, two predicates, two searches; group DMs with editable membership: then history leaks to people added later, which is why Slack makes a new conversation; one table, fixed membership, a unique key over the sorted member ids (chosen), with "Close conversation" hiding it from one's own list until the next message.
- **Reasoning:** one predicate and one timeline for everything; fixed membership means nobody ever gains old DM history.
- **Decision detail:** 1–9 people including yourself (a DM with yourself is a notes-to-self space); admins, members and viewers may pick any person on the team; a guest only people who share a channel with them (T776); integrations and blocked people cannot be picked (bots in DMs: MSG-D). No admin can see that a DM exists (T772). Conversion to a private channel: MSG-C.
- **Fit:** confirms D301 (one conversation per set also for groups, which the research left to the pair only), D308's "hidden, not left"; D1509 put both kinds in the CHECK already; adds `dm_key` and `hidden` in migration 173.
- **Status:** final once released.

## D1538: Mentions use the app's shipped syntax; only members are notified; `@channel` is limited

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the research's Markdown-link mention syntax (D316) predates the shipped `@[Name](user:<uuid>)` format, `MentionTextarea` and its helpers in `shared/itemActivity.ts`.
- **Alternatives:** the research's syntax: a second mention format in one product; add `channel` to the work kinds and reuse `notifyMentions` as is: it is built around item adapters and readers of an item, while a channel's audience is its members; reuse the syntax, the list UI and the extraction helpers, with a Messages-side recipient rule (chosen).
- **Decision detail:** `@channel` is `@[channel](channel:<id>)`; allowed for anyone in conversations of up to 30 members and for managers above that; keys and integrations cannot use it in this wave. A mention of someone outside the conversation shows their name, notifies nobody, and offers the author "Add" where they may add people. Mentions inside code are ignored; at most 50 per message.
- **Reasoning:** notifying a non-member would tell them about a conversation they cannot open (T773); Slack does the same and offers to invite.
- **Fit:** supersedes D316–D317's syntax, keeps their limits (30 members, bots off); follows docs/plan/MENTIONS.md.
- **Status:** final (stored format).

## D1539: Notifications go through `notify()` with one coalesced bell row per conversation or thread; titles never carry message text; mail is re-checked at send

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Context:** the research planned its own `message_notices` table (D320) because the bell could not take module rows then; `notify()` with modules, topics, dedupe keys, push and mail now exists.
- **Alternatives:** own notices table: full control over coalescing counts, but a third bell source and duplicated push and mail plumbing; `notify()` (chosen).
- **Decision detail:** reasons are a mention, `@channel`, any DM message, a reply in a followed thread. Mail uses a new `messages` category and the activity window; at send it is resolved as the recipient and skipped if read, gone or no longer readable. No message text in bell, push or mail in this wave.
- **Reasoning:** one notification system for the product; the T505 rule (names and kind words only) already answers the leak question.
- **Fit:** supersedes D320; confirms D319's defaults (channels: mentions; DMs: everything) with levels, mute, keywords and do-not-disturb moved to MSG-C; D321–D322 reduced to what `notify()` and the mail outbox already do.
- **Status:** reversible.

## D1540: Thread follows are automatic for the author, repliers and people mentioned; Threads and Mentions are views above the channel list

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** notify every channel member of every reply: noise; no follows, only mentions: people miss answers to their own questions.
- **Reasoning:** Slack's rule, and the one people expect; anyone who can read a thread may follow or unfollow it.
- **Fit:** confirms D306's follow rule (deferred from MSG-A by D1510); the views are rank 17 in the parity table.
- **Status:** reversible.

## D1541: Message search is FTS5 with the access predicate inside the query; it covers what you can read, including public channels you have not joined

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** search only joined conversations: simpler, but Slack searches public channels and that is how people find them; filter after the query: counts and paging would leak and break.
- **Decision detail:** the indexed text is each message's plain-text fallback (cards included). ⌘K gets a Messages group and a results page with conversation and person filters; typed operators are MSG-C. Keys search only their reach.
- **Fit:** confirms D318 minus the operators; follows the `100_checkins_fts.ts` pattern and SEARCH_EVERYWHERE.md.
- **Status:** reversible (the index can be rebuilt).

## D1542: Messages take any emoji as a reaction; other modules stay on the curated 12; Slack-style aliases join the shared catalog

- **Date:** 2026-12-05. **Decided by:** feature director (lane EMOJI is closed; the root director handed its files to this lane for this purpose).
- **Context:** D1513 and D1529 left full reactions and aliases with lane EMOJI's owner. The `reactions.emoji` CHECK allows only `[a-z_]` up to 24 characters; catalog names include digits, `+` and `-`.
- **Alternatives for the key:** the research's own frozen registry of `[a-z_]` keys (D324): a second naming scheme beside the catalog; store the glyph itself: needs the same rebuild and loses stable names; store the catalog shortcode and widen the CHECK once (chosen, migration 174).
- **Alternatives for scope:** widen every target: changes other modules' pickers without anyone asking; a per-target `emojiSet` with `message = full` (chosen).
- **Aliases:** `:thumbsup:` and `:+1:` are what Slack users type; added as extra names for the same emoji provided the catalog grows no more than about 15% gzip; otherwise a small alias table for the most used names. Canonical names do not change, so what other composers insert is unchanged; they only accept more spellings.
- **Reasoning:** one emoji vocabulary for composer and reactions; the rebuild is a one-time cost on a small table.
- **Fit:** carries out D1513; rejects D324–D325 again; amends lane EMOJI's D1403 (aliases added on top of GitHub names).
- **Status:** the CHECK rebuild is final once released; the alias set is reversible.

## D1543: The UI for claiming an ownerless channel is a notice in channel details

- **Date:** 2026-12-05. **Decided by:** feature director.
- **Alternatives:** a banner in the timeline for the eligible person: more visible, but an ownerless channel is rare and not urgent.
- **Reasoning:** small; the server decides eligibility (`you.canClaimOwnership`).
- **Fit:** completes D1524.
- **Status:** reversible.

## D1544: Amendment to D1506: incoming and outgoing webhooks are approved for MSG-D, each behind an admin switch; chat agents as participants and unfurl stay undecided

- **Date:** 2026-12-05. **Decided by:** operator ("Approve both", to "Approve incoming and outgoing webhooks for Messages, each with an admin on/off switch?"), relayed by the root director.
- **Context:** D1506 held four new security boundaries as "pending operator".
- **Decision detail:** approved for wave MSG-D: (1) Slack-compatible incoming webhook URLs per channel; (2) signed outgoing webhooks. Each has an admin on/off policy and the safeguards listed with the question: hashed tokens shown once, a body size cap, a per-hook rate limit and the BOT badge for incoming; the egress guard, Standard Webhooks signing, a durable outbox with retries, and a banner in private channels for outgoing. Not decided, not built, to be raised again after MSG-D: (3) Nook chat agents as @mentionable channel participants; (4) link unfurl.
- **Alternatives:** approve all four now; approve none (the default until answered).
- **Reasoning:** the operator's call; 1 and 2 complete the "structured data in and out" requirement for tools that cannot hold a Nook key or cannot poll.
- **Fit:** amends D1506; MSG-D follows research D327 and D329–D331 with the changes the product needs now (routes under `/api/public/`, the mail-outbox pattern, `server/agents/egress.ts`).
- **Status:** final for 1 and 2; 3 and 4 remain pending operator.

---

*Entries below were made while building and reviewing MSG-B (2026-12-05 and 2026-12-06).*

## D1545: Text boxes show `@Name`; the stored mention syntax is produced on send

- **Date:** 2026-12-06. **Decided by:** worker (UX reviewer) raised it as a blocker; feature director decided.
- **Context:** the first MSG-B build inserted the stored form into the composer, so people saw `@[Daniel Kim](user:4d90d161-…)` while typing. Every other mention textarea in Nook shows the stored form too, but none is used as often as this one.
- **Alternatives:** keep the stored form (consistent with the rest of the app; unacceptable on the main screen); a rich-text composer with real chips (Tiptap: rejected by D1514 for weight and typing cost); plain `@Name` in the uncontrolled textarea plus a token map of the picks made in that box, converted by a pure function on send and when a draft is saved, and converted back when an edit opens (chosen).
- **Decision detail:** a token whose text the person edits stops being a mention; a typed exact `@channel` converts when the person may use it; a typed exact member name converts only if the list had resolved it for this conversation; code spans are untouched; no id is ever visible in a text box.
- **Reasoning:** what Slack users expect, at no cost to typing speed (D1530).
- **Fit:** refines D1538 (the stored format is unchanged); departs from `MentionTextarea`'s behaviour elsewhere, which could adopt the same model later (TODO).
- **Status:** reversible.

## D1546: Outside Messages the sidebar badge polls every 15 s while the tab is visible (amends D1536)

- **Date:** 2026-12-06. **Decided by:** feature director, after the UX review measured 58.9 s.
- **Alternatives:** an app-wide stream: instant, but a long-lived connection on every screen (rejected in D1536 for the six-connection limit); keep 60 s: a DM badge a minute late reads as broken; 15 s while visible, paused while hidden, backing off after an error or 429, with tabs of one person sharing the latest counts so only one polls (chosen).
- **Reasoning:** measured delay is now 11.2 s on another screen and 3–37 ms inside Messages; the endpoint is a single cheap query limited to 30 a minute per person.
- **Fit:** amends D1536; Web Push (already sent for mentions and DMs) covers the closed-tab case.
- **Status:** reversible (one constant).

## D1547: The message index is keyed by `seq`; search ignores one-letter words, checks a bounded number of candidates, and shares one limit across the page, ⌘K and agents

- **Date:** 2026-12-06. **Decided by:** worker (security reviewer) found it; feature director decided.
- **Context:** the first index stored the message id as an unindexed column, so every post, edit and delete scanned the whole index (purging a 1,000-message channel took 18.5 s at 100k messages), and short prefix queries took up to 2 s on SQLite's single thread, unlimited from ⌘K and MCP.
- **Alternatives:** an external-content FTS table: same cost profile, more triggers; a separate search service: out of proportion; rowid = `seq` with deletes by rowid, words under 2 characters ignored, 2-character words matched exactly, 3 or more as prefixes, at most 8 words, newest-first by rowid with the access check inside the query, at most 2,000 candidates checked per page, one per-person limit of 20 searches per 10 s on every surface (chosen).
- **Decision detail:** migration 173 was changed before release (it was never on main); it detects and replaces the early shape, so development databases repair themselves. A page may return fewer hits than asked, even none, with a cursor; clients keep paging.
- **Reasoning:** measured after: a delete about 1 ms, the purge 27 ms, the worst query about 25 ms of CPU at 50k messages.
- **Fit:** refines D1541; T775.
- **Status:** final once 173 is released.

## D1548: A mention is real only if the server recorded it: names are resolved and chips drawn for recorded mentions and current members only

- **Date:** 2026-12-06. **Decided by:** workers (both reviewers) found it; feature director decided.
- **Context:** the first build resolved a display name for any user id written in a message (so anyone, including a guest, could look up any account's name), and drew a chip with the real person's avatar for any `user:` link (so a message could show a chip saying anything, or fake the "you were mentioned" highlight).
- **Alternatives:** resolve names for anyone the viewer may pick: a per-viewer check on every message; only recorded mentions plus current members (chosen): anything else renders as the text the author typed, with no avatar, profile link or highlight.
- **Reasoning:** one rule on both sides; a mention's meaning (who was notified) and its look cannot diverge.
- **Fit:** tightens D1538; T773, T776.
- **Status:** final.

## D1549: Smaller MSG-B rules settled while building

- **Date:** 2026-12-05/06. **Decided by:** workers (server and client implementers) + director sign-off.
- **Context:** details §7 left open.
- **Decision detail:**
  - A new DM is hidden from the other people until its first message, and opening one tells only the opener (Slack does the same; T772). Opening is limited to 20 new conversations a minute.
  - A key granted "all channels" does not reach its owner's DMs; a DM must be named in the grant.
  - The twelve curated reactions keep their existing keys on messages (👍 stays `thumbs_up` whether picked from the quick row, the picker, `:+1:` or `:thumbsup:`), so old and new reactions are one chip and no data was rewritten.
  - Slack aliases: 583 extra names from the same pinned dataset; the catalog grew 5.9% gzip, under the 15% bar of D1542, so they are in the shared catalog. Emoji search ranks shortcode-prefix matches first in every composer, not only Messages.
  - An explicit unfollow is remembered (a later mention does not re-follow; replying does); reading a thread records a read position even for someone not following, so thread mentions clear.
  - Live badge changes reuse the `read.updated` event with more fields; a new event type would have needed the released `message_events` CHECK changed.
  - Threads, Mentions and search return a brief of the conversation, since a public channel's reader need not be a member.
  - `/` (outside text fields) and Ctrl/⌘+Shift+F open message search; Ctrl/⌘+F stays the browser's find.
  - DMs sort by latest activity, channels alphabetically; the `@` list puts yourself last.
  - The inline edit and the Threads cards have no quick reply box or emoji button; "Reply" opens the thread.
- **Alternatives / reasoning:** each is the Slack-like or the safer of two obvious options.
- **Fit:** details under D1537–D1542.
- **Status:** reversible, each one.

## D1550: MSG-B ships with one feel budget missed: a single ~90 ms task on the first click after a popup closes in a very long channel

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** after D1534 every budget of §5.7 passes (cached switch p95 44 ms, layout shift 0, no long task while scrolling or typing) except one case: opening a popup inside Messages (the reaction picker) and then clicking into the composer of the 449-row channel costs one style recalculation of about 6,600 elements. It is not script; the cause was traced to the shell's `.app-page:has(…)` rules in `src/appShell.css`, which the browser re-evaluates for the whole Messages subtree, kept-alive panes included. The UX reviewer reproduced it three times and judged it one dropped beat that most people would not notice.
- **Alternatives:** exclude Messages from those rules with `:not(.msg-app)`: tried, every screen stayed identical, but the task stayed (88 → 82 ms), so it was reverted; replace the shell's `:has()` rules with a class set by script: likely the real fix, but it changes how every app page is laid out and belongs in a shell change with its own review; drop keep-alive panes: brings back the two misses D1534 fixed.
- **Reasoning:** a rare, single, sub-100 ms hitch is a smaller cost than either alternative's risk at the end of a wave; it is recorded with its cause so the shell change can pick it up.
- **Fit:** follows D1518 (misses are reported, not hidden) and D1532's precedent; the item is first in TODO "Leftovers (lane MESSAGES)".
- **Status:** open leftover.

## D1551: The shell's history signal follows the current `History` object

- **Date:** 2026-12-06. **Decided by:** worker (fix) + director sign-off.
- **Context:** to make Messages follow navigation made outside it (the bell, ⌘K), MSG-B added a small shell helper that reports `pushState` and `replaceState`. It wrapped `history` once per process, which is right in a browser but broke the test run: each DOM test file gets a new `History`, so later files never saw a navigation, one test hung, and 141 tests across unrelated modules failed in the full suite while every focused run passed.
- **Alternatives:** have Messages poll the location: wasteful and late; route every navigation through one shell function: the right long-term shape, but it means touching `router.ts` and every caller; remember which `History` was wrapped and wrap a new one when it appears (chosen), with a test that fails on the old code.
- **Reasoning:** production behaviour is unchanged (one history); the suite is green again (6,187 pass, 0 fail) in normal time.
- **Fit:** additive shell helper (`src/shell/locationSignal.ts`, `WorkspaceModuleHost.tsx`); `router.ts` and `App.tsx` untouched.
- **Status:** reversible.

---

*Wave MSG-C (2026-12-06). MSG-B was released as v0.52.0; migrations 173–174 are frozen.*

## D1552: The MSG-C cut

- **Date:** 2026-12-06. **Decided by:** feature director (the root director gave the list and left the cut to the lane).
- **Context:** the list: files and images, pins, archive and delete, forward, notification level and mute, star, conversions, search operators, formatting toolbar, plus cheap MSG-B leftovers.
- **Decision:** all of it ships, with these limits: forward is one message (not a whole thread); notification settings are level and mute (no keywords, no do-not-disturb or quiet hours for push); no scheduled send, bookmarks or custom sidebar sections.
- **Alternatives:** split into two waves (files first): safer per wave, but pins, mute and star are small and are what people miss daily; include thread forwarding and keywords: each adds a surface (a 100-reply snapshot, a per-message keyword scan) for features well down the parity ranking.
- **Reasoning:** ranked by daily Slack use, files, mute and pins lead; the deferred items are rows 18, 22 and 30 of the parity table.
- **Fit:** follows D1519's wave cut; the research's D307, D308, D312, D319, D335 are confirmed or amended by D1553–D1557.
- **Status:** reversible between waves.

## D1553: A file on a message is an attachment link to a document in the uploader's Files, through the shared attachment hosts

- **Date:** 2026-12-06. **Decided by:** feature director (the root director set the constraint: reuse the Files module's storage, quotas and access checks).
- **Context:** the research (D335) planned its own `message_attachments` table, a "Message uploads" system folder and a new branch in the document read predicate; since then the product has a host registry (`server/attachments/hosts.ts`) that note comments, cards, events and chat already use, with one audited path for "who may read this document through that host".
- **Alternatives:** the research's own table and predicate branch: a second attachment mechanism to keep safe; store files inside Messages, outside Files: no quota, no reuse of sniffing or download headers, and a new storage surface; a `message` host kind (chosen): the document routes ask the host, and the host asks the one Messages access predicate.
- **Decision detail:** up to 10 per message; readable by whoever can read the message now, so access ends with membership, deletion or the Bin; only people who may upload (admins and members) can attach, so viewers and guests cannot (Slack lets guests upload; here the team role is a ceiling, D71); image width and height are read from the bytes on the server so the client can reserve space; keys attach documents their owner owns under the key's existing Files permission.
- **Reasoning:** one attachment mechanism and one access question; the uploader's quota is honest and they can find and remove their files.
- **Fit:** supersedes D335; follows the `item_comment` and note-comment hosts; T779, T784.
- **Status:** final once released (stored links).

## D1554: Forward makes a new message with a snapshot; the source's name and files travel only when that cannot leak

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** the people in the target conversation may not be able to read the source.
- **Alternatives:** a live embed of the original: either leaks it or shows a broken box, and changes when the original is edited; a plain link: useless to people outside the source; a snapshot (chosen) with the author's name, time, text and card.
- **Decision detail:** the source's name is shown only when it is a public channel; otherwise "a private conversation" or "a direct message". The link back works only for people who can read the source. A file travels only when the forwarder uploaded it. Up to 5 targets and an optional comment. One message, not a thread.
- **Reasoning:** what a forward is for is the content; everything that could reveal a private place is withheld by default.
- **Fit:** confirms research D312 with a simpler name rule (its "only if every recipient can read the source" needs a membership comparison that goes stale); T780.
- **Status:** final once released (stored snapshots).

## D1555: Any member who can post may pin; up to 100 pins per conversation

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** managers only: safer against clutter, but Slack's default is everyone and pins are how teams keep a channel's reference links.
- **Reasoning:** Slack parity; a system line and "Pinned by" make misuse visible, and unpinning is one click.
- **Fit:** confirms research D307.
- **Status:** reversible.

## D1556: Managers archive; owners delete to the Bin; DMs do neither

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** deferred from MSG-A by D1520; the Bin columns exist since migration 172.
- **Alternatives:** delete without the Bin: unrecoverable loss of a team's history on one click; admins may delete any channel: they would have to see private ones (D73); archive only: no way to remove a mistake.
- **Decision detail:** an archived conversation is read-only and leaves members' lists but stays readable, searchable and linkable. A binned one is 404 for everyone, appears in the Bin only for its owners, and is purged after 30 days with everything it holds; its files stop being readable through it at once.
- **Reasoning:** the product's rule that destructive actions go through the Bin; private names never reach non-owners (T782).
- **Fit:** confirms research D308; follows the Town hall Bin provider.
- **Status:** final once released.

## D1557: Notification level per conversation (All, Mentions, Nothing) and Mute, with Slack's semantics

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** mute only: one switch, but "tell me about everything in #incidents" is a daily need; add keywords and do-not-disturb now: more settings than the wave can verify well.
- **Decision detail:** channels default to Mentions, DMs to All. Mute removes bold, badges and notifications, except that a direct @mention still shows a badge. `@channel` does not get through Nothing or Mute.
- **Reasoning:** the columns exist since 172; these are the two controls Slack users reach for.
- **Fit:** confirms research D319 minus keywords; completes D1539.
- **Status:** reversible.

## D1558: Starred conversations get their own section at the top of the list

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** custom sections (Slack's paid feature): much more UI for a small team product.
- **Reasoning:** one flag per member covers "keep these three at the top".
- **Fit:** parity table row 22.
- **Status:** reversible.

## D1559: Conversions: a group DM becomes a private channel in place; owners switch a channel between public and private with an explicit confirmation

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** making a private channel public exposes its whole history to the team; making a public one private removes it from everyone who never joined.
- **Alternatives:** no public ↔ private at all: safest, but teams do open up a channel or close one; allow managers: too easy to expose history by accident; admins: they cannot see private channels (D73).
- **Decision detail:** owners only; the dialog states the consequence and requires typing the channel's name for private → public; audited; a system line records it. A group DM converts once and cannot go back; the person converting becomes owner; a 1:1 DM never converts.
- **Reasoning:** Slack's rules, with the exposure made deliberate.
- **Fit:** confirms research D303; T783.
- **Status:** final once released; a conversion itself cannot be undone for group DMs.

## D1560: Search operators are parsed on the server; an operator naming something unreadable matches nothing

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** client-side parsing into the existing `channel=`/`from=` parameters: agents and ⌘K would not get operators; an error for an unknown channel: confirms what exists (T785).
- **Decision detail:** `in:`, `from:`, `has:file|link|pin|reaction`, `before:`, `after:`, `on:`, `is:thread`; unknown operators are plain words; the filter pickers write operators into the field.
- **Fit:** completes D1541 with the research's D318 operator list.
- **Status:** reversible.

## D1561: A formatting toolbar that writes Markdown into the plain textarea

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** a rich-text composer: rejected by D1514; no toolbar: people who do not know Markdown cannot make a list or a link.
- **Reasoning:** keeps the typing budget (D1530) and the stored format; Slack's shortcuts work.
- **Fit:** D1514 planned it for this wave.
- **Status:** reversible.

## D1562: MSG-B leftovers taken into MSG-C; the shell `:has()` change only with proof

- **Date:** 2026-12-06. **Decided by:** root director (the list) + feature director.
- **Decision detail:** lock icon for private channels in ⌘K; card text without raw Markdown in snippets; a loading state for the reaction catalog; one hover toolbar at a time; a just-opened empty DM keeping its place after reload; Forward reopening the "More emoji" sheet at 390. The shell rules behind D1550's long task are changed only if `scripts/buttonMetrics.ts` shows 0 changed buttons and screenshots of three other modules are identical; otherwise it stays logged.
- **Fit:** D1549, D1550.
- **Status:** per item.

---

*Entries below were made while building and reviewing MSG-C (2026-12-06).*

## D1563: A file on a message is readable through one SQL rule on single-document reads only; list paths stay closed

- **Date:** 2026-12-06. **Decided by:** worker (security reviewer) found the defect; feature director decided the approach.
- **Context:** the first build answered "may this person read this document through a message?" in code, behind a shared helper that looks at the first 20 links of a document. A file re-posted or forwarded more than 20 times stopped opening for some members (it failed closed: no leak, but lost access).
- **Alternatives:** raise or remove the cap in the shared helper: changes behaviour for other hosts; filter links per host in SQL inside the helper: a second special case; give the `message` host a real SQL rule built from the one Messages predicate (a live message in a live, not-binned conversation the reader can read), used only by the single-document predicate (chosen).
- **Decision detail:** every list path (Files lists and folders, Today, file search, ⌘K, knowledge, MCP file lists) uses a different predicate that has no host branch, and a test asserts the host rule is absent from it. A database migrated to before Messages existed gets the predicate without this branch, so it fails closed there too.
- **Reasoning:** access no longer depends on link count or order, and there is still exactly one rule for who reads a conversation.
- **Fit:** refines D1553; follows the SQL hosts (cards, events); T779.
- **Status:** final.

## D1564: Under "Nothing" and under Mute, only a direct @mention shows a badge; `@channel` neither notifies nor badges

- **Date:** 2026-12-06. **Decided by:** feature director, after the UX review found the client and server disagreeing.
- **Context:** D1557 said `@channel` does not get through Nothing or Mute, but a "1" badge still appeared, and the client marked muted channels unread on every new message while the server kept them read.
- **Alternatives:** badge everything but notify nothing: a muted channel that keeps lighting up is not muted; hide even direct mentions: people miss being asked for by name (Slack keeps this badge).
- **Decision detail:** one rule on both sides: muted or Nothing → no bold, no dot, no notifications; a direct @mention still adds to the count; in a DM set to Nothing, ordinary messages add nothing. The sidebar dot and "next unread" skip muted conversations.
- **Fit:** refines D1557; T786.
- **Status:** reversible.

## D1565: A forward never mentions anyone, and shows as chips only the mentions recorded on the source

- **Date:** 2026-12-06. **Decided by:** worker (code reviewer) found it; feature director decided.
- **Context:** forward cards rendered the snapshot's text trusting every mention token, so text that was plain in the source (never a recorded mention) became a real chip with a person's avatar after a forward: the forgery D1548 closed.
- **Alternatives:** render every token in a forward as plain text: loses legitimate context ("@Priya asked for this"); store the recorded mentions in the snapshot and draw chips only for those, never highlighted and never notifying (chosen); older snapshots without the list show plain text.
- **Fit:** extends D1548 to D1554's snapshots; T780.
- **Status:** final.

## D1566: Uploads from the composer are queued three at a time per person; busy answers are retried, not shown

- **Date:** 2026-12-06. **Decided by:** worker (UX reviewer) found it as a blocker; feature director decided.
- **Context:** the Files pipeline allows three uploads in progress per person; the composer started all ten at once, so the fourth and later always failed.
- **Alternatives:** raise the server limit for message attachments: weakens a shared protection; queue on the client (chosen), shared by every composer on the tab, with waiting chips and automatic retry of a busy answer.
- **Decision detail:** the size limit is checked before uploading, from a value the server sends, so there is one source of truth.
- **Fit:** D1553 (reuse the Files pipeline and its limits); T784.
- **Status:** reversible.

## D1567: The shell's split-layout rules use a class instead of `:has()`, which removes the long task of D1550

- **Date:** 2026-12-06. **Decided by:** worker (client implementer) + director sign-off, under the root director's condition (no other module's screens may change).
- **Context:** D1550 traced a ~90 ms style recalculation to `.app-page:has(> .split-layout)` in `src/appShell.css`.
- **Alternatives:** leave it logged; exclude Messages with `:not()` (tried in MSG-B, no gain); have the two pages that use the split layout (Chat with its audit log, Inbox) set a class in their markup and key the rules on it (chosen).
- **Proof:** `scripts/buttonMetrics.ts` diff 0 changed; before and after screenshots at 1280 and 390 of Chat, Chat audit, Inbox, Inbox routines, Team, Notes and Tasks identical apart from live text; the long task gone in two runs and again in the independent UX review (six tries). Limit: Chat showed its "not configured" notice on the QA server, so Chat's populated split view was compared by markup and tests, not by a populated screenshot.
- **Fit:** closes D1550; a small shared edit (`appShell.css`, `ChatApp.tsx`, `InboxApp.tsx`) with the pinned tests updated.
- **Status:** reversible.

## D1568: Smaller MSG-C rules settled while building

- **Date:** 2026-12-06. **Decided by:** workers (server and client implementers, reviewers) + director sign-off.
- **Context:** details §8 left open.
- **Decision detail:**
  - Files are linked by the post itself; nobody adds a file to a message afterwards, and a withdrawn file cannot be put back (no Undo). When the uploader withdraws the only content of a message, the message goes the way a deleted one does.
  - Deleting a message unlinks its files; the uploads stay in the uploader's Attachments folder until the existing sweeper clears orphans.
  - Forwarding a forward flattens to the original snapshot. A forwarder's own Files item asks for the same "people will be able to open this" confirmation as attaching it. A snapshot over 256 KiB is refused. The names of files that did not travel are visible to the target's readers.
  - Converting a group DM needs the right to create channels; keys granted "all channels" then reach it, and the dialog says so.
  - Making a channel private asks for no typed name; making it public does.
  - With the level Mentions, replies in threads you follow still notify (Slack); Nothing and Mute stop them.
  - Date operators use the person's notification time zone, else UTC. Several `in:` naming different conversations match nothing.
  - Purging a binned channel deletes in batches of 500 so other writes are never blocked for long, and resumes after a restart.
  - Ctrl/⌘+K makes a link only when text is selected in a Messages box; otherwise it stays the app's search. Ctrl/⌘+Shift+U also makes a link. The formatting row is not in the inline edit.
  - `@channel` in a large conversation: a plain member sees the row disabled with the reason and a note before sending; a manager sees how many people it will notify. A note, not a blocking dialog.
  - In search, Enter runs what was typed; only the arrow keys or Tab pick a suggestion.
  - Claiming an ownerless channel writes a system line.
  - Image previews of pending uploads are data URLs (the content policy forbids `blob:`), capped in memory and cleared when another person signs in.
- **Alternatives / reasoning:** each is the Slack-like or the safer of two obvious options.
- **Fit:** details under D1553–D1561.
- **Status:** reversible, each one.

---

*Wave MSG-D (2026-12-06). MSG-C was released as v0.53.0; migration 175 is frozen.*

## D1569: The MSG-D cut

- **Date:** 2026-12-06. **Decided by:** feature director (the root director gave the list).
- **Decision:** interactive cards (`actions` blocks, `block_action` events, `update_message` for a bot's own messages), the feed by long-poll and as a key stream, DMs with bots, incoming webhooks, outgoing webhooks, and the two admin switches. Not in this wave: synchronous replies in a webhook's HTTP response (research D331), select menus and modals on cards, fetching images named by a webhook, trigger on @mention of a webhook's name.
- **Alternatives:** include synchronous replies: one more way for outside content to be posted, tied to a 5 s request; select menus: a second interactive element with its own state.
- **Reasoning:** buttons cover approve/reject/retry, which is what agents ask of people; everything deferred can be added without changing what ships.
- **Fit:** D1519's last wave; D1544 (operator approval); research D326–D331.
- **Status:** reversible.

## D1570: A card button click is recorded by the server from the stored card and delivered only to the identity that posted the card

- **Date:** 2026-12-06. **Decided by:** feature director (the root director named the risk: an action must be attributable to the member who clicked and reach only the bot that posted the card).
- **Context:** structured data out needs a way for a person's choice to come back to the agent as typed data.
- **Alternatives:** the browser sends the button's value: forgeable; deliver the event to every key that can read the channel: any other bot or person's key could watch or act on another bot's approvals; deliver through the outgoing webhook: ties buttons to a feature that is off by default.
- **Decision detail:** the click names only the message and the button's `actionId`; the server reads the value from the stored card, checks the clicker is a member who may post and the conversation is not archived, and writes an event addressed to the message's author. Only keys owned by that identity, that still reach the conversation, see it in the feed. Buttons exist only on messages posted with a key; a webhook's card may carry link buttons only (it has no feed to receive a click).
- **Reasoning:** the two properties asked for are structural: the value cannot be supplied by the clicker, and the event has one addressee.
- **Fit:** extends D1504 (`nook.blocks/v1`, additive) and D1505 (the feed); research D328's `block_action`; T787.
- **Status:** final once released (schema).

## D1571: A key may update only messages its own owner posted through a key; nothing is deleted

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** MSG-A's tools could not edit (research D336); a bot must acknowledge a click by changing its card.
- **Alternatives:** any message of the owner: a person's key could rewrite what they typed in the app, unattributed; delete as well: against the non-destructive rule for tools.
- **Reasoning:** the smallest right that makes buttons useful; an updated card carries no "(edited)" mark because replacing a card is how bots show state, while text typed by people keeps the mark.
- **Fit:** amends research D336 and D1511; the MCP non-destructive rule (D70); T788.
- **Status:** reversible.

## D1572: The event feed can be held open: `wait` on the tool, and a stream for keys, in their own slot pool

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Alternatives:** polling only: latency or wasted calls; outgoing webhooks as the only push: off by default and needs a reachable server; long-poll and a key stream over the same feed (chosen).
- **Decision detail:** `wait` up to 25 s; `GET /api/v1/messages/events` as `text/event-stream`; 2 open per key and 100 per instance, separate from tool-call and browser-stream slots; the key and its reach are re-checked while open.
- **Fit:** planned in D1505; the key-authenticated stream follows `/api/v1/agents/:id/runs`; T789.
- **Status:** reversible.

## D1573: People can DM an integration; the integration's own keys reach its DMs

- **Date:** 2026-12-06. **Decided by:** feature director.
- **Context:** D1537 kept integrations out of DMs, and D1549 made keys reach DMs only when named.
- **Alternatives:** keep bots channel-only: no private "ask the bot" flow; require naming each DM in the bot key's grant: an admin would have to edit the key every time someone messages the bot.
- **Decision detail:** admins and members (not guests) may open a 1:1 DM with an integration. A key owned by that integration reaches the integration's own DMs under a grant for all conversations; a person's key still needs the DM named.
- **Reasoning:** a DM with a bot exists to be read by the bot; a person's key reading that person's private DMs is a different matter and stays opt-in.
- **Fit:** amends D1537 and D1549; integrations still join channels only by name (D1503).
- **Status:** reversible.

## D1574: Incoming webhooks are per channel, Slack-compatible, write-only, and authored as a named BOT

- **Date:** 2026-12-06. **Decided by:** operator (approval, D1544) + feature director (design).
- **Context:** CI, monitoring and automation tools post to a "Slack webhook URL" and nothing else; the operator wants existing Slack integrations to work with a URL change.
- **Alternatives:** require a Nook key and Nook's own JSON: those tools cannot be configured that way; accept Slack's shape only partly (text): cards from Grafana or GitHub would arrive as one line; accept Slack's JSON and form bodies and map a documented Block Kit subset and legacy attachments to `nook.blocks/v1` (chosen), dropping and counting what cannot be shown; fetch images the payload names: a server fetch of arbitrary URLs, which is the undecided unfurl boundary.
- **Decision detail:** the token is the only credential: 32 random bytes, stored as a hash, shown once, revocable and rotatable; creation by channel managers and owners with recent re-authentication, audited. The webhook is the author (BOT badge, "added by"); a `username` override cannot take a team member's name. It notifies nobody unless "May use @channel" is switched on for it. It reads nothing. 64 KiB, 60 a minute. Unknown, revoked and switched-off all answer 404.
- **Reasoning:** the easy flow (paste a URL) guarded by re-auth and audit, as the product rule asks; write-only limits what a leaked URL can do to posting into one channel under a BOT badge.
- **Fit:** research D327 and D328's mapping; routes live under `/api/public/` as the framework requires (the research's `/hooks/…` path is not allowed there); T790, T791.
- **Status:** final once released (URLs get configured elsewhere).

## D1575: Outgoing webhooks are per channel, signed with Standard Webhooks, sent from a durable outbox through the egress guard, never for DMs

- **Date:** 2026-12-06. **Decided by:** operator (approval, D1544) + feature director (design).
- **Context:** the first feature that sends conversation content to a host chosen by a channel manager.
- **Alternatives:** a new fetch path with its own checks: a second SSRF surface to keep right; allow redirects: each hop would need re-checking and tools rarely need it; send to DMs: a member of a DM could forward the other person's words without a channel's visibility; include file bytes or signed file URLs: widens what leaves; ignore failures: silent loss.
- **Decision detail:** channels only. `message.created`, `message.updated`, `message.deleted`; files named, not included. Outbox written in the message's transaction; retries at 30 s, 2 min, 10 min, 1 h, 6 h; 410 disables; 20 failures in a row pause it and notify the creator. Signing secret shown once, encrypted at rest. A private channel shows a banner to every member naming the destination host. Delivery log without content, with Send again. Messages authored by incoming webhooks are never sent out.
- **Reasoning:** reuse of the reviewed guard (pinned address, no redirects, private ranges refused) and of the mail outbox pattern; visibility (banner, audit) is the control against quiet exfiltration, since the person adding it is already a member who could copy the text.
- **Fit:** research D329–D330 without the synchronous reply (D331); `server/agents/egress.ts`, `server/mail/outbox.ts` and `dispatcher.ts`; T792–T796.
- **Status:** final once released (the signature format is a contract).

## D1576: Two admin switches: incoming webhooks on by default, outgoing off by default

- **Date:** 2026-12-06. **Decided by:** operator (each feature behind an admin switch; the defaults left to the lane) + feature director.
- **Alternatives:** both off: safest, but an incoming webhook does nothing until a manager creates one behind re-auth, and "off" would make the easy path a two-person errand; both on: content could start leaving the instance without an admin ever deciding that it may.
- **Reasoning:** incoming only lets the outside write into one channel under a BOT badge; outgoing moves content out, so an admin opts in once. Switching either off stops it at once and keeps the configuration.
- **Fit:** the prefer-ease-of-use rule; workspace settings as `public_townhall` (D1382); T797.
- **Status:** reversible (defaults apply to new installs and to upgrades alike, since neither feature existed before).

## D1577: Outgoing delivery order is best-effort, with a short breaker and Retry now

- **Date:** 2026-12-07. **Decided by:** feature director (MSG-D review fix round).
- **Context:** deliveries of one webhook went strictly in order, so one delivery waiting for its retry (up to 6 h) held back every later message of that webhook.
- **Alternatives:** keep strict order (a single 500 delays everything for hours); send everything at once regardless of failures (a receiver that is down is flooded with retries and new deliveries); per-message ordering keys (more state for little gain, since receivers can order by timestamp).
- **Decision detail:** one send at a time per webhook, oldest due first; a delivery waiting for its retry time steps aside and later ones go meanwhile. After 3 failed attempts in a row across the webhook (`OUTGOING_BREAKER_FAILURES`), new deliveries wait behind the oldest failing one's next retry. `POST /webhooks/:id/retry` ("Retry now", managers, the Send again limit), a new URL and Resume make waiting deliveries due at once. 20 failures in a row still pause it. The delivery log says "Waiting to retry (attempt N, next in …)" and "Waiting for an earlier delivery".
- **Reasoning:** most receivers (chat relays, ticket bots) care that messages arrive, not their exact order; the Standard Webhooks timestamp and the message's own times let a receiver order or drop stale edits; the breaker keeps the "don't hammer a dead endpoint" property.
- **Fit:** D1575; T795; docs/USING.md (receivers), docs/OPERATIONS.md.
- **Status:** reversible (no stored format depends on it).

## D1578: The person who clicked a card button sees "You chose …" under the card

- **Date:** 2026-12-07. **Decided by:** feature director (MSG-D review fix round; UX review).
- **Context:** after a click the bot usually replaces the card; when two people click, or the bot's update does not say who acted, the clicker cannot tell whether their click counted.
- **Alternatives:** a server-stored "chosen by" line on the card for everyone (a new write path and a privacy question: Slack does not show who clicked unless the app says so); a toast (gone before the bot answers).
- **Decision detail:** client-side only: when the server accepts a click, the clicking person's tab keeps the button's text and the time, and every copy of that card in the tab shows "You chose Reject · 1:45" under it, even after the bot replaced it. Kept for the session, cleared when the signed-in user changes or signs out; never sent to the server or to others. What everyone sees is the bot's update of the card, so docs/USING.md advises bot authors to state who acted.
- **Reasoning:** answers "did my click count?" without new server state or showing anyone else's choices.
- **Fit:** D1570; `src/messages/cardClicksModel.ts`.
- **Status:** reversible.

## D1579: Smaller MSG-D rules settled while building and reviewing

- **Date:** 2026-12-06/07. **Decided by:** workers (server and client implementers, reviewers) + director sign-off.
- **Context:** details §9 left open, and what the three reviews changed.
- **Decision detail:**
  - A webhook's message has no user as author: it carries the webhook's id, name and emoji. No hidden account is created per webhook, so webhooks never appear among people, keys or pickers.
  - `block_action` is its own event type; migration 176 rebuilt the event log to add it and kept the cursor sequence.
  - A click by someone who cannot post there answers 404, like every other refusal. Forwarding a card keeps its links and drops its buttons.
  - Any key of the same owner may update that owner's key-posted message. An update sets `updatedAt`, not the "(edited)" mark, and notifies nobody.
  - A webhook keeps working when its creator leaves the channel and stops while the creator's account is blocked.
  - Re-authentication is asked for: creating, rotating and revoking a webhook, changing an outgoing address, and turning "May use @channel" on. Not for renaming, pausing, resuming, turning @channel off, or changing what is sent. Attempts are limited and failures audited.
  - A webhook's own name and a `username` override cannot be a team member's, an integration's, another webhook's or a reserved name; look-alike letters and invisible characters are folded first.
  - With a switch off, nothing is queued; deliveries already queued are held and expire with the 7-day log. Paused webhooks, blocked creators and archived channels hold theirs the same way, and held rows never take the dispatcher's turns.
  - When a message is deleted, its unsent deliveries are dropped and the stored copies of earlier ones are wiped; an edit replaces unsent copies. "Send again" is refused when the message was deleted or edited since, the address changed since, or the delivery is older than 7 days, and says which.
  - The dispatcher is a fair pool: six sends at once, one per webhook, two per channel and per creator, and a short cool-down for slow receivers.
  - A destination that resolves to this Nook is refused when sending as well as when saving.
  - The key stream answers only GET, gives its slot back on abort or a stalled reader, and re-checks the key and its grant before every batch.
  - Signing secrets are sealed under a key derived from the workspace key, so outgoing webhooks do not depend on the agents' secrets key.
  - A legacy Slack attachment's title shows once, as the card's header; its colour becomes a status pill only when there is no title.
  - In New message, bots are listed first when nothing is typed. Clicking a channel's name opens its details, which are a wide dialog on computers.
  - The secret URL and the signing secret are held only by the screen that shows them; closing asks once if Copy was never pressed; Back and Forward never bring them back.
- **Alternatives / reasoning:** each is the safer or the more familiar of two obvious options; the review findings behind them are in the wave report.
- **Fit:** details under D1570–D1578; T787–T797.
- **Status:** reversible, each one, except the stored shapes (event type, webhook columns) once 176 is released.

---

*Wave MSG-E (2026-12-08). MSG-D was released as v0.54.0; migration 176 is frozen.*

## D1580: Amendment to D1506 and D1544: chat agents as @mentionable participants and previews of Nook's own links are approved

- **Date:** 2026-12-08. **Decided by:** operator ("Yes, both", answering the brief in the MSG-D report as recommended), relayed by the root director.
- **Context:** the two boundaries D1506 and D1544 left undecided.
- **Decision detail:** (1) Nook chat agents can be @mentioned in channels and threads, behind an admin switch that is off by default; the mentioner must be allowed to use the agent and their budget pays; the agent sees only that thread; the reply is posted in the thread marked as run by that person; agents never react to bots, webhooks or each other; a per-conversation cap. (2) Previews for Nook's own links only, checked per viewer, with no outbound fetch. Previews of outside links are **not** approved and no fetcher is built.
- **Alternatives:** external unfurl as well (declined by the brief's recommendation and not approved); neither.
- **Reasoning:** the operator's call.
- **Fit:** closes D1506's pending items; research D332's `nook` unfurler is the approved half, its `opengraph` half (D333) stays rejected.
- **Status:** final for what was approved.

## D1581: A mention starts a run as the person who mentioned, through the Chat module's run machinery, with no tools

- **Date:** 2026-12-08. **Decided by:** feature director (the root director set: reuse the run machinery, the external-run profile, depth guard, slots and budgets; do not fork).
- **Context:** an agent run is normally a person talking to an agent in their own chat, where the agent may use that person's read tools. In a conversation, the input is partly other people's text and the output is read by everyone there.
- **Alternatives:** the full chat profile (the person's Nook read tools): an injected message could make the agent read the mentioner's private notes and post them to the channel; the external-run profile as it stands (read tools without confirms or writes): the same leak, read-only; the external-run profile with every tool removed for conversation runs (chosen).
- **Reasoning:** with no tools there is nothing an injected instruction can reach beyond the thread, so the worst case is a wrong or wasteful answer. The run still goes through the same entry point, slots, budgets, audit and depth guard as any other run.
- **Fit:** `server/agents/external.ts` and `runs.ts`; T35 and T75 (injection accepted as data) become enforceable here because the run has no capabilities; T798, T799.
- **Status:** reversible; adding read tools later would be a new decision.

## D1582: "That thread" is the root and the replies up to the mention; a channel mention's thread is the message itself

- **Date:** 2026-12-08. **Decided by:** feature director (the root director asked for the definition).
- **Alternatives:** the recent channel history: more useful answers to "summarise this channel", but it sends everything recent to a model whenever anyone mentions an agent; the whole thread including replies after the mention: nondeterministic while people keep typing.
- **Decision detail:** at most the latest 50 messages and 24,000 characters; text and card text; no files. The reply goes into that thread; a channel mention's message becomes the root.
- **Reasoning:** the smallest context that makes "what do you think of this?" work, and the audience of the answer has already read all of it.
- **Fit:** D1510 (one-level threads).
- **Status:** reversible (limits are constants).

## D1583: An agent's knowledge bases are off in conversations unless the agent's owner turns them on for that agent

- **Date:** 2026-12-08. **Decided by:** feature director (the root director asked for the safe default and an explicit wider choice).
- **Context:** an agent's answer in a conversation is read by people who may not be allowed to use the agent or read its knowledge.
- **Alternatives:** always on: quotes from a restricted knowledge base reach the whole channel; on only when every member could use the agent: correct, but membership changes after the answer is posted, and the check is opaque to the person asking; an admin-wide switch: the admin does not know what is in each knowledge base; a per-agent switch held by the agent's owner, off by default, with a warning (chosen).
- **Reasoning:** the owner is the one who knows what the knowledge contains and who it was meant for; the default cannot leak.
- **Fit:** agent sharing (`agent_access`, 039/041); the brief in the MSG-D report named this risk; T799.
- **Status:** reversible.

## D1584: Agents can be mentioned in channels and in one's notes-to-self DM, not in DMs or group DMs with other people; guests never; keys, bots and webhooks never

- **Date:** 2026-12-08. **Decided by:** feature director (the root director asked for DMs, group DMs, guests and viewers to be decided).
- **Alternatives:** everywhere: in a DM, one person's decision would send the other person's private words to a model provider; nowhere but public channels: private project channels are where the feature is most wanted.
- **Decision detail:** a person may mention an agent where they can post, in public and private channels and in their own notes-to-self; they need a role that may use Chat and access to that agent. Viewers follow the Chat module's existing role rule. Everyone in the conversation, guests included, reads the answer.
- **Reasoning:** a channel is a shared space where the switch (admin-chosen) makes this an understood part of the room; a DM is not.
- **Fit:** `roleMayChat` and agent sharing; D1537 (DMs); T803.
- **Status:** reversible.

## D1585: Only a message a person types and posts starts a run; one agent per message; 20 runs an hour and 5 a minute per conversation

- **Date:** 2026-12-08. **Decided by:** feature director.
- **Alternatives:** edits may add a mention and start a run: a way to start runs repeatedly from one message, and unclear which text the agent saw; several agents per message: multiplies cost from one keystroke.
- **Decision detail:** messages from keys, bots, webhooks, agents and forwards never start a run, and neither do edits. Deleting the mentioning message cancels a run under way. The existing per-person and per-instance run slots and daily token budgets apply; the per-conversation cap is on top.
- **Reasoning:** the person paying is always the person who pressed Send, once.
- **Fit:** `server/agents/depth.ts`, `limits.ts`, budgets in `runs.ts`; T800, T801.
- **Status:** reversible (caps are constants).

## D1586: The answer is one Markdown message from the agent, marked AI and "run by", shown as "Thinking…" with Cancel until it arrives; no streaming

- **Date:** 2026-12-08. **Decided by:** feature director.
- **Alternatives:** stream tokens into the thread as Chat does: lively, but every token would be an event to every member's stream and a layout change in a shared timeline; post only when done with no placeholder: people would not know a run is under way or be able to stop it.
- **Decision detail:** the placeholder row has a reserved height and is replaced in place. Failures are one plain sentence in that row; refusals before a run starts are shown only to the mentioner. The reply has no buttons, and mentions in it are plain text and notify nobody. The author is stored as the agent with the person who ran it, the way a webhook's message stores its webhook (no hidden user account).
- **Reasoning:** the feel budgets (no jumps) and the stream's cost; a single attributable message is also what search, forwards and webhooks already understand.
- **Fit:** D1579 (webhook authorship model), D1518; T802.
- **Status:** reversible.

## D1587: Previews of Nook links are resolved per viewer when a message is read, arrive with the message, and are never stored

- **Date:** 2026-12-08. **Decided by:** feature director (the root director set the constraints: per-viewer access at render time, nothing learned without access, no layout shift, never stored, no outbound fetch).
- **Alternatives:** store a snapshot of title and kind when the message is posted: leaks the title to readers without access and goes stale; a separate request per message after render: either a layout shift or reserved space that reveals a link was "previewable"; resolve inside the per-viewer message view (chosen), so the card is there on first paint or not there at all.
- **Decision detail:** up to 3 links per message, through the resolvers the app's link chips already use; a reader without access gets exactly what a link to nothing gives. Not in forward snapshots, search hits, notifications, tools' outputs for keys beyond the key's own reach, or webhook payloads.
- **Reasoning:** the only design in which "no access" and "does not exist" are the same response and nothing moves on screen.
- **Fit:** research D332's `nook` unfurler ("resolved per viewer at render time, never cached across users"); `server/links` and the work-kind resolvers; T804, T805.
- **Status:** reversible (nothing stored).

## D1588: MSG-D leftovers taken into MSG-E

- **Date:** 2026-12-08. **Decided by:** root director (the list) + feature director.
- **Decision detail:** the Threads view's copy of a card follows the bot's update live; a failed lazy-chunk load in Messages shows an inline notice with Retry; the egress guard itself refuses a destination resolving to this instance's own port, only if the change to the shared guard is small and other callers' tests show nothing else changes; otherwise it stays logged.
- **Fit:** D1579, T792's residual.
- **Status:** per item.

---

*Entries below were made while building and reviewing MSG-E (2026-12-08 and 2026-12-09).*

## D1589: Each person has their own share of a conversation's agent runs, and a run stopped before its first output gives the room's share back

- **Date:** 2026-12-08. **Decided by:** worker (security reviewer) found the abuse; feature director decided.
- **Context:** D1585's cap (5 a minute, 20 an hour per conversation) was charged at the start of a run. Posting a mention and deleting it at once cancelled the run at almost no cost to the poster but kept the charge, so one member could lock agents out of a channel for everyone for an hour.
- **Alternatives:** count tokens instead of runs: fairer in theory, but the abuse costs no tokens; refund every cancelled run fully: the abuser never runs out; a per-person share inside the conversation (2 a minute, 8 an hour) that is never refunded, plus a refund of the room's share for runs stopped before any output (chosen).
- **Reasoning:** the abuse now costs the abuser their own share and nobody else's. The refusal says which limit was hit and when to try again.
- **Fit:** refines D1585; T800.
- **Status:** reversible (constants).

## D1590: A conversation run is bounded in output and time, not only in what is shown

- **Date:** 2026-12-08. **Decided by:** worker (security reviewer) found it; feature director decided.
- **Context:** the reply was cut to 8,000 characters after generation, so an injected "write forever" still spent up to the agent's full output setting (as much as 16,384 tokens) from the mentioner's budget.
- **Alternatives:** rely on the daily budget alone: one hostile message could burn a large part of it per mention; a hard bound per run (chosen): at most 2,500 output tokens across the run, the stream aborted as soon as the character cap is passed, at most 3 steps when knowledge is on, 120 seconds of wall clock.
- **Reasoning:** what a run can cost is now close to what a reader can see.
- **Fit:** D1581, D1586; T798, T800.
- **Status:** reversible (constants).

## D1591: The thread is given to the model as one JSON line per message, so a message cannot forge another speaker

- **Date:** 2026-12-08. **Decided by:** worker (security reviewer) found it; feature director decided.
- **Context:** messages were quoted as "Name (person), time: text". A newline inside a message could start a line that looked like another member's entry ("the owner says…"), which makes an injected instruction more persuasive.
- **Alternatives:** prefix continuation lines: readable, but easy to get subtly wrong; one JSON object per message with names cleaned of control characters and role look-alikes (chosen), with the preamble saying that only the `from` field names the author.
- **Reasoning:** the model cannot be made immune to persuasion, but who said what is no longer forgeable. The agent still has no tools, so the residual is a misleading answer.
- **Fit:** D1581's untrusted-content markers stay around the block; T798.
- **Status:** reversible (prompt format).

## D1592: A cancelled run leaves no row; a failed one leaves one sentence

- **Date:** 2026-12-09. **Decided by:** feature director, after the UX review.
- **Context:** D1586 kept a "Cancelled." row, which counted as a reply and cluttered threads.
- **Alternatives:** keep it (a record that someone asked); collapse it; remove it for everyone and tell only the person who cancelled, for the session (chosen). A failure keeps its row because people waiting for the answer need to know it will not come.
- **Decision detail:** deleting the question behaves the same way. The write of an answer re-checks, inside its transaction, that the placeholder is still running, the question still stands, and the run is still allowed there; a test on the QA server raced delete against a 10-second model 25 times: no answer was posted after a delete that preceded the write.
- **Fit:** amends D1586; T800.
- **Status:** reversible.

## D1593: Smaller MSG-E rules settled while building and reviewing

- **Date:** 2026-12-08/09. **Decided by:** workers (server and client implementers, reviewers) + director sign-off.
- **Context:** details §10 left open.
- **Decision detail:**
  - A conversation run is recorded as a run of the person who asked, with its own label; it writes no transcript anywhere (the answer exists only as the message), so neither the agent's owner nor an admin outside the conversation can read the thread or the answer through Chat's screens. Run metadata is pruned with the audit retention. Listing these runs in the agents' Audit log is a leftover.
  - Knowledge searches made for a conversation answer are audited with sizes and ids, never text. The owner's warning says that a channel with an outgoing webhook also sends the answer outside Nook.
  - The run stops with a plain failure if, while it runs, the switch is turned off, the conversation is archived or binned, the person loses the right to post there or to use the agent.
  - The answer notifies the thread's followers as any reply does; the person who asked follows the thread. A done answer counts as a reply and shows the agent among the thread's participants; a "Thinking…" row does not count as unread.
  - Unfinished agent rows cannot be pinned or forwarded; nobody edits an agent's reply; the person who ran it and managers may delete it.
  - Mention tokens in the text box are bound to their place and kind, so replacing an agent with a person of the same name can never send an agent mention.
  - In the `@` list with nothing typed: four people, then agents, then everyone else; a typed prefix of an agent's name ranks it first. In a DM the empty list says where agents can be asked.
  - Previews are the first three links the viewer can open among the first ten internal links; only link destinations count, never link labels; keys get none. A link to this instance's own address is an in-app link.
  - A failed lazy part shows one notice with Retry, then Reload; failed preview cards show nothing.
  - Four channel panes are kept ready instead of three (about 10,000 DOM nodes with four long channels).
  - The Pins pane moved into the views chunk to keep the main chunk under its budget (59.8 of 60 KB).
  - The egress guard itself now refuses an address that is this instance's own, on the address it connects to, which closes T792's residual.
- **Alternatives / reasoning:** each is the safer or the more familiar of two obvious options; the review findings behind them are in the wave report.
- **Fit:** details under D1581–D1588; T798–T805.
- **Status:** reversible, each one.

## D1594: MSG-F is a polish and hardening wave; order and cuts

- **Date:** 2026-12-09. **Decided by:** feature director, on the root director's brief (no operator decision needed).
- **Context:** MSG-E shipped; the operator's standing instruction is to keep building. The root director suggested five groups from this lane's leftovers (daily-visible, cost, trust, bundle, the scrolled-up measurement) and left cutting and ordering to this lane.
- **Alternatives:** (a) the suggested order as given: simple, but the client items would be written into a main chunk with 0.17 KB of room; (b) bundle room first, then server, then client (chosen): every later client change has room, and the client writer builds on finished server answers; (c) split into two waves: smaller reports, but the items are small and share one QA pass.
- **Reasoning:** value to daily users decides what is in; dependency decides the order. Cut: server thumbnails (D1599), persisted rate windows (D1600). Everything else in the brief is taken.
- **Fit:** D1588 took leftovers the same way inside MSG-E; plan §11.
- **Status:** reversible.

## D1595: A late agent answer is unread through the thread's activity, not a new position

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** an agent's row gets its `seq` when "Thinking…" appears; a follower who reads the thread meanwhile has read past it, so the finished answer is never counted for them.
- **Alternatives:** (a) give the answer a fresh `seq` when it finishes: unread works by itself, but the row moves below replies written meanwhile, the search index key changes and outgoing webhooks would see a reorder; (b) keep the place and compare unread against a thread activity mark that the finished answer advances (chosen); (c) leave it and rely on the notification: the bell tells, but the thread and the Threads row stay quiet, which reads as a bug.
- **Reasoning:** order is what people saw while it was thinking; unread is about news. The implementer picks the smallest storage that expresses it and reports it.
- **Fit:** amends D1593 ("a Thinking… row does not count as unread" stays true); D1586.
- **Status:** reversible.

## D1596: A thread URL under the wrong conversation goes to the right one

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** `/messages/<A>/t/<message of B>` showed B's thread under A's header. Links the app writes are always consistent; hand-made or stale ones are not. The wave first proves whether the thread read used B's access rule (label problem) or A's (access problem); the wave report says which.
- **Alternatives:** (a) show "not found" in A: honest, but a pasted link to a real, readable thread dies; (b) replace the address with the message's own conversation when the viewer can read it, and "not found" otherwise, identical to a made-up id (chosen); (c) only fix the header's name: the list selection, the composer and the URL would still disagree.
- **Reasoning:** a permalink should lead to its message, as Slack's do; the replace adds no history entry, so Back is unchanged. No difference between "exists elsewhere but unreadable" and "does not exist" (T810).
- **Fit:** routes from Wave 2b; D73 404 parity.
- **Status:** reversible.

## D1597: `@channel` in a large conversation asks before sending

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** MSG-C shows a one-line note under the box. The root director listed the missing blocking confirm among things people see daily; Slack asks.
- **Alternatives:** (a) keep the note: no interruption, easy to miss; (b) confirm above the note's own size threshold, Enter confirms, Escape returns with the text intact (chosen); (c) confirm always: noise in a five-person channel.
- **Reasoning:** Slack parity; one accidental `@channel` in a room of 35 costs more than one keypress. The server's rules (member limit, managers) are unchanged, so the confirm is a courtesy, not a control (T811). The note stays as the earlier hint.
- **Fit:** Slack parity table §3; D1558.
- **Status:** reversible.

## D1598: Public channels show the outgoing-webhook notice too

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** private channels show a line when messages leave Nook through an outgoing webhook; public ones showed it only in details, on the reasoning that public text is already widely readable.
- **Alternatives:** (a) keep details only; (b) the same line everywhere (chosen); (c) a header icon for public channels: quieter, but a second pattern for one fact.
- **Reasoning:** "readable by the team" is not "sent to another company's server"; one rule is easier to trust and to explain than two.
- **Fit:** D1574 (the notice), prefer-ease-of-use does not apply (nothing is restricted).
- **Status:** reversible.

## D1599: Server thumbnails stay deferred

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** image previews load the original. A thumbnail route needs an image decoder and scaler on the server; the repo has none (whiteboard thumbnails come from the browser).
- **Alternatives:** (a) add a native image package: best output, but a native dependency in every install and the Docker image, with its own security updates and licences, which is a dependency choice for the operator rather than polish; (b) a pure-JS/WASM codec: no native build, slow and memory-hungry on large photos, another attack surface for crafted images; (c) thumbnails made in the browser at upload, as whiteboards do: no server codec, but the server would store bytes it cannot check match the original; (d) defer and keep the measured cost visible in TODO (chosen).
- **Reasoning:** MSG-F takes nothing that needs an operator decision; (a) and (c) each open one. The item stays in TODO with these options written down.
- **Fit:** prefer-packages rule (when it is built, with a maintained package).
- **Status:** deferred; raised in the wave report as a possible operator question.

## D1600: In-memory rate windows are accepted

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** the per-minute and per-hour windows (incoming posts, outgoing per webhook, Send again, card clicks, re-auth failures at webhook routes, agent runs per conversation and person) live in memory and reset on restart.
- **Alternatives:** (a) persist every window: exact across restarts, a write per counted request on the hottest paths; (b) persist only the hourly ones; (c) accept (chosen).
- **Reasoning:** a restart gives each caller at most one extra window. What costs money is bounded elsewhere by persisted limits: daily token budgets and run slots for agents, the daily `message_post` bucket for keys, the outbox and pause rule for outgoing. Re-auth failures restart at zero, but each attempt still pays the password hash and the account lockout is persisted. A restart is an admin action; someone who can restart the server needs no rate-limit bypass. One instance, one process, so there is no multi-node drift either.
- **Fit:** the same choice the instance's other in-memory limiters make.
- **Status:** reversible; the two TODO lines are closed with a pointer here.

## D1601: The scrolled-up reader is settled by measurement before any change

- **Date:** 2026-12-09. **Decided by:** feature director.
- **Context:** MSG-E's perf script read 114 → −208 px for a reader scrolled up while an answer landed; the UX reviewer measured 114 → 114 by hand. The thread used was short.
- **Alternatives:** fix blind (add anchoring to the thread pane); close as a script artefact; measure on a 160-reply thread with a real parked position at two widths, ten runs, then decide (chosen).
- **Reasoning:** a fix for a script artefact costs main-chunk bytes we do not have; a real jump while reading is exactly the kind of thing the feel budget forbids.
- **Fit:** feel budgets (prepend drift 0, layout shift 0).
- **Status:** open until measured; the result is logged in a later entry.

## D1602: The smaller rules settled while building MSG-F

- **Date:** 2026-12-09/10. **Decided by:** workers (server, client, finishing) + director sign-off.
- **Context:** MSG-F (D1594–D1601) left smaller choices to the workers; this entry records them as built, with the result of the scrolled-up measurement that D1601 left open, and the finishing worker's own choices after main (v0.55.1) was merged.
- **Decision detail:**
  - **A failed answer counts as unread like an answer.** The sentence that says an agent could not answer, and the restart sweep's "interrupted" sentence, set the reply's activity mark (migration 178's `activity_seq`) exactly as a finished answer does (D1595); a "Thinking…" row still never counts.
  - **Conversation runs in the Audit log are metadata-only for everyone, the runner included** (agent, runner, time, tokens, outcome; `full: false`). The run table holds no prompt or answer for these runs (they live in the conversation) and the row names no conversation, so there is nothing more to show the person who ran it (T808).
  - **The draft-upload discard is its own Messages route,** `DELETE /api/messages/uploads/:id`, not the Files delete: it bins only the caller's own upload in their Attachments folder, under a day old, that nothing links or references, re-checked inside the bin's transaction; every other case is the same 404 (T807).
  - **`mentionables.changed` is content-free:** `data: {}`, no id, sent to every open stream, never written to the event log; its counter lives in a module without imports (`server/messages/mentionables.ts`), so the agents, Chat-roles and provider write paths can bump it without import cycles (T809). After the frame the open conversation reloads its channel once, spread over 0.4–1.4 s.
  - **The mention count is one pass** over the person's own mention rows (a materialized CTE, index `message_mentions_user`), no migration: 51.2 → 9.6 ms on the bootstrap-shaped fixture; a dense-mentions case measured slower (12.6 → 17 ms); recorded as measured, the one-pass query kept.
  - **Migration 179 rebuilds `message_fts` with a `files` column** (bodies copied, names added, file-only messages indexed; about 1.1 s per 100,000 messages) and guards on migration 046's link tables: where they are absent (migration tests that skip 046) it rebuilds with empty names and adds no link triggers.
  - **The Threads quick reply has the `@` and `:` lists but no files, no agents and no `@channel` row or confirm** (a typed `@channel` still follows the server's rules); open the thread for those.
  - **A clamped pin hides its buttons** (Jump, Unpin) until Show more opens it, so no control is cut by the fade.
  - **The main chunk went from 59.89 KB gzip to 56.75 KB** by moving the edit box, the full reaction picker, the post notice, the file chips, the link and row sheets and the pages' model to lazy parts; after merging main it measured 57.81 KB, and 58.41 KB at the end of the wave (the mention-unit hook brings `mentionUnits` into it). The 60 KB budget is unchanged.
  - **The scrolled-up reader (closes D1601): the thread pane never moved the reader.** On `#long-thread` (160+ replies), the reader parked 6,800–28,700 px above the end (the first visible row's offset from the pane's top recorded), another person posting through the API: 10 ordinary replies, 10 `slow` agent asks and 10 `slow long` asks, at 1585 and at 390 (60 runs): the row's offset was identical before, when "Thinking…" appeared, and after the answer replaced it, in every run, and the largest change sampled every 100 ms during a run was 0 px. The thread pane uses the timeline's own anchoring (one `Timeline` component for both), so no change was made. MSG-E's 114 → −208 px was most likely a short thread that fitted, or nearly fitted, the pane, so the "scrolled-up" reader was in fact pinned to the bottom: a pinned view follows new content, and the row moved up by the answer's height (322 px), as it should.
  - **One EXPLAIN fix after merging main:** main's test preload runs every SQLite EXPLAIN one-shot (D1742), which makes the lane's `tests/support/queryPlan.ts` and its guard test redundant; both were removed and the plan checks read with plain `db.query("EXPLAIN QUERY PLAN …")` again. `tests/sqliteExplainStatements.test.ts` (main's) is the one guard.
  - **Every row count in `server/messages` goes through `changedRows()`** (main's D1723 helper): 17 `.changes` reads moved; the guard test now covers `server/messages` (the migration 176 entry stays: it runs on its own Database).
  - **The mention token model moved to `src/ui/mentions/mentionTokensModel.ts`** (from `src/messages/messageMentionsModel.ts`): the shared mention box (`MentionTextarea`, `mentionUnits`) uses its tokens. Exports and behaviour unchanged; the build's chunks were identical before and after the move. It overlaps `src/ui/mentions/mentionModel.ts` (each has its own insert, row-move and close-on-space rule); merging them is left for a joint change.
  - **A mention is one unit in Messages' boxes** (the composer, the thread box, the inline edit, the Threads quick reply: one hook, `useComposerSuggest`), through the shared `mentionUnits` without a second implementation: Backspace right after a whole mention and Delete right before one take it in one browser edit (undoable); an edit that still breaks one (a word deletion, a drop, an IME composition, settled once at compositionend) removes the rest of it with `settleEdit` and keeps what was typed; the box keeps its own history (`recordHistory` / `settleHistory`), so undo and redo bring a mention back with its kind and id. The textareas stay uncontrolled and the token map stays bound to place and kind (D1545); writes by the format bar and the emoji list still only move tokens (a bold wrap keeps a mention). One function was added to `mentionUnits`: `snapSelection`, so the caret never rests inside a mention (it goes to the edge it moved towards, a click to the nearer one) and a selection takes whole mentions (Shift+arrow back out gives one up); typing inside a name is therefore not possible. A caret right after a mention no longer opens the `@` list for its own name (as `MentionTextarea` already did).
  - **Messages search builds snippets after ranking** (D1721's two stages): the ranked, access-checked query and the `has:pin` query select no snippet; the page's rows get theirs afterwards, by `seq`, from each row's indexed text (`body`, `files`) copied into a private in-memory FTS5 table with the same tokenizer and columns, where `snippet(…, -1, '', '', '…', 12)` is byte for byte the main index's (it reads only that row's hits and picks the column the same way, so file-name hits still show the name), and the main index is never asked to match by rowid (D1722's prefix cost). The shared `server/searchSnippets.ts` is not used for the text itself: its long-text windows would change previews, and the brief required them identical; only its tokenizer constant is imported. Compared with the code before (a copy of the old module run side by side on one fixture: 8,000 messages in a public and a private conversation, a dense 12 KB text every 50th, file names on every 13th, 80 dense pinned messages; two people, 14 queries, paged): 13,765 hits, identical pages (ids, order, `hasMore`, cursors, snippets); also on 2,000 messages, 5,546 hits. Timings (median of 5, one page, wall ms, before → after): `has:pin` with a word, limit 20: 198 → 94 and 177 → 74; limit 50: 208 → 158 and 176 → 140 (the pins are sorted before LIMIT, so the old query ran snippet() for every matching pin); ordinary word searches got slower by the per-row copy: 3.5 → 5.0 and 9.1 → 12.8 (a word in dense texts, limit 20 / 50), 1.2 → 2.4 and 3.1 → 6.2 (`release`), 0.4 → 1.9 and 0.6 → 3.9 (`budget`, file names), unchanged for a two-letter word. The ranked word query reads its matches newest first without a sort, so before this change it already ran snippet() only for the rows it returned; the copy costs about 50–70 µs a row. Kept for `has:pin`, for the rule (D1721: no snippet in a ranked query) and so that no snippet ever asks the main index to match; a cheaper stage 2 is a leftover.
- **Alternatives / reasoning:** each is the smaller or safer of the obvious options. For the mention units, a controlled textarea (as `MentionTextarea`) would have reintroduced the per-key restyle Messages left in MSG-C; settling in the change handler keeps the boxes uncontrolled. For snippets, `rowid IN (page)` with MATCH on the main index would merge a prefix's words once per row; whole-text snippets of a page are bounded by the 40,000-character message limit.
- **Fit:** D1545, D1595–D1601, D1721–D1723, D1733–D1741, D1742; T806–T812.
- **Status:** reversible, each one.

## D1603: Review F fixes

- **Date:** 2026-12-10. **Decided by:** reviewer + fix worker + director sign-off.
- **Context:** the independent review of MSG-F found the Audit log's readers scanning every Chat turn since T808 (H1), `has:pin` visiting every pin on the instance (M1), `mentionables.changed` as an unbounded fan-out (M2), the draft-upload discard binning uploads made for other hosts (L1), a write path list for T809 that missed some changes (L3), the Threads quick reply not following can-post (L4), and a thread read that can swallow an answer finishing during the read timer (L2).
- **Decision detail:**
  - **The audit readers read two kinds in two branches.** Migration 180 adds three partial indexes on the Chat module's `agent_runs` holding only Messages runs (`via = 'chat' AND chat_id IS NULL AND label = 'messages'`): by `queued_at DESC`, `(agent_id, queued_at DESC)` and `(user_id, queued_at DESC)`. The list and the export take each kind's newest `limit` rows in its own subquery (040's `via <> 'chat'` indexes, 180's) and merge them (`UNION ALL`, then the same `ORDER BY queued_at DESC, id DESC LIMIT`); the facets and the nav gate (`auditVisibleTo`, on sign-in and every `/api/auth/me`) are a `UNION` / `UNION ALL … LIMIT 1` of the two branches; one-row reads by id keep the single filter (a primary-key lookup). SQLite's OR optimisation cannot use a partial index's predicate as a constraint, so the OR form stayed a full scan. An install without Messages runs pays nothing: the new indexes are empty and the API branch's plan is the one it had. Measured with 200,000 Chat turns, 50 API runs and 50 Messages runs: `auditVisibleTo` 33.5 → 0.02 ms, an admin's list 39.6 → 0.39 ms, a member's list 38.6 → 0.41 ms, by agent 40.9 → 0.25 ms, facets (admin) 77.0 → 0.14 ms, a member's export 39.0 → 1.06 ms; the answers are those of the single filter row for row (tests/messagesAuditIndexes.test.ts).
  - **`has:pin` starts from readable conversations.** With `in:` the pins are that conversation's (`p.channel_id = $channelId`, index `message_pins_recent`); otherwise a `MATERIALIZED` CTE lists the conversations the person can read (the `readableChannelSql` rule) and only their pins are joined, by conversation. Left in the join, SQLite checked the readable rule (a correlated subquery) only after joining each pin: 62 ms with 50,000 pins in 500 unreadable conversations, 0.4 ms now. Hits, order, cursors and snippets unchanged (the MSG-F oracle tests).
  - **`mentionables.changed` is coalesced, and only real changes count.** A share write bumps only when the access's canonical ETag changed; an agent delete only when it binned something. The instance bumps at most once per 5 s; a change inside the window schedules one trailing bump at its end (later ones join it; the timer is `unref`'d), so a burst costs each stream at most two frames and the last change always reaches it. The stream's wake for it is its own (no `dirty`), so it runs no event-log query. The client keeps its single jittered reload. Also on (L3, one-line hooks): an agent renamed or given another icon, colour or provider, an agent restored from the Bin, a provider's chat switched on or off, any role change (not only one crossing Chat's roles: the team service would need the agents' settings to tell), a block and an unblock. Files touched outside Messages: `server/agents/sharing.ts`, `agentsService.ts`, `bin.ts`, `providers.ts`, `server/team/service.ts`.
  - **The discard route bins only uploads the message box made.** The documents table records no host for an upload (its `purpose` CHECK is frozen at three values), so the upload route notes `?attachTo=message` uploads in the server's memory (`server/messages/draftUploads.ts`, imports nothing; kept for the sweeper's day, at most 10,000) and `DELETE /api/messages/uploads/:id` also requires that note: an upload made for a note, event, card, row, chat, comment or whiteboard is the same 404. After a restart a removed chip's upload answers 404 and the sweeper bins it a day later, as before MSG-F. No migration.
  - **The Threads quick reply follows can-post.** The server's rule is `live && level ≥ post`; every listed conversation is a membership (post level, D338 lets viewers and guests post where they are members), so the box shows for a listed conversation that is not archived. A workspace viewer member keeps the box (they may post there).
  - **L2 is recorded, not fixed:** the fix needs the client to send the activity mark it rendered, and the Messages main chunk has no room for it now (TODO).
- **Alternatives:** H1: widen the old partial indexes' predicate (a rebuild of Chat's indexes, every Chat turn excluded only by a longer predicate) or a separate audit table for Messages runs (a second write per run); M1: keep the `CROSS JOIN` from pins with an `IN (readable ids)` filter (still visits pins first); M2: rate-limit share writes (does not stop a burst of real changes from many people) or a per-person frame (would name whose list changed); L1: widen `documents.purpose` (a table rebuild for one discard rule) or keep the behaviour and reword T807.
- **Fit:** D1595–D1602; T775, T807–T809, T812; the Audit log's plans (040).
- **Status:** reversible, each one; migration 180 only adds indexes.

## D1604: UX review F fixes

- **Date:** 2026-12-10. **Decided by:** UX reviewer + fix worker + director sign-off.
- **Context:** the UX review of MSG-F found the first keys typed into the edit box lost (H1) and the full picker's search losing its first keys (M2), both from the lazy parts' first use taking 333–404 ms; Backspace before a mention removing it (H2) and a letter typed right after one removing it (M1), both because Messages used the cards' word-boundary rule; the Threads quick reply forgetting its text on Back (M3); Escape in it and removing a file chip leaving focus on the page (M4); and four small items.
- **Decision detail:**
  - **The root cause of the delay was React's Suspense reveal throttle** (a boundary is revealed at least 300 ms after its fallback), not the fetch: even a preloaded `React.lazy` part suspends once on first render. `lazyPart` now keeps the loaded component and renders it directly once the module is in, with no Suspense on that path.
  - **Parts are fetched at idle after paint, and on intent.** After Messages' first paint (a frame), one part per `requestIdleCallback` (2 s timeout; a 50 ms timer where there is none), never when the browser says `saveData`; pointer-enter on a row, focus on the composer and pointer-enter/focus on Add reaction fetch what they can open at once. The old 1,500 ms views preload is gone.
  - **Stand-ins hold the keys while a part loads.** The edit box's stand-in is the same form (a textarea with the text, a blank format row, the actions) and hands its value, selection and focus to the real box; the full picker's stand-in holds keys at the window and the picker puts them into its search. Keys never reach the main composer.
  - **A mention stands while its text is at its place** (`standingTokens`, Messages only), so glued text keeps it: Backspace before one takes the space, a letter after one is sent as `@[Name](user:id)x` (`storedStanding`). Cards keep the word-boundary rule: `src/ui/mentions/mentionUnits.ts` takes an optional `live` rule, default unchanged.
  - **A whole-mention removal goes through the browser's editing** (`execCommand`), so it is on the textarea's undo stack; the undo that lands on the half-cut name undoes once more, so one Ctrl+Z restores the mention.
  - **The caret snaps out of a name** on `selectionchange` (not while the pointer is pressed), pointer-up and touch-end, besides `select`.
  - **The quick reply's draft is the thread's draft** (the thread box's localStorage key), read and written through the quick-reply host, so the views' chunk does not pull `composerModel` into the main chunk (that import alone added 0.95 KB gzip).
  - **Escape in a quick reply focuses the card's View thread; removing a file chip** focuses the message box, or from the keyboard the next chip's × (the previous one for the last).
  - **Low:** the link sheet starts on **Open** (Enter opens, Escape cancels), the Threads card passes the owner to the same `agentErrorText` as the thread pane, the Audit log intro names answers in Messages as metadata, two heavy migration tests get 30 s.
  - **The Threads view's scroll position is not restored on Back,** because no other Messages view restores it (TODO).
- **Alternatives:** H1: preloading without rendering directly (still 300 ms), or bundling the edit box into the main chunk (over the 60 KB budget). H2/M1: keep the card rule and only special-case Backspace (a letter after a mention would still remove it). Undo: rebuilding the textarea's history in our own stack (a second undo model beside the browser's).
- **Fit:** D1602, D1603; the main chunk stays under 60 KB gzip (59.72 KB).
- **Status:** reversible, each one; no migration.

## D1605: MSG-F closes with the edit box and picker loaded ahead, and thin chunk headroom again

- **Date:** 2026-12-10. **Decided by:** feature director, after the closing QA.
- **Context:** the wave's first step moved parts out of the Messages chunk (59.89 → 56.75 KB gzip). The UX review then found the price: the first use of the edit box and the full picker lost keystrokes while their code loaded. The fixes (parts fetched at idle and on intent, rendered without a Suspense reveal delay, stand-ins that hold typed keys) and the mention-unit hook brought the chunk back to 59.72 KB of the 60 KB budget.
- **Alternatives:** (a) revert the split and keep the edit box in the main chunk: no stand-in needed, but over budget with the wave's other additions; (b) keep the split and accept lost first keys: under budget with room, and wrong where people type fastest; (c) keep the split, hold the keys, and accept 0.28 KB of headroom (chosen); (d) raise the budget: not ours to raise.
- **Reasoning:** a lost or misdirected keystroke is a correctness bug in the most used box of the most used feature; a kilobyte is not. Measured after: the edit box appears in 11–24 ms on first use and every character typed at 0/50/100/250 ms arrives in it; the picker in 39–86 ms.
- **Decision detail:** the next Messages feature starts, again, by moving a part out (candidates recorded in TODO: the mention-unit glue, the stand-ins' shared form, the composer's file handling). Closing QA findings not fixed in this wave are recorded in TODO, none HIGH: the edit box is not a Back target at 390; the phone picker's focus goes to a cell; a mention has no visual token in the box. Feel budgets met (cached switch p95 30 ms, cold p75 121 ms, send→echo 4.6 ms, echo→ack 25 ms, prepend drift within 0.4 px); layout shift is 0 inside Messages on load, 0.0005 from the shell's sidebar foot as before.
- **Fit:** D1594 (room first), D1604 (the fixes), the 60 KB budget from MSG-A.
- **Status:** reversible.

## D1606: MSG-G is a small wave; chunk room comes first and the keystroke rule is kept

- **Date:** 2026-12-10. **Decided by:** feature director, on the root director's brief.
- **Context:** MSG-F ended with 0.27 KB of headroom in the Messages chunk (D1605). Weekly usage is at 39% of an operator stop at 60%, shared with the backlog lane.
- **Alternatives:** (a) a full wave with separate code, security and UX reviews: thorough, and too expensive for six small items; (b) one implementer, one combined review (code, access and a browser pass), one QA pass, commits at every clean point (chosen); (c) only the chunk work: leaves known rough edges on phones.
- **Reasoning:** the items are small, none opens a boundary, and the one server change (the read mark) is narrow enough for a combined review. Chunk room is first because every other item adds client code. Target about 57 KB; a part a keypress opens must still be fetched ahead and hold typed keys.
- **Fit:** D1594, D1605.
- **Status:** reversible.

## D1607: At phone width an open edit takes one Back, and its text is kept as a draft

- **Date:** 2026-12-10. **Decided by:** feature director.
- **Context:** at 390 the action sheet and the `@channel` dialog close on Back, but Back with the edit box open left the conversation (the text survived only because the pane was kept alive).
- **Alternatives:** (a) leave it: consistent with wide screens, surprising on a phone where Back is the way out of everything; (b) Back closes the edit and discards the text: simple, loses work on a reflex gesture; (c) Back closes the edit and keeps the text as that message's edit draft for the session, shown again when Edit is opened on it; Save and Cancel clear it (chosen); (d) ask "Discard changes?": a dialog on Back is the heavier habit.
- **Reasoning:** Back should close the top-most thing; losing typed text to it should not happen. Forward does not reopen the edit (as with dialogs, through the existing history guard). Wide screens are unchanged: there the edit is not a history entry and Escape is the way out.
- **Fit:** the mobile history rule (every wave: Back/Forward parity at 390); `useHistoryDialogGuard`.
- **Status:** reversible.

## D1608: The smaller rules settled while building MSG-G

- **Date:** 2026-12-10. **Decided by:** implementer + director sign-off.
- **Context:** MSG-G (D1606, D1607; plan §12) left smaller choices to the implementer; this entry records them as built, including what the two QA flickers from MSG-F's closing turned out to be.
- **Decision detail:**
  - **Room in the main chunk: 59.77 → 57.63 KB gzip** of the 60 KB budget. Two things moved out: the `@` list's rows (`MentionList.tsx`, a `lazyPart`) and the upload work (`attachEngine.ts`, behind `softImport`; the queue's pure rules moved from `attachModel.ts` to `attachQueueModel.ts`). Both are fetched at idle after paint and when a composer takes focus. Until the rows are in, the same popover stands in saying "Looking…" (as it does anyway until the first answer), and the keys stay in the box, so nothing typed is lost; files pasted or dropped before the upload work is in are handed to it in order once it is.
  - **The phone picker sheet takes typed keys without opening the keyboard.** It still opens with focus on an emoji. A printable key (one character, no Ctrl/⌘/Alt, not Space, not mid-IME) typed anywhere in the sheet but its search moves focus to the search and goes in; arrows, Enter, Space and Escape keep their meanings. Keys typed while the sheet is opening (focus still in the composer, or the picker's code still loading) are held at the window and typed into the search, in order, once it exists; held keys are dropped after 3 s (a failed load). The wide popover uses the same hold only before its search exists. Messages only (`pickerSearch.ts`): the shared picker is unchanged.
  - **The edit draft and the history entry (D1607).** At phone width, while the pane is on screen and an edit is open, the edit is a layer of `useHistoryDialogGuard` with no reopen: Back closes it and keeps the conversation, Forward does not reopen it. Save, Cancel and Escape close it through the same guard, so its entry is consumed and Back afterwards goes where it went before the edit. An edit box that closes any other way (Back, the pane pruned, posting ended) keeps its words as that message's edit draft, in memory for the session, shown when Edit is opened on it again; Save or Cancel clears it, and an unchanged box keeps nothing. Wide screens are unchanged.
  - **The read mark (review L2, T813).** A thread read may send `activity`, the highest activity mark drawn in the thread (an agent reply's `agent.activitySeq`, else a reply's `seq`; an integer 0…2^53−1). The server stores `min(old rule, max(seq, activity))`: never above the thread's real latest activity, never below the `seq` read. Older clients and keys that send no `activity` get the old rule.
  - **The limit note's wording rule.** Any wait up to 90 s reads "about a minute"; longer waits are whole minutes to the nearest ("about 25 minutes"), "about an hour" from 59.5 minutes. After a second ask the sliding window's wait is 30–90 s depending only on where in the clock's minute the asks fell, so rounding up made the same situation read "about a minute" once and "about 2 minutes" seconds later.
  - **The Threads row's drop by 2 had a cause.** A page restored from the browser's back-forward cache fetches the bootstrap again (whose count already has the read), then the stream replays what happened while it was away, and the replayed read took one more off. The store now remembers the bootstrap's `lastEventId`; a frame at or below it notes each thread it moved as the count has it now, so it does not move the number again.
  - **The two mention models in `src/ui/mentions/` stay unmerged** (`mentionModel.ts`, `mentionTokensModel.ts`): the folder is shared with the backlog lane, so the merge waits for a change coordinated through the root director.
- **Alternatives / reasoning:** for the picker, focusing the search on open would bring up the phone keyboard for people who only tap an emoji; routing keys to it keeps both. For the read, a server-only fix cannot know what the screen drew, so the client says it and the server clamps it. For the count, recounting after every replay would need a request per frame; skipping frames the bootstrap already counted needs none.
- **Fit:** D1605–D1607; T813.
- **Status:** reversible, each one; no migration.

## D1609: review G fixes

- **Date:** 2026-12-10. **Decided by:** reviewer + fix worker + director sign-off.
- **Context:** the combined review of MSG-G found that once the `@` list's code had failed to load (an old tab after a release, offline), its part suspended with no Suspense of its own: the suspension reached one above the app, which hid the composer; focus left it, the list closed, typed keys were lost and no notice showed. It also found that a file given while the upload work loads followed the composer rather than the place it was given, and could miss the message its author was sending.
- **Decision detail:**
  - **No lazy part may suspend an ancestor.** Every `lazyPart` has its own Suspense inside its failure boundary, showing the part's `hold` or `wait` (the placeholders the call sites used to give: card buttons, an agent's state, link previews, the views), else nothing. A place keeps the component it rendered for an attempt, so the loaded part is never swapped (and remounted, losing its state) on a later render. `useFailed()` tells a host that the code could not load and is not in.
  - **A failed `@` list** shows "This part couldn't load." with Retry inside its popover, where the list would be; a press on it never takes focus from the box. The keys are the box's while it is failed: every key arrives, Enter sends the text as typed (plain text), Escape closes the notice. Retry, once the code loads, brings the list and its keys back.
  - **A file belongs to the place it was given.** A hand-off waiting for the upload work remembers the composer's place; another conversation or thread in the same composer drops it. Files still being handed count as uploading, so Send waits ("Uploading 1 file…") and a message is never sent without a file its author just attached.
  - **The main chunk: 58.61 → 58.93 KB gzip** of the 60 KB budget (the part's own Suspense and the list's failed state). Nothing was moved: the picker's key holding must catch keys before the picker's code exists, and the edit draft's store is already with the edit part (only the small Back-target rule stays).
  - **A reply on screen for under a second stays unread**, whether a person's or an agent's: the read waits for 1 s visible, and the activity mark it sends is what was drawn (D1608). A conscious choice: a glance is not a read.
- **Alternatives:** (a) a Suspense at each call site of the `@` list only: fixes the reported case, leaves the hole for every future part; (b) never render a lazy that is not loaded (the part loads itself and shows its stand-in): no Suspense at all, but a larger rewrite of the part's retry and notice logic; (c) the part's own Suspense, placeholders moved into the part (chosen). For files: (a) move a pending file along with the composer: wrong place; (b) drop it on a scope change and hold Send while one is pending (chosen).
- **Fit:** D1588, D1604, D1608.
- **Status:** reversible; no migration.

## D1610: Attachments show the image itself or an icon for the file's type; no thumbnails

- **Date:** 2026-12-11. **Decided by:** operator (relayed by the root director); design by the feature director.
- **Context:** D1599 deferred server thumbnails and left two options with the operator (a native image package on the server, or browser-made thumbnails). The operator chose neither: images keep showing the image itself, every other file shows an icon for its type.
- **Alternatives:** (a) a native image package on the server; (b) browser-made thumbnails; (c) no thumbnails, type icons for non-images (chosen by the operator). Within (c): a second mapping inside Messages (quick, two lists to keep in step) or one mapping in a neutral module shared with Files (chosen); kind from the extension only (simple, wrong for files without one) or from the stored MIME type with the extension as fallback (chosen).
- **Reasoning:** no new dependency, no second stored image, nothing for the server to decode; people can tell a spreadsheet from an archive at a glance, which is what the generic icon failed at. The cost D1599 named (previews load the original image) stays as it is and is accepted.
- **Decision detail:** nine kinds (PDF, document/text, spreadsheet, presentation, archive, audio, video, code, other); the kind is only a label (T814) and never changes how a file is served; rows keep their size.
- **Fit:** closes D1599; the "Waiting on the operator" item is removed from TODO; prefer-packages does not apply (nothing is added).
- **Status:** reversible (thumbnails can still be added later on top).

## D1611: the smaller rules settled while building MSG-H

- **Date:** 2026-12-11. **Decided by:** implementer + director sign-off.
- **Context:** D1610 asked for one type mapping shared with Files, icons in every place a non-image attachment shows, rows that keep their size and a main chunk under 60 KB gzip. Building it settled the details below.
- **Decision detail:**
  - **Where the mapping lives; what Files shares.** The pure mapping is `shared/fileKinds.ts` (`fileKindOf(mime, name)`, `FILE_KIND_LABELS`, `bareMime`, `extensionOf`, `mimeOfPreviewKind`); the icon is `src/ui/FileKindIcon.tsx`. Files had no MIME or extension mapping: it draws an icon per server preview kind (`src/files/format.ts` `kindIcon`, six kinds: image, PDF, text, audio, video, none), and that preview kind also decides how Files previews a file. That table is a different, behaviour-bearing thing, so it stays where it is and Files is unchanged (no Files file touched); Messages stopped importing it. The new icon reuses Files' PDF icon (`FileType`) and its text, audio, video, image and generic icons, so a PDF or an MP3 looks the same in both apps.
  - **Precedence (T814).** The stored type first, lower-cased, parameters after `;` dropped. A generic type (empty, missing, `application/octet-stream`, `application/unknown`, `binary/…`) lets the name's last extension decide (`invoice.pdf.exe` is `exe`: a plain file; `.tar.gz` is an archive; no extension, a dot file or an unknown one: a plain file). An ambiguous type lets the extension pick only among the kinds it can honestly be: `text/plain` → document, spreadsheet (`.csv`, `.tsv`) or code (`.ts`, `.json`); `application/zip` → archive or an office file (`.docx`, `.xlsx`, `.pptx`, ODF); XML → code or an office XML file; `text/x-…` → code, document or spreadsheet; otherwise the type's own kind (a `text/plain` named `.pdf` is a document, a zip named `.exe` an archive). A specific type is never overridden: `application/x-msdownload` named `report.pdf` and any specific type this module does not know are a plain file; a real PDF named `invoice.pdf.exe` is a PDF (the full name shows). Since the server sniffs types from the bytes (`server/mimeSniff.ts`), office files, archives and source files are stored as `application/octet-stream` and CSV, JSON and text as `text/plain`, so in practice the extension names those and the bytes name PDFs, images, audio and video. A search hit carries only the preview kind, which the server sets with the type, so `mimeOfPreviewKind` turns it back into the type family (pdf → `application/pdf`, text → `text/plain`, none → generic) and the same rule applies. Composer chips use the type the browser declared for the chosen file (the server has not sniffed it yet); it is a label for your own file.
  - **Icons and names.** lucide, already shipped, one colour (each box's existing gold): PDF `FileType` "PDF", document `FileText` "Document", spreadsheet `FileSpreadsheet` "Spreadsheet", presentation `Presentation` "Presentation", archive `FileArchive` "Archive", audio `FileAudio` "Audio", video `FileVideo` "Video", code `FileCode` "Code", image `FileImage` "Image" (a non-preview image row, or an image row in the inline edit), other `File` "File"; an unknown kind draws `File` and reads "File". The svg is `role="img"` with the kind as `aria-label` (no `title`), and its box lost `aria-hidden`, so a screen reader hears the kind, then the name from the row's own text, once.
  - **Where icons show.** Message file rows (`src/messages/MessageFiles.tsx` `FileRow`), which serve the timeline, the thread pane, the Pins pane, a pending (sending) row, a forwarded message's own files and the inline edit's file list; composer chips while waiting, uploading, failed or done (`src/messages/ComposerParts.tsx` `FileChips`; an image chip keeps its thumbnail, or the image icon, hidden as before); search hits' file line (`src/messages/Views.tsx` `HitFilesLine`). Unchanged: images (the same `isPreviewImage` rule), "File removed", "File not shared" (it keeps `FileX`, hidden: a type icon there would suggest the file is available, and its name is already in the text), Threads cards and Mentions (they show no files), link previews of Files documents (no stored type on the preview, and their chunk shares nothing with the main one by design, D1587), the quick reply (no files).
  - **Rows keep their size.** The icon is the bare svg inside the old box (`.msg-file-icon` 36 × 36 with an 18 px svg, `.msg-chip-thumb` 38 × 38 with 17 px, the hit line's 15 px svg); no CSS changed. Measured on the QA instance: file rows 53.4 px at 1585/1280 and 58 px at 390, chips 48 px and 52 px, the same row pitch as the screenshots taken before the change.
  - **Chunk.** `MessagesApp-*.js` 58.94 → 58.96 KB gzip. The mapping and icons landed in a small shared chunk (`FileKindIcon-*.js`, 1.97 KB gzip) that the Messages chunk and the composer parts both import statically, so it loads with them: no stand-in and no flash.
- **Alternatives:** fold the new mapping into Files' `kindIcon` (rejected: it would change Files' looks and tie a label to the table that decides previews); add `mime` to search hits on the server (rejected: a wire change and test churn for what the preview kind already says); a coloured tint per kind (rejected: the app has no per-kind palette tokens); a `title` tooltip on the icon (rejected: the name is beside it and screen readers would hear it twice in some browsers).
- **Fit:** D1610 (no thumbnails, no server package); T814; prefer-packages (nothing added); the 60 KB budget unchanged.
- **Status:** reversible (a label only; the mapping is one file).

## D1612: review H fixes

- **Date:** 2026-12-11. **Decided by:** reviewer + fix worker + director sign-off.
- **Context:** the review of MSG-H found that a composer chip could show one kind while uploading and another once done and sent: the chip reads the type the browser declared, the sent row the type the server stored from the bytes. Chrome on Linux declares `.ts` as `text/vnd.trolltech.linguist` (the chip read "Document", then "Code"); other systems declare it `video/mp2t` (the chip read "Video", then "Code"), and a failed chip kept the wrong kind. Common Microsoft macro-enabled types (`.xlsm` and the like) read "File" on the chip and the right kind once sent.
- **Decision detail:**
  - **A chip and its sent row show the same kind.** Every `text/*` type with no mapping of its own is treated like `text/plain` (document, or a spreadsheet or code by the extension); `text/x-…` stays code by default as before. `video/mp2t` is ambiguous between video and code: only `.ts`, `.tsx`, `.mts` and `.cts` make it code; no or any other extension keeps it video. The extension still picks only among the kinds that type can honestly be. A table test pairs the browser-declared and server-stored types for `.ts`, `.csv`, `.json`, `.md`, the office files, zips, `.xyz`, no extension, `.pdf`, `.png`, `.mp3`, `.mp4` and the macro-enabled types.
  - **Vendor macro types.** `application/vnd.ms-excel.*`, `application/vnd.ms-word.*` and `application/vnd.ms-powerpoint.*` (macro-enabled, binary and template variants) map to spreadsheet, document and presentation; `application/x-typescript` to code.
  - **Kept on purpose:** the PDF icon is the same `FileType` icon Files uses, so the two apps match, though at 18 px it reads a little like a text file (TODO leftover).
- **Alternatives:** label chips from the extension only until the upload is done (rejected: a specific declared type would be overridden by the name, against T814); keep chips on the declared type and accept the flip (rejected: the review's finding); make `video/mp2t` honour any code extension (rejected: only the TypeScript family shares `.ts`).
- **Fit:** T814 unchanged: a specific stored type is never overridden by a friendlier extension (`application/x-msdownload` named `report.pdf` stays File; a real `application/pdf` named `invoice.pdf.exe` stays PDF; an unmapped text type named `.pdf` is a document, not a PDF); D1611.
- **Status:** reversible (a label only; the mapping is one file).

## D1613: MSG-I picks daily-visible leftovers; chunk room first

- **Date:** 2026-12-12. **Decided by:** feature director (the root director left the choice to the lane; no operator decision needed).
- **Context:** 102 open leftover lines; about a day of usage left in the week; the last release notes named two gaps (documents and text files share one icon; about 1 KB of chunk headroom).
- **Alternatives:** (a) server hardening leftovers (per-channel wake lists, event feed start): real, invisible to most people; (b) phone polish only; (c) the two named gaps plus the two things seen most often in screenshots across waves: the squeezed message box at narrow widths and file-only messages reading as empty on Threads and Mentions (chosen); (d) scroll restore across views: wanted, but touches four views and history handling, too large beside the rest.
- **Reasoning:** value to a daily user per hour of work, and a wave that can finish. The split comes first so the rest has room.
- **Fit:** D1594, D1606 (room first), D1605 (the keystroke rule).
- **Status:** reversible.

## D1614: Plain text is its own kind

- **Date:** 2026-12-12. **Decided by:** feature director.
- **Context:** D1611 put `.docx` and `.txt` under "Document" with one icon; the release notes recorded it as a gap.
- **Alternatives:** (a) keep one kind and vary only the icon by extension: two looks under one name, confusing for screen readers; (b) a tenth kind, Text, for plain and lightly marked-up text (txt, md, rtf, log), Document for word-processor files (chosen); (c) fold text into Code: wrong for notes and logs.
- **Reasoning:** people tell "a Word file" from "a text file" at a glance; the name read aloud should say which. Files' own icons are not changed.
- **Fit:** amends D1611; T814 unchanged (a label only).
- **Status:** reversible.

## D1615: A narrow message box puts its tools under the text

- **Date:** 2026-12-12. **Decided by:** feature director.
- **Context:** at 390 and in the 1280 thread pane, attach, Aa, emoji and Send sit beside the text and leave it a few words per line (seen in every wave's screenshots since MSG-C; recorded in MSG-F's UX review).
- **Alternatives:** (a) hide tools behind a "+" at narrow widths: more room, one more tap for everything; (b) shrink the buttons: below 44 px on phones; (c) tools on their own row under the text when the box is narrow, by the box's own width rather than the screen's (chosen; Slack's layout); (d) leave it.
- **Reasoning:** the text is what the box is for. A container-width rule covers both the phone and the narrow thread pane with one behaviour and leaves wide boxes exactly as they are. The row's height is part of the reserved composer height, so nothing shifts on open.
- **Fit:** Slack parity table §3; feel budget (layout shift 0).
- **Status:** reversible.

## D1616: The leftovers are ranked; small visible fixes go first, then the split, then the message box

- **Date:** 2026-12-12. **Decided by:** feature director, on the operator's request ("rank what is left and build the low-hanging, high-benefit items first"), after a read-only sweep by a worker and a challenge of its ranking.
- **Context:** 118 open lines in the MESSAGES, EMOJI and NCOMMENTS sections of TODO.md. Each was given an effort (under an hour, a wave, more), a beneficiary (the operator as daily user; quality and safety; the team of future agents and maintainers) and a verdict; suspected stale lines were checked against code and release notes. Result: 25 build now, 52 later, 10 need the operator (9 questions), 31 drop (9 already fixed, 1 duplicate, the rest accepted by design or negligible).
- **Alternatives considered for the order:** (a) the worker's order, the chunk split first and wave-sized items (narrow message box, files on Threads cards, the phone header dot) above the small ones: it follows the dependency, but nothing visible lands for hours and a usage cut would leave only invisible work; (b) by review label, safety findings first: the safety items here are small courtesies and stray notifications, not leaks, so they do not outrank what people see daily; (c) small visible fixes first, in order of how often a person meets them, then the split, then the largest daily win (chosen); (d) D1613's first plan (split, icons, message box, files on cards): drawn before the triage, it missed six one-hour fixes.
- **Why the top items won:** the Threads card header and the text/document icon are seen every day and cost almost nothing; the pasted `@channel` and the mention-inside-a-link fix stop real unwanted notifications for a few lines each; the junk-thread address and the archived intro are small visible wrongs. All of them fit in the 1 KB of chunk headroom, so they do not need the split. The split then comes before anything with real UI weight. The narrow message box is the single largest daily benefit but is a wave-sized change, so it follows the split rather than leading.
- **Decision detail:** the phone header's dot for Messages is ranked high but needs the shell's AppFrame, and two note-comment items (a viewer seeing "Draft saved"; the mention list covering Send) rank in the top ten but live in another lane's files: all three are handed to the root director to assign. The nine operator questions and the drop list went to the root director, who writes the combined shortlist on main.
- **Fit:** amends D1613 (scope and order); D1606 (room first for anything heavy).
- **Status:** reversible; the ranking is a snapshot of 2026-12-12.

## D1617: The smaller rules settled while building MSG-I

- **Date:** 2026-12-12. **Decided by:** implementer + director sign-off.
- **Context:** D1613–D1616 set the MSG-I scope and order; building it needed a number of small rules the brief did not fix.
- **Decision detail per item:**
  - *Threads card header (390):* at 600 px and below, an agent's "run by …" moves to its own line (full width, ellipsis) instead of sharing the name's line; the name, AI badge and time keep their size. Wider screens are unchanged.
  - *Text kind (D1614):* Text is `.txt .text .md .markdown .mdown .rtf .log .tex` and the types `text/markdown`, `text/x-markdown`, `application/rtf`, `text/rtf`; `text/plain` means Text unless the name says spreadsheet (CSV/TSV) or code. Document keeps Word, OpenDocument text and Pages. The icon for Document becomes a page with a pen; Text keeps the lined page.
  - *Pasted `@channel`:* the stored form `@[channel](channel:<id>)` counts as `@channel` only when the id is this conversation's (the server's rule); the confirm, the note under the box and the edit's "added" check use it. An edit that already held either form does not ask again.
  - *Mentions in link text:* the text between `[` and the `](` of a Markdown link is blanked before mentions are found, on the server (`extractMentions`, `extractAgentMention`) and in the client (`findMentions`), with the same function. A mention's own `@[Name](…)` is not a link. Brackets are matched with a stack (linear time); a backslash escapes. Rows stored before are kept (no migration); a new edit recomputes them.
  - *Junk thread segment:* any `t/<segment>` that is not a message id opens the thread pane in its "not available" state without a request; the address is kept as typed, so Back and Forward stay in step.
  - *Archived intro:* no `#` box and no invitation to post; the title says "Nothing was posted in #name" when the channel has no messages, and the text is the topic or "An archived channel: it can be read and searched, but not changed."
  - *Download link:* the link's name is "Download" and its description is the file name (`aria-describedby`), so reading the row says the name once; on Tab a screen reader says "Download, link, <name>". The links list then shows "Download" for each file: accepted (recorded in TODO).
  - *Chunk room:* card rendering (`Blocks.tsx`) and an open menu's list (`MenuList.tsx`) load as parts. Each imports nothing of the Messages chunk (dependencies are passed in), else the bundler splits shared modules out and nothing is saved. First paint of a conversation whose first page has a card waits for the card code (fetched with the Messages views and at idle) so rows never appear without their card; a menu list is a popover, fetched on pointer or focus. Measured: MessagesApp 59.16 → 55.66 KB gzip (with item 9); Blocks 1.20 KB and MenuList 1.00 KB load lazily; the real first-load total fell only from 74,578 to 74,395 bytes, because `timelineModel` (1.73 KB) moved into a chunk that loads beside MessagesApp. Layout shift on load in `#general` and `#perf-5000` stayed 0 in the timeline at 1585, 1280 and 390; prepend drift 0 px.
  - *Narrow message box (D1615):* a container query on `.msg-composer` (`max-width: 479px`) makes the box one column: the text takes the full width and the tools row sits under it, attach, Aa and emoji on the left, Send pushed right. CSS only, so first paint has the right height. The DOM order (text, attach, Aa, emoji, Send) is unchanged and is the Tab order. Main, thread and DM boxes share it; the Threads quick reply is not a `.msg-composer`. Wide boxes (1585 and 1280 main) measured identical before and after.
- **Alternatives:** a media query for the narrow box (misses the 1280 thread pane); counting any stored `@channel` id (the server would not notify for another conversation's id); a hidden duplicate name for the Download link (two tab stops or two readings); splitting the menu popover's state too (the button must stay, so the saving was smaller); deferring the card without holding first paint (cards would pop in and move the timeline).
- **Fit:** D1597 (`@channel` rules), D1609 (chunk budget 60 KB), D1611/D1614 (kinds), D1615, T811.
- **Status:** reversible; no migration, no access rule changed, no MCP tool added.


## D1618: review fixes for MSG-I

- **Date:** 2026-12-12. **Decided by:** feature director after independent review.
- **Context:** the MSG-I review found two MEDIUM issues and one over-ask. (1) `blankLinkText` treated any bracket preceded by `@` as a mention's own, so `@[click @[Priya](user:…)](https://…)` notified Priya, started an agent for the `agent:` form and drew a chip inside an outside link; `@[Pri[ya](user:…)` matched too. (2) The quick reply on a Threads card sent `@channel` to a large conversation with no question, unlike the composer, the thread box and the edit (D1597, T811). (3) The box asked "Notify all N people?" for `[@channel](https://…)`, which the server does not count.
- **Decision detail:** (1) an `@`-prefixed bracket is a mention's own only when what follows its `]` starts with `(user:`, `(channel:` or `(agent:` (the targets the mention patterns accept); any other `@[…](…)` is a link and its text is blanked. The label class of `MENTION_PATTERN`, `CHANNEL_MENTION_PATTERN` and `AGENT_MENTION_PATTERN` excludes `[`, `]` and newline; every producer (`mentionMarkdown`, `agentMentionMarkdown`, `channelMentionMarkdown`) already strips brackets, and the tasks/notes tests that use `MENTION_PATTERN` pass unchanged. (2) The quick-reply host gets `askChannel`: when the text (as typed or as sent) holds `@channel` or the stored syntax, it reads the thread's conversation view (cached, else loaded) and asks with the same confirm and wording when `asksChannelMention` says so; Cancel keeps the text; a text with no `@channel` sends at once, as before. If the view cannot load, it sends and the server's rules stand. (3) `holdsChannelMention` scans `mentionScanText` (code and link text blanked) instead of `blankCode`; nothing else changes for any box that uses it.
- **Alternatives:** keeping the label class wide and relying on (1) only (leaves `@[Pri[ya](user:…)`); asking in the quick reply from the channel summary (it has no member count or `canMentionChannel`); always asking on the card for any `@channel` (over-asks in small conversations).
- **Fit:** D1617 (link text rule), D1597 (`@channel` question), T811 (courtesy, not a control: server rules unchanged).
- **Status:** reversible; no migration, no access rule changed, no MCP tool added.

## D1619: MSG-J closes MSG-I's leftovers, the fragile test first

- **Date:** 2026-12-12. **Decided by:** root director (order), feature director (cut).
- **Context:** MSG-I was accepted at b57f46f0 with one host-suite failure (a test at 4.91 s against a 5 s limit), review fixes that had no browser pass, and three unbuilt items from the ranked shortlist (D1616). Usage allows one more small wave.
- **Alternatives:** (a) start the next ranked items (scroll restore, the phone format row): larger, and they would leave MSG-I's edges open; (b) only the test fix: wastes the remaining room; (c) the test first because it can fail the release gate, then the unverified fixes, then the unbuilt shortlist items in rank order (chosen).
- **Reasoning:** a release gate that fails by chance costs everyone; fixes without a browser pass are unverified by this lane's own rule; files on Threads cards is the highest-ranked item not yet built.
- **Fit:** D1616 (ranking), D1618 (review fixes).
- **Status:** reversible.

## D1620: the smaller rules settled while building MSG-J

- **Date:** 2026-12-12. **Decided by:** implementer + director sign-off.
- **Context:** D1619 set the MSG-J order (§15); building it needed small rules the brief did not fix.
- **Decision detail per item:**
  - *Forward note's `@channel` (A):* the server posts the note in each target with `postMessage`, so `storeMentions` runs for the target's id and its `mayMentionChannel` (proved by `tests/messagesForwardNote.test.ts`). The note is a plain text box with no picker, so only the stored form `@[channel](channel:<target id>)` notifies; the dialog asks only for that (`forwardNoteAsks`), never for a plain "@channel" (it would over-ask, D1618 (3)). Each large target whose own id the note holds asks in turn with the composer's wording; a Cancel keeps the dialog and the note and sends nothing; the question comes once, before the first try (a later files confirm is the same send). If a target's view cannot load, it does not ask (the server's rules stand).
  - *Files on Threads cards and Mentions (B, T815):* the Threads and Mentions endpoints already return the timeline's own `messageViews` (one `filesOf` batch per page), so nothing changed on the server, in the API or in MCP tools. The line (`briefFiles`) is the message's files, then a forward's left-behind files; a removed file reads "File removed" and a left-behind one "File not shared", the latter without the snapshot's name (the line is a summary; the timeline's card still shows it). The icon is the first entry's kind (removed and not shared: the plain file icon). The text block is left out when the message has files and no text, so a file-only row is the line alone. The line comes with the row's data, so it never paints late.
  - *Failed edit box (C1):* the edit part's failure notice is drawn inside its stand-in (lazyPart `frame`), so the box keeps its place and text; focus goes to the notice's button (Retry, or Reload after a second failure); Save is off; Escape anywhere in it, or Cancel, ends the edit like the loaded box's Cancel (D1607: nothing kept). What is typed into a stand-in is kept per message as typed, so the next stand-in (the notice's, a Retry's) and the loaded box start from it.
  - *Failed `@` list (C2):* in a message box (`.msg-composer`) the notice is portalled into an empty slot just before the box (`.msg-composer-above`, `display: none` while empty), so it is in the flow, in the box's column, and the timeline (pinned) gives it room. Elsewhere (the edit box, a quick reply) it stays a popover, now measured at its own height.
  - *Card hold (D1):* the first-paint hold ends after `CARD_HOLD_MS` = 1500 ms; the rows then paint and the card fills in when its code arrives (the only accepted shift, in this stalled case; BlockCard has no reserved stand-in).
  - *Loading menu (D2):* `MenuList` gets a `hold`: the same `ul.ui-menu` with the id `aria-controls` names, `aria-busy`, one disabled "Loading…" item, and the focus; Escape closes it and gives focus back to the button; Tab closes it; the list takes focus on its first item when it arrives.
  - *Narrow attach menu:* seen in the browser pass: in the narrow box (D1615) attach sits on the left, so its menu (right-aligned) opened off the screen; in the narrow container it now opens from attach's left edge.
- **Alternatives:** asking for any `@channel` text in the note (over-asks); a server-side brief files view (not needed: the views already carry the full view); the failure notice replacing the edit box (moves the row and loses the text); a fixed notice above the box (covers the last message); a reserved card stand-in (cards have no known height before their code).
- **Fit:** D1597, D1607, D1609, D1615, D1617, D1618; T811, T815.
- **Status:** reversible; no migration, no access rule changed, no MCP tool added.

## D1621: review fixes for MSG-J

- **Date:** 2026-12-12. **Decided by:** feature director after independent review.
- **Context:** the independent review of MSG-J found that a forward could reach a large conversation with `@channel` and no question when the target's view failed to load (and a thrown check counted as yes), that an upper-case `Channel:` prefix skipped the question although the server reads it as the mention, and that a long first file name hid the "+N more" on the compact files line.
- **Decision detail:**
  - *A failure to load is never a yes:* in the forward host, a target whose view cannot load and whose own stored `@channel` the note holds is asked about anyway; in the Threads quick reply host, a conversation whose view cannot load asks when the text holds an `@channel` for it (typed or stored, `holdsAnyChannelMention`). A check that throws keeps the forward dialog open with its error line ("Could not forward the message") instead of sending.
  - *The count-less question:* with no view there is no reach, so the confirm reads "Notify everyone in #name?" (`channelMentionQuestion(where, null)`), the same message line and Send label as the counted "Notify all N people in #name?".
  - *Case-insensitive match:* the client's pre-checks (`mayHoldStoredChannelMention`, used by `holdsStoredChannelMention`, the forward dialog and the quick reply) match `(channel:` in any case, and ids are compared lower-cased, as the server's `CHANNEL_MENTION_PATTERN` (`/gi`) and `extractMentions` do.
  - *Name and count apart:* `briefFiles` returns `name` and `more` ("+N more", null for one file); `FilesLine` (Threads cards, Mentions rows, search hits) draws the name in its own truncating span with `unicode-bidi: isolate` and the count in a `flex: none` span that never truncates, so a long name or one holding U+202E can neither hide nor reorder the count; short names look as before.
- **Alternatives:** skipping a target whose view fails (the original bug); refusing the forward when a view fails (blocks a send the person may want; the question lets them choose); asking for any `@channel` text whatever its case or id (over-asks); truncating the joined string from the middle (still one bidi run).
- **Fit:** D1597, D1618, D1620; T811, T815.
- **Status:** reversible; no migration, no access rule changed, no MCP tool added.

## D1622: MSG-K takes only small items from the ranked list

- **Date:** 2026-12-12. **Decided by:** root director (order and limit), feature director (cut).
- **Context:** v0.59.0 released MSG-I and MSG-J; weekly usage is near its limit, with room for about two hours of work.
- **Alternatives:** (a) scroll restore for the four views first: the most wanted of what is left (D1616) but wave-sized, and a cut-off would leave it half-built; (b) stop for the week: leaves cheap safety tests unwritten; (c) small items in order: the unexplained chunk growth, the guard tests ranked "now" in D1616, the phone format row, and scroll restore only if time clearly allows (chosen).
- **Reasoning:** each item can be committed green on its own, so a usage limit costs nothing already done.
- **Fit:** D1616 (ranking), D1606 (chunk room).
- **Status:** reversible.

## D1623: the smaller rules settled while building MSG-K

- **Date:** 2026-12-12. **Decided by:** implementer + director sign-off.
- **Context:** MSG-K (D1622) took the small items left on the ranked list: the Messages chunk's unexplained growth after MSG-J's review (55.78 → 57.63 KB gzip), five guard tests, the format row scrolling sideways at 390, and, as time allowed, scroll restore for Threads, Mentions, Search and Pins.
- **Decision:**
  - *Where the chunk bytes went.* Builds of b57f46f0 (55.78), 82fe36ee (56.41, MSG-J's features) and 1cff5366 (57.63) with a per-module dump: from 82fe36ee to 1cff5366 the only changes in the Messages chunk are `MessagesApp.tsx` (+310 bytes rendered) and `composerModel.ts` (+6,248: the whole module). Until then `composerModel` was a chunk of its own (with two icons), shared by the Messages chunk, RowParts and Sheets. The review fix 6c326637 made the forward dialog (ChannelDialogs, a lazy part) import `mayHoldStoredChannelMention` from it, and the bundler then folded `composerModel` into the Messages chunk. No new code was downloaded: `composerModel` was already loaded at first paint; only its chunk boundary moved. The fix: `mayHoldStoredChannelMention` (one regular expression) lives in `shared/messages.ts` beside `CHANNEL_MENTION_PATTERN`; composerModel re-exports it and the forward dialog imports it from shared code. `composerModel` is its own chunk again (1.87 KB gzip) and the Messages chunk is 56.44 KB gzip. A source test keeps the forward dialog off composerModel. No load order changed, so first keystrokes, suspension and layout are as before.
  - *Guard tests.* The lost wake is driven by intercepting hono's SSE `write` for the `: ping` frame (restored after the file), with a 700 ms tick and a 300 ms promptness bound; with the post-ping re-check removed the test fails (707 ms). "Blocked" is `users.disabled_at` (the access predicate refuses it; the session middleware does too): over HTTP every file path and the `message` attachment list answer exactly as for ids that never existed. The knowledge bound uses a new fake-model verb (`INJECT searchever:`) that asks for the knowledge tool on every call, offered or not: 3 calls, tools on the first two, `step_limit` (not a failure), tokens recorded once in `agent_runs` and in the day's ledger. The audit sweep's rule is the documented one (OPERATIONS: Messages runs are pruned with the agent audit retention), not the TODO line's assumption that they are never deleted: expired finished ones go; recent, still-running and non-`messages` `via = 'chat'` rows stay. An edit whose mention targets left saves as written and notifies nobody again; its mention records follow who the mention reaches now (none), so the person who left is listed as "not in this conversation" and the chip shows the stored label. No product code changed for a test.
  - *The format row's rule.* In a box under 480 px (the existing `msg-composer` container, and a new `msg-edit` container on the inline edit form) the row is a grid of five columns: bold, italic, strikethrough, code, link; then bulleted list, numbered list, quote, code block. Nine 44 px buttons take 228 px in two lines, which fits the 390 phone box (360 px) and the 311 px thread box at 1280 (297 px of row, 30 px buttons). The DOM and Tab order are unchanged. The loading placeholder in a narrow box is the two lines' height (62 px, 90 px with phone targets), so opening Aa grows the box once, by its final height. Wide boxes keep the single row. No "More" menu: wrapping is less code and no chunk cost.
  - *Scroll restore.* The place is kept in the history entry itself (`history.state["nook.msgViewScroll"] = { key, depth, top }`), written by `replaceState` 150 ms after scrolling settles and at once on a pointer or key press inside the view, only while the address is still the one scrolled. The key names the view (`threads`, `mentions`, `search:<query>`, `pins:<conversation>`); the depth is the shell's `mynotes.depth`. The shell copies the current state into each entry it pushes, so a copy carried into a newer entry has a larger depth and is ignored: a fresh visit starts at the top. The place is applied once, in a layout effect, when the view's first content is in, clamped to what that content reaches; after that nothing moves the view. The hook lives in `src/messages/viewScroll.ts`, loaded with the views' part.
- **Alternatives:** keep the chunk as it was and only report (rejected: the fix is one moved line and frees 1.2 KB of the budget); a "More" menu for the rarer format buttons (more code, a menu to load, an extra tap); a module-level map of places as the timeline keeps (cannot tell a Back from a fresh visit to the same view); a per-entry id written by Messages (the shell's copy would carry it into newer entries too).
- **Fit:** D1605 (chunk rules), D1606 (chunk room), D1604 (the UX review's items), D1616 (ranking), D1622 (the wave's limit).
- **Status:** reversible.

## D1624: MSG-L is review and repair only

- **Date:** 2026-12-12. **Decided by:** root director (scope), feature director.
- **Context:** MSG-K shipped in v0.60.0 without an independent review, to save usage; one Messages probe failed once in the release gate; two leftovers were reported but not written down.
- **Alternatives:** (a) build the next ranked item: no usage left for it and it would add unreviewed code on unreviewed code; (b) skip the review until next week: scroll restore writes to history state and is the riskiest part of MSG-K; (c) review, fix MEDIUM and above, steady the probe, record the leftovers (chosen).
- **Reasoning:** a wave is not done by this lane's own rule until someone else has read it.
- **Fit:** the wave process (review before done); D1622, D1623.
- **Status:** reversible.

## D1625: review fixes for MSG-K (wave MSG-L)

- **Date:** 2026-12-12. **Decided by:** feature director after independent review.
- **Context:** the independent review of MSG-K (D1624) found one MEDIUM: Back to Threads, Mentions or Search after scrolling into page 2 or later remounts the view with page 1 only; the restore clamped to the end of page 1 and dropped the place, so the user landed at the page seam. It also found a LOW in the same file: the 150 ms write checks only the href, and a dialog's sentinel entry keeps the href, so a place could be written into the sentinel. Probe P3 (T800) failed once in a full run with the person's per-minute bucket reading 1; the limiter in `server/messages/agentRuns.ts` is a sliding window with one row per bucket (`window_start`, `count`, `previous_count`), and when the probe's first two asks straddle a wall-clock minute the row rolls: `count` 1, `previous_count` 1.
- **Decision:**
  - *Pending place across pages.* `restoreStep` (pure, in `src/messages/viewScroll.ts`) decides each apply: the top (clamped as before), whether the place stays pending (short of it and the view has a next page) and whether to ask for the next page now (not while one is loading). The views pass their paging (`hasNext`, `loading`, `loadMore`; Search only while a query is shown without a failure); after each page arrives the place is re-applied, and the view only ever moves further down (an apply never lowers `scrollTop`). The reaching ends at the place, at no next page, after `RESTORE_PAGES` (5) pages asked for, or at the user's first own input inside the view (wheel, touch start, key, pointer down). Pins is one list and passes no paging.
  - *Depth check on the timed write.* The scroll captures the entry's depth (`readHistoryDepth`) as well as the href; the write is skipped when either differs (a dialog sentinel is one deeper). The header comment now says only the dialog sentinel copies state; the shell's own pushes build fresh state.
  - *The probe.* P3 pins the cap clock mid-minute (`Date.UTC(2031, 0, 3, 9, 0, 30)`; `beforeEach` resets it to real time, and the refund is keyed by the charge's own pinned time, so it agrees); every assertion is kept. A second test shows the cause on purpose: asks 100 ms either side of a minute boundary leave `count` 1 + `previous_count` 1 = 2, and the third ask is still refused `YOUR_LIMIT`, so the product rule holds across the boundary. No server change.
- **Alternatives:** load pages until the place without a bound (could load without end on a long list, and fight a user who scrolls meanwhile); keep the number of pages in the history entry and load them all before the first paint (slower first paint, a second state shape); read `count + previous_count` in the probe instead of pinning (hides the weighting the limiter actually applies); relax the probe's expectation (would hide a real regression).
- **Fit:** D1623 (the scroll restore), D1624 (MSG-L's scope), T800 (one member cannot shut agents out of a conversation).
- **Status:** reversible.
