import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnyExtension, Editor } from "@tiptap/core";
import { ApiError } from "../../api";
import { commentAnchorsState, createCommentAnchors, setCommentAnchors, type CommentAnchorsHost } from "../../editor/commentAnchors";
import { formatRoute } from "../../router";
import { notesRoute } from "../../notesRoute";
import { copyText } from "../../tasks/cardLink";
import { unlinkFromHost } from "../../ui/attachments";
import { errorText, notify } from "../../ui/notify";
import { useHistoryDialogGuard } from "../../ui/useHistoryDialogGuard";
import { deleteItemComment, editItemComment, undoTicket } from "../../ui/workspaceApi";
import type { ItemComment } from "../../../shared/itemActivity";
import type { NoteAnchor } from "../../../shared/noteAnchors";
import { noteThreadHref, type NoteCommentThread, type NoteCommentThreadsResponse } from "../../../shared/noteComments";
import type { ReactionAggregate } from "../../../shared/reactions";
import { getNoteThread, listNoteThreads, markNoteCommentsRead, noteThreadSummary, replyToNoteThread, setNoteThreadResolved, startNoteThread } from "./commentsApi";
import { docRangeToText, newestCommentAt, sameIds, selectionAnchor, shownThreadCounts, threadCounts, threadFilterOf, upsertThread, type ThreadFilter } from "./model";

/**
 * The comments controller for the open note (docs/plan/NOTE_COMMENTS.md §8): the button's counts, the
 * panel's threads and filter, the focused thread, the composer's quote, the selection's Comment
 * button, the editor's highlights, and the panel's history layer (D1448). The panel and the button
 * only draw what this returns.
 */

/** `version` changes when the note is loaded again (a publish, a restore, a discard): the threads are read again (D1449). */
export type CommentsNote = { id: string; canComment?: boolean; isOwner: boolean; version?: string };

/**
 * Where the selection's floating Comment button goes (viewport pixels), and the selection (document
 * positions) it would comment on; its quote is built only when the button is used (review M1).
 */
export type SelectionPrompt = { from: number; to: number; top: number; left: number; above: boolean };

/** `atLoad`: the loaded threads' own counts when they came, so local changes move the server's totals. */
type Loaded = NoteCommentThreadsResponse & { noteId: string; atLoad: { open: number; resolved: number } };

const FLASH_MS = 1400;

export const isPhoneWidth = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;

/** The comment link Copy link puts on the clipboard (D1442): the note's URL with `?thread=`. */
export const threadLink = (noteId: string, threadId: string, origin = window.location.origin) => `${origin}${noteThreadHref(formatRoute(notesRoute("all", noteId)), threadId)}`;

const updateComment = (threads: readonly NoteCommentThread[], commentId: string, change: (comment: ItemComment) => ItemComment) => threads.map((thread) => {
  if (thread.root.id === commentId) return { ...thread, root: change(thread.root) };
  if (!thread.replies.some((reply) => reply.id === commentId)) return thread;
  return { ...thread, replies: thread.replies.map((reply) => reply.id === commentId ? change(reply) : reply) };
});

