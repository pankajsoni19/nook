# Threaded comments on notes: plan (lane NCOMMENTS)

Status: **planned**. Decisions **D1430–D1459** (§10). Threat rows **T737–T766** (§11). Migration **165** (166–169 reserved for this lane, unused unless a fix needs one).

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

**D1434. An orphaned anchor keeps its thread.** When the quote is not in the text the reader has (deleted, rewritten, or present only in a draft they cannot see), the thread shows its quote as a block quote with "Original text removed" and has no highlight. If the text returns (Undo, a version restore), it re-attaches. The server never computes this; it is a property of the text each reader is shown, which is why the owner (draft) and a viewer (published) can differ, and that is correct.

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

- `GET /api/notes/:id/comment-threads` → `{ threads: NoteCommentThread[], canComment, canResolveAny, lastReadAt }`. Every thread with its comments (at most 500 threads; the generic 1000-comment cap applies), oldest thread first.
- `POST /api/notes/:id/comment-threads` `{ body?, attachmentIds?, confirmed?, anchor?: { quote, prefix?, suffix? } }` → 201 `{ thread }`.
- `POST /api/notes/:id/comment-threads/:threadId/replies` `{ body?, attachmentIds?, confirmed? }` → 201 `{ thread }` (reopened when it was resolved).
- `PATCH /api/notes/:id/comment-threads/:threadId` `{ resolved: boolean }` → `{ thread }`; 403 `NOT_ALLOWED` unless §4 allows.
- `POST /api/notes/:id/comment-threads/read` → `{ lastReadAt }` (upsert of `note_comment_reads`).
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

## 6. Notifications (D1440–D1442)

