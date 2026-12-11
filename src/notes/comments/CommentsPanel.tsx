import { useEffect, useId, useMemo, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Link2, MessageSquare, MessageSquarePlus, RotateCcw, X } from "lucide-react";
import { relativeTime } from "../../files/format";
import { ReportOverflowMenu, type MenuItem } from "../../reports/reportCommands";
import { CommentBox, CommentItem } from "../../ui/activity/ItemTimeline";
import { AttachmentPreview } from "../../ui/attachments";
import { focusFromScript } from "../../ui/scriptFocus";
import type { MentionTarget } from "../../ui/mentions/mentionsApi";
import type { NoteCommentThread } from "../../../shared/noteComments";
import { anchorStateOf, canEditText, filterThreads, threadUnread } from "./model";
import type { NoteCommentsController } from "./useNoteComments";
import "./comments.css";

/**
 * The note's Comments button, panel, and the selection's Comment button (docs/plan/NOTE_COMMENTS.md
 * D1444–D1446). A side panel docked in the editor pane on a computer (the note stays readable and
 * selectable beside it) and a full-screen sheet at 760 px and below. The comment rows, boxes,
 * reactions, files, mentions, and the Undo toast are ItemTimeline's.
 */

const badge = (count: number) => count > 99 ? "99+" : String(count);

/** The toolbar's Comments button with the open-thread count, accented while comments are unread (D1444). */
export function CommentsButton({ comments, onToggle }: { comments: Pick<NoteCommentsController, "open" | "openCount" | "unread">; onToggle: () => void }) {
  const { open, openCount, unread } = comments;
  const label = `Comments${openCount ? `, ${openCount} open` : ""}${unread ? `, ${unread} unread` : ""}`;
  return <button type="button" className={`icon-button note-comments-button${openCount ? " has-threads" : ""}${unread ? " has-unread" : ""}`}
    onClick={onToggle} aria-label={label} title="Comments" aria-pressed={open}>
    <MessageSquare aria-hidden="true" />
    {openCount > 0 && <span className="note-comments-badge" aria-hidden="true">{badge(openCount)}</span>}
  </button>;
}

/** The phone ⋯ menu's Comments entry, with its count. */
export function CommentsMenuEntry({ comments, onSelect }: { comments: Pick<NoteCommentsController, "openCount" | "unread">; onSelect: () => void }) {
  return <button type="button" className="note-comments-menu-entry" onClick={onSelect}>
    <MessageSquare />Comments
    {comments.openCount > 0 && <span className={`note-comments-menu-count${comments.unread ? " has-unread" : ""}`}>{badge(comments.openCount)}</span>}
  </button>;
}

/** The floating Comment button by a selection (D1446): the selection's quote goes to a new thread. */
export function SelectionCommentButton({ comments }: { comments: Pick<NoteCommentsController, "prompt" | "commentOnSelection"> }) {
  const { prompt, commentOnSelection } = comments;
  if (!prompt || typeof document === "undefined") return null;
  const act = () => commentOnSelection({ from: prompt.from, to: prompt.to });
  // Pressing it must not take the selection away first (that would hide the button before the click).
  return createPortal(<button type="button" className={`note-comment-selection-button${prompt.above ? " is-above" : ""}`} style={{ top: prompt.top, left: prompt.left }}
    onPointerDown={(event) => { event.preventDefault(); act(); }}
    onMouseDown={(event) => event.preventDefault()}
    onClick={(event) => { if (event.detail === 0) act(); }}
    aria-label="Comment on the selected text" title="Comment (Ctrl+Alt+M)">
    <MessageSquarePlus aria-hidden="true" /><span>Comment</span>
  </button>, document.body);
}

function Quote({ thread, comments }: { thread: NoteCommentThread; comments: NoteCommentsController }) {
  // The ids the editor located: the panel never matches quotes itself (review M1).
  const state = anchorStateOf(comments.located, thread);
  // A quote on text this reader may not see (draft only): the server sent no quote (review M2).
  if (state === "hidden") return <div className="note-comment-quote is-hidden"><span className="note-comment-orphan">On text that isn't in the published note</span></div>;
  const anchor = thread.anchor;
  if (!anchor) return null;
  if (state === "orphan") return <div className="note-comment-quote is-orphan">
    <blockquote>{anchor.quote}</blockquote>
    <span className="note-comment-orphan">Original text removed</span>
  </div>;
  // Resolved threads have no highlight, so their quote is only shown.
  if (thread.resolved) return <div className="note-comment-quote is-static"><blockquote>{anchor.quote}</blockquote></div>;
  return <button type="button" className="note-comment-quote" onClick={(event) => { event.stopPropagation(); comments.showInNote(thread.id); }} title="Show in the note">
    <blockquote>{anchor.quote}</blockquote>
  </button>;
}

