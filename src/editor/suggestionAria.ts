import { Plugin, type PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/core";
import { exitSuggestion } from "@tiptap/suggestion";
import { holdTransientLayer } from "../ui/useHistoryDialogGuard";

/**
 * D1766: an open list (`:`, @ or `/`) as a history layer: browser Back closes it as Escape does and
 * stays on the note; Forward never reopens it (it needs its typed trigger). Call the returned release
 * from the renderer's onExit: a list closed any other way (a pick, Escape, typing on, blur) pops its
 * entry, so Back after a pick leaves the note in one step.
 */
export function listHistoryLayer(editor: Editor, key: PluginKey) {
  return holdTransientLayer(() => { if (!editor.isDestroyed) exitSuggestion(editor.view, key); });
}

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
 * list closes. They are set once the list has rendered (D1712): the popover's layout effect reports
 * the option it drew, so `aria-activedescendant` never names an id that is not in the document.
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

/**
 * A fresh list id. The @ list's renderer is made once per editor (the suggestion plugin calls
 * `render()` when its view is created), so its id lasts the editor's life; the `:` list's renderer is
 * made at each opening (emoji.tsx hands each one to the emoji chunk), so its id is per opening.
 */
export const suggestionListId = (kind: "emoji" | "mention") => `${kind}-list-${Math.random().toString(36).slice(2, 9)}`;

/**
 * `activeId` when that option is in the document inside the rendered popover `root`, else null:
 * what a popover's layout effect reports, so the editor only points at an option that exists.
 */
export function renderedOption(root: HTMLElement | null, activeId: string | null) {
  if (!root || !activeId || !root.isConnected) return null;
  const option = root.ownerDocument.getElementById(activeId);
  return option && root.contains(option) ? activeId : null;
}

/**
 * The renderer's side of "attributes after the list rendered": `rendered(activeId)` from the
 * popover's layout effect, `mounted()` once the popover is in the document (a first render can commit
 * before that, when the editor's content is up and ReactRenderer renders synchronously).
 */
export function listAriaSync(listId: string) {
  let dom: HTMLElement | null = null;
  let host: HTMLElement | null = null;
  let last: string | null | undefined;
  const apply = () => {
    if (!dom || !host?.isConnected || last === undefined) return;
    showListAria(dom, listId, last && renderedOption(host, last));
  };
  return {
    open(editable: HTMLElement, element: HTMLElement) { dom = editable; host = element; last = undefined; },
    rendered(activeId: string | null) { last = activeId; apply(); },
    mounted: apply,
    close() { hideListAria(dom, listId); dom = null; host = null; last = undefined; }
  };
}

/**
 * `aria-autocomplete="list"` on the editable element while `editor` can be edited. Unkeyed, so both
 * lists can add it; ProseMirror merges their attributes into one.
 */
export function autocompleteAttribute(editor: Editor) {
  return new Plugin({
    props: { attributes: (): Record<string, string> => editor.isEditable ? { "aria-autocomplete": "list" } : {} }
  });
}

/** The positioned popover of the list the editor points at, if one is open. */
function openListHost(dom: HTMLElement) {
  const id = dom.getAttribute("aria-controls");
  const list = id ? dom.ownerDocument.getElementById(id) : null;
  return list ? list.closest<HTMLElement>(".mention-popover-host, .emoji-suggest-popover-host") ?? list : null;
}

/** Per document, what the last press (pointer or mouse) started on, until shortly after it ended. */
const presses = new WeakMap<Document, { target: EventTarget | null }>();
function pressTracker(doc: Document) {
  const known = presses.get(doc);
  if (known) return known;
  const entry = { target: null as EventTarget | null };
  const press = (event: Event) => { entry.target = event.target; };
  // After the release's own handlers (a blur that follows a touch's mouse events still sees it).
  const release = () => { setTimeout(() => { entry.target = null; }, 0); };
  doc.addEventListener("pointerdown", press, true);
  doc.addEventListener("mousedown", press, true);
  doc.addEventListener("pointerup", release, true);
  doc.addEventListener("mouseup", release, true);
  doc.addEventListener("pointercancel", release, true);
  presses.set(doc, entry);
  return entry;
}

const isActive = (view: EditorView, key: PluginKey) => Boolean((key.getState(view.state) as { active?: boolean } | undefined)?.active);

/**
 * The list closes, with the editor's attributes, when the editor stops being the place to type into
 * it (D1712, as the textarea lists close on blur): focus leaving for anything but the list itself
 * (a press on the list or its scrollbar keeps it, and focus returns to the editor on release; a row
 * picks on mousedown without taking focus), the editor becoming read-only, and the page being left
 * (pagehide: a page restored from the back/forward cache keeps its focus). Closed as Escape
 * closes it: the same trigger stays closed until another is typed.
 */
export function closeWhenLeft(key: PluginKey) {
  return new Plugin({
    props: {
      handleDOMEvents: {
        blur: (view, event) => {
          if (!isActive(view, key)) return false;
          const doc = view.dom.ownerDocument;
          const host = openListHost(view.dom);
          const related = (event as FocusEvent).relatedTarget;
          const pressed = pressTracker(doc).target;
          const inList = (node: EventTarget | null) => Boolean(host && node instanceof Node && host.contains(node));
          if (inList(related) || inList(pressed)) {
            const back = () => { if (!view.isDestroyed && !view.hasFocus() && isActive(view, key)) view.focus(); };
            doc.addEventListener("mouseup", back, { once: true, capture: true });
            doc.addEventListener("pointerup", back, { once: true, capture: true });
            return false;
          }
          exitSuggestion(view, key);
          return false;
        }
      }
    },
    view: (editorView) => {
      const doc = editorView.dom.ownerDocument;
      pressTracker(doc);
      // A page put in the back/forward cache comes back as it was left, focus included: the list is
      // closed on the way out, so Forward shows the note without it (the editor never blurred).
      const onPageHide = () => { if (!editorView.isDestroyed && isActive(editorView, key)) exitSuggestion(editorView, key); };
      doc.defaultView?.addEventListener("pagehide", onPageHide);
      return {
        update: (view) => {
          if (view.editable || !isActive(view, key)) return;
          // Not inside the view's update: a transaction there would be re-entrant.
          queueMicrotask(() => { if (!view.isDestroyed && !view.editable && isActive(view, key)) exitSuggestion(view, key); });
        },
        destroy: () => { doc.defaultView?.removeEventListener("pagehide", onPageHide); }
      };
    }
  });
}
