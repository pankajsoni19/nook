# Threaded comments on notes: plan (lane NCOMMENTS)

Status: **built, reviewed, QA'd, merged with main at d125ea43** (final QA fixes d1–d3 and emoji in the composer: "Final QA fixes" in §10; leftovers in TODO.md "Leftovers (lane NCOMMENTS)"). History: **server slice built** (§2–§6, migration 165, `tests/noteComments.test.ts`, `tests/noteAnchors.test.ts`); **UI built** (§8, `src/notes/comments/*`, `src/editor/commentAnchors.ts`, tests `noteCommentsModel`, `noteCommentAnchors`, `noteCommentsUi`, `noteCommentsAccessSheet`); **MCP tools built** (§7, `server/notes/mcpCommentTools.ts`, `tests/noteCommentsMcp.test.ts`); **docs written** (USING, API contracts, site, CHANGELOG "Unreleased"). **Independent review done and its fixes built** (H1, M1–M3, L2–L4; "Review fixes" in §10). Decisions **D1430–D1459** (§10). Threat rows **T737–T766** (§11). Migration **165** (166–169 reserved for this lane, unused unless a fix needs one).

## 1. What exists and what is reused

- `item_comments` (migration 086, `server/activity/comments.ts`) already stores comments for any work kind with one level of replies (`parent_id`), reactions (`target_kind = 'item_comment'`), files (`host_kind = 'item_comment'`), @mentions (`notifyMentions`), delete with an Undo ticket, and the grouped `comments` email that never carries text. `note` is a work kind with an adapter (`server/links/adapters.ts`), so `GET/POST /api/items/note/:id/comments` and the MCP tools `list_item_comments` / `comment_on_item` work on a note today; no screen shows them.
- The comment UI pieces exist in `src/ui/activity/ItemTimeline.tsx` (`CommentBox` on `MentionTextarea`, the comment row with `CommentReactions`, attachments, Undo toast).
- Notes are Markdown files (`current.md`, `draft.md`, versions). The owner and editors see the draft; other readers see the published version. `noteLevel` gives `view` or `edit`; `KIND_LEVELS.note` offers only those two.

**D1430. Note comments are `item_comments` rows with `item_kind = 'note'`.** Nothing parallel: the same table, service functions, reactions, files, mentions, Undo, mail template. A thread is a root comment (`parent_id IS NULL`) and its replies. What a note thread needs beyond a generic comment (an anchor, resolved state) lives in a side table keyed by the root comment's id. A root comment with no side row (written through the generic route or `comment_on_item`) is an open, unanchored thread.

## 2. Data model (migration 165 `note_comments`)

```sql
CREATE TABLE note_comment_threads (
  comment_id TEXT PRIMARY KEY REFERENCES item_comments(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  anchor_quote TEXT CHECK (anchor_quote IS NULL OR length(anchor_quote) BETWEEN 1 AND 1000),
  anchor_prefix TEXT NOT NULL DEFAULT '' CHECK (length(anchor_prefix) <= 64),
  anchor_suffix TEXT NOT NULL DEFAULT '' CHECK (length(anchor_suffix) <= 64),
  resolved_at TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL
) STRICT;
CREATE INDEX note_comment_threads_note ON note_comment_threads(note_id);

CREATE TABLE note_comment_reads (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL,
  PRIMARY KEY (note_id, user_id)
) STRICT;
```

Also in 165:

- A purge trigger `notes_note_comments_purge AFTER DELETE ON notes`: deletes `item_comments` and `item_activity` rows with `item_kind = 'note' AND item_id = OLD.id` (their reactions and file links go by the existing `item_comments_purge` trigger; thread rows by the cascade). Today a purged note leaves its generic comments behind.
- **Can comment** as a share level: `note_shares.level` and `folder_shares.level` CHECKs widen from `('view','edit')` to `('view','comment','edit')` (with `server/migrations/rebuild.ts`; every index, trigger and view on those tables must survive, and the migration test proves it).
- `notes.share_role` and `folders.share_role`: `TEXT NOT NULL DEFAULT 'view' CHECK (share_role IN ('view','comment'))`, the level of the "everyone" audience (as `boards.share_role`).

Transactional, filesystem-free, re-running changes nothing.

## 3. Anchoring (D1431–D1434)

**D1431. A stored quote with context, matched again on every render; the note's text is never changed by a comment.** An anchored thread stores the selected text (`anchor_quote`, plain text, whitespace runs collapsed to one space, at most 1000 characters: a longer selection keeps its first 1000) and up to 64 characters of the text before and after it (`anchor_prefix`, `anchor_suffix`). This is the W3C Web Annotation "TextQuoteSelector" shape.

Why not a Tiptap mark carrying the thread id: the stored format is Markdown that MCP keys, REST and version restores rewrite as plain text; a mark needs a custom Markdown syntax in every version and export; a commenter who cannot edit would need the server to rewrite the draft and the published file under the editors' feet (draft revision conflicts, a new version per comment); and the draft and the published text differ, so one mark cannot be right in both. A quote needs no write to the note, works for viewers, and re-attaches by itself in whichever text the reader is shown.

**D1432. Matching is one pure function in `shared/noteAnchors.ts`,** used by the client and by tests: `locateAnchor(text, { quote, prefix, suffix }) → { start, end } | null` over the note's plain text (block boundaries count as one space; matching is on whitespace-collapsed text with a map back to the original offsets). Every occurrence of the quote is scored by how much of the prefix (compared from its end) and the suffix (from its start) agree; the best score wins, ties go to the first occurrence. No fuzzy matching: if the exact quote is gone, the anchor is orphaned. `buildAnchor(text, start, end)` makes the stored triple from a selection.