function Thread({ thread, comments, target }: { thread: NoteCommentThread; comments: NoteCommentsController; target: MentionTarget }) {
  const active = comments.activeId === thread.id;
  const unread = comments.readMarker !== undefined && threadUnread(thread, comments.viewerId, comments.readMarker);
  const items: MenuItem[] = [
    ...(thread.canResolve ? [thread.resolved
      ? { id: "reopen", label: "Reopen", icon: <RotateCcw aria-hidden="true" />, onSelect: () => { void comments.setResolved(thread, false); } }
      : { id: "resolve", label: "Resolve", icon: <CheckCircle2 aria-hidden="true" />, onSelect: () => { void comments.setResolved(thread, true); } }] : []),
    { id: "copy", label: "Copy link", icon: <Link2 aria-hidden="true" />, onSelect: () => { void comments.copyLink(thread); } }
  ];
  return <li className={`note-comment-thread${active ? " is-active" : ""}${unread ? " is-unread" : ""}${thread.resolved ? " is-resolved" : ""}`} data-thread-id={thread.id}
    onClick={() => { if (!active) comments.setActiveId(thread.id); }}>
    <div className="note-comment-thread-top">
      {thread.anchor || thread.anchorHidden ? <Quote thread={thread} comments={comments} /> : <span className="note-comment-scope">On the note</span>}
      {unread && <span className="note-comment-unread" title="New">New</span>}
      <ReportOverflowMenu compact className="note-comment-thread-menu" label="Thread actions" items={items} />
    </div>
    {thread.resolved && <p className="note-comment-resolved"><CheckCircle2 aria-hidden="true" />Resolved{thread.resolvedByName ? ` by ${thread.resolvedByName}` : ""}{thread.resolvedAt ? <> · <time dateTime={thread.resolvedAt}>{relativeTime(thread.resolvedAt)}</time></> : null}</p>}
    <ol className="ui-timeline-list note-comment-thread-comments" aria-label="Comments in this thread">
      <CommentItem comment={thread.root} replies={thread.replies} canComment={comments.canComment} handlers={comments.handlers} target={target}
        canEditText={(comment) => canEditText(comment, comments.viewerId)} replyOnDeleted keepActionsClear
        onReply={(body, files) => comments.reply(thread, body, files)} />
    </ol>
  </li>;
}

export function CommentsPanel({ comments }: { comments: NoteCommentsController }) {
  const headingId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { noteId, threads, filter, setFilter, counts, canComment, pendingAnchor, activeId, error } = comments;
  const target = useMemo<MentionTarget>(() => ({ kind: "note", id: noteId ?? "" }), [noteId]);
  const shown = useMemo(() => threads ? filterThreads(threads, filter) : [], [threads, filter]);

  // Focus goes to the heading as the panel opens (the composer takes it for a selection comment), and back to the opener after.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!pendingAnchor) focusFromScript(headingRef.current, { preventScroll: true });
    return () => { if (opener?.isConnected && !document.activeElement?.closest?.(".editor-pane .ProseMirror")) opener.focus({ preventScroll: true }); };
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The focused thread scrolls into view in the panel.
  useEffect(() => {
    if (!activeId) return;
    const element = listRef.current?.querySelector(`[data-thread-id="${CSS.escape(activeId)}"]`);
    element?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, filter, threads]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // Escape in a composer with text keeps the text (and the panel).
    if (event.target instanceof HTMLTextAreaElement && event.target.value.trim()) return;
    event.preventDefault();
    comments.closePanel();
  };

  const empty = filter === "open"
    ? canComment ? "No open comments. Select text in the note to comment on it, or write below." : "No open comments."
    : "No resolved comments.";

  return <aside className="note-comments-panel" aria-labelledby={headingId} onKeyDown={onKeyDown}>
    <header className="note-comments-header">
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>Comments</h2>
      <div className="note-comments-filter" role="group" aria-label="Show">
        <button type="button" aria-pressed={filter === "open"} onClick={() => setFilter("open")}>Open<span className="note-comments-filter-count">{counts?.open ?? "–"}</span></button>
        <button type="button" aria-pressed={filter === "resolved"} onClick={() => setFilter("resolved")}>Resolved<span className="note-comments-filter-count">{counts?.resolved ?? "–"}</span></button>
      </div>
      <button type="button" className="icon-button note-comments-close" onClick={comments.closePanel} aria-label="Close comments" title="Close"><X /></button>
    </header>
    <div className="note-comments-body" ref={listRef} aria-busy={threads === null && !error ? true : undefined}>
      {error && <p className="note-comments-error" role="alert">{error} <button type="button" className="ui-text-button" onClick={() => { void comments.reload({ markRead: true }); }}>Retry</button></p>}
      {threads === null
        ? !error && <p className="note-comments-status" role="status">Loading comments…</p>
        : shown.length === 0
          ? <p className="note-comments-empty">{empty}</p>
          : <ol className="note-comments-threads" aria-label={filter === "open" ? "Open threads" : "Resolved threads"}>
            {shown.map((thread) => <Thread key={thread.id} thread={thread} comments={comments} target={target} />)}
          </ol>}
      {threads !== null && comments.truncated && <p className="note-comments-truncated">Only the newest threads are shown here. Older ones still open from their links.</p>}
    </div>
    <footer className="note-comments-footer">
      {canComment
        ? <>
          {pendingAnchor && <div className="note-comment-pending">
            <blockquote>{pendingAnchor.quote}</blockquote>
            <button type="button" className="icon-button" onClick={() => comments.setPendingAnchor(null)} aria-label="Comment on the whole note instead" title="Remove the quote"><X /></button>
          </div>}
          <CommentBox key={comments.composerKey} target={target} label={pendingAnchor ? "Comment on the selected text" : "Comment on this note"} submitLabel="Comment" files autoFocus={pendingAnchor !== null} keepActionsClear
            onSubmit={(body, files) => comments.start(body, files)} />
        </>
        : <p className="note-comments-readonly">You can read the comments on this note.</p>}
    </footer>
    {comments.preview && <AttachmentPreview documentId={comments.preview.documentId} name={comments.preview.name} onClose={() => comments.setPreview(null)} />}
  </aside>;
}
