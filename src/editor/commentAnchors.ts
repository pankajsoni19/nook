import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { NoteCommentThread } from "../../shared/noteComments";
import { docText, locateAnchoredThreads, type DocText, type LocatedAnchor } from "../notes/comments/model";

/**
 * Comment anchor highlights (docs/plan/NOTE_COMMENTS.md D1433): a ProseMirror plugin that finds each
 * open, anchored thread's quote in the text the reader is shown (shared/noteAnchors.ts through
 * src/notes/comments/model.ts) and draws it as an inline decoration
 * `span.note-comment-anchor[data-thread]`; the focused thread's gets `is-active`, and `is-flash` for a
 * moment when its quote is chosen in the panel. Decorations, not marks: the note's Markdown is never
 * touched, and it works in read-only editors. Added only by the Notes screen, through NoteEditor's
 * `extraExtensions`, so `noteContentExtensions()` and the Markdown round trip are unchanged.
 *
 * Quotes and ids are only ever attributes and matched text: nothing here sets HTML (T749).
 */

export type AnchorThread = Pick<NoteCommentThread, "id" | "anchor" | "resolved">;

/** What the host hears from the editor; read at call time, so the host may change them later. */
export type CommentAnchorsHost = {
  /** The editor once created, and null when it is destroyed. */
  onEditor?: (editor: Editor | null) => void;
  /** A click on a highlight (not the end of a text selection). */
  onAnchorClick?: (threadId: string) => void;
  /** The selection changed (editable or read-only). */
  onSelection?: (editor: Editor) => void;
  /**
   * The located threads changed (after an edit, or new threads): the ids of the anchored threads whose
   * quote is in the text (resolved ones too), and the text map. Called for every new result; the host
   * keeps what it needs (review M1: it sets state only when the id set changes).
   */
  onLocated?: (ids: ReadonlySet<string>, map: DocText) => void;
};

type AnchorState = {
  threads: readonly AnchorThread[];
  active: string | null;
  flash: string | null;
  map: DocText;
  /** Every anchored thread whose quote is in the text, resolved ones included. */
  found: Array<LocatedAnchor & { resolved: boolean }>;
  /** The highlighted ones: open and found. */
  located: LocatedAnchor[];
  decorations: DecorationSet;
};

export type AnchorMeta = { threads?: readonly AnchorThread[]; active?: string | null; flash?: string | null };

export const commentAnchorsKey = new PluginKey<AnchorState>("noteCommentAnchors");

export const ANCHOR_CLASS = "note-comment-anchor";

/** The decorations for located anchors. Pure. */
export function anchorDecorations(doc: ProseMirrorNode, located: readonly LocatedAnchor[], active: string | null, flash: string | null) {
  return DecorationSet.create(doc, located.map((item) => Decoration.inline(item.from, item.to, {
    class: `${ANCHOR_CLASS}${item.id === active ? " is-active" : ""}${item.id === flash ? " is-flash" : ""}`,
    "data-thread": item.id
  }, { threadId: item.id })));
}

function compute(doc: ProseMirrorNode, threads: readonly AnchorThread[], active: string | null, flash: string | null, previous?: AnchorState, docChanged = true): AnchorState {
  const map = docChanged || !previous ? docText(doc) : previous.map;
  // The text is collapsed once per document version and every quote is matched in it (review M1).
  const relocate = docChanged || !previous || previous.threads !== threads;
  const found = relocate ? locateAnchoredThreads(map, threads) : previous.found;
  const located = relocate ? found.filter((item) => !item.resolved) : previous.located;
  return { threads, active, flash, map, found, located, decorations: anchorDecorations(doc, located, active, flash) };
}

export function commentAnchorsPlugin(host: CommentAnchorsHost) {
  return new Plugin<AnchorState>({
    key: commentAnchorsKey,
    state: {
      init: (_config, state) => compute(state.doc, [], null, null),
      apply(tr, value, _old, next) {
        const meta = tr.getMeta(commentAnchorsKey) as AnchorMeta | undefined;
        if (!meta && !tr.docChanged) return value;
        const threads = meta?.threads ?? value.threads;
        const active = meta && "active" in meta ? meta.active ?? null : value.active;
        const flash = meta && "flash" in meta ? meta.flash ?? null : value.flash;
        return compute(next.doc, threads, active, flash, value, tr.docChanged);
      }
    },
    props: {
      decorations: (state) => commentAnchorsKey.getState(state)?.decorations
    },
    view(view) {
      let reported: LocatedAnchor[] | null = null;
      const report = (state: EditorState) => {
        const current = commentAnchorsKey.getState(state);
        if (!current || current.found === reported) return;
        reported = current.found;
        host.onLocated?.(new Set(current.found.map((item) => item.id)), current.map);
      };
      // A native listener: it works the same in read-only editors (viewers), whose clicks ProseMirror leaves alone.
      const onClick = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target.closest(`.${ANCHOR_CLASS}[data-thread]`) : null;
        if (!target || !view.dom.contains(target)) return;
        // The end of a drag that selected text is a selection, not a click on the highlight.
        const selection = view.dom.ownerDocument.getSelection?.();
        if (selection && !selection.isCollapsed && selection.toString().trim()) return;
        const id = target.getAttribute("data-thread");
        if (id) host.onAnchorClick?.(id);
      };
      view.dom.addEventListener("click", onClick);
      report(view.state);
      return {
        update: (updated) => report(updated.state),
        destroy: () => view.dom.removeEventListener("click", onClick)
      };
    }
  });
}

/** The extension the Notes screen passes to NoteEditor (one per opened note). */
export function createCommentAnchors(host: CommentAnchorsHost) {
  return Extension.create({
    name: "noteCommentAnchors",
    addProseMirrorPlugins() {
      return [commentAnchorsPlugin(host)];
    },
    onCreate() {
      host.onEditor?.(this.editor);
    },
    onDestroy() {
      host.onEditor?.(null);
    },
    onSelectionUpdate() {
      host.onSelection?.(this.editor);
    }
  });
}

/** Sets the threads to highlight, the active one, or the one to flash (no document change, not in Undo). */
export function setCommentAnchors(editor: Editor | null, meta: AnchorMeta) {
  if (!editor || editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(commentAnchorsKey, meta).setMeta("addToHistory", false));
}

/** The located anchors and the text map in a state (tests, the panel). */
export const commentAnchorsState = (state: EditorState) => commentAnchorsKey.getState(state) ?? null;