- **D1440. Who hears.** A new thread: the note's owner. A reply: the owner and everyone who wrote in that thread. An @mention: the mentioned person, as a mention (existing `core.mention`), once, and not again as a follower. Never the writer; only people who can read the note at that moment (`mentionReaders`). Resolving and reopening notify no one.
- **D1441. How.** `commentNotify.ts` learns the note kind: `KIND_FOLLOWERS.note` is the owner, and `addComment` takes an optional `alsoNotify` list (the thread's participants) that the note service passes; other kinds pass nothing and behave exactly as before. Bell rows are the existing `core.comment` topic in the `notes` module ("Ana commented on a note" / "Ana replied to your comment on a note"), one unread row per person and note. Email is the existing `core.comment` template in the `comments` category, grouped for 10 minutes, re-read as the recipient when sent (a note they lost, a binned note, or a deleted comment is left out). Titles and mail hold the writer's name and the kind word only, never comment text or the quote.
- **D1442. Links.** Notification and mail links open the note with the panel on the thread: `<note path>?thread=<rootId>`. `commentsPath` leaves an href with a query alone, so the note service passes that href. The same URL is what **Copy link** copies. The client reads `thread` once, opens the panel, focuses the thread, and removes the parameter with `replaceState` (so Back does not reopen it).

## 7. MCP (D1443)

Under the notes scope pair (`notes:read`, `notes:write-draft`, the pair the note adapter already declares), registered per scope and re-checked in the handlers, item access `{ arg: "noteId", kind: "note" }`, audit `{ via: "mcp", keyId }`, the per-key write buckets:

- `list_note_comment_threads` (read): `{ noteId, status?: "open" | "resolved" | "all" }` → threads with their quote, state, counts, and comments (files as a count, as `forKey` does).
- `get_note_comment_thread` (read): `{ noteId, threadId }`.
- `comment_on_note` (write): `{ noteId, body, threadId? , quote? }`: a reply when `threadId` is given, else a new thread, anchored when `quote` is given (stored as given, no context; it shows as removed if the text is not in the note).
- `resolve_note_comment_thread` (write): `{ noteId, threadId, resolved }`.

No delete and no edit over MCP. REST v1 gets the same tools by the registry, as other tools do.

## 8. UI (D1444–D1450)

- **D1444. A Comments button** in the note toolbar (`MessageSquare`, label "Comments", for every reader), with the open-thread count; the count is accented when there are unread comments. On a phone it is in the ⋯ menu with its count, and the toolbar keeps an icon when there are open threads.
- **D1445. The panel** is the third value of the Notes `panel` state (`"comments"`), drawn as the existing `side-panel` (like Version history) on a computer and as a full-screen sheet at 760 px and below. Header: "Comments", an **Open / Resolved** segmented filter with counts, close. Body: threads, oldest first; each thread shows its quote (click scrolls to the text, or "Original text removed"), the root comment, replies, a reply box, and a ⋯ menu (Resolve / Reopen, Copy link). Footer: a composer for a thread on the whole note. The comment rows and boxes are the ItemTimeline ones (`CommentBox`, the comment row, `CommentReactions`, attachments, the Undo toast), exported from `src/ui/activity/` rather than copied, so the EMOJI lane's composer work reaches them.
- **D1446. Comment on a selection.** With text selected in the note (editable or read-only) and the right to comment, a small **Comment** button floats by the selection (and Mod+Alt+M does the same); it opens the panel with a new-thread composer showing the quote. On a phone the button sits above the selection; long-press selection works because it listens to the editor's selection, not to mouse events.
- **D1447. Focus.** Clicking a highlight or opening a `?thread=` link opens the panel, scrolls the thread into view, and marks it active (and its highlight); a resolved thread switches the filter to Resolved. Opening the panel marks the note's comments read.
- **D1448. History.** The panel is a guarded layer (`useDialogSentinel` / the historyDialogs guard, as the Access sheet's `guardHistory`): Back closes it without leaving the note, Forward reopens it; at 390 px the same holds for the sheet. The thread ⋯ menu and the emoji picker close first on Back/Escape. Targets are at least 44 px on a phone.
- **D1449. Live enough.** Threads reload when the panel opens, after each write, when the note reloads, and when the tab regains focus; no socket.
- **D1450. No new dependency.** The anchoring is about 100 lines of pure code; a W3C annotation package would add a DOM-range layer we do not use.

## 9. Files

- New: `server/migrations/165_note_comments.ts`, `server/notes/comments.ts`, `server/notes/commentRoutes.ts`, `server/notes/mcpCommentTools.ts`, `shared/noteComments.ts`, `shared/noteAnchors.ts`, `src/notes/comments/*` (panel, thread, api, css), `src/editor/commentAnchors.ts`.
- Touched, minimally: `server/migrations/index.ts`, `server/access/levels.ts`, `server/access.ts` (levels read `share_role`), `server/access/itemAccess.ts` (note/folder audience level), `server/activity/comments.ts` + `commentNotify.ts` (`alsoNotify`, note follower, undo rows), `server/index.ts` (one registration), MCP registry, `src/notes/NotesApp.tsx`, `src/App.tsx` (panel type, `?thread=`), `src/editor/NoteEditor.tsx` (one optional `extraExtensions`/anchor prop), `src/ui/activity/ItemTimeline.tsx` (exports). `src/editor/extensions.ts`, `src/editor/slash.ts` and `src/ui/emoji*` are not edited.

## 10. Decisions

D1430 reuse `item_comments` · D1431 quote anchors, no marks · D1432 pure matcher · D1433 decorations · D1434 orphans stay · D1435 `comment` level for notes and folders, audience level · D1436 editors resolve · D1437 reply reopens · D1438 one 404 · D1439 Bin and purge · D1440 who is notified · D1441 through the existing topic and mail · D1442 `?thread=` links · D1443 MCP tools · D1444 button and badge · D1445 panel · D1446 selection comment · D1447 focus · D1448 history · D1449 refresh · D1450 no dependency. D1451–D1459 are free for decisions made while building.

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
| T745 | The `comment` level grants more than commenting | a commenter cannot save a draft, publish, see the draft, open the Access sheet, or see Version history beyond what a viewer may |
| T746 | Anchors: wrong occurrence, whitespace, orphan | `locateAnchor` unit tests (unique, repeated with context, collapsed whitespace, across blocks, removed, 1000-char cut) |
| T747 | Undo of a deleted root restores a half thread | delete a root without replies, undo → the comment, its thread row (anchor, resolved state), reactions and files are back |
| T748 | Notification fan-out is wrong | new thread → owner only; reply → owner + participants; mention → once as a mention; never self |
| T749 | A stored quote or body is drawn as HTML | quotes and bodies render as text (React), the decoration never sets innerHTML |
| T750 | MCP: a key without the scope or without reach to the note | tools absent without the scope; NOT_FOUND for a note outside the key's grants; audit rows carry `via: "mcp"` |
| T751 | The read marker or summary leaks counts | `summary` and `read` 404 for non-readers |

Client tests: the panel (filter, counts, orphan label, resolve/reopen, reply reopens), the selection button, deep link focus, history (Back closes the panel at 390), and the Access sheet offering "Can comment" for a note and a folder. T752–T766 are free for tests added while building.

## 12. Not in this lane

Comment search; a "follow this note" switch; suggestions (tracked changes); comments on a specific version; live updates over a socket; emoji `:shortcode` in the composer (lane EMOJI).
