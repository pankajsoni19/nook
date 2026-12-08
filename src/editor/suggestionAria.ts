import { Plugin } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/core";

/**
 * The rich editor's `:` and @ lists point at themselves from the editable element, as the textarea
 * versions do (emojiTextarea.tsx, MentionTextarea.tsx): `aria-autocomplete="list"` while the editor
 * can be edited, and while a list is open `aria-expanded="true"`, `aria-controls` (the listbox) and
 * `aria-activedescendant` (the active option, none while nothing can be picked). The editor keeps
 * its own role (none: a contenteditable is a text box) and gets no `aria-haspopup`, as the textarea
 * (D1704).
 *
 * The open-list attributes are set on the view's DOM directly: ProseMirror ignores attribute changes
 * on its root and only rewrites the attributes its `attributes` props name, so these stay until the
 * list closes.
 */

/** Marks the editable element as pointing at `listId`, its active option `activeId` (or none). */
export function showListAria(dom: HTMLElement, listId: string, activeId: string | null) {
  dom.setAttribute("aria-expanded", "true");
  dom.setAttribute("aria-controls", listId);
  if (activeId) dom.setAttribute("aria-activedescendant", activeId);
  else dom.removeAttribute("aria-activedescendant");
}

/** Removes them when they still point at `listId` (the other list may have opened in between). */
export function hideListAria(dom: HTMLElement | null, listId: string) {
  if (!dom || dom.getAttribute("aria-controls") !== listId) return;
  dom.removeAttribute("aria-expanded");
  dom.removeAttribute("aria-controls");
  dom.removeAttribute("aria-activedescendant");
}

/** A fresh list id (each opening of a list gets its own). */
export const suggestionListId = (kind: "emoji" | "mention") => `${kind}-list-${Math.random().toString(36).slice(2, 9)}`;

/**
 * `aria-autocomplete="list"` on the editable element while `editor` can be edited. Unkeyed, so both
 * lists can add it; ProseMirror merges their attributes into one.
 */
export function autocompleteAttribute(editor: Editor) {
  return new Plugin({
    props: { attributes: (): Record<string, string> => editor.isEditable ? { "aria-autocomplete": "list" } : {} }
  });
}
