/**
 * MSG-G (D1607, D1608): an open edit box at phone width is a Back target, and its words outlive it.
 *
 * - **The history entry.** At phone width (and only there) an open edit is a layer of the app's history
 *   guard (useHistoryDialogGuard), like the action sheet and the `@channel` dialog: Back closes it and
 *   keeps the conversation; Forward never reopens it; Save, Cancel and Escape close it through the same
 *   guard, so no entry is left behind. One pane's edit at a time: the pane on screen.
 * - **The draft.** An edit box that closes any way but Save or Cancel (Back, the conversation pruned
 *   from the kept panes, posting ended) keeps its words as that message's edit draft for the session
 *   (memory only), shown again when Edit is opened on that message; Save or Cancel clears it. Nothing
 *   changed: nothing kept. A draft of a message changed elsewhere meanwhile still opens (the person's
 *   words win; Cancel shows the new text); one of a deleted message is never shown again.
 */

/** Whether the pane's open edit takes a history entry now. */
export function editIsBackTarget(state: { phone: boolean; active: boolean; editingId: string | null }): boolean {
  return state.phone && state.active && state.editingId !== null;
}

export type EditDraft = { markdown: string; error: string | null; removeFileIds?: string[] };

/**
 * What an edit box leaves when it closes: null after Save or Cancel (`finished`), or when nothing
 * changed (the message's own words, and no file marked for removal); else the words, in the stored syntax.
 */
export function draftOnClose(close: { finished: boolean; original: string; current: string; stored: () => string; removeFileIds: readonly string[] }): EditDraft | null {
  if (close.finished) return null;
  if (close.current === close.original && !close.removeFileIds.length) return null;
  return { markdown: close.stored(), error: null, removeFileIds: [...close.removeFileIds] };
}