export function useNoteComments({ note, viewerId, open, setOpen }: { note: CommentsNote | null; viewerId: string; open: boolean; setOpen: (open: boolean) => void }) {
  const noteId = note?.id ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ noteId: string; open: number; unread: number } | null>(null);
  const [filter, setFilter] = useState<ThreadFilter>("open");
  const [activeId, setActiveId] = useState<string | null>(null);
  // The quote a new thread is about (from a selection), shown over the composer.
  const [pendingAnchor, setPendingAnchor] = useState<NoteAnchor | null>(null);
  // Bumped to focus the composer again (a second selection comment while it is open).
  const [composerKey, setComposerKey] = useState(0);
  // The anchored threads whose quote is in the text (set only when the ids change, review M1).
  const [located, setLocated] = useState<ReadonlySet<string> | null>(null);
  const locatedRef = useRef<ReadonlySet<string> | null>(null);
  const [prompt, setPrompt] = useState<SelectionPrompt | null>(null);
  // The read marker as it was when the panel loaded: comments newer than it keep their accent while it is open.
  const [readMarker, setReadMarker] = useState<string | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const threads = loaded && loaded.noteId === noteId ? loaded.threads : null;
  const canComment = loaded && loaded.noteId === noteId ? loaded.canComment : note?.canComment === true;
  const canCommentRef = useRef(canComment);
  canCommentRef.current = canComment;
  const openRef = useRef(open);
  openRef.current = open;
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;

  // ------------------------------------------------------------ loading (D1449)
  const loadSummary = useCallback(() => {
    const id = noteIdRef.current;
    if (!id) return;
    noteThreadSummary(id).then((body) => { if (noteIdRef.current === id) setSummary({ noteId: id, ...body }); }, () => undefined);
  }, []);

  // Reads overlap (a write's reload, focus, the panel opening): only the latest one's answer is used
  // (review L3), and a mark-read asked of a superseded read is done by the one that replaces it.
  const loadSeq = useRef(0);
  const markReadWanted = useRef<string | null>(null);
  const loadThreads = useCallback(async (options: { markRead?: boolean } = {}) => {
    const id = noteIdRef.current;
    if (!id) return null;
    const seq = ++loadSeq.current;
    if (options.markRead) markReadWanted.current = id;
    setError(null);
    try {
      const body = await listNoteThreads(id);
      if (noteIdRef.current !== id || seq !== loadSeq.current) return null;
      const atLoad = threadCounts(body.threads);
      setLoaded({ ...body, noteId: id, atLoad });
      const counts = body.totals ?? atLoad;
      if (markReadWanted.current === id) {
        markReadWanted.current = null;
        setReadMarker(body.lastReadAt);
        // Opening the panel marks the note's comments read (D1447), up to the newest comment it was
        // shown (review L2: one posted while the list loaded stays unread); the badge's accent goes at once.
        setSummary({ noteId: id, open: counts.open, unread: 0 });
        const upTo = newestCommentAt(body.threads);
        if (upTo) markNoteCommentsRead(id, upTo).catch(() => undefined);
      } else setSummary((current) => ({ noteId: id, open: counts.open, unread: current?.noteId === id ? current.unread : 0 }));
      return body;
    } catch (reason) {
      if (noteIdRef.current === id && seq === loadSeq.current) setError(errorText(reason, "Could not load comments"));
      return null;
    }
  }, []);

  // A new note: nothing of the last one stays.
  useEffect(() => {
    setLoaded(null);
    setError(null);
    setActiveId(null);
    setPendingAnchor(null);
    setPrompt(null);
    setFilter("open");
    setLocated(null);
    locatedRef.current = null;
    markReadWanted.current = null;
    setReadMarker(null);
    if (!noteId) return;
    loadSummary();
    // The threads too, without marking them read: the note shows its highlights with the panel closed (D1433).
    if (!openRef.current) void loadThreads();
  }, [noteId, loadSummary, loadThreads]);

  // The note loaded again (same note, new text): the anchors re-locate by themselves; the threads are read again.
  const version = note?.version;
  const seenVersion = useRef<{ noteId: string | null; version: string | undefined }>({ noteId, version });
  useEffect(() => {
    const before = seenVersion.current;
    seenVersion.current = { noteId, version };
    // A new note is read by the effect above; only the same note loaded again is read here.
    if (noteId && before.noteId === noteId && before.version !== version) void loadThreads();
  }, [noteId, version, loadThreads]);

  // The panel opening (or a new note under it) reads the threads and marks them read.
  useEffect(() => {
    if (open && noteId) void loadThreads({ markRead: true });
  }, [open, noteId, loadThreads]);

  // The tab coming back: the threads when the panel is open, the counts otherwise.
  useEffect(() => {
    const onFocus = () => {
      if (!noteIdRef.current) return;
      if (openRef.current) void loadThreads({ markRead: true });
      else { loadSummary(); void loadThreads(); }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadThreads, loadSummary]);

  // ------------------------------------------------------------ the editor (D1433, D1446)
  // Runs on every selection change and scroll frame: it only checks that the selection holds some
  // text and places the button; the quote is built when the button is used (review M1).
  const updatePrompt = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || !canCommentRef.current) { setPrompt(null); return; }
    const { from, to, empty } = editor.state.selection;
    const domSelection = editor.view.dom.ownerDocument.getSelection?.();
    const inEditor = domSelection && !domSelection.isCollapsed && domSelection.anchorNode && editor.view.dom.contains(domSelection.anchorNode);
    const map = commentAnchorsState(editor.state)?.map;
    const range = !empty && inEditor && map ? docRangeToText(map, from, to) : null;
    if (!range || !/\S/.test(map!.text.slice(range.start, range.end))) { setPrompt(null); return; }
    try {
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      const phone = isPhoneWidth();
      // On a phone the button sits above the selection (the system's handles and menu are below and on it).
      const top = phone ? Math.max(8, start.top - 52) : end.bottom + 8;
      const left = Math.min(Math.max(8, phone ? start.left : end.left - 20), window.innerWidth - 140);
      setPrompt((current) => current && current.from === from && current.to === to && current.top === top && current.left === left && current.above === phone ? current : { from, to, top, left, above: phone });
    } catch {
      setPrompt(null);
    }
  }, []);

  const scrollTarget = useRef<string | null>(null);
  const scrollToTarget = useCallback(() => {
    const id = scrollTarget.current;
    const element = id ? editorRef.current?.view.dom.querySelector(`[data-thread="${CSS.escape(id)}"]`) : null;
    if (!element) return;
    scrollTarget.current = null;
    element.scrollIntoView?.({ block: "center" });
  }, []);
  const host = useRef<CommentAnchorsHost>({});
  host.current.onEditor = (editor) => {
    editorRef.current = editor;
    if (!editor) { setPrompt(null); return; }
    // Highlights for what is already loaded (the threads came before the editor).
    if (threadsRef.current) setCommentAnchors(editor, { threads: threadsRef.current, active: activeRef.current });
  };
  host.current.onAnchorClick = (threadId) => focusRef.current(threadId, { scrollEditor: false });
  host.current.onSelection = () => updatePrompt();
  host.current.onLocated = (ids) => {
    // Every edit locates again; the panel and the screen re-render only when the set of ids changes (review M1).
    if (!sameIds(locatedRef.current, ids)) {
      locatedRef.current = ids;
      setLocated(ids);
    }
    if (scrollTarget.current && ids.has(scrollTarget.current)) window.requestAnimationFrame(scrollToTarget);
  };
  const extensions = useMemo<AnyExtension[]>(() => noteId ? [createCommentAnchors({
    onEditor: (editor) => host.current.onEditor?.(editor),
    onAnchorClick: (id) => host.current.onAnchorClick?.(id),
    onSelection: (editor) => host.current.onSelection?.(editor),
    onLocated: (ids, map) => host.current.onLocated?.(ids, map)
  })] : [], [noteId]);

  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  useEffect(() => { if (threads) setCommentAnchors(editorRef.current, { threads }); }, [threads]);
  useEffect(() => { setCommentAnchors(editorRef.current, { active: open ? activeId : null }); }, [activeId, open]);

  // The selection's button follows the page: hidden when the selection leaves the note, moved on scroll.
  useEffect(() => {
    if (!noteId) return undefined;
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(updatePrompt); };
    document.addEventListener("selectionchange", later);
    window.addEventListener("scroll", later, true);
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", later);
      window.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
    };
  }, [noteId, updatePrompt]);
  useEffect(() => { if (!canComment) setPrompt(null); }, [canComment]);

  // ------------------------------------------------------------ panel moves
  const openPanel = useCallback(() => setOpen(true), [setOpen]);
  const closePanel = useCallback(() => setOpen(false), [setOpen]);

  /** The quote of a selection (document positions) in the editor's current text, or null. */
  const anchorOf = (range: { from: number; to: number } | null) => {
    const editor = editorRef.current;
    const map = editor && !editor.isDestroyed ? commentAnchorsState(editor.state)?.map : null;
    return range && map && range.to > range.from ? selectionAnchor(map, range.from, range.to) : null;
  };
  const anchorOfRef = useRef(anchorOf);
  anchorOfRef.current = anchorOf;

  /** Comment on the selection (the floating button, Mod+Alt+M): the panel with a new thread on its quote. */
  const commentOnSelection = useCallback((range?: { from: number; to: number } | null) => {
    if (!canCommentRef.current) return;
    const quote = anchorOfRef.current(range ?? (prompt ? { from: prompt.from, to: prompt.to } : null));
    setPendingAnchor(quote);
    setComposerKey((key) => key + 1);
    setFilter("open");
    setActiveId(null);
    setPrompt(null);
    setOpen(true);
  }, [prompt, setOpen]);

  useEffect(() => {
    if (!noteId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.altKey && (event.metaKey || event.ctrlKey) && event.code === "KeyM")) return;
      if (!canCommentRef.current) return;
      event.preventDefault();
      const selection = editorRef.current?.state.selection;
      commentOnSelection(selection && !selection.empty ? { from: selection.from, to: selection.to } : null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [noteId, commentOnSelection]);

  /** Scrolls the note to a thread's text and flashes it (D1433); on a phone the sheet steps aside first. */
  const showInNote = useCallback((threadId: string) => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    setActiveId(threadId);
    const reveal = () => {
      if (editor.isDestroyed) return;
      setCommentAnchors(editor, { active: threadId, flash: threadId });
      const element = editor.view.dom.querySelector(`[data-thread="${CSS.escape(threadId)}"]`);
      element?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      window.setTimeout(() => { if (!editor.isDestroyed) setCommentAnchors(editor, { flash: null }); }, FLASH_MS);
    };
    if (isPhoneWidth() && openRef.current) {
      setOpen(false);
      window.setTimeout(reveal, 60);
    } else reveal();
  }, [setOpen]);

  /**
   * Focus (D1447): the panel opens on the thread, the right filter, its highlight active. A thread not
   * in the list is read on its own (a deep link to a thread just made); a gone one says so.
   */
  const focusThread = useCallback(async (threadId: string, options: { scrollEditor?: boolean } = {}) => {
    const id = noteIdRef.current;
    if (!id) return;
    setOpen(true);
    setPendingAnchor(null);
    let thread = threadsRef.current?.find((item) => item.id === threadId) ?? null;
    if (!thread) {
      try {
        thread = (await getNoteThread(id, threadId)).thread;
        if (noteIdRef.current !== id) return;
        // A thread from past the list's cap is already in the server's totals: count it as loaded (BL-7).
        setLoaded((current) => {
          if (!current || current.noteId !== id) return current;
          const known = current.threads.some((item) => item.id === thread!.id);
          const atLoad = known ? current.atLoad : { open: current.atLoad.open + (thread!.resolved ? 0 : 1), resolved: current.atLoad.resolved + (thread!.resolved ? 1 : 0) };
          return { ...current, atLoad, threads: upsertThread(current.threads, thread!) };
        });
      } catch (reason) {
        if (noteIdRef.current === id) notify.warning(reason instanceof ApiError && reason.status === 404 ? "That comment is no longer here" : errorText(reason, "Could not open the comment"));
        return;
      }
    }
    setFilter(threadFilterOf(thread));
    setActiveId(threadId);
    // A deep link also brings the thread's text into view, once its highlight is drawn (the threads may still be loading).
    if (options.scrollEditor && !isPhoneWidth()) {
      scrollTarget.current = threadId;
      scrollToTarget();
    }
  }, [setOpen]);
  const focusRef = useRef(focusThread);
  focusRef.current = focusThread;

  // ------------------------------------------------------------ writes (each one reads the threads again, D1449)
  const replace = (thread: NoteCommentThread) => setLoaded((current) => current && current.noteId === thread.noteId ? { ...current, threads: upsertThread(current.threads, thread) } : current);

  const start = async (body: string, attachmentIds: string[]) => {
    if (!noteId) return;
    const { thread } = await startNoteThread(noteId, body, attachmentIds, pendingAnchor);
    replace(thread);
    setPendingAnchor(null);
    setFilter("open");
    setActiveId(thread.id);
    void loadThreads();
  };
  const reply = async (thread: NoteCommentThread, body: string, attachmentIds: string[]) => {
    if (!noteId) return;
    const { thread: next } = await replyToNoteThread(noteId, thread.id, body, attachmentIds);
    replace(next);
    // A reply reopens a resolved thread (D1437): it moves to Open, and the view follows it.
    if (thread.resolved && !next.resolved) setFilter("open");
    setActiveId(next.id);
    void loadThreads();
  };
  const setResolved = async (thread: NoteCommentThread, resolved: boolean) => {
    if (!noteId) return;
    try {
      const { thread: next } = await setNoteThreadResolved(noteId, thread.id, resolved);
      replace(next);
      if (activeRef.current === thread.id) setActiveId(null);
      notify.success(resolved ? "Thread resolved" : "Thread reopened", {
        id: `note-thread-resolved:${thread.id}`,
        action: { label: "Undo", onClick: () => { setNoteThreadResolved(noteId, thread.id, !resolved).then(({ thread: back }) => { replace(back); void loadThreads(); }, (reason) => notify.error(errorText(reason, "Could not undo"))); } }
      });
      void loadThreads();
    } catch (reason) {
      notify.error(errorText(reason, resolved ? "Could not resolve the thread" : "Could not reopen the thread"));
    }
  };
  const copyLink = async (thread: NoteCommentThread) => {
    if (!noteId) return;
    if (await copyText(threadLink(noteId, thread.id))) notify.success("Link copied");
    else notify.error("Could not copy the link");
  };
  const handlers = {
    onEdit: async (comment: ItemComment, body: string) => {
      if (!noteId) return;
      const { comment: next } = await editItemComment("note", noteId, comment.id, body);
      setLoaded((current) => current && current.noteId === noteId ? { ...current, threads: updateComment(current.threads, next.id, () => next) } : current);
      void loadThreads();
    },
    /** Deleted at once, with the shared Undo toast (D813): Undo brings the comment, and a thread's anchor, back. */
    onDelete: async (comment: ItemComment) => {
      if (!noteId) return;
      try {
        const { undoTicket: ticket } = await deleteItemComment("note", noteId, comment.id);
        void loadThreads();
        notify.success("Comment deleted", {
          id: `item-comment-deleted:${comment.id}`,
          action: { label: "Undo", onClick: () => { undoTicket(ticket).then(() => { void loadThreads(); notify.success("Comment restored"); }, (reason) => notify.error(errorText(reason, "Could not undo"))); } }
        });
      } catch (reason) {
        notify.error(errorText(reason, "Could not delete the comment"));
      }
    },
    // Only on the note it was made for (review L3): a reaction answered after switching notes changes nothing.
    onReactions: (commentId: string, update: (current: ReactionAggregate[]) => ReactionAggregate[]) =>
      setLoaded((current) => current && current.noteId === noteId ? { ...current, threads: updateComment(current.threads, commentId, (comment) => ({ ...comment, reactions: update(comment.reactions ?? []) })) } : current),
    onOpenFile: (file: { documentId: string; name: string }) => setPreview(file),
    onRemoveFile: (comment: ItemComment, documentId: string) => {
      unlinkFromHost("item_comment", comment.id, documentId).then(() => { void loadThreads(); }, (reason) => notify.error(errorText(reason, "Could not remove the file")));
    }
  };
  const [preview, setPreview] = useState<{ documentId: string; name: string } | null>(null);

  // ------------------------------------------------------------ history (D1448)
  // Back closes the panel (or the sheet) and leaves the note open; Forward shows it again. Its menus
  // and the reaction picker are layers of their own, opened later, so they close first.
  useHistoryDialogGuard(open && noteId !== null, closePanel, { reopen: openPanel });

  const counts = threads && loaded ? shownThreadCounts(threads, loaded.totals, loaded.atLoad) : null;
  const openCount = counts?.open ?? (summary?.noteId === noteId ? summary.open : 0);
  const unread = summary?.noteId === noteId ? summary.unread : 0;

  return {
    noteId, open, threads, error, canComment, canResolveAny: loaded?.noteId === noteId ? loaded.canResolveAny : false,
    truncated: loaded?.noteId === noteId ? loaded.truncated === true : false,
    filter, setFilter, activeId, setActiveId, pendingAnchor, setPendingAnchor, composerKey,
    located,
    prompt, counts, openCount, unread, readMarker, viewerId,
    extensions, editorRef,
    openPanel, closePanel, commentOnSelection, focusThread, showInNote, reload: loadThreads,
    start, reply, setResolved, copyLink, handlers, preview, setPreview
  };
}

export type NoteCommentsController = ReturnType<typeof useNoteComments>;
