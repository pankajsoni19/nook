# Architecture

This document describes how Nook (formerly MyNotes) is built. For using the apps see [USING.md](USING.md); for running a server see [OPERATIONS.md](OPERATIONS.md). Internal identifiers keep the original `mynotes` prefix for compatibility with existing deployments and browsers: the `mynotes.sqlite` database, the `mynotes_session` cookie, the `mynotes` container, `MYNOTES_DATA_DIR` and its `/srv/mynotes` default, `mynotes:*` localStorage keys, `mynotes.*` history-state keys, `application/x-mynotes-*` drag types, the `mynotes_` API key prefix, and the `mynotes-*` archives of the offline backup script (online backups write `nook-backup-*`).

## Runtime

One Bun process runs a Hono app that serves the built React SPA, the `/api` JSON API (with the REST tools under `/api/v1`), document uploads and content, the public pages and webhooks under `/p/` and `/api/public/`, and the `/mcp` endpoint. SQLite uses WAL mode. All note content is read and written through a storage service that validates UUIDs, uses fixed derived paths, and performs atomic file replacement. Uploaded documents use a second, UUID-only store beside the notes (see [Documents](#documents)).

Upload slots, per-resource locks (`withResourceLock`, keyed `note:<id>` and `document:<id>`), the auth rate limiter, the sweeper, the Messages stream hub and its slots, and the outgoing webhook dispatcher all live in process memory, so exactly one instance may use a data directory.

Request bodies are bounded in two layers. Bun's `maxRequestBodySize` is `max(MAX_UPLOAD_BYTES, JSON_BODY_LIMIT_BYTES, WHITEBOARD_MAX_SCENE_BYTES + 64 KiB, WHITEBOARD_IMPORT_MAX_BYTES) + 1 MiB` (`server/index.ts`), which admits uploads and whiteboard scenes and imports (each read through its own bounded reader). JSON and MCP bodies are read through `readBoundedBody`, which aborts with 413 as soon as more than 2.1 MB arrive, whether or not a `Content-Length` was sent.

## Identity and authorization

Passwords use Bun's asynchronous Argon2id implementation. A random opaque session token is stored only as a SHA-256 hash in SQLite and sent in an `HttpOnly`, `SameSite=Strict` cookie. Mutations require a same-origin request, JSON content type, and an authenticated session.

TOTP two-factor authentication is compatible with Google Authenticator (`SHA-1`, 6 digits, 30-second period). Secrets and revealable one-time recovery codes are encrypted at rest with AES-256-GCM using purpose-separated authenticated encryption and a key supplied outside the database through `.env`. Recovery-code viewing or regeneration requires password plus a fresh TOTP code. Accepted counters and recovery-code consumption are atomically persisted so credentials cannot be replayed. When TOTP is required, authenticated users without an enrolled factor can access only enrollment, session-status, and logout endpoints. Enabling or disabling a factor revokes every other session.

Database changes live in ordered files under `server/migrations`. Startup runs each pending migration in a SQLite transaction and records it in `schema_migrations` before routes are served. Released migrations are append-only. `server/migrations/index.ts` lists 001–083 and then spreads `workspaceMigrations` from `server/migrations/workspace/index.ts`, which concatenates the workspace modules' blocks (one file per module) and the later migrations in id order, so there is one ascending list: `runMigrations` refuses ids out of order and applies any id an install is missing on its own. The first table lists the early migrations one by one, the second the rest by range; the modules' sections below say more, and [OPERATIONS.md](OPERATIONS.md#upgrades) lists what each release's migrations do:

| Id | Name | Adds |
| --- | --- | --- |
| 001 | `initial` | users, sessions, folders, folder and note shares, notes with visibility, note versions, audit log |
| 002 | `folder-sharing-and-defaults` | folder visibility, one Default folder per user, note `sharing_override` |
| 003 | `totp` | encrypted TOTP secrets and accepted-counter tracking |
| 004 | `totp-recovery-codes` | encrypted one-time recovery codes |
| 005 | `mcp-api-keys` | hashed MCP API keys with prefix, name, and revocation |
| 006 | `documents` | `documents` and `document_shares`, Bin columns on documents, per-owner `upload_key` for idempotency |
| 007 | `bin` | `deleted_by`, `purge_after`, `purge_started_at` on notes and Bin indexes; backfills previously soft-deleted notes (published ones get 30 days from the upgrade, never-published ones are due at once) |
| 008 | `note_search` | `note_search_rows` and the `note_fts` FTS5 table with its cascade trigger (backfilled at boot) |
| 009 | `task_boards` | boards, members, columns, cards, comments, card attachments, and `documents.purpose` |
| 010 | `mcp_key_scopes` | `mcp_api_keys.scopes` (JSON; existing keys read `["notes:read"]`) and `notes.draft_mcp_key_id` |
| 011 | `task_dates` | `cards.due_on`, `cards.assignee_id`, and `board_columns.is_done` (backfilled for Done columns), with their indexes |
| 012 | `collections` | collections, members, rows (values JSON, revision, one-step undo), saved views, row attachment links, and the row search mapping and FTS tables (see [Collections](#collections)) |
| 013 | `calendar` | calendars, members, events (local time plus IANA zone, or dates; JSON recurrence), event links, reminders, notifications, push subscriptions, and feed tokens (see [Calendar](#calendar)) |
| 014 | `event_next_occurrence` | a cheap "anything in this range?" bound per event for the calendar range API |
| 015 | `task_card_ux` | due times with their zone, description excerpts, WIP limits, several assignees, typed relations, board tags, and card flags |
| 016 | `user_preferences` | per-user preferences: the modules a person turned off (`disabled_modules`), with a revision for compare-and-swap |
| 017 | `team_roles` | `users.role` (admin, member, viewer, guest), `blocked_by`, `block_reason`, the append-only `team_events` log, and the last-active-admin triggers; backfills the oldest enabled account as admin (see [Team](#team)). |
| 018 | `team_invites` | single-use invite links: the token's SHA-256 and a 6-character prefix, an optional email binding (`COLLATE NOCASE`), a role CHECKed to member, viewer, or guest, an expiry of at most 7 days, and `used_*` / `revoked_*`; applied after 019 and 020 on existing installs (see [Team](#team)). |
| 019 | `task_hierarchy` | the card tree (`parent_card_id`, `level`), each board's structure of levels, and sprints |
| 020 | `task_views` | the normalized column state (todo, doing, done) and saved cross-board task views |
| 021 | `agent_inbox` | proposals, routines, and routine runs (see [Inbox](#inbox)) |
| 022 | `reactions` | the generic `reactions` table (kind, target, user, emoji key), its per-user index, and the cleanup trigger on `card_comments` (Wave 20; see Tasks) |

| Ids | Adds |
| --- | --- |
| 025–044 | API keys with grants, surfaces, and team policies (025, 033), email and digests (026, 028, 035), the proposal base (027), share levels (029), whiteboards (030), the Vault (031, 037, 038), central access management (032), Google sign-in (034), integrations (036), agent chat with its audit, sharing, knowledge bases, and tool images (039–043), recognised devices (044) |
| 046–049 | attachments as Files documents: attachment links and the Attachments folder (046), the older hidden attachments converted (047), content references (048), attachment undo records (049) |
| 050–069 | analytics reports (050–053, 055, 056, 058, 059, 061–066, 068, 069: data sources and the schema catalog, reports, runs, instructions and versions, sharing, the report model, plans, doc browsing, metric catalogs, folders, favorites, owners, parameters, several docs, query suggestions, filters, lists, filter views), agents' internal keys (057), and the Files full-text index (060) |
| 073–083 | agent data sources (073), the task archive (074), vault key flag confirmations (076), task view preferences and pins (077, 078), board keys (079), card start dates (080), card activity (081), estimates (082), short ids (083) |
| 085–089 | the workspace foundation: `item_members` and `item_group_grants`, work links, item activity and comments, questions and responses, people and contacts, schedules and public links (see [Workspace modules](#workspace-modules)) |
| 090–116 | the workspace modules: Forms 090–091, Time 093–094, Goals 096–097, Standups 099–100, Contacts 102–104, Bookings 106–107, links between modules 111–112, reports over workspace data 113, Townhall 115–116 |
| 120, 122, 123 | time budget alerts, the sidebar preferences, card priority |
| 155, 160, 165 | module shares in the digest, the public Townhall setting, note comments (see [Note comments](#note-comments)) |
| 172–176 | Messages (see [Messages](#messages)) |

Ids 023, 024, 045, 054, 067, 070–072, 075, 084, 092, 095, 098, 101, 105, 108–110, 114, 117–119, 121, 124–154, 156–159, 161–164, and 166–171 are unused (some were reserved by parallel plans that took other ids), and 177–189 are reserved for Messages. Parallel work takes id blocks, so check both files before picking an id.

Notes and documents share one folder tree and one access rule. An item is readable when it is live (`deleted_at IS NULL`) and one of these holds:

1. the caller owns it;
2. it has its own sharing (`sharing_override = 1`) and its visibility is `all_users`, or a note/document share row or a group grant names the caller; or
3. it inherits (`sharing_override = 0`) and its **immediate** folder is `all_users` or shared with the caller (directly or through a group). Folder sharing does not cascade to subfolders.

Every account has a platform **team role** on `users.role` (migration 017, [Team](#team)). `requireAuth` reads it with the session on every request (no cache) and puts it on `c.get("user")`. Admins manage the team; viewers and guests only read: `roleWriteGate` (`server/team/writeGate.ts`) refuses their writes except the allowlist `ROLE_READ_ONLY_ALLOWED_WRITES`. Both roles keep their own account and security settings (sign-out, two-factor, password, Google link, devices, avatar), notification and comment read markers, push devices, reminders, preferences, email settings and mutes, and API keys (the handlers cap grants by role and refuse guests), may withdraw their own file from a host, and send reads as POST (`/api/collections/:id/query`, `/api/tasks/query`, for guests only with `assignee:me`, `/api/refs/summaries`, `/api/datasets/query`). Viewers alone may also revoke their own calendar feed links, reveal values, re-authenticate, and leave a vault in the Vault, keep private task views, reject or clear their own agent proposals, create, use, fork, and bin their own chats and cancel their runs, try a knowledge base search, and save report favorites and saved views and run a report with other parameters (param-runs). `/api/team/…` checks roles itself, and workspace modules add their own entries (`registerReadOnlyWrite`, such as guests answering a form shared with them). Every sharing level is capped by the role. A role never grants access to content.

Only owners may restore, move, rename, delete, purge, or change sharing. A note shared at Can edit lets the recipient write its draft and publish (`editableNote`, with the level from `noteLevel`); Can comment adds comments; every other recipient reads. Uploads and moves must target a folder the caller owns. Missing, forbidden, and binned items all answer 404. Recipients never see a shared folder's parent, and a document's `folder_id` is masked for them unless that folder is itself visible. The predicate lives in `server/access.ts` (notes), `server/documentAccess.ts` (documents), the `GET /api/notes` query, and `server/mcpTools.ts`.

## Draft and version state machine

```text
published ── first edit ──> draft ── publish ──> published (new immutable version)
    ^                         │
    └──── discard draft ─────┘

historical version ── restore ──> draft (never rewrites history)
```

`current.md` is a convenience mirror of the newest published version; authenticated reads use the immutable version file indexed by SQLite. `draft.md` exists only while a draft is active. All note mutations are serialized by note ID. Publishing writes the next version with exclusive-create semantics, commits version metadata with compare-and-swap state checks, then refreshes `current.md` and removes the draft. A retry can safely reuse an identical staged snapshot after interruption.

Deleting a note that was never published and whose draft is blank purges it at once. Any other deleted note, and every deleted document, goes to the Bin.

<a id="documents"></a>
## Documents

### Storage

```text
<DATA_DIR>/documents/
├── objects/<document-id>          committed bytes, 0600, no extension
└── .staging/<document-id>.part    in-flight uploads, 0600
```

That is the `local` backend. All file bytes (documents, whiteboard scenes and snapshots, profile pictures) go through `server/objectStore.ts` (`createWriter` / `open` / `remove` / `list` per namespace), whose `s3` backend (`STORAGE_BACKEND=s3`, Bun's built-in S3 client) keeps them at `<S3_PREFIX>documents/<uuid>` and `<S3_PREFIX>avatars/<uuid>` instead; SQLite and note Markdown stay in `DATA_DIR`. See docs/plan/research/2026-10-09-s3-storage.md.

The user's filename lives only in SQLite (`documents.name`), after sanitising: NFC normalisation, removal of control, bidi, and zero-width characters, trimming of edge dots and spaces, and a 255-byte limit that keeps a short extension. Paths are built only from server-generated UUIDs, confined to `DATA_DIR`, and opened with `O_NOFOLLOW`; staging files are created with `O_EXCL`. Rename and move change metadata only. Duplicate names in a folder are allowed.

### Upload pipeline

`POST /api/files?folderId=<uuid>` is the only route that accepts `multipart/form-data`; it still needs the allowed `Origin` and the `X-CSRF-Token` header.

1. Check that the target folder is owned by the caller (Default when omitted).
2. With an `Idempotency-Key` (a UUID, scoped per owner), a stored upload with the same key is replayed as 200 `idempotentReplay`; if that document is now in the Bin the answer is 409 `IDEMPOTENCY_KEY_USED`.
3. A declared `Content-Length` above `MAX_UPLOAD_BYTES` + 64 KiB is refused with 413 before reading. Chunked bodies without a length are accepted and bounded while streaming.
4. Take one of 3 per-user upload slots (429 otherwise), reserve the expected size against `USER_STORAGE_QUOTA_BYTES` (live plus binned bytes plus other in-flight reservations; 507 `QUOTA_EXCEEDED`), and check `statfs` free space against `MIN_FREE_DISK_BYTES` (507 `DISK_FULL`).
5. Stream the body through busboy into `.staging/<id>.part`, hashing with SHA-256 and keeping only the first 4100 bytes in memory. Limits: exactly one file part named `file`, no fields, at most 20 header pairs. Busboy's `parts` limit is 2 and its `fileSize` limit is `MAX_UPLOAD_BYTES + 1`, because busboy flags a part that *reaches* either limit; reaching them is treated as an extra part or an oversized file (400 or 413). Writes are awaited, so the socket is read only as fast as the disk accepts data.
6. Sniff the type, fsync, rename into `objects/`, and fsync both directories.
7. In one transaction, re-check idempotency, folder ownership, and the quota, then insert the row and audit `document.upload` (size and type, never the name). A failure removes the object; staging is discarded in `finally`.

### MIME sniffing and previews

`server/mimeSniff.ts` classifies from magic bytes only; the client's declared type is never an input.

| `preview_kind` | Detected from | Stored `mime_type` |
| --- | --- | --- |
| `image` | PNG, JPEG, GIF, WebP signatures | `image/png`, `image/jpeg`, `image/gif`, `image/webp` |
| `pdf` | `%PDF-` | `application/pdf` |
| `audio` | ID3, MPEG frame with `.mp3`, `OggS`, RIFF/WAVE, `ftyp` brand `M4A ` | `audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/mp4` |
| `video` | `ftyp` MP4 brands, EBML with `webm` | `video/mp4`, `video/webm` |
| `text` | extension `.txt .md .markdown .csv .tsv .log .json` **and** valid UTF-8 with no NUL in the sample | `text/plain; charset=utf-8` |
| `none` | anything else, including SVG, HTML, XML, scripts, Office files, archives | `application/octet-stream` |

The UI renders images in `<img>`, opens PDFs in a new top-level tab (never framed), reads text with `Range: bytes=0-1048575` into a `<pre>` as React text nodes, and uses native audio/video players. `none` is download-only. Rename never changes the kind.

### Content responses

`GET` and `HEAD /api/files/:id/content?disposition=inline|attachment` (default `attachment`) is readable by any reader of the document. Inline is honoured only when `preview_kind ≠ none`; otherwise the response is `application/octet-stream` with `attachment`. `Content-Disposition` carries an ASCII fallback with CR, LF, quotes, backslashes, and controls stripped, plus a percent-encoded UTF-8 `filename*`.

The global `secureHeaders` middleware is skipped for exactly this route, which sets its own headers on every response, including errors from earlier middleware: `Content-Security-Policy: default-src 'none'; sandbox` (inline PDF gets `default-src 'none'; frame-ancestors 'none'` so browsers can render it), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: private, no-store`. The strong `ETag` is the SHA-256.

A single `bytes` range (`a-b`, `a-`, `-n`) returns 206 with `Content-Range`; multiple ranges, other units, and malformed values return the full 200; an unsatisfiable range returns 416 with `bytes */size`; an `If-Range` that is not the current ETag returns 200. The object is opened with `O_NOFOLLOW` and its size checked with `fstat` (500 on an integrity failure, logging only the error class and id); the body streams from the file handle, which closes on end, error, or client abort. Streamed bodies are sent chunked. Downloads are not audited.

## Bin

Deleting moves a note or document to the owner's Bin: `deleted_at`, `deleted_by`, and `purge_after = deleted_at + 30 days` are set. Files, versions, and share rows are kept, and every read path (lists, content, versions, sharing, MCP) requires `deleted_at IS NULL`. Retention is a constant (`BIN_RETENTION_MS`).

```text
live ── delete ──> binned ── restore (CAS, no purge started) ──> live
                     │
                     ├── delete forever / Empty Bin / purge_after passed
                     v
                 tombstoned (purge_started_at set: unreadable, unrestorable)
                     │  remove bytes (ENOENT = success; any other error → stays here)
                     v
                 row deleted (cascades versions and shares), audited `<type>.purge`
```

Every step runs under the item's resource lock and is idempotent. Restore is a compare-and-swap that refuses rows with `purge_started_at` set (409 `PURGING`) and returns the item to its original folder if the owner still has it, otherwise to the owner's Default folder, reporting the new effective visibility. Purge audit reasons are `user`, `blank`, `retention`, or `resumed` (a purge the sweeper finished after an interruption; the original reason is not stored).

### Sweeper

`server/sweeper.ts` runs once at boot (without delaying startup) and hourly; overlapping calls share the run in flight.

1. Remove staging files older than one hour, and at boot every staging file older than the process.
2. Remove files in `objects/` older than one hour that have no `documents` row in any state. At boot, also log how many stored documents are missing or have the wrong size.
3. Per table (notes, documents): resume up to 50 tombstoned purges, then purge up to 100 items whose `purge_after` has passed, re-checking retention under the lock so an item restored and deleted again mid-run survives. The two budgets are separate, so repeatedly failing tombstones never starve due items; the rest waits for the next run.

Bin purges run even when the file sweep fails. Logs carry counts only.

- **Notifications (Wave 12):** calendar notifications and fired standalone reminders older than 30 days are removed (`sweepNotifications`).
- **Never-linked attachment uploads:** Attachments-folder files nothing links after 24 hours move to the owner's Bin, 100 per run (`server/attachments/sweep.ts`). The older task and row sweeps for `task_attachment` / `collection_attachment` uploads were removed in U8: migration 047 made those uploads Attachments-folder files.

## Search

Full-text search over notes (WAVES_7-9.md §2) uses an SQLite FTS5 table that stores its text, so `snippet()` and `highlight()` work (migration 008):

- `note_search_rows`: one row per `(note_id, kind)`, `kind` being `published` or `draft`, with the `source_checksum` of the text it was built from. `ON DELETE CASCADE` from `notes`.
- `note_fts(title, body)`: rowid = `note_search_rows.id`, tokenizer `unicode61 remove_diacritics 2` (case- and accent-folding) with prefix indexes of 2 and 3 characters. An `AFTER DELETE` trigger on `note_search_rows` removes the FTS row, so purging a note clears its index through the cascade.

**Text.** `server/search.ts` holds the pure helpers. `searchText()` projects Markdown to plain text: headings, paragraphs, link text, image alt text, table cells, and code are kept; URLs, HTML tags, and markup are dropped, as are control characters (the highlight markers are C0 controls). The title line is kept out of the body so snippets do not repeat it.

**Sync.** `server/searchIndex.ts` writes inside the same transaction as the notes change: a draft save indexes the draft (an empty one is unindexed), publish indexes the new version and removes the draft row, discarding a draft removes it, and restoring a version indexes the restored draft. The Bin changes nothing (search filters on `deleted_at`), and purge cascades. Index text always comes from `draft.md` or the version file after its checksum was verified, never from the `current.md` mirror.

**Reconcile.** At boot, after the mirror reconcile, `reconcileSearchIndex()` removes orphan FTS and mapping rows and rows whose source is gone, then reindexes every published version and draft whose row is missing or whose `source_checksum` differs from the database checksum (under the note lock), and finally runs FTS `optimize`. A file that fails its checksum is left out and counted as unreadable. Logs carry counts only. Changing `searchText()` does not trigger a rebuild by itself; delete the rows (`DELETE FROM note_search_rows`) to force one on the next boot.

**Query.** `buildFtsQuery()` never passes user input through as FTS syntax: it applies NFKC and lowercase, keeps up to 4 quoted phrases, splits the rest into up to 8 words of 2–64 letters, numbers, or combining marks, quotes each one, and joins them with spaces (implicit AND). The last word gets a prefix `*` unless the query ends in a space or punctuation. Combining marks count as word characters so Indic scripts are not split at vowel signs.

**API.** `GET /api/search` (`server/searchRoutes.ts`) joins `note_fts MATCH` to `notes` and applies the live access rule before `LIMIT`: the draft row only for its owner, and the published row only when `current_version > 0`, the caller is not the owner with a draft (who gets the draft, as `GET /api/notes/:id` does), and `readableNotePredicate` from `server/access.ts` holds. Binned notes never match. Results are ordered by `bm25(note_fts, 8.0, 1.0)` then `updated_at`, `folder_id` is masked as in `GET /api/notes`, highlights return as `{text, hit}` segments (never HTML), and scores are never returned. A per-user in-memory limiter allows 20 searches per 10 seconds. BM25 statistics are computed across every user's rows; only the order they produce is exposed.

**UI.** `src/search/` provides `useNoteSearch` (300 ms debounce, starts at 2 characters, aborts the previous request, re-runs only when notes are added, removed, or moved, not on autosave refreshes, and keeps results on screen meanwhile) and `SearchResults` (a listbox driven from the search input with `aria-activedescendant`). While a request is in flight or failed, the note list falls back to the instant title filter.

### Search everywhere

Plan of record `docs/plan/SEARCH_EVERYWHERE.md`. Every other module searches the same way: an FTS5 table kept in the transaction that writes the item (`collection_row_fts` 012, `whiteboard_fts` 030, `chat_fts` 039, `kb_chunk_fts` 042, `report_schema_fts` 050, `document_fts` 060, `forms_fts` 091, `time_entry_fts` 094, `goals_fts` 097, `checkins_fts` 100, `crm_fts` 103, `bookings_fts` 107, `message_fts` 173; report titles are a substring match), queried with the module's own access predicate inside the query, before `LIMIT`.

- **The registry.** `server/searchRegistry.ts` holds the scopes: the built-in ones (`notes`, `collections`, `whiteboards`, `reports`, `files`, `cards`, `events`, `chats`) and those modules add through `registerWorkspaceModule({ searchScopes })` (`registerSearchScope`: scope, label, module, search function, roles). `GET /api/search?scope=<scope>` runs one; `scope=all` runs every scope the caller has and returns the top hits of each, a failing scope erroring only its own section. The MCP `search_workspace` tool reads the same registry.
- **⌘K.** `src/shell/CommandPalette.tsx` matches apps, sections, recent items, and actions locally, and 250 ms after the last keystroke (two characters or more) asks `scope=all` (`src/shell/usePaletteSearch.ts`); `src/shell/paletteSearch.ts` draws one group per app, five rows each, with the snippet as plain text.
- **Previews.** Files (`server/documentSearch.ts`), notes (the search page, ⌘K and `search_notes`), whiteboards, collection rows, forms, goals, standups and contacts (contracts in [API_CONTRACTS.md](plan/API_CONTRACTS.md)) rank and check access with no snippet column, then `pageSnippets` (`server/searchSnippets.ts`) builds previews for the returned page only. FTS5's `snippet()` never sees more than 384 characters: a longer text is cut into overlapping windows that each start at least 240 characters after the last (only its first 262,144 characters: a note's indexed text is not capped), the best window for the query is picked in a private in-memory FTS5 table, and the preview comes from it, so a preview costs time in the text's length, not in its number of hits. A short text's snippet() is taken from a copy of the row in a private table too: previews never ask the main index to match (there a lookup of one row first merges every word a prefix starts, in the whole table). Messages builds its own previews.
- **The ranked query's bound.** The same searches run their ranked query through `boundedRows` (`server/searchBound.ts`): an `fts5vocab` instance table in the connection's temp schema counts the positions of the query's words in the index (each word once per place it holds in the query), reading at most one million. Within that the ranked query runs unchanged, with the same results; over it the main index is not asked to match: the search lists the newest items the person can read (its own access predicate, at most 400), runs its own query for a few of them at a time with the MATCH replaced by their rowids (every condition applied again), and matches each row's title and text in a private table, until a page is full or 250 ms after the search began, the gate included (the last batch can overrun by one row). Results are then the newest matches among the items checked, and `truncated` is true unless every readable item was checked. Stage 1 so costs at most about 0.3 s of CPU (plus one row's probe), whatever the index holds.

## Task Boards

Kanban boards (WAVES_7-9.md §3 with the director's §7 review), migration 009: `boards`, `board_members`, `board_columns`, `cards`, `card_comments`, `card_attachments`, and `documents.purpose` (`file`, `task_attachment`, `collection_attachment`). Code lives in `server/tasks/`:

- `access.ts`: `readableBoardPredicate` (owner, `all_users`, or a member row on a `selected` board; never a binned board) and the readable column and card lookups that join every id to its board.
- `service.ts`: boards, sharing, columns, and cards. `routes.ts` is a thin JSON adapter, so Wave 8 MCP tools can call the same functions.
- `boardOrder.ts`: pure ordering. The server computes `position REAL` from an anchor: the neighbours' midpoint, last + 1024 at the bottom, or half the first at the top, and renumbers the column (or the column list) to 1024, 2048, … when a gap would drop below 1e-6. Clients never send positions.
- `comments.ts`, `attachments.ts`, `bin.ts`: comments, attachment links, and the Bin adapters.
- Reactions (Wave 20, migration 022) live in `server/reactions/`: one generic `reactions` table keyed by `(target_kind, target_id, user_id, emoji)`, a code-level kind registry (`targets.ts`, v1 `card_comment`; a later module registers its own kind and cleanup trigger), the service with aggregates and the 60-a-minute limit, and the routes. The 12 emoji keys are in `shared/reactions.ts`. `comments.ts` embeds the aggregates in every comment payload.

**Roles (D38, D39).** Readers of a board create, edit, move, comment on, and bin cards and attach their own files. The owner alone renames the board, manages columns and sharing, deletes it, and purges. Non-readers get 404; readers calling an owner-only action get 403 `OWNER_ONLY`.

**Concurrency.** Every write to a board runs under `withResourceLock("board:<id>")` and re-checks access inside the lock. Card edits compare-and-swap on `revision` (409 `CARD_CHANGED` returns the current card); moves take an `afterCardId` that must be a live card in the target column, or 409 `STALE_POSITION` returns that column's order.

**Attachments.** An attachment is a Files document in its uploader's Attachments folder (`POST /api/files?attachTo=card`, or the older `?purpose=task_attachment`, which since U8 stores the same thing), counted in the quota. Linking needs a live document the caller owns (and, for a comment, the caller's own comment). `readableDocument` and `readableDocumentSummary` also admit readers of a board whose live card links the live document; lists never do. When an Attachments-folder document loses its last link anywhere (unlink, comment delete, card or board purge) it moves to its owner's Bin (D395). Until migration 047 (U8) these were hidden `purpose = 'task_attachment'` documents with no folder; 047 converted them in place.

**Bin (D41).** Deleting a card or board sets its Bin columns. A binned board is listed for its owner; a binned card for the board owner and for its deleter while they can still open the board. Restore is a compare-and-swap under the board lock: a card returns to the bottom of its column, or of the first column when that is gone, and a card on a binned board is refused with 409 `BOARD_IN_BIN`. Purge (owner, Empty Bin, or the sweeper after 30 days) tombstones and deletes the row in one transaction, since there are no bytes; cascades remove columns, cards, comments, members, and links.

**Audit.** `task.board_*`, `task.column_*`, `task.card_*`, `task.comment_*`, and `task.attachment_*` events record ids only.

## Today

`GET /api/today?tz=` (server/today/) composes **sections** from providers registered with `registerTodayProvider(name, {href, load, mcpScope?, available?})`. A provider may only call its module's own predicate or list function: `readableBoardPredicate` for tasks (live cards, columns with `is_done = 0`), `readableNotePredicate` for notes, `recentListableDocuments` (the Files list predicate, `purpose = 'file'`) for files, `listBin` for the Bin, and `storageUsage` (the quota's own sum) for storage. Each fetches at most 11 rows and returns ten plus `more`, ids and titles only. Providers run independently; one that throws errors only its own section. A module that is not installed registers nothing, so its section is absent (Calendar's `upcoming` and Collections add theirs from their own code). Requests are limited to 30 a minute per user in memory, and `tz` must be an IANA zone known to `Intl` (aliases browsers still report, such as `Asia/Calcutta`, are accepted as sent). Recipients see a shared note only once it is published, with its published title and time.

The client (src/today/) renders `TodayHome` at `/` (Home). Its section copy (`TODAY_SECTIONS` in `todaySections.ts`) is a plain list modules extend; quick actions sit under the greeting, and on a phone the apps show as tiles in the sidebar's order (the sidebar is the launcher on a computer, see [UI](#ui)). Links push their route with `mynotes.depth + 1` through `navigate`, so Back returns to Today; the Customize dialog pushes nothing and registers the history dialog guard. Hidden sections are stored in `localStorage` under `mynotes:today:hidden:<userId>`.

Migration 011 adds `cards.due_on` (a `YYYY-MM-DD` GLOB CHECK; real dates are checked by the API), `cards.assignee_id` (a board reader, checked by the API), and `board_columns.is_done` (backfilled for columns named Done), plus indexes for due, assignee, and creator lookups.

## API surface

All `/api` routes except the public ones below and the calendar feed need a session. The feed (`GET`/`HEAD` of exactly `/api/calendars/<uuid>/feed.ics`, matched by `isFeedRequest` in `server/calendar/feeds.ts`) authenticates with its own token and skips both the session and the TOTP middleware. Mutations need an allowed `Origin`, `X-CSRF-Token`, and a JSON body (except the upload). With `TOTP_POLICY=required`, a user without a factor can reach only logout and the TOTP status, setup, and enable routes. Then `roleWriteGate` refuses writes from viewers and guests, the core routes run, and the workspace modules' routes are mounted last (`mountWorkspaceModules`).

- **Public:** `GET /api/health`, `GET /api/build`, `GET /api/about`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/invite` (the invite preview, its token in the body); these six are the session and two-factor guards' skip list in `server/index.ts`
- **Session:** `GET /api/auth/me`, `POST /api/auth/logout`
- **TOTP:** `GET /api/auth/totp/status`, `POST /api/auth/totp/setup`, `POST /api/auth/totp/enable`, `DELETE /api/auth/totp`
- **Recovery codes:** `POST /api/auth/totp/recovery-codes` (view; password and fresh TOTP code), `POST /api/auth/totp/recovery-codes/regenerate`
- **MCP keys:** `GET /api/mcp/keys`, `POST /api/mcp/keys` (password plus a TOTP or recovery code when enrolled, and optional `scopes`; the plaintext key is returned once), `DELETE /api/mcp/keys/:id`
- **Users:** `GET /api/users`
- **Folders:** `GET/POST /api/folders`, `PATCH/DELETE /api/folders/:id`, `GET/PUT /api/folders/:id/sharing`
- **Notes:** `GET/POST /api/notes`, `GET/PATCH/DELETE /api/notes/:id`, `PUT/DELETE /api/notes/:id/draft`, `POST /api/notes/:id/publish`, `GET /api/notes/:id/versions`, `GET /api/notes/:id/versions/:version`, `POST /api/notes/:id/versions/:version/restore`, `GET/PUT /api/notes/:id/sharing`
- **Files:** `POST /api/files?folderId=` (multipart upload), `GET /api/files?folderId=`, `GET/PATCH/DELETE /api/files/:id`, `GET/HEAD /api/files/:id/content`, `GET/PUT /api/files/:id/sharing`
- **Files** also accept `?purpose=task_attachment` on upload (since U8: the caller's Attachments folder, as `?attachTo=card`).
- **Tasks:** `GET/POST /api/tasks/boards`, `GET/PATCH/DELETE /api/tasks/boards/:id`, `GET/PUT /api/tasks/boards/:id/sharing`, `POST /api/tasks/boards/:id/columns`, `PATCH/DELETE /api/tasks/columns/:id`, `POST /api/tasks/boards/:id/cards`, `GET/PATCH/DELETE /api/tasks/cards/:id`, `POST /api/tasks/cards/:id/move`, `GET/POST /api/tasks/cards/:id/comments`, `PATCH/DELETE /api/tasks/comments/:id`, `POST /api/tasks/cards/:id/attachments`, `DELETE /api/tasks/cards/:id/attachments/:documentId`
- **Calendar:** `GET/POST /api/calendars`, `PATCH/DELETE /api/calendars/:id`, `GET/PUT /api/calendars/:id/sharing`, `POST /api/calendars/:id/events`, `GET /api/events?from&to&tz&calendars&include=tasks`, `GET/PATCH/DELETE /api/events/:id`, `POST /api/events/:id/undo`, `POST /api/events/:id/exdates`, `POST/DELETE /api/events/:id/links`
- **Reminders and notifications:** `GET/POST /api/reminders`, `DELETE /api/reminders/:id`, `GET /api/notifications`, `POST /api/notifications/read`
- **Web Push:** `GET /api/push/config`, `GET/POST/DELETE /api/push/subscriptions`, `POST /api/push/test`
- **Calendar feeds:** `GET/POST /api/calendars/:id/feeds`, `DELETE /api/feeds/:id`, and the token-authenticated `GET /api/calendars/:id/feed.ics?token=`
- **Messages:** `/api/messages/…` for the web app (channels, direct messages, messages, threads, reactions, pins, forward, search, unread, the session stream `GET /api/messages/events`, card clicks, and webhooks; see [Messages](#messages)), the key stream `GET /api/v1/messages/events`, and the public incoming webhook `POST /api/public/messages/hooks/:token`
- **Bin:** `GET /api/bin?type=`, `POST /api/bin/:type/:id/restore`, `DELETE /api/bin/:type/:id`, `DELETE /api/bin`. `note` and `document` are core types (`server/bin.ts`) and `card` and `board` the task types (`server/binRoutes.ts`); every other type is accepted while its module registered a Bin provider (`registerBinProvider`, `server/bin.ts`): `collection`, `collection_row`, `calendar`, `event`, `vault`, `vault_environment`, `vault_secret`, `chat`, `agent`, `knowledge_base`, `report`, `report_folder`, `report_list`, `form`, `goal`, `checkin`, `contact_book`, `contact`, `company`, `deal`, `time_project`, `booking_type`, `townhall_session`, and `channel`.
- **Search:** `GET /api/search?q=&scope=notes&folder=all|shared|<uuid>&limit=20`, and every other scope of the [search registry](#search-everywhere) (`scope=all` for ⌘K)
- **Account and sharing:** `/api/preferences`, `/api/me/avatar`, `/api/me/access`, `/api/groups`, `/api/access/:kind` and `/api/items/:kind` (the Access sheet, activity, and comments of any item), `/api/links`, `/api/refs`, `/api/undo/:ticket`, `/api/attachments`, `/api/whiteboards`, `/api/reactions/:kind`, `/api/datasets` (Insights)
- **Team and admin:** `/api/team/…` (members for every role but guests; invites, groups, integrations, keys, policies, templates, activity, and the mail log for admins), `/api/workspace/settings`, `/api/admin/backups` (admins; 404 for anyone else), `/api/mail/…` (settings, mutes, digest, test)
- **Vault, Chat, Reports, Inbox:** `/api/vault/…` (its own gate, and a fresh re-authentication for protected environments), `/api/agents/…` (`/api/agents/admin/…` for admins), `/api/chats/…`, `/api/runs/:runId/events` (a run's stream), `/api/knowledge/…`, `/api/reports/…` (`/api/reports/admin/…` for admins: data sources and owner review), `/api/inbox/…`
- **Workspace modules:** `/api/forms`, `/api/time`, `/api/goals` (with `/api/goal-periods`, `/api/key-results`), `/api/checkins` (with `/api/checkin-rounds`, `/api/checkin-participation`), `/api/crm`, `/api/bookings`, `/api/townhall`, and `/api/messages`, mounted through the module router (`server/dynamicRoutes.ts`) behind every session guard
- **Public, by a token or handle in the URL:** the pages `/p/f/:token` (forms), `/p/t/:token` (townhall), `/p/book/…` (bookings), `/p/mail-stop/:token`, and `/share/c/…` (public chats), and their JSON under `/api/public/…`; `/api/mail/verify`, `/api/mail/unsubscribe`, and the Resend webhook `/api/mail/webhook` (404 without its secret); `/api/auth/password-reset/…` (request, check, complete); and Google sign-in, `GET /api/auth/google/start`, `GET /api/auth/google/callback`, `POST /api/auth/google/second-factor`, `GET` and `POST /api/auth/google/invite`, and `POST /api/auth/google/cancel` (`registerGoogleRoutes` in `server/google/routes.ts`). Linking and unlinking Google (`POST /api/auth/google/link`, `DELETE /api/auth/google`) need a session: `registerGoogleAccountRoutes` is mounted after the session, CSRF, two-factor, and role guards
- **REST:** `/api/v1/…` with a bearer key (see [Keys, grants, and REST v1](#keys-grants-and-rest-v1))
- **MCP:** `/mcp` (outside `/api`): Streamable HTTP with a `Bearer` API key, `Host` and `Origin` checks, a failed-auth rate limit, and bounded bodies. Tools are registered per key scope; see [MCP](#mcp).

Any other `/api` path returns a JSON 404. In production every other path serves the SPA's `index.html`. Request and response shapes for Files, Bin, Search, and Tasks are in [docs/plan/API_CONTRACTS.md](plan/API_CONTRACTS.md).

<a id="mcp"></a>
## MCP

`server/mcp.ts` owns keys and the transport. It checks `Host` and `Origin`, authenticates the bearer token (SHA-256 lookup; revoked keys and disabled users are refused), caps concurrent requests at 24, bounds the body, and builds a fresh `McpServer` per request with the key's context (`keyId`, owner, name, scopes) in `authInfo`.

Each request, and each tool call through `loadLiveKey`, uses the key's **effective scopes**: the stored scopes narrowed to what the holder's current team role allows (`effectiveMcpScopes` in `server/team/roles.ts`), so an admin who is demoted loses `team:read` on the next call without the key row changing.

`server/mcpTools.ts` holds the built-in tools as specs, and modules add theirs through `registerMcpTools` in `server/mcpRegistry.ts` (which `registerWorkspaceModule({ mcpTools })` calls; names are global and a duplicate throws at startup), appended to the same `mcpToolSpecs`. Each spec has a name, the scopes that allow it (any one), whether it writes, an optional daily bucket, a Zod input schema, and a handler. A different `registerMcpTools`, in `server/mcpTools.ts`, registers on each request's `McpServer` only the specs the key's scopes allow (a vault key gets the vault tools only). `runTool` wraps every handler: it reloads the key from the database and re-checks the scope, charges the per-key limits in `server/mcpRateLimit.ts` (all buckets or none), validates the arguments, and maps `McpToolError` to `isError` results with `{error, code}`. The scope vocabulary and the write-implies-read rule are pure functions in `server/mcpScopes.ts`, mirrored for Settings in `src/mcpPermissions.ts`.

Tools reuse the HTTP services as the key's owner:

- notes: `readableNote`/`ownedNote`, `listReadableFolders`, and `searchPublishedNotes` (published rows only, plain snippets);
- draft writes: `createDraftNote` and `writeDraftLocked` in `server/noteDrafts.ts`, the same revision CAS, title derivation, and same-transaction index sync as `PUT /api/notes/:id/draft`, under the note lock;
- files: the Files list predicate (`listReadableDocuments`, `listableDocument*`), never `readableDocument*`, which later modules widen for attachments.

An MCP write sets `notes.draft_mcp_key_id`; publish, discard, and restore-to-draft clear it. The editor shows "Draft by <key>" from `draftMcpKeyName`, and the list from `draft_mcp_key_name`. Leaving a note auto-publishes only when the user typed in it this session and no MCP key wrote the draft (`shouldAutoPublish` in `src/noteFinalization.ts`), so an agent's draft always waits for an explicit Publish. Publish sends the draft revision the editor last saw; a newer revision (409 `DRAFT_CHANGED`) reloads the note instead of publishing it.

Module tools live next to their module: `server/tasks/mcpTools.ts`, `server/calendar/mcpTools.ts`, `server/collections/mcpTools.ts`, and `server/today/mcpTools.ts`. Task tools validate with the `/api/tasks` route schemas, call the same service functions as the routes, map `TaskError` to `{error, code}` (`NOT_FOUND`, `STALE_POSITION`, `LIMIT_REACHED`, …), and run inside `withAuditContext({via: "mcp", keyId})` (`server/db.ts`), which merges those fields into the services' usual `task.*` audit events. Calendar and collection tools work the same way: they validate with the route schemas, pass the key id to `createEvent`/`patchEvent`/`createReminder` and `createRow`/`patchRow` (which set `updated_via_key_id` and `created_via_key_id`), and map `CalendarError`/`ReminderError` and `CollectionError` to `READ_ONLY`, `EVENT_CHANGED`, `ROW_CHANGED`, and the other codes. Collection tools translate between field names and ids and between option labels and ids at the edge, so agents never handle `f_…` ids unless they want to. Daily buckets: `create_note`, `task_write`, `event_write`, `reminder_write`, and `row_write`, per key and per user. Today sections declare the module scope `get_today` needs through `mcpScope` on their provider.

To add a module's tools (the later scopes in `docs/plan/WAVES_10-12.md`): add its scope pair to `MCP_SCOPES` and `IMPLIED_READ_SCOPE` if it is new, write specs with `defineTool` from `server/mcpToolKit.ts` in the module, and register them (a workspace module through its `mcpTools`; a core module by spreading them into `mcpToolSpecs`). Writes set `write: true` (and a `dailyBucket` when capped), audit `{via: "mcp", keyId}`, use revision CAS, and never delete.

### Keys, grants, and REST v1

Keys live in `mcp_api_keys` (`server/apiKeys.ts`, routes `/api/keys` with the older alias `/api/mcp/keys`). A general key (`mynotes_…`) has scopes (`<module>:read` / `<module>:write`, `server/mcpScopes.ts`), optional **grants** that narrow it to chosen items (`api_key_grants`; `server/keyGrants.ts` holds the vocabulary, `server/keyResources.ts` resolves an item to the containers it sits in and builds the SQL filter applied before `LIMIT`, `keyReach` / `reachFilter`), **surfaces** (MCP, REST, or both), an optional expiry and IP allowlist, and the team **policies** checked on every call (`server/team/policies.ts`: lifetimes, keys per person, which roles may use each surface, which modules each role's keys may use). A vault key (`nkv_…`) holds vault grants only and works only on the vault's tools and `/api/v1/vault/*`. Integrations (service accounts, migration 036) own keys that act as themselves.

`server/restV1.ts` (`registerRestV1`) serves `/api/v1` before the session guards, from the same registry: `GET /api/v1/tools` lists the tools the key sees with their JSON schemas, `POST /api/v1/tools/:name` runs one through the same `runTool` as MCP (surface `rest`), and `GET /api/v1/me` shows the key's permissions and limits; `/api/v1/agents/*` runs agents (a key with the `agents:run` scope, for the agents its grant covers), `/api/v1/messages/events` streams the Messages feed, and `/api/v1/vault/*` serves vault keys. It takes a bearer key only (never a cookie; a key in the URL is refused with 400 `KEY_IN_URL`), answers no CORS, and counts its limits per surface (`server/mcpRateLimit.ts`).

## Collections

Typed tables (WAVES_10-12.md §3), in `server/collections/` with routes under `/api/collections` (API_CONTRACTS.md § Collections). Migration 012 adds:

| Table | Holds |
| --- | --- |
| `collections` | owner, name, icon, `schema_json` (≤ 64 KiB) and `schema_version`, `visibility` and one audience `share_role` (`viewer`/`editor`), Bin columns |
| `collection_members` | recipients of a `selected` collection |
| `collection_rows` | `values_json` keyed by field id (≤ 16 KiB), `position`, `revision`, and the one-step undo pair `prev_values_json`/`prev_revision`; `updated_via_key_id` marks the last change as made through an MCP key (shown as "Changed by <key>" with Undo in the row panel); Bin columns |
| `collection_views` | saved views: name and `config_json` (sort, filters, hidden fields; ≤ 8 KiB) |
| `collection_row_attachments` | `(row_id, document_id, field_id, linked_by)` links to documents |
| `collection_row_search`, `collection_row_fts` | the row search index (below) |

**Modules.** `schema.ts` is pure: strict zod field input (no prototype keys), server-generated ids (`f_` + 8, `o_` + 6), the allowed type changes (text ↔ url, select → multi_select), strict value validation for writes, and lenient `readValues` for reads, which projects stored values onto the current schema so removed fields and options read as empty and drop out on the next write. `templates.ts` holds the five built-in templates as static data. `access.ts` holds `readableCollectionPredicate` and `editableCollectionPredicate` and joins every path id (row, view) to its collection. `service.ts` holds every operation (routes are thin adapters, and the MCP tools in `mcpTools.ts` call the same functions); writes run under the `collection:<id>` resource lock and audit ids and counts only. `bin.ts` registers collections and rows as Bin providers (`registerBinProvider` in `server/bin.ts`), `search.ts` the index, `csv.ts` the in-house RFC 4180 parser and writer, `importExport.ts` import and export, and the never-linked attachment sweep, rows' files included, is `server/attachments/sweep.ts`.

**Query builder.** `query.ts` compiles `{ sort ≤ 3, filters ≤ 10, q }` against the schema: each field type has an enumerated operator list, field ids must exist in the schema (strict for requests, lenient for saved views whose fields were removed since), and every value and JSON path is bound (`json_extract(r.values_json, ?)` with `$.f_…`). Wrong JSON types never match comparisons and sort with the empty values. Paging is an opaque offset cursor bound to a hash of the spec and to `schema_version` (409 `SCHEMA_CHANGED` after a field change). There are no generated columns; the 10,000-row cap bounds a scan.

**Concurrency.** Row writes use a compare-and-swap on `revision` (409 `ROW_CHANGED` with the current row). A patch keeps the previous values for one undo. Schema changes use a CAS on `schema_version`; rows are never rewritten.

**Attachments.** Row uploads are Files documents in the uploader's Attachments folder (`?attachTo=row`, or the older `?purpose=collection_attachment`, which since U8 stores the same thing; migration 047 converted the hidden ones made before 0.35.0). `readableDocument*` (only) also admits readers of a live row in a live collection that links the document, so unsharing, binning, and unlinking take effect at once. Losing the last link anywhere, or 24 hours without any link, moves such an upload to its owner's Bin.

**Search index.** `collection_row_search` maps an FTS rowid to a row with the `source_revision` and `schema_version` it was built from (`ON DELETE CASCADE` from rows; a trigger removes the FTS row). The title is the primary field and the body the other text, url, number, and date values and option labels; note titles and file names are never indexed. Rows are indexed in the transaction that writes them, a schema change reindexes its collection in the schema transaction, and boot runs `reconcileCollectionSearchIndex()` after the notes reconcile to rebuild missing or stale entries and drop orphans. `GET /api/search?scope=collections` applies the collection access rule inside the query, before `LIMIT`, and returns segments as notes search does.

**Bin.** Collections are listed for their owner; rows for the collection owner and their deleter, who may restore while they can still edit (a row in a binned collection returns `PARENT_IN_BIN`). Only the owner purges. A purge is one SQLite transaction; the sweeper and Empty Bin include both types.

## Calendar

Calendars, events, reminders, notifications, and Web Push (WAVES_10-12.md §4), in `server/calendar/` with routes under `/api/calendars`, `/api/events`, `/api/reminders`, `/api/notifications`, and `/api/push` (API_CONTRACTS.md § Calendar). Migration 013 adds `calendars` and `calendar_members` (one audience `share_role`), `events` (Bin columns, revision, one-step undo), `event_links`, `reminders`, `notifications`, `push_subscriptions`, and `calendar_feeds`.

**Modules.** `recurrence.ts` is the pure zoned-time and recurrence expander. `access.ts` holds the readable, editable, and writer predicates. `service.ts` holds calendars, events, occurrence ranges, and `listUpcoming` (Today's `upcoming` section, registered in `server/today/providers.ts` with `mcpScope: "calendar:read"`). `ics.ts` is the pure RFC 5545 writer (escaping, 75-octet folding, `RRULE`/`EXDATE`), and `feeds.ts` the feed tokens, their routes, the per-token hourly limit, and `isFeedRequest`. `mcpTools.ts` holds the calendar MCP tools. `links.ts` resolves link targets per viewer through each module's own check (`readableNote`, `readableCard`, `readableRow`). `tasksOverlay.ts` lists due cards for `include=tasks` with `readableBoardPredicate`. `calendarBin.ts` registers calendars and events as Bin providers (`registerBinProvider`, like Collections). `reminders.ts` schedules reminders and runs the dispatcher (a 30 s `unref` single-flight tick started after the sweeper) that writes notifications; `push.ts` keeps VAPID keys under the data directory (created by `initPush()` at boot; a failure leaves reminders in-app only) and sends payload-less pushes to allowed push-service hosts.

**Feeds.** A feed token (`nookfeed_` + 32 random bytes, base64url) is stored in `calendar_feeds` as its SHA-256 hash with a 13-character prefix for display, per (calendar, creator, `busy|full`), at most 5 live per user per calendar. A fetch looks the hash up, re-checks the creator (enabled, on the allowlist) and `readableCalendar` for them, writes `last_used_at` at most every 10 minutes, and renders at most 5000 events; any failure is one uniform 404. The per-token 60-an-hour window is in memory, keyed by the hash. The token never reaches logs or the audit log.

**Client.** `src/calendar/` (agenda, month, event sheet and view, calendars dialog, and the Feed dialog `FeedDialog.tsx`), `src/calendarRoute.ts` and `src/calendarNavigation.ts` (routes and history hints), and `src/notifications/` (the bell `NotificationBell.tsx`, which each page header shows through `src/shell/PageHeader.tsx`, `/notifications`, and the Settings → Notifications device switch). `public/sw.js` is the service worker, served with `Cache-Control: no-cache`; sign-out calls `forgetThisDevice()` to drop this browser's subscription.

<a id="team"></a>
## Team

Accounts, roles, and blocking (Wave 14; plan of record `docs/plan/research/2026-09-26-team-module.md`), in `server/team/` with routes under `/api/team` (API_CONTRACTS.md § Team):

- `roles.ts` is pure: the four roles, the roles an admin can assign (`SELECTABLE_ROLES`, all four), `can(role, capability)`, `mcpScopesForRole`, and `effectiveMcpScopes`. `src/team/teamRoles.ts` mirrors it for the client.
- `service.ts` lists members (admins get account metadata; everyone else names, roles, and status), reads the activity log, and runs every write in one transaction: role changes with a compare-and-swap on the expected role, blocks, unblocks, and sign-out-everywhere. Each write records one `team_events` row and one `audit_log` row with ids and roles only. The service refuses to leave no active admin (`LAST_ADMIN`), and the migration's triggers refuse it in SQL too.
- `routes.ts` answers guests with 404, refuses writes from non-admins (403), rate-limits admins to 30 writes a minute, and asks for the password (plus a fresh second factor when enabled, `server/reauth.ts`) before granting or removing admin or blocking an admin.
- `mcpTools.ts` holds the read-only `team:read` tools.
- `invites.ts` (Wave 18) creates, lists, revokes, and claims invites. A link is `/register#invite=<token>`: the token is in the fragment, read and stripped by `src/auth/inviteLink.ts`, and posted in JSON bodies only. The register handler in `server/index.ts` checks the invite (creator still an active admin) before the account lookup and claims it with one guarded UPDATE in the user-insert transaction. Dead invites are swept after 90 days. `inviteEmail.ts` is the invite message for `server/mail.ts`, the generic Resend wrapper (rate limits, a 10 s timeout, hashed-recipient logs, a test transport).
- `server/team-admin.ts` is the host CLI (`list`, `set-role`, `unblock`) for lockouts; it calls the same service with no actor and `via = 'cli'`.

**Block** reuses `users.disabled_at`, which every session, MCP, feed, picker, and assignee check already honours. The block transaction also deletes the account's sessions and push subscriptions. Sign-in answers 403 `ACCOUNT_BLOCKED` only after the right password; the document upload commit re-checks the owner inside its transaction; the reminders dispatcher skips blocked accounts. The first account registered on an empty database is made admin inside the register transaction.

The client (`src/team/`) is Team's part of the Settings hub (Wave 37, `src/settings/`): `TeamSection` renders Members (a list at `/settings/team/members` beside a member page at `/settings/team/members/:userId`) and each admin section at `/settings/team/<section>`; the old `/team/…` URLs parse to the same routes and are rewritten in place. The role picker is the shared 13A `src/ui/Select.tsx` (a listbox popup on desktop, a bottom sheet at phone width, keyboard and type-ahead; D91), and every confirmation registers through `src/ui/useHistoryDialogGuard.ts`, which wraps the dialog guard in `src/historyDialogs.ts`. Team is a row in Settings → Modules: off hides Team in the Settings nav and redirects Team routes Home for members and viewers, guests never see the row, and admins keep Team in the Settings nav, whose routes pass the gate for them. Since Wave 38 the account row has no Team button (and no Bin button): Team and the Bin are reached from the Settings nav.

## Whiteboards

Whiteboards on Files (Wave 23; plan of record `docs/plan/research/2026-09-28-whiteboard-module.md`), in `server/whiteboards/` with routes under `/api/whiteboards` (API_CONTRACTS.md § Whiteboards):

- A board is a `documents` row (`purpose = 'file'`, `application/vnd.excalidraw+json`, `preview_kind = 'none'`, a `.excalidraw` name) plus a `whiteboards` row (migration 030) with the revision, the current scene object, counts, and the owner's thumbnail. Access, sharing, rename, move, the Bin, and quota are the Files ones: `readableDocumentPredicate` in `server/documentAccess.ts` to read, the owner to write.
- `shared/whiteboardScene.ts` is the pure, bounded scene validator both sides run; its output is canonical JSON. `service.ts` creates boards, reads scenes (re-reading once across a concurrent save), saves with the revision CAS and a copy-on-write object per save (`writeObject` in `server/documentStorage.ts`, through the object store: locally staging, fsync, rename; on S3 an upload to a fresh key), and stores thumbnails. `search.ts` keeps `whiteboard_search` and `whiteboard_fts` in the save transaction; `mcpTools.ts` holds the three MCP tools.
- The object lifecycle reaches into Files: the content route serves `whiteboards.object_id`, the sweeper's `hasDocumentRow` and the boot integrity check know scene and snapshot objects, and purge removes them before the rows cascade.
- Client: `src/whiteboards/`. The list (`WhiteboardsApp.tsx`) and the canvas (`WhiteboardCanvas.tsx`, Excalidraw 0.18.1) are separate lazy chunks, so the main bundle does not carry them. `autosave.ts` is the pure save state machine, `pendingStore.ts` the IndexedDB pending copy, `historyGuard.ts` the pure helpers between Excalidraw, saves, and history. The canvas watches Excalidraw's overlays in the DOM and closes them on Back through the shared dialog guard. `vite.config.ts` copies Excalidraw's fonts to `dist/excalidraw/fonts/`, rewrites its esm.sh font fallback to the same origin, and turns off its copy-as-SVG action, so the CSP stays as it is.

<a id="vault"></a>
## Vault

Team secrets per environment (plan of record `docs/plan/research/2026-09-28-password-vault-module.md`), in `server/vault/` with routes under `/api/vault` and the client in `src/vault/`; migrations 031, 037, 038, and 076.

- **Encryption.** `crypto.ts`: there is no user unlock and no passphrase. A server key-encryption key (`VAULT_ENCRYPTION_KEY` or `VAULT_ENCRYPTION_KEY_FILE`, 32 bytes) wraps one random data key per vault and generation (`vault_keys.wrapped_dek`); values are AES-256-GCM envelopes whose associated data binds each to its vault, secret, environment, and version. Only `access.ts` mints the grant that decrypts. Without the key the module answers 503 `VAULT_DISABLED` and the page says how to set it. Data keys rotate in batches (`rotation.ts`); the key-encryption key rotates with `bun server/vault-admin.ts rotate-kek`.
- **Structure.** A vault holds environments and secrets; a secret has a value per environment with its version history (`vault_values`, `vault_value_versions`).
- **Access.** `members.ts`: people and groups get read, write, or admin per environment, capped by the team role; admins get no implicit access, and integrations are never members. A protected environment needs a fresh confirmation (`/api/vault/reauth`, password and code or Google) within the last 15 minutes (`REAUTH_WINDOW_MS`, `sessions.vault_reauth_at`).
- **Keys.** `nkv_` vault keys reach only the environments their grants name, over `/api/v1/vault/*` (`rest.ts`) and the vault's MCP tools (`mcpTools.ts`).
- **Audit and Bin.** `vault_events` is append-only, with ids and counts only (`events.ts`, the Activity view). `bin.ts` registers the `vault`, `vault_environment`, and `vault_secret` Bin types.

<a id="chat-and-agents"></a>
## Chat and agents

Chats with agents (plan of record `docs/plan/research/2026-09-30-agentic-chat-module.md`), in `server/agents/` and `server/knowledge/` with routes under `/api/agents`, `/api/chats`, `/api/runs`, and `/api/knowledge`; the client is `src/chat/` and Settings → Agents, Knowledge, and AI. Migrations 039–043 and 073. Nothing works until the server has `AGENT_SECRETS_KEY`.

- **Providers.** `providers.ts`: at most five OpenAI-compatible endpoints an admin adds, one of them the default, each with an adapter in `providerKinds/` (`openai`, `anthropic`, `voyage`, and `local`, the embedding model built into Nook). Their API keys are write-only, sealed with AES-256-GCM under `AGENT_SECRETS_KEY` by `secrets.ts`, which also seals tool server credentials and report data source passwords. The model loop (`loop.ts`) is a plain streamed `fetch` to Chat Completions, with no SDK.
- **Egress.** Every outbound call (models, tool servers, tool images, ClickHouse, Messages' outgoing webhooks) goes through `egress.ts` `egressFetch`: https only (http only for hosts in `AGENT_ALLOWED_PRIVATE_HOSTS`), private addresses refused unless listed, the connection pinned to the checked address, no redirects, never this Nook, size and time caps, and no cookies.
- **Tools.** `tools.ts`: Nook's own tools (`nook__*`, run through the person's linked key or an internal key, never with the agent owner's access), MCP tool servers an admin configures with a policy per tool (Auto, Asks first, Off), `search_knowledge` over knowledge bases, and the data-source tools. A workspace module says which of its tools agents may call (`agentTools`).
- **Data-source tools.** `dataSources.ts`: `search_schema`, `describe_tables`, `sample_rows`, `estimate`, and `run_sql` (one guarded SELECT through the report runner, at most 1,000 rows kept and 50 shown to the model), on data sources an admin opened to agents (`report_datasources.agent_use`), in chats only, run as the person chatting.
- **Runs.** `runs.ts` `startChatRun`: one `agent_runs` row per answer and an in-memory event ring (`stream.ts`), streamed over Server-Sent Events from `GET /api/runs/:runId/events?after=`, with cancel and confirm (for a tool that asks first) beside it. Keys run agents over `/api/v1/agents/*` and MCP with the `agents:run` scope; those runs go to the owner's Audit log (`audit.ts`, migration 040).
- **Budgets.** Run slots (`RUN_SLOTS` in `shared/agents.ts`: 4 for the instance, 2 per person, 2 per key, 1 per chat), daily token budgets per person, per key, and for the instance (500,000, 200,000, and unlimited by default, set in Settings → AI; over them a run ends with `BUDGET_EXCEEDED`), and per-key run limits (`limits.ts`). Usage is counted per day (`agent_usage_daily`), never with content.
- **Who.** Admins manage providers, tool servers, and the policy (`/api/agents/admin/…`); the policy says which roles create agents (admins and members by default) and chat (admins, members, and viewers); guests never. Agents and chats are shared through the Access sheet (`sharing.ts`); admins get nothing extra. Bin types `chat`, `agent`, and `knowledge_base`.

<a id="analytics-reports"></a>
## Analytics reports

Reports over ClickHouse or Nook's own data (plan of record `docs/plan/WAVES_45-48_REPORTS.md`; owners and folders in `docs/plan/REPORTS_ORG.md`), in `server/reports/` with routes under `/api/reports` (API_CONTRACTS.md § Analytics reports); migrations 050–069 (above) and 113:

- **Data sources.** `datasources.ts`: admin-configured ClickHouse endpoints (`/api/reports/admin/datasources`, Settings → Report data sources); the password sealed by `server/agents/secrets.ts` (owner `datasource`, under `AGENT_SECRETS_KEY`); Test connection; the table allowlist and its preview (`allowlist.ts`, the pure glob matcher and the RE2 form used inside ClickHouse). A report's source is a data source or **This workspace** (`workspaceSource.ts`, migration 113), which queries the [workspace modules'](#workspace-modules) datasets with the reader's access.
- `clickhouse.ts`: one POST per statement through `server/agents/egress.ts` `egressFetch`, `JSONCompact`, Basic auth, a `nook-…` query id, and the per-query settings that cap time, rows, memory, reads, and threads (`readonly=2`).
- `sqlGuard.ts` (pure) classifies a statement as select or metadata and refuses anything ambiguous; `runner.ts` checks what the lexer sees against the allowlist, asks `EXPLAIN QUERY TREE` for the authoritative list of tables, wraps selects with `LIMIT max+1`, filters metadata rows, and limits queries per person and per server.
- `schemaCatalog.ts`: the cached layout of allowlisted tables in `report_schema_tables` with the FTS5 `report_schema_fts`, synced in two bulk reads (or SHOW/DESCRIBE), on save, on Re-sync, daily from the sweeper, and per table on a lookup miss; `schemaTools.ts` holds the schema tools the generation agent and chat agents use.
- **Generation and runs.** The model writes a report from its docs (`generate.ts`, `planner.ts`; these runs are `agent_runs` rows with `via = 'reports'`, migration 051); refreshes run by hand or on a schedule (`scheduler.ts`: a one-minute tick, at most two scheduled refreshes at once, a schedule turned off after five failures in a row), and `runHistory.ts` lists them for owners.
- **Access and owners.** `access.ts`: a report has one or more owners (`report_owners`, `owners.ts`; the last owner cannot be removed) and readers through sharing at view or comment (`readableReportSql`, `reportLevel`); changes, runs, the console, sharing, and the Bin are for owners (`ownedReport`). Guests have no Reports. `ownerReview.ts` (`GET /api/reports/admin/owner-review`) lists for admins the reports nobody can manage and those they cannot open, titles and owners only.
- Also `folders.ts` and `lists.ts` (the Reports nav), `params.ts` (filters), `versions.ts`, `bin.ts` with `folderBin.ts` and `listBin.ts` (Bin types `report`, `report_folder`, `report_list`), `search.ts` (titles), and `mcpTools.ts`.

Client: `src/reports/` (lazy chunk): `ReportsApp.tsx` routes between `ReportsHome.tsx` (`/reports`) and `ReportPage.tsx` (`/reports/:id`, the SQL console and the `SchemaBrowser.tsx` sheet); `src/reportsRoute.ts` has the Back rules; `src/settings/ReportDataSources.tsx` is Settings → Report data sources (admins, `/settings/datasources`); `src/settings/ReportOwnerReview.tsx` is Settings → Report owners (admins, `/settings/report-owners`). Sheets use `useHistoryDialogGuard`, so Back closes them first.

<a id="inbox"></a>
## Inbox

Changes agents propose instead of making (plan of record `docs/plan/research/2026-09-28-agent-inbox-routines.md`), in `server/inbox/` with routes under `/api/inbox` and the client in `src/inbox/` (`/inbox`, `/inbox/history`, `/inbox/routines`); migrations 021 and 027.

- **Proposals.** A key submits one through the inbox tools (`mcpTools.ts`: submit, list its own, withdraw; a key can never approve), and only the key's owner reviews it. Approving runs the kind's write tool as the approver inside `{via: "proposal"}` (`service.ts`, `kinds.ts`): pending → applying → applied or failed, or pending → rejected, expired, superseded, or withdrawn. Note drafts a key writes (`noteDraftProposals.ts`), chat agents' Nook writes unless direct writes are allowed, and the workspace modules' tools (`toolProposals.ts`, `proposalKinds`) feed it too.
- **Routines** (`routines.ts`) are stored prompts on schedules that an outside agent polls and runs; Nook never runs them itself, and the proposals of a run carry it.
- New proposals reach the bell, Today's **Proposals awaiting you**, push when turned on, and the digest, by key name and count only.

<a id="workspace-modules"></a>
## Workspace modules

The module framework (plan of record `docs/plan/WORKSPACE_MODULES.md`). Forms, Time, Goals, Standups (`checkins`), Contacts (`crm`), Bookings, Townhall, and Messages are each one `registerWorkspaceModule({...})` call in `server/<module>/index.ts`, loaded by `server/workspaceModules.ts` (`WORKSPACE_MODULE_IDS` in `shared/workspaceModules.ts`; `src/workspaceModules/` registers the client side). The definition (`WorkspaceModuleDef` in `server/workspaceRegistry.ts`) hands each part to its registry, so a module edits no shared file; a second registration of an id throws.

- **Routes.** `routes` are served under `/api/` behind every session, CSRF, two-factor, and role-write guard through one dispatcher (`server/dynamicRoutes.ts`); `registerWorkspaceModule`'s module router (`server/workspaceRegistry.ts`) refuses paths outside `/api/` and under `/api/public/`; `publicRoutes` serve `/p/…` pages and `/api/public/…` JSON before the session guards, behind strict public headers (`server/public/`).
- **Access containers.** A module's top item (a form, a time project, a goal, a standup, a contact book, a booking type, a townhall session) is an access container (`registerAccessContainer` in `server/access/workspaceItems.ts`): an owner, a visibility (`selected` or `all_users`) with an audience level, and members in `item_members` (view, comment, edit, manage) and groups in `item_group_grants` (migration 085). `readableContainerSql` and `itemLevel` compute a person's level, capped by the team role, and the generic Access sheet routes (`/api/access/:kind`) read and write it. `itemKinds` anchor every item to its container, so links, comments, activity, and key grants resolve through it.
- **Key reach.** A module's scopes are `<module>:read` and `<module>:write`, and a key's grants may name containers (`server/keyGrants.ts`, `server/keyResources.ts`): a tool's query applies `reachFilter` before `LIMIT`, and a person can only grant a container they can reach (`containerReachable`).
- **Everything else.** `mcpTools` (MCP, REST v1, and chat agents within `agentTools`), `searchScopes` (⌘K and `GET /api/search`), `binProviders` (the module's Bin types), `todayProviders`, `scheduleHandlers` (the shared schedules of migration 089), `proposalKinds` (the Inbox), `mailTemplates` and `digestSections`, `progressSources` (goals fed by other modules), `workKinds` (links between items), and `undoKinds`.
- **Insights.** `datasets` register `DatasetDef`s (`server/datasets/registry.ts`): columns, a `from`, and a per-viewer `scope` row predicate that is always ANDed in; `POST /api/datasets/query` compiles structured queries only, never SQL from the client. `src/ui/insights/Insights.tsx` draws tiles, charts (each with **Show as a table**), and a table, and each module adds its Insights section in `src/<module>/sections.ts`. Reports' This workspace source reads the same datasets.
- **Messages** registers through the same call (routes, public routes, MCP and agent tools, item kinds, the `channel` Bin type, mail templates, search scopes) but has no access container (its own `channel_members` and `server/messages/access.ts`) and no datasets, so no Insights; see [Messages](#messages).

<a id="backups"></a>
## Backups

Online backups, restore drills, and Litestream (runbook in [OPERATIONS.md](OPERATIONS.md#backup-and-restore)), in `server/backup/` with no migration; settings come from `.env` (`server/backup/settings.ts`).

- **Archive.** `archive.ts`: a gzipped tar of `DATA_DIR` with a `VACUUM INTO` snapshot of the database as `mynotes.sqlite` and a `nook-backup.json` manifest with each file's SHA-256, named `nook-backup-<time>-<6 hex>.tar.gz`; the older offline `mynotes-<time>.tar.gz` archives are still read. `job.ts` runs one at a time on `BACKUP_INTERVAL` (a one-minute tick, `startBackupScheduler` in `service.ts`), `stores.ts` writes to the local folder, S3, or both and keeps the newest `BACKUP_KEEP` in each, and `objects.ts` adds the bucket's files with `BACKUP_S3_OBJECTS=copy`. After `BACKUP_ALERT_AFTER` failed runs in a row every admin gets a notice.
- **Restore drill.** `drill.ts` restores the newest archive into a scratch folder, checks it (integrity check, a read-only migration check, row counts, missing files), and removes it, by hand or on `BACKUP_DRILL_INTERVAL`.
- **Litestream.** `server/litestream.ts` writes Litestream's settings; with `LITESTREAM_ENABLED=true`, an S3 bucket (`STORAGE_BACKEND=s3`, `S3_BUCKET`, or `BACKUP_S3_BUCKET`), and the `litestream` binary in the image, the image's start script (`scripts/nook-start.sh`) runs Nook under `litestream replicate -exec` (otherwise it starts Nook alone), for point-in-time restores of the database.
- **Where it shows.** Settings → Backups (`src/settings/Backups.tsx`, admins) over `GET /api/admin/backups`, `POST /api/admin/backups/run`, and `POST /api/admin/backups/drill` (404 for anyone else); on the host, `server/backup-admin.ts` (`backup`, `list`, `status`, `restore-drill`, `restore`) and `scripts/backup.sh` for offline archives.

## Note comments

Threaded comments on notes (plan of record `docs/plan/NOTE_COMMENTS.md`), in `server/notes/comments.ts` with routes in `server/notes/commentRoutes.ts` and MCP tools in `server/notes/mcpCommentTools.ts`. A thread is a root row of the generic `item_comments` table (`item_kind = 'note'`) and its replies, written through the shared `addComment`, so mentions, notifications, mail, files, reactions, and Undo are the ones every other comment uses. Migration 165 adds what notes need beyond that:

- `note_comment_threads`: the anchor (the quoted text with a little context before and after) and the resolved state, keyed by the root comment's id. A root without a row is an open thread on the whole note.
- `note_comment_reads`: one person's "read up to" time per note, for the unread count on **Comments**.
- **Can comment**: `note_shares.level` and `folder_shares.level` widen to `view`, `comment`, `edit`, and `notes.share_role` / `folders.share_role` hold the level of the "everyone signed in" audience (`view` or `comment`).

Access is computed again on every call: anyone who can read the note reads its threads; `comment` and up (with a team role that writes content) start and reply; the thread's author, `edit` and up, or the owner resolve and reopen. A missing, binned, or unreadable note and a thread of another note are the same 404. Anchors are matched against the text the reader sees (`shared/noteAnchors.ts`): editors and the owner see the draft, readers the published note, and `server/notes/publishedAnchors.ts` sends a reader the quote (and its context) only as far as the published text holds it, so text that exists only in a draft never reaches them or a key. Comments are not part of versions; a binned note hides them, and a purge removes them with the note. The client is `src/notes/comments/` (the panel, its model, and the thread links).

## Emoji

Emoji are plain text everywhere; there is no server part and no migration (plan of record `docs/plan/EMOJI.md`). `scripts/buildEmojiCatalog.ts` builds `src/ui/emojiCatalog.json` from the pinned `emojibase-data` devDependency (up to Emoji 15.0, with GitHub's shortcodes, emojibase's names, and Slack-style aliases); `--check` fails when the committed file is stale. The catalog is a lazy chunk (`src/ui/emojiData.ts` loads `emojiRuntime.ts` on first use), so the main bundle does not carry it.

- `src/ui/emojiTrigger.ts` is the pure rule for where a `:shortcode` starts (never inside code, `10:30`, or a URL), shared by the rich editor (`src/editor/emoji.tsx`) and every textarea (`src/ui/emojiTextarea.tsx`, which `MentionTextarea` uses, so comment boxes and Messages' boxes have it).
- The picker (`src/ui/emojiPickerLazy.tsx`) is another lazy chunk. Skin tone and Recently used are kept in `localStorage` for the browser, not the account.
- Reactions use the twelve keys of `shared/reactions.ts` everywhere except Messages, which registers its reaction kind with the full catalog (migration 174 lets the `reactions` table hold any emoji key).

## Messages

Team chat (plan of record `docs/plan/MESSAGES.md`, decisions in `docs/plan/MESSAGES_DECISIONS.md`), in `server/messages/` and `src/messages/` (a lazy chunk). It registers through the workspace module framework (`registerWorkspaceModule`): its routes under `/api/messages`, the public incoming webhook route, MCP tools, the `channel` Bin type, its mail category, and two ⌘K search scopes (channels by name and topic, and message text). Migrations 172–176 add:

| Table | Holds |
| --- | --- |
| `channels` | public and private channels, direct messages and group conversations (`kind`, with `dm_key` making the same people open the same conversation), name, topic, `last_seq`, archive and Bin columns |
| `channel_members` | role (owner, manager, member), read position (`last_read_seq`), notification level, mute, star, and a closed direct message's `hidden` |
| `messages`, `message_seq` | Markdown text, optional `nook.blocks/v1` blocks, thread root, the key a message was posted through, the incoming webhook that posted it, forwards, and one global `seq` |
| `message_events` | the event log (ids only, never text), kept 7 days; its ids are the stream and feed cursors |
| `message_mentions`, `thread_follows` | recorded mentions and followed threads |
| `message_fts` | the message search index (FTS5, rowid = `seq`) |
| `message_files`, `message_pins` | files on messages (with image sizes) and pins |
| `message_webhooks`, `message_webhook_deliveries` | incoming and outgoing webhooks, and the outgoing outbox |
| `message_agent_mentions` | the one agent mention a message recorded, with the run it started and the reply it answers in (MSG-E; an agent's reply is a `messages` row with `agent_id`, name, icon and colour snapshots, `run_by_user_id`, `agent_run_id`, `agent_state`, `agent_error`) |

- **Access.** `server/messages/access.ts` is the module's one predicate: a channel is readable when it is live, the person is not blocked, and they are a member, or the channel is public and they are an admin, member, or viewer (guests and integrations read only channels they were added to). Every route, tool, stream frame, reaction, search hit, file, and key grant asks it. Admins get nothing extra.
- **Realtime.** Every write appends `message_events` rows inside its own transaction and wakes the open streams after the commit (`events.ts`). `GET /api/messages/events` (`stream.ts`) is one Server-Sent Events stream per tab that holds only a cursor: on each wake it reads the rows after it that concern the person now (membership is checked in the query, at send time) and renders each frame for them, so a removed member's next event is simply not sent. Resume uses `Last-Event-ID`; a cursor the log no longer covers, or a gap of more than 1,000 events, gets `event: reset` and the client refetches. Streams take slots (8 per person, 500 per instance).
- **Agents.** `mcp.ts` holds the tools for `messages:read` / `messages:write`; `keyFeed.ts` works out what a key reaches (its owner's conversations within the grant; direct messages only when named, except an integration's own) and serves the feed: `list_message_events` (optionally held open with `wait`, up to 25 s) and the key stream `GET /api/v1/messages/events`. Both re-check the key on every wake and take slots of their own pool (2 per key, 100 per instance), apart from tool calls and browser streams. Chat agents are offered the read tools only.
- **Cards and buttons.** `shared/messageBlocks.ts` is the `nook.blocks/v1` schema both sides run. A click (`POST /api/messages/messages/:id/actions`, `cards.ts`) looks the button up in the stored card, never trusting the browser for its value, and writes a `block_action` event addressed to the card's author; only that identity's keys see it, and the session stream never does. `update_message` replaces only a message its key's owner posted through a key.
- **Files.** A file is an attachment link with host kind `message` (`server/attachments/hosts.ts`) to a document in its uploader's Files; `message_files` mirrors the link with the image's width and height, read from the stored bytes (`imageSize.ts`). The document routes ask the host, which asks the channel predicate, so a file opens for whoever can read the message now.
- **Search and notifications.** `search.ts` keeps `message_fts` in each message's transaction and puts the access predicate inside the FTS query, before `LIMIT`; `operators.ts` parses `in:`, `from:`, `has:`, `before:`, `after:`, `on:`, and `is:thread`. `notifications.ts` sends mentions, `@channel`, direct messages, and followed-thread replies through the shared `notify()` and the `messages` mail category, naming who and where, never the text.
- **Incoming webhooks.** `POST /api/public/messages/hooks/:token` (`webhooks.ts`) looks up the token's SHA-256 (the token itself is never stored), answers `ok` or a short error word, and the same 404 for unknown, revoked, and switched-off URLs. `slackPayload.ts` is a pure translation of Slack's text, Block Kit, and attachments into Markdown and `nook.blocks/v1`, counting what it drops. The message is authored by the webhook (its id, name, and emoji on the row; no hidden account) and mentions nobody unless the webhook may use `@channel`.
- **Outgoing webhooks.** `outgoing.ts` is an outbox: it hooks the event writer, so a delivery row is queued inside the same transaction as the message change, only for channels (never direct messages), never for a message an incoming webhook posted, and only while the admin switch is on and the webhook works. `webhookDispatch.ts` is an unref'd 5 s single-flight tick, like the mail dispatcher: a fair pool of 6 sends (one per webhook, two per channel and per creator), each a POST through the egress guard (`server/agents/egress.ts` `egressFetch`: https, every resolved address checked and the connection pinned to it, no redirects, never this Nook, private hosts only from `MESSAGES_WEBHOOK_ALLOWED_HOSTS`) with the Standard Webhooks headers and 5 s in all, retries with backoff, and a 7-day log without content. Signing secrets are sealed with AES-256-GCM under a key derived from `DATA_DIR/workspace.key`. The two admin switches live in `team_settings` (`webhookState.ts`).
- **Agents in conversations (MSG-E).** A person's post that mentions an agent (`@[Name](agent:<id>)`, the first one only) starts a run as that person (`agentRuns.ts`): the checks run in order (the workspace switch, Chat set up, the role, the conversation, the agent's sharing, run slots, budget, 5 a minute and 20 an hour per conversation), and a refusal is answered to the poster only. A run inserts the agent's "Thinking…" reply in the posting transaction and runs as a conversation profile on the Chat module's run machinery (`server/agents/conversation.ts`): the same entry point, slots, budgets, audit and depth guard as a chat, but with no tools at all (only `search_knowledge` when the agent's owner switched on `messages_knowledge`), two turns (the Chat preamble plus a conversation preamble and the agent's prompt; "that thread", at most 50 messages and 24,000 characters, quoted as untrusted data) and one Markdown reply of at most 8,000 characters, written back with a `message.updated` frame. Cancel, a delete of the mentioning message and a restart sweep end runs. Keys, webhooks, bots, agents' own replies, forwards and edits never start one. The client draws the agent's tile, the AI badge and "run by", the "Thinking…" block and the refusal line from lazy chunks (`AgentParts.tsx`).
- **Previews of Nook links (MSG-E).** `previews.ts` resolves up to 3 internal links per message for the reader the view is built for, inside the per-viewer `MessageView` (pages, threads, pins, views, post and edit answers, and each stream frame, which is rendered for its recipient), through the work-kind registry's resolvers and the channel predicate. A target the reader cannot open gives nothing, exactly as a missing one; nothing is stored or cached across people, nothing is fetched from outside, and snapshots, search hits, notifications, webhooks and key tools carry none. The client's `PreviewCards.tsx` (a lazy chunk; the row reserves the cards' fixed height while it loads) draws one in-app link per card.
- **Client.** `src/messages/`: `MessagesApp.tsx` and its panes, `store.ts` (the client's cache of conversations, kept current by the stream; the last three opened stay mounted), `useMessageStream.ts` (the EventSource, closed on `pagehide`), and pure models (`*Model.ts`) for the composer, mentions, layout, search operators, card clicks, and webhooks. The sidebar badge (`sidebarBadge.ts`) polls `GET /api/messages/unread` outside Messages. Parts that load on first use (dialogs, views, card buttons, the agent and preview pieces) go through `lazyPart.tsx`: a soft import (no page reload when a chunk fails) and an inline "This part couldn't load." with Retry.

## UI

### Apps

After sign-in, `AppFrame` (`src/shell/AppFrame.tsx`) puts the sidebar (`src/shell/AppSidebar.tsx`; plan of record `docs/plan/LEFT_NAV.md`) beside every page: **Search** (the ⌘K palette, `CommandPalette.tsx`), **Home**, **Inbox**, **Notifications**, the pinned apps and the other apps, and at the bottom the timer, **Settings**, and the account menu. `navModel.ts` builds it from the role, the modules the person turned off, and the route, so the sidebar and the palette offer the same apps; the app in use shows its sections under it (Notes and Files their folder trees, `SidebarFolderTree.tsx`; Reports its folders and lists; Settings its sections under **Back to apps**). It is expanded (240 px) from 1280 px, a 56 px icon rail from 761 to 1279 px, and a drawer behind ☰ at 760 px and below (`useSidebarState.ts`); the collapse choice, the order, the pins, and the opened sections are saved with the account (`user_preferences.sidebar`, migration 122, `sidebarPrefs.ts`). Home (`/`) is Today (`src/today/TodayHome.tsx`), which shows the apps as tiles on a phone only.

Notes shows a note list and the editor, Files a file list, upload queue, and preview/details pane; Tasks (`src/tasks/`) a board list and a board of 280 px columns with drag and drop (`application/x-mynotes-card`, a UUID only), Alt+Arrow moves, and a card dialog; the Bin is a section of Settings. At 760 px and below each app becomes a sequence of full-width panels with a bottom bar (Notes: folders → notes → editor; Files: folders → files → preview); a board shows one column at a time on an x-mandatory scroll-snap track synced to a sticky tab strip.

Tiptap provides an Outline-like block editor with Markdown serialization, keyboard shortcuts, a bubble toolbar, and `/` commands. `/image` and paste/drop upload PNG, JPEG, GIF, or WebP through `POST /api/files` into the note's folder and embed `/api/files/<id>/content?disposition=inline`; the image is kept only if the server's sniffed kind agrees, and image sources other than this app's content URLs are dropped. Images therefore follow the folder's sharing, not a note-level override. `/table` uses the Tiptap table extensions and round-trips GitHub-flavoured pipe tables. Download as PDF uses print CSS and `window.print()`.

### URL routing and history

`src/router.ts` maps paths to routes with pure `parseRoute`/`formatRoute`: `/`, `/notes`, `/notes/folder/:id`, `/notes/shared`, `/notes/:noteId`, the same shapes under `/files`, `/tasks`, `/tasks/:boardId`, `/tasks/:boardId/card/:cardId`, `/collections`, `/collections/:c`, `/collections/:c/view/:v`, `/collections/:c/row/:r`, `/calendar`, `/calendar/month/:yyyy-mm`, `/calendar/event/:eventId`, `/notifications`, `/settings` and `/settings/:section` (the Settings page, Wave 37), `/settings/bin` (the Bin inside it, Wave 38; `/bin` still parses), and `/settings/team/…` (Team inside it; `/team/…` still parses), among others `/whiteboards/…` (the same shapes as `/notes`), `/reports/…`, `/inbox/…`, `/vault/…`, and `/chat/…`. Modules registered through the workspace module framework parse their own paths (Messages: `/messages/…` in `src/messages/routeModel.ts`). Unknown paths resolve to Home. An id segment is either a UUID, lowercased, or a friendly segment: `<title-slug>-<shortid>` for notes, files, whiteboards, collections, and reports (short ids from migration 083), a board code (`/tasks/MYT`), or a card key (`/tasks/MYT-12`); one the tab cannot map to an id yet becomes a pending link that the app resolves (`GET /api/links/:kind/:ref` in `server/friendlyLinks.ts`, or the card key lookup) before it reads the location again. `navigate()` pushes (or replaces) a real history entry on desktop and mobile, and `popstate` re-parses `location.pathname`.

History state layers hints over the URL:

- `mynotes.app-shell`: the app section, tied to the user id.
- `mynotes.mobile-navigation` and `mynotes.files-navigation`: the phone panel (and, for Files, the folder a file was opened from), so Back steps between panels.
- `mynotes.notes-search`: the Notes search query and scope an entry showed, tied to the user id. The query never enters the URL. On phones the first search from a list entry pushes one same-URL entry, and later edits replace it, so Back from a note returns to the results and Back from the results closes the search. Every Notes entry written while a search is active carries it, and entering an entry without it clears the search.
- `mynotes.tasks-navigation`: the column a board showed on a phone, tied to the user and board and updated with `replaceState`, so swiping adds no entries and Back/Forward return to the same column. A card is a view with its own entry (Back closes it); the dialogs inside it push nothing.
- `mynotes.collections-navigation`: on a Collections row entry, the saved view the row was opened over (the row URL names only the row), so reload and Forward redraw the right table behind the row. `mynotes.collections-search` keeps the row search query on the Collections list entry.
- `mynotes.depth`: how many entries the app has pushed below the current one. In-app Back calls `history.back()` only when depth > 0, otherwise it changes the panel in place, so it never leaves the site from a first entry.

Leaving a note by any route change runs `finalizeOpenNote` (remove a blank never-published note, or save and publish a changed draft) with the editor locked; on failure the URL stays on the note. Deep links resume the named note or file; unreadable ids fall back to the list with a toast. A signed-out deep link is kept in memory through login. A failed first workspace load retries on the next route change.

Every guarded dialog or sheet sits on a history entry of its own (D479). While one is open, the app registers a guard (`src/historyDialogs.ts`; guards form a stack, newest asked first, so shared chrome such as the notification bell and nested Tasks dialogs each register their own). Opening the layer pushes a sentinel entry over the page's entry (same URL, one level deeper, `mynotes.dialog` plus a `mynotes.layer` id), on the landing entry and on every entry the app pushed itself alike; Back pops it and only closes the layer. Before D479 only the landing entry got one, and elsewhere the guard closed the layer and undid the browser's move with `history.go(±1)` (D18): that undo is still the fallback for a layer that has no entry (opened over an inspect tab entry, or while another move was in flight), and the popstate it causes is ignored once.

On the entry the page was loaded on (a fresh load, a deep link, a reload) there is no entry of this page below, so the sentinel is also what keeps Back inside Nook (D18, Friction 12). Sentinels form a stack (D478): a guarded layer opened over a layer that holds a sentinel pushes its own, so Reports → Changes → Versions → the Restore confirm sits on three entries. Back closes the top layer and leaves its entry as a forward entry, remembering the reopen its owner offered (`reopen` of `useHistoryDialogGuard`, `HistoryDialogReopen`, or `offerDialogReopen`) under that entry's id. Forward onto it calls the reopen and the layer that opens adopts the entry; the next Forward does the same one level up. A layer closed with ×, Escape, the scrim or a choice pops its entry with no reopen, and so does a layer whose owner offers none (confirms, dropdowns): Forward onto such an entry steps straight back off it. A busy layer refuses Back and gets a fresh sentinel. An in-app navigation from the top sentinel replaces it; the sentinels below it become ordinary entries of the page. A layer that opens sheets of its own and is itself reopened by Forward keeps what was over it in its owner (`useLayerReopen` with a `LayerReopenMemory`, e.g. ReportPage for the Changes panel), so the second Forward reaches the remounted panel. The inspect sheet's tab entries sit on the sheet's sentinel and stay with its own guard. Moving Back past the page itself (to an earlier route) remounts the page on the way Forward, so the live reopens are dropped; instead each layer may name itself with a `layerKey` ("kind" or "kind:id", ids only, never in history state), the layers Back closed are remembered by sentinel id in module memory (capped at 50, cleared by an explicit close and by any push), and the page registers openers per kind (`useLayerOpener`). Forward onto such a sentinel calls the opener mounted now, waiting up to 2.5 s for a page still loading, and the layer adopts its old entry (H3: reports Changes and its sheets, Versions, Share, Runs, Model; Tasks Board settings and the layers over it; Calendar's Calendars, Share and Subscribe). Calendar's Share, Subscribe and Move to Bin are a layer of their own over the Calendars sheet; the reports schema browser (and its open table) and the whiteboard History sheet reopen too.

### Toasts

Toasts use [Sonner](https://sonner.emilkowal.ski/) (MIT, pinned in `package.json`). One `<Toaster>` (`src/ui/AppToaster.tsx`) is mounted once at the app root in `main.tsx`. It sits bottom-centre on a desktop. On a phone (≤ 760 px) it sits above the bottom bar and the safe area (`--toast-offset-bottom` in `src/ui/toasts.css`). At most 3 toasts show at once. They stack, can be swiped away on touch, pause while hovered or focused, and lose their motion under `prefers-reduced-motion`. Toasts push no history entry, so Back still closes dialogs and never a toast.

Code calls the wrapper `src/ui/notify.ts`, never Sonner directly:

| Call | When | Duration |
| --- | --- | --- |
| `notify.success(message, { action? })` | A change went through: saved, published, created, moved, moved to the Bin, restored, shared or access updated, copied, uploaded, attached. | 4 s |
| `notify.info(message)` | Neutral news, such as "Published in another window". `flash(message)` (the old one-line toast, still the `flash` prop) is `notify.info`. | 4 s |
| `notify.warning(message)` | Nook refused, or only part went through: no permission, a limit, a stale copy ("changed meanwhile"), not found, a clipboard that refused. | 6 s |
| `notify.error(message)` | Something failed: an API error, an upload that failed. Use `errorText(reason, "Could not …")`. | Stays until dismissed, with a close button |

- **Actions.** `{ action: { label, onClick } }` adds one button, such as Undo, Open, View or Move. Clicking it closes the toast. A toast with an action stays at least 10 s. Undo is offered only where an undo already exists: Files and Tasks moves to the Bin, deleted Tasks views, and Open after an Inbox approval on a phone.
- **Copying by hand.** `{ selectable: true }` is for text the user must copy by hand, such as a link when the clipboard refused. It can be selected, cannot be swiped, and stays 15 s.
- **Duplicates.** The same type and message replaces the toast on screen instead of stacking a copy.
- **Screen readers.** Sonner's region is polite. An error's text is its own `role="alert"`, so it is read at once.
- **Notifiers.** Tasks and Collections hand their views a `notify` prop of type `Notifier`. It has the same four methods. Calling it as a plain function (`notify(message, action?)`) is neutral and kept for older call sites.
- **CSP.** Sonner normally writes its stylesheet into a runtime `<style>` tag. The Vite plugin `sonnerStaticStyles` (`vite.config.ts`) strips that call, and `sonner/dist/styles.css` is imported as a static file. Toasts therefore need no inline style. A build fails if the call can no longer be found.

### Update notice

When a new build goes live while a tab is open, the signed-in app shows "A new version of Nook is available" with **Later** and **Reload**. It never reloads by itself.

- **Build id.** The Vite plugin `buildIdentity` (`vite.config.ts`) writes `<meta name="nook-build" content="<version>-<12 hex>">` into the production `index.html`. The hex is a SHA-256 of every output file's name and content except `index.html`, so the same sources give the same id and any change a browser would load gives a new one. `GIT_SHA` is not part of it, because the Docker image builds the client before `GIT_SHA` is set. A dev client has no meta and counts as `development`.
- **Server.** `server/buildId.ts` reads the id from the `dist/index.html` it serves (cached by mtime, checked at most every 5 s, so a dist replaced under a running server is reported too). It is `development` outside production or without the meta. Every `/api/*` response carries `X-Nook-Build`, and `GET /api/build` (public, `no-store`, a debug-level log line) returns `{ build }`.
- **Detection** (`src/update/buildWatch.ts`). `api()` reads the header from every response, which costs no extra request. `/api/build` is asked on window focus, on `visibilitychange` to visible, on `online`, every 10 minutes while the tab is visible, and right after a lazy chunk failed to load. A hidden tab is never polled, and checks are at least 30 s apart (`online` and a chunk failure skip the gap). The watch starts with `AppFrame`, so the sign-in screen, the 2FA setup screen and public pages (`/p/…`, `/share/c/…`) never show the notice. A `development` id on either side never shows it.
- **Later** stores the waiting build in `sessionStorage` (`nook:update-later`, or in memory when storage is blocked). The notice stays hidden for that build for the rest of the session. A newer build shows it again, and so does a chunk failure. ⌘K offers **Reload to update** while a build is waiting, even after Later.
- **Notice** (`src/update/UpdateNotice.tsx`, `update.css`). It is a fixed pill, bottom centre, at `--update-notice-bottom`: the toasts' `--toast-offset-bottom` plus 72 px, so it sits above the toast stack. On phones that offset already clears the bottom bar and the safe area. It is `role="status"` (polite), takes no focus when it appears, uses `.action-button` / `.action-button.secondary`, and has no inline style.
- **Reload** (`src/update/reload.ts` `guardedReload`) takes the same path as a sidebar move: `AppFrame`'s `guarded` (App's Settings-hub confirm, then the page's guard such as Files' uploads), then App's `onBeforeReload` (in Notes, `leaveNotes`: the upload confirm, then the open note is saved or published as on any app switch). Then come the before-reload hooks (`runBeforeReload`, where an open whiteboard writes its pending copy), one macrotask so cancelled uploads drop their `beforeunload` listener, and `location.reload()`. A declined confirm or a note that could not be saved stops it. The browser's own `beforeunload` prompts (a form or booking type being edited, the Vault access page) still fire on the reload. The service worker (`public/sw.js`) has no fetch handler and caches nothing, so a plain reload gets the new `index.html` (`no-cache`) and its new hashed chunks; no worker update is needed first.
- **Chunk failures** (`src/chunkReload.ts`). Each `vite:preloadError` tells the watch, which checks at once and shows the notice even after Later. The one reload the guard allows (C14) still happens, but while `AppFrame` is mounted it goes through the frame's guarded reload (`setGuardedReload`), so the open note is saved first and the confirms are asked. If a confirm is declined, nothing reloads and the notice stays up. Without the frame (sign-in, public pages) the reload stays silent after the before-reload hooks, as before. A lazy app whose chunk is gone can still reach the root error boundary before a confirm is answered. The navigation that loaded it has already run the leave guards, and the crash card offers its own Reload.