**D1433. Highlights are ProseMirror decorations,** not marks: a small extension (`src/editor/commentAnchors.ts`, added only by the Notes screen through a `NoteEditor` prop, so `noteContentExtensions()` and the Markdown round trip are untouched) maps located ranges to inline decorations `span.note-comment-anchor[data-thread]` (the focused thread's gets `is-active`). It recomputes on every doc change and when the thread list changes. Resolved threads are not highlighted. Clicking a highlight opens the panel on that thread; choosing a thread scrolls its text into view and flashes it. It works in read-only editors (viewers).

**D1434. An orphaned anchor keeps its thread.** When the quote is not in the text the reader has (deleted or rewritten), the thread shows its quote as a block quote with "Original text removed" and has no highlight. If the text returns (Undo, a version restore), it re-attaches. The server never computes this; it is a property of the text each reader is shown, which is why the owner (draft) and a viewer (published) can differ, and that is correct. **Amended after the review (M2):** a quote that is only in the draft is not sent to a reader who cannot see the draft: the server checks it against the published text and sends `anchor: null, anchorHidden: true` ("On text that isn't in the published note"); see the Decision log.

Draft and publish: comments are about the note, not a version. They are neither versioned nor touched by publish, discard, or restore.

## 4. Access (D1435–D1439)

| Action | Who |
|---|---|
| List threads, read a thread, see counts, mark read | anyone whose `noteLevel` is not `none` (the note is live) |
| Start a thread, reply, react, attach own files | level `comment` or higher, and a Team role that writes content (`canWriteContent`) |
| Edit a comment | its author only |
| Delete a comment (Undo ticket) | its author, or the note's owner |
| Resolve / reopen a thread | the thread's author, anyone at `edit` or higher, the owner |
| Share at "Can comment" | whoever may open the Access sheet today (the owner) |

- **D1435. `comment` joins the note and folder ladders.** `KIND_LEVELS.note` and `.folder` become `view, comment, edit`; `AUDIENCE_LEVELS.note` and `.folder` become `view, comment` (the Access sheet already draws an audience level for boards). `noteLevel` / `folderLevel` pass the row's `share_role` as the audience level. A note that follows its folder takes the folder's levels, so "Can comment" on a folder lets its readers comment on the notes in it. Viewers and guests stay capped at `view` by their role (O-A3), so they read comments and cannot write them. Files in a folder shared at `comment` stay view-only (the file ladder has no comment level; every existing check is `>= edit` or `!== none`, which the implementer confirms by grep).
- **D1436. Editors resolve.** The brief said owner and managers; notes have no `manage` level, and the people who act on feedback are the editors, so `edit` and up resolve or reopen any thread, and a thread's author their own. Deleting someone else's comment stays with the owner.
- **D1437. A reply reopens a resolved thread** (in the reply's transaction), as in Google Docs.
- **D1438. Same 404 everywhere.** A missing note, a note in the Bin, a note you cannot read, a thread of another note, and an unknown thread are the same `NOT_FOUND`. A reader who may not comment gets 403 `READ_ONLY` on writes. Every route and MCP tool computes the level again on each call; nothing is cached.
- **D1439. Bin and purge.** `noteLevel` is `none` for a binned note, so every comment route 404s while it is in the Bin; the rows stay and are there again after restore. Purge deletes them (the trigger in §2). Comment text is not in any search index (and stays out: a comment search is a leftover), not in notification titles, not in mail.

## 5. API

All under the session cookie with the usual CSRF and JSON rules. `:id` is the note id.

- `GET /api/notes/:id/comment-threads` → `{ threads: NoteCommentThread[], truncated, canComment, canResolveAny, lastReadAt }`. The newest threads, whole, with their comments (at most 500 threads and 2000 comments; `truncated` says older ones were left out), listed oldest thread first. Fixed after the review (H1): a thread is built from its own rows (`id = root OR parent_id = root`, `listCommentsOfRoots`), so one thread, and every write's answer, never depends on the capped list.
- `POST /api/notes/:id/comment-threads` `{ body?, attachmentIds?, confirmed?, anchor?: { quote, prefix?, suffix? } }` → 201 `{ thread }`.
- `POST /api/notes/:id/comment-threads/:threadId/replies` `{ body?, attachmentIds?, confirmed? }` → 201 `{ thread }` (reopened when it was resolved).
- `PATCH /api/notes/:id/comment-threads/:threadId` `{ resolved: boolean }` → `{ thread }`; 403 `NOT_ALLOWED` unless §4 allows.
- `POST /api/notes/:id/comment-threads/read` `{ upTo? }` → `{ lastReadAt }` (upsert of `note_comment_reads`; after the review (L2) the panel sends the newest comment time it showed, the server caps it at now and never moves the marker back). Built: allowlisted in the role write gate (`server/team/writeGate.ts`), so viewers and guests keep their own read marker (D1451).
- `GET /api/notes/:id/comment-threads/:threadId` → `{ thread }` (added while building, D1451: the deep link and the MCP `get_note_comment_thread` read one thread; same 404 rules).
- `GET /api/notes/:id/comment-threads/summary` → `{ open, unread }` for the badge without loading every comment: open threads, and comments by other people newer than the caller's `read_at` (all of them when there is no row).
- Editing, deleting (Undo), reactions and files use the existing generic routes: `PATCH/DELETE /api/items/note/:id/comments/:cid`, `PUT /api/reactions…`, attachments with `?attachTo=item_comment`. Deleting a root comment that has live replies keeps the thread ("Comment deleted"); deleting one without replies deletes the thread (its side row cascades, and Undo restores both: the undo capture includes the `note_comment_threads` row).

```ts
// shared/noteComments.ts
type NoteCommentThread = {
  id: string;                      // the root comment's id
  noteId: string;
  anchor: { quote: string; prefix: string; suffix: string } | null;
  resolved: boolean; resolvedAt: string | null; resolvedByName: string | null;
  canResolve: boolean;
  root: ItemComment;               // deleted: true when it only holds replies
  replies: ItemComment[];
  lastActivityAt: string;
};
```

The service lives in `server/notes/comments.ts` (new folder) and calls `addComment` / `listComments` from `server/activity/comments.ts`; route registration in `server/notes/commentRoutes.ts`, wired with one line next to `registerItemActivityRoutes`.

**D1452 (built).** Two rules live in `addComment` for `item_kind = 'note'`, so they hold on the generic route and `comment_on_item` too: a reply reopens its thread (D1437), and the thread link (below) is derived from the comment's root. A reply to a thread whose root was deleted (it lives on for its replies) is attached under its latest live reply, which `addComment` joins to the root; that reply's author hears "replied to your comment".

## 6. Notifications (D1440–D1442)

- **D1440. Who hears.** A new thread: the note's owner. A reply: the owner and everyone who wrote in that thread. An @mention: the mentioned person, as a mention (existing `core.mention`), once, and not again as a follower. Never the writer; only people who can read the note at that moment (`mentionReaders`). Resolving and reopening notify no one.
- **D1441. How.** `commentNotify.ts` learns the note kind: `KIND_FOLLOWERS.note` is the owner, and `addComment` takes an optional `alsoNotify` list (the thread's participants) that the note service passes; other kinds pass nothing and behave exactly as before. Bell rows are the existing `core.comment` topic in the `notes` module ("Ana commented on a note" / "Ana replied to your comment on a note"), one unread row per person and note. Email is the existing `core.comment` template in the `comments` category, grouped for 10 minutes, re-read as the recipient when sent (a note they lost, a binned note, or a deleted comment is left out). Titles and mail hold the writer's name and the kind word only, never comment text or the quote.
- **D1442. Links.** Notification and mail links open the note with the panel on the thread: `<note path>?thread=<rootId>`. Built (D1452) without an href override: `notifyComment` and `notifyMentions` take an optional `thread` (the root id, which `addComment` and `editComment` derive for note comments) and the `core.comment` / `core.mention` mail refs carry it, so the bell and the mail (resolved again at send time) both build `<note path>?thread=<rootId>` on the server (`threadHref` in `shared/noteComments.ts`, a UUID only). The same URL is what **Copy link** copies. The client reads `thread` once, opens the panel, focuses the thread, and removes the parameter with `replaceState` (so Back does not reopen it).

## 7. MCP (D1443)

Under the notes scope pair (`notes:read`, `notes:write-draft`, the pair the note adapter already declares), registered per scope and re-checked in the handlers, item access `{ arg: "noteId", kind: "note" }`, audit `{ via: "mcp", keyId }`, the per-key write buckets:

- `list_note_comment_threads` (read): `{ noteId, status?: "open" | "resolved" | "all" }` → threads with their quote, state, counts, and comments (files as a count, as `forKey` does).
- `get_note_comment_thread` (read): `{ noteId, threadId }`.
- `comment_on_note` (write): `{ noteId, body, threadId? , quote? }`: a reply when `threadId` is given, else a new thread, anchored when `quote` is given (stored as given, no context; it shows as removed if the text is not in the note).
- `resolve_note_comment_thread` (write): `{ noteId, threadId, resolved }`.

No delete and no edit over MCP. REST v1 gets the same tools by the registry, as other tools do.

As built (`server/notes/mcpCommentTools.ts`, spread into `mcpToolSpecs` next to the other note tools in `server/mcpTools.ts`; `tests/noteCommentsMcp.test.ts`, T750):

- The handlers call the service of §4–§5 (`listNoteThreads`, `getNoteThread`, `startNoteThread`, `replyToNoteThread`, `setNoteThreadResolved`), so the level and role are computed again on every call. runTool checks the scope again on each call, the item access on `noteId` (`threadId` is `related`: the service ties it to the note), and the role for writes. Writes run inside `withAuditContext({ via: "mcp", keyId })`; `audit()` reads that context, so `item.comment_added` and `note.comment_thread_resolved` / `_reopened` rows carry `via` and `keyId` (REST v1 sets `via: "rest"` over it). Writes count against the per-key and per-user `write` buckets, as `comment_on_item` does; no daily bucket.
- Errors: the service's 404 is `NOT_FOUND`, 403 is `READ_ONLY` with `reason` (`READ_ONLY` for a reader who may not comment, `NOT_ALLOWED` for a resolve §4 refuses), 400 is `INVALID`. `threadId` with `quote` is `INVALID` before anything is written.
- Shapes: a comment is the `ItemComment` without `attachments`, plus `fileCount` (as `forKey`). A thread adds `replyCount` and `url` (`<origin><note path>?thread=<id>`, D1442). `list_note_comment_threads` returns `{ noteId, counts: { open, resolved }, canComment, canResolveAny, threads }`; `status` defaults to `open` (D1459).
- The four tools are offered to chat agents (D1459): the reads always, the writes only where the agent may write directly (they have no proposal kind), as `comment_on_item` and `comment_on_card`.

## 8. UI (D1444–D1450)

- **D1444. A Comments button** in the note toolbar (`MessageSquare`, label "Comments", for every reader), with the open-thread count; the count is accented when there are unread comments. On a phone it is in the ⋯ menu with its count, and the toolbar keeps an icon when there are open threads.
- **D1445. The panel** is the third value of the Notes `panel` state (`"comments"`), drawn as the existing `side-panel` (like Version history) on a computer and as a full-screen sheet at 760 px and below. Header: "Comments", an **Open / Resolved** segmented filter with counts, close. Body: threads, oldest first; each thread shows its quote (click scrolls to the text, or "Original text removed"), the root comment, replies, a reply box, and a ⋯ menu (Resolve / Reopen, Copy link). Footer: a composer for a thread on the whole note. The comment rows and boxes are the ItemTimeline ones (`CommentBox`, the comment row, `CommentReactions`, attachments, the Undo toast), exported from `src/ui/activity/` rather than copied, so the EMOJI lane's composer work reaches them.
- **D1446. Comment on a selection.** With text selected in the note (editable or read-only) and the right to comment, a small **Comment** button floats by the selection (and Mod+Alt+M does the same); it opens the panel with a new-thread composer showing the quote. On a phone the button sits above the selection; long-press selection works because it listens to the editor's selection, not to mouse events.
- **D1447. Focus.** Clicking a highlight or opening a `?thread=` link opens the panel, scrolls the thread into view, and marks it active (and its highlight); a resolved thread switches the filter to Resolved. Opening the panel marks the note's comments read.
- **D1448. History.** The panel is a guarded layer (`useDialogSentinel` / the historyDialogs guard, as the Access sheet's `guardHistory`): Back closes it without leaving the note, Forward reopens it; at 390 px the same holds for the sheet. The thread ⋯ menu and the emoji picker close first on Back/Escape. Targets are at least 44 px on a phone.
- **D1449. Live enough.** Threads reload when the panel opens, after each write, when the note reloads, and when the tab regains focus; no socket.
- **D1450. No new dependency.** The anchoring is about 100 lines of pure code; a W3C annotation package would add a DOM-range layer we do not use.

As built (decisions made while building, D1453–D1458, logged in §10):

- **D1453. Docked, not over the note.** On a computer the panel is docked in the editor pane (`.note-comments-panel`, `clamp(344px, 46%, 400px)` wide) and the note's column makes room for it; there is no scrim, so the note stays readable and selectable beside it and its highlights stay clickable (D1433, D1446 need both). Between 761 and 1020 px it lies over the right of the note; at 760 px and below it is a full-screen sheet over the tab bar.
- **D1454. Threads load with the note.** The list is read when a note opens (and when the tab regains focus), not only when the panel opens, so highlights show with the panel closed; only opening the panel marks them read. The badge's unread count comes from `/summary`.
- **D1455. Resolve and Reopen say so, with Undo** (the shared toast), as deletes do. A resolved thread's quote is shown, not a link (it has no highlight to scroll to).
- **D1456. One editor, one prop.** `NoteEditor` takes `extraExtensions` (read once at creation); the Notes screen passes the anchor extension, which reports the editor, the selection, located threads, and highlight clicks back to `useNoteComments`. The plain text the anchors use is `docText` in `src/notes/comments/model.ts` (textblocks joined by one space, an inline leaf as its leaf text or one space). The selection's button sits under the selection on a computer and above it on a phone; Mod+Alt+M is read by `event.code` (Alt changes the key on a Mac).
- **D1457. ItemTimeline pieces, exported as they are.** `CommentBox`, `CommentItem`, and `CommentHandlers` are exported; `CommentItem` gains two optional props: `canEditText` (a note's owner may delete another's comment, `canEdit`, but only its author edits it, so the pencil is hidden there) and `replyOnDeleted` (a thread whose root was deleted still takes replies). Other screens pass neither and draw as before. The reply box opens from the row's Reply, as in other timelines.
- **D1458. Links that carry `?thread=` reach the panel.** `safeNotificationPath` turned every note href with a query into `/notifications`, so a bell click on a comment would have opened the list; it now accepts exactly one `?thread=<uuid>` on a note path. The App reads the parameter from the address the page loaded on (before the route rewrites it), and from in-app paths (notifications, the Inbox), and hands the note screen a request it takes once that note is open.

## 9. Files

- New: `server/migrations/165_note_comments.ts`, `server/notes/comments.ts`, `server/notes/commentRoutes.ts`, `server/notes/mcpCommentTools.ts`, `shared/noteComments.ts`, `shared/noteAnchors.ts`, `src/notes/comments/*` (panel, thread, api, css), `src/editor/commentAnchors.ts`.
- Touched, minimally: `server/migrations/index.ts`, `server/access/levels.ts`, `server/access.ts` (levels read `share_role`), `server/access/itemAccess.ts` (note/folder audience level), `server/activity/comments.ts` + `commentNotify.ts` (`alsoNotify`, note follower, undo rows), `server/index.ts` (one registration), MCP registry, `src/notes/NotesApp.tsx`, `src/App.tsx` (panel type, `?thread=`), `src/editor/NoteEditor.tsx` (one optional `extraExtensions`/anchor prop), `src/ui/activity/ItemTimeline.tsx` (exports). `src/editor/extensions.ts`, `src/editor/slash.ts` and `src/ui/emoji*` are not edited.

## 10. Decisions

D1430 reuse `item_comments` · D1431 quote anchors, no marks · D1432 pure matcher · D1433 decorations · D1434 orphans stay · D1435 `comment` level for notes and folders, audience level · D1436 editors resolve · D1437 reply reopens · D1438 one 404 · D1439 Bin and purge · D1440 who is notified · D1441 through the existing topic and mail · D1442 `?thread=` links · D1443 MCP tools · D1444 button and badge · D1445 panel · D1446 selection comment · D1447 focus · D1448 history · D1449 refresh · D1450 no dependency. D1451 one-thread read route, read marker allowed for read-only roles · D1452 reopen and thread links in `addComment` for notes, `thread` on notify and mail refs. D1453 docked panel · D1454 threads load with the note · D1455 resolve toast with Undo · D1456 one `extraExtensions` prop, the text map · D1457 ItemTimeline exports · D1458 `?thread=` in notification paths. D1459 MCP shapes and agent offer. This lane's range (D1430–D1459) is used up. (Lane EMOJI has D1400–D1429, lane MESSAGES D1500+.)

### Decision log

Each entry: what, when, who decided, context, alternatives (with pros and cons), reasoning, how it fits the repo's history, and whether it can be reversed. Details a maintainer would not ask "why?" about are only in the index above and in their sections. "Pending operator" marks a reversible default the operator may want to change.

**D1430. Note comments are `item_comments` rows; thread state is a side table.** 2026-12-05, feature director.
- Context: the root director asked for note comments that behave like the app's other comments. `item_comments` (migration 086, D805) already serves the `note` work kind through its adapter, with replies, reactions (D1362), files (D1363), mentions (D1325), Undo (D813) and the grouped mail (D1360).
- Alternatives: (a) a new `note_comments` table and service. Pro: free to shape rows for anchors and resolve. Con: a second copy of reactions, files, mentions, Undo and mail wiring, and two places to fix every comment bug. (b) New columns on `item_comments`. Pro: one row per thread. Con: 086 is released, and anchor and resolve columns mean nothing to goals, deals or bookings. (c) Chosen: reuse the rows, add `note_comment_threads` keyed by the root comment id.
- Reasoning: least new code, same behaviour as other comments by construction, and the EMOJI lane's composer work arrives for free. A root with no side row is simply an open, unanchored thread, so `comment_on_item` and the generic route keep working on notes.
- History: follows D805 ("one comments system for workspace items") and D740's "ids and snapshots, table-driven" style; departs from Tasks, whose `card_comments` predate D805.
- Reversible: yes before release. After release the tables hold user data; another shape would need a data migration, but nothing external depends on the shape.

**D1431. Anchors are stored quotes with context, matched on render; a comment never edits the note.** 2026-12-05, feature director (the brief named both options and asked for the simplest robust one).
- Context: notes are Markdown files with a draft the owner and editors see and a published version everyone else sees; MCP keys, REST and version restore rewrite them as plain text; people who cannot edit must be able to anchor a comment.
- Alternatives: (a) a Tiptap mark carrying the thread id, round-tripped through Markdown. Pro: follows the text exactly through edits, including rewording inside the range. Con: needs a custom Markdown syntax in every stored version and export; any writer that does not know it (MCP, REST, paste) drops it; a commenter without edit rights would need the server to rewrite both `draft.md` and `current.md` (draft revision conflicts for the editor, a new version per comment); one mark cannot be right in both the draft and the published text. (b) Stored document positions, re-mapped on each edit. Pro: exact. Con: every edit must pass through a mapping step; plain-text writers break it. (c) Chosen: quote + 64 characters of prefix and suffix (the W3C TextQuoteSelector shape), matched by a pure function over the text the reader is shown.
- Reasoning: no write to the note, so no new access path for commenters; works for viewers, in the draft and in the published text independently; survives every edit that leaves the quoted words alone; fails visibly and harmlessly ("Original text removed") when they change, and re-attaches if they come back.
- Cost accepted: rewording inside the quoted text orphans the anchor (Google Docs keeps it). The thread and its quote stay, which is what a reviewer needs.
- History: the same "keep ids and a snapshot, never rewrite the source" approach as mentions (D1320: the name is a snapshot) and activity payloads (D740).
- Reversible: yes. The quote is data; a later mark-based anchor could be added beside it and seeded from it.

**D1434 (amendment). A quote on draft-only text is sent only to people who see the draft; others get it when the published text holds it.** 2026-12-05, feature director, after the independent review (finding M2).
- Context: as built, every reader got a thread's stored `anchor.quote` and its 64-character prefix and suffix, and MCP keys did too. When the owner or an editor comments on text that exists only in the draft, a Can view or Can comment reader received unpublished text (shown as "Original text removed" with the quote; the context in the API and MCP), which breaks T745 ("a commenter never sees the draft") and D274 (the draft is the owner's and editors').
- Alternatives: (a) accept and document it. Pro: no code. Con: a reader, or any key, reads draft text the owner has not published; contradicts T745 and "Drafts are never shown, not even yours" for keys. (b) A stored "from draft" flag on the thread, cleared on publish. Pro: cheap to read. Con: needs a publish hook; it leaks text that was in the draft when the thread started but removed before publishing (the flag clears, the quote was never published); restores and discards need handling too. (c) Chosen: a fail-closed check against the published text on every read, for everyone who may not see the draft.
- How (c) works: the owner, and an editor whose Team role writes content (who open the draft, `GET /api/notes/:id`), get the anchor as stored. Anyone else, and every MCP / REST key (no key sees drafts, not even its owner's, so all four tools, the writes' answers included), get the quote only when its normalized form (NFKC, lowercase, letters and digits only) is in the normalized published Markdown (link and image destinations dropped), and the prefix and suffix only when prefix + quote + suffix passes the same check (else empty). Otherwise `anchor: null, anchorHidden: true`, shown as "On text that isn't in the published note". A never-published note has no published text, so every anchor is hidden from them (since D1764 such a note, and its threads, are 404 for them). The thread's author is not special-cased (an editor moved down to Can comment keeps no draft text). The published version is read once per call, checksum-verified, and its normalized form kept in a small in-memory LRU keyed by note and version (a published version never changes); a read error hides every anchor (`server/notes/publishedAnchors.ts`).
- Reasoning: no new state, nothing to keep in step with publish, discard or restore; a false negative (Markdown syntax, tables, numbered lists can break a match) only hides a quote the reader could have seen, never shows one they could not.
- History: T745, D274; the same rule MCP's `notes:read` already follows for note text.
- Reversible: yes, one function; no stored data changes.
- Label (final QA d2): decided by the feature director after final QA: the hidden quote reads "On text that isn't in the published note" (was "On text that isn't published yet"), because the same `anchorHidden` also covers text that was published and then removed, where "not published yet" is false; one truthful label needs no server change.

**D1435. "Can comment" for notes and folders, for people, groups, and the everyone audience.** 2026-12-05, feature director. **Pending operator** for the everyone-audience and folder parts (reversible default: built).
- Context: the brief asked for Can comment in note sharing. Notes follow their folder's sharing unless overridden (D271), and a team note is often shared with everyone signed in, whose level was fixed at `view`.
- Alternatives: (a) only `note_shares` gets `comment`. Pro: smallest. Con: a note in a shared folder, or shared with everyone, could not take comments without re-sharing by name, which is the common team case. (b) Chosen: `comment` in `note_shares` and `folder_shares`, plus `share_role` (`view` | `comment`) on notes and folders for the everyone audience, as `boards.share_role` works. (c) Let every reader comment. Pro: easiest. Con: removes the owner's choice and silently changes what existing shares allow.
- Reasoning: the operator's standing preference for the easier flow, without changing any existing share (everything defaults to `view`). The Access sheet already draws an audience level for boards, so the UI is the existing control.
- Guard: a `comment` level grants reading and commenting only (T745). Viewer and guest roles stay capped at `view` (O-A3).
- History: extends D266's ladder (`view < comment < edit < manage`), where `comment` existed for boards only; D275 (files view-only) is unchanged.
- Reversible: the levels can be withdrawn from `KIND_LEVELS` / `AUDIENCE_LEVELS` at any time; after release, rows holding `comment` would need mapping back to `view`. The widened CHECK is harmless to keep.

**D1436. Editors resolve any thread; a thread's author their own; only the owner deletes others' comments.** 2026-12-05, feature director; departs from the brief ("owner/managers resolve any thread").
- Context: notes have no `manage` level, so the brief's rule would leave resolving to the owner alone.
- Alternatives: (a) owner only. Pro: strict. Con: co-editors acting on feedback cannot close it. (b) Anyone who can comment (Google Docs). Pro: easiest. Con: a commenter can hide someone else's open question. (c) Chosen: `edit` and up, plus the thread's author.
- Reasoning: resolving is reversible and audited, so it leans permissive; deleting is destructive, so it stays with the author and the owner (as D813's "author or manager").
- Reversible: yes, one predicate in `server/notes/comments.ts`.

**D1437 / D1452. A reply reopens a resolved thread, enforced in `addComment`.** 2026-12-05, feature director (rule); server worker with director sign-off (placing it in `addComment`).
- Alternatives: keep it resolved (the reply is easy to miss), or refuse replies to resolved threads (a restrictive flow). Placing the rule in the note service only would let the generic route and `comment_on_item` bypass it.
- Reversible: yes.

**D1440. Who is notified: the owner for a new thread; the owner and the thread's participants for a reply; mentions once.** 2026-12-05, root director's brief, refined by the feature director.
- Alternatives: (a) every editor of the note. Pro: nobody misses feedback. Con: noisy on widely shared notes; no per-note opt-out yet. (b) A per-note Follow switch. Pro: precise. Con: a new table and UI; left for later (§12). (c) Chosen.
- Reasoning: matches D1360 ("the people the item is about or belongs to"), and an @mention pulls anyone else in.
- History: same topic, dedupe keys and mail template as D1360–D1362; text never leaves the app (T505).
- Reversible: yes.

**D1442 / D1452. Links are `<note path>?thread=<root id>`, built on the server from ids.** 2026-12-05, feature director (URL shape); server worker with sign-off (carrying `thread` on the notify and mail refs instead of an href override, so the mail's re-resolve at send time builds it too).
- Alternatives: a path segment (`/notes/…/comments/<id>`) would need the friendly-URL parser (D771, D776) to learn a new shape; a query the client consumes and removes is the smallest change and is what `commentsPath` (D1367) already leaves alone.
- Reversible: old links in sent mail would stop focusing the thread but still open the note.

**D1442a. A notification on a note opens the note through the Notes loader (final QA d1).** 2026-12-05, integration worker (beyond the brief's minimal fix: the shape of the decision function and the inside-Notes path).
- Context: `openNotificationPath` (the Notifications page and the bell) navigated to the note's URL and switched to Notes without selecting the note, so Notes showed "Select a note". The same happened before this lane for "mentioned you on a note" (the function is unchanged from `437373aa`); only a fresh page load worked.
- Chosen: `inAppPathTarget` (`src/notes/comments/threadLink.ts`, pure, tested) decides: a note path (an id, or a friendly URL found in the loaded list) opens the note; a friendly URL not in the list says "Note not found"; anything else keeps its route. From another app the note opens as the Inbox's does (`openLinkedNote`); with Notes on screen through `selectNote` (the open note is saved first; on the same note only the thread request changes, and the panel moves to the thread in place). The thread request is taken first, so the panel opens on the thread and the URL is written without `?thread=`.
- Alternatives: routing every note path through `openContentPath` (it saves and leaves Notes first, closing the panel, so on the same note the panel closes and reopens instead of moving to the thread).
- Reversible: yes, one function.

**D1443. MCP tools under `notes:read` / `notes:write-draft`; no delete or edit.** 2026-12-05, feature director.
- Context: the standing MCP rule (2026-09-25): tools per module under its scope pair, writes are create/update only.
- Alternative: a new `notes:comment` scope. Pro: a key could comment without being able to write drafts. Con: a new scope is a new security boundary to explain and show in the key UI; `comment_on_item` already lets a `notes:write-draft` key comment on a note today. **Pending operator** only if a comment-only key is wanted; the default follows the existing pair.
- Reversible: a narrower scope can be added later.

**D1448. The panel is a guarded history layer, not a route.** 2026-12-05, feature director.
- Alternatives: a `/comments` route segment (Back works natively, but every Notes route helper and the friendly-URL parser must learn it), or plain state (Back would leave the note, breaking the 2026-09-25 mobile rule). The Access sheet on the same screen already uses the guard (`guardHistory`, D18, D478), so the comments panel behaves the same way.
- Reversible: yes.

**D1453. The panel is docked beside the note on a computer, without a scrim.** 2026-12-05, UI worker.
- Context: the plan said "the existing `side-panel` (like Version history)", which lies over the note with a scrim. Comments need the note usable beside them: selecting text to comment (D1446) and clicking a highlight (D1433) happen with the panel open.
- Alternatives: (a) the history panel's overlay and scrim. Pro: one look. Con: the scrim blocks the note; without the scrim the panel hides the right of the text. (b) Chosen: docked in the editor pane, the note's column narrowed by the panel's width (at least 344 px, the header's need, found at 1280 px in QA). (c) A fourth grid column in `.workspace`. Con: touches the shared Notes grid.
- Reversible: yes, CSS only (`comments.css`).

**D1454. The threads load when the note opens.** 2026-12-05, UI worker. Highlights are the panel's threads; reading them only with the panel open would hide every highlight until then. One request per opened note (and on tab focus); opening the panel still marks read. Alternative: a lighter anchors-only route (not built; the list is capped at 500 threads). Reversible.

**D1455. Resolve and Reopen toast with Undo.** 2026-12-05, UI worker. The thread leaves the filter on screen when resolved; the toast says where it went and puts it back in one tap. Reversible.

**D1457. ItemTimeline's comment pieces are exported with two optional props.** 2026-12-05, UI worker. `canEditText` and `replyOnDeleted` are additive; the existing call sites pass neither (no change on other screens). Alternative: copying the row into the notes folder (the plan forbids it: the EMOJI lane's composer work must reach note comments). Reversible.

**D1458. `safeNotificationPath` accepts `?thread=<uuid>` on note paths.** 2026-12-05, UI worker. The server's comment links (D1442) would otherwise open the notifications list from the bell. Only that one parameter, only a UUID, only on a path that passes the check without it (T68 unchanged). Reversible.

**D1451. A one-thread read route, and the read marker is allowed for read-only roles.** 2026-12-05, server worker, signed off by the feature director.
- Context: viewers and guests are stopped by the role write gate before any handler; marking comments read writes only their own marker.
- Reasoning: the same exception as "mark own notifications read" in `ROLE_READ_ONLY_ALLOWED_WRITES`; the handler still 404s non-readers (T751).
- Reversible: yes.

**D1459. The MCP tools' shapes, `status` defaulting to open, and the tools offered to chat agents.** 2026-12-05, MCP worker (beyond the brief: the brief named the tools and their arguments, not these).
- Context: every new MCP tool must be classified for chat agents (`NOOK_AGENT_TOOLS` or `NOOK_NEVER_TOOLS` in `server/agents/nookBridge.ts`; `tests/agentsToolsFixes.test.ts` fails otherwise), and the list tool needed a default for `status` and a way to say what it left out.
- Alternatives: (a) never offer them to agents. Pro: nothing new reaches agents. Con: agents already read and write note comments through `list_item_comments` / `comment_on_item` and comment on cards; holding the note tools back adds no safety and hides the thread structure. (b) Chosen: offer them; writes without a proposal kind already run only where the agent may write directly (D352, D359). For `status`: default `all` (pro: nothing hidden) or `open` (chosen: what a reviewing agent acts on, the panel's default tab; `counts` says how many resolved threads were left out). `replyCount` and `url` are added so an agent can report "3 replies" and hand a person the thread's link without building it.
- How it fits: the same classification as the workspace comment tools (`registerAgentTools({ allowed: workTools… })`), the same file-count rule as `forKey` (D1363), the same link as Copy link (D1442).
- Reversible: yes (move the names to `NOOK_NEVER_TOOLS`; change the default).

### Review fixes (2026-12-05)

The independent review's findings and what changed (tests name the finding: `tests/noteCommentsReview.test.ts`, `tests/noteCommentAnchorsPerf.test.ts`, "review …" in `tests/noteCommentsUi.test.tsx`):

- **H1.** Threads are built from their own rows; the list keeps the newest 500 threads (and at most 2000 comments, whole threads, the newest always) and says `truncated`; the panel shows a quiet line. Writes, one-thread reads, and deep links work on any thread. `listComments` is unchanged for every kind.
- **M1.** The text is collapsed once per document version (`collapseText` / `locateAnchorIn` / `buildAnchorIn` in `shared/noteAnchors.ts`, built from slices, not one character at a time; `collapsedOf` memoizes it per text map); the editor plugin locates every anchored thread (resolved ones too, for the panel) and highlights the open ones; the panel reads the located ids instead of matching again; the screen's state changes only when the located ids change; the selection's button keeps document positions and the quote is built when it is used. About 7.5 ms of CPU per keystroke for 50 threads on a 100,000-character note (the review measured about 315 ms).
- **M2.** The D1434 amendment above.
- **M3.** In the panel the comment header stays on one line: the author's name keeps its width (up to 55% of the row), the time and "edited" ellipsize, the edit and delete tools never wrap; the Add reaction button of a comment without reactions waits at the row's end, in the room the header keeps for it, never over the tools. Feature-scoped CSS only (`comments.css`); `CommentItem` elsewhere is unchanged. The highlight that started mid-word in QA ("li|ne for contractors is still") was a QA thread whose stored quote really is that text (made by a scripted selection); the mapping is right (test "review M3c").
- **L2.** Opening the panel marks read up to the newest comment it showed (`upTo`), not up to now; with no comments it marks nothing.
- **L3.** Overlapping list reads use only the latest one's answer; a mark-read asked by a superseded read is done by the one that replaced it; a reaction answered after switching notes leaves the new note alone.
- **L4.** `addComment` tells a note reply's thread participants whatever the route (`comment_on_item`, the generic route, the thread route); the thread route no longer passes its own list, and `addComment` has no `alsoNotify` input any more.
- Left as recorded leftovers (director): L1 (Undo after a purge re-inserting generic rows), L5 (the shared composer placeholder says "⌘ Enter" on phones).

### Final QA fixes (2026-12-05, after the merge with main)

- **d1.** D1442a above.
- **d2.** The hidden quote's label; see the D1434 amendment ("Label").
- **d3.** Supersedes the M3 one-line header (director's decision): in the panel a comment header is two lines at every width. Line 1: avatar, the full name (ellipsis only when the name alone does not fit), the tools at the right (never wrapping; the Add reaction button keeps its reserved room). Line 2 under the name: time · "edited", small and muted, never cut. CSS only (`comments.css`, a zero-height `::after` with `flex-basis: 100%` ends line 1), so `CommentItem`'s markup and every other screen are unchanged.
- **Emoji.** The note comment composer is the shared `CommentBox` on `MentionTextarea`, so the EMOJI lane's `:` list and `EmojiInsertButton` arrived with the merge, with no wiring (`tests/noteCommentsUi.test.tsx`, "emoji in the note comment composer").
- **Access hint.** The Can comment hint ("Read, comment, and react") fits the level menu at 390, 1280, and 1585 px; the cut one is Can edit's older hint (leftover).

## 11. Threat rows and tests

| Id | Risk | Test |
|---|---|---|
| T737 | A non-reader lists or reads a note's threads | every thread route and MCP tool returns the same 404 for a stranger, a binned note, an unknown note |
| T738 | A viewer (level `view`, or a viewer/guest role) writes | start, reply, resolve, react, attach → 403; reads work |
| T739 | A thread id of another note is used under a note the caller can read | 404 on reply, resolve, get |
| T740 | A commenter resolves someone else's thread, or deletes another's comment | 403; the author, an editor (resolve) and the owner (both) succeed |
| T741 | Comment text or the quote leaks through a notification title, a mail, the audit log | titles and mail fixtures hold names and "a note" only; audit details hold ids |
| T742 | A person who lost access still gets the mail or the bell | the mail resolve skips with `access_lost`; `mentionReaders` filters followers |
| T743 | Comments survive a purge, or are lost by Bin and restore | binned → 404, restored → back; purged → rows gone including reactions, file links, thread and read rows |
| T744 | The migration breaks existing shares | existing `view` / `edit` rows, indexes, triggers and views survive; `comment` is accepted after, refused for other words |
| T745 | The `comment` level grants more than commenting | a commenter cannot save a draft, publish, see the draft, open the Access sheet, or see Version history beyond what a viewer may; a thread's quote on draft-only text reaches neither them, a viewer, nor any key (`anchor: null, anchorHidden: true` until published; context only as far as published; D1434 amendment, `tests/noteCommentsReview.test.ts`) |
| T746 | Anchors: wrong occurrence, whitespace, orphan | `locateAnchor` unit tests (unique, repeated with context, collapsed whitespace, across blocks, removed, 1000-char cut) |
| T747 | Undo of a deleted root restores a half thread | delete a root without replies, undo → the comment, its thread row (anchor, resolved state), reactions and files are back |
| T748 | Notification fan-out is wrong | new thread → owner only; reply → owner + participants; mention → once as a mention; never self |
| T749 | A stored quote or body is drawn as HTML | quotes and bodies render as text (React), the decoration never sets innerHTML |
| T750 | MCP: a key without the scope or without reach to the note | tools absent without the scope; NOT_FOUND for a note outside the key's grants, an unreadable note, a binned note, another note's thread; a Can view reader and a Viewer role cannot write; audit rows carry `via: "mcp"` and the key id (`via: "rest"` over REST); files are a count; a reply reopens; resolve follows §4 — built in `tests/noteCommentsMcp.test.ts` |
| T751 | The read marker or summary leaks counts | `summary` and `read` 404 for non-readers |

Client tests: the panel (filter, counts, orphan label, resolve/reopen, reply reopens), the selection button, deep link focus, history (Back closes the panel at 390), and the Access sheet offering "Can comment" for a note and a folder — built in `tests/noteCommentsModel.test.ts`, `tests/noteCommentAnchors.test.ts`, `tests/noteCommentsUi.test.tsx`, `tests/noteCommentsAccessSheet.test.tsx`. T752–T766 are free for tests added while building.

## 12. Not in this lane

Comment search; a "follow this note" switch; suggestions (tracked changes); comments on a specific version; live updates over a socket; emoji `:shortcode` in the composer (lane EMOJI).
