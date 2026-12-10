import { useLayoutEffect } from "react";

/**
 * MSG-G (D1608): the full emoji picker as a phone sheet opens with focus on an emoji (so the on-screen
 * keyboard stays down for someone who only taps one). A printable key typed while focus is anywhere in
 * the sheet but its search field (a hardware keyboard) moves focus there and goes in, as on a wide
 * screen where the search has focus from the start. Arrows, Enter, Space and Escape keep their places'
 * meanings (move, pick, close). Messages only: the shared picker is unchanged.
 */

type KeyLike = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "isComposing" | "defaultPrevented">;

/** Whether a key is text for the search (one character, no modifier but Shift, not Space, not mid-IME). */
export function typesIntoSearch(event: KeyLike): boolean {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
  return [...event.key].length === 1 && event.key !== " ";
}

const SEARCH = ".emoji-picker-head input";

/** The search field of the picker sheet that holds `target`, when `target` is not that field itself. */
export function searchToTake(target: Element | null): HTMLInputElement | null {
  const sheet = target?.closest(".ui-sheet");
  const search = sheet?.querySelector<HTMLInputElement>(SEARCH) ?? null;
  return search && search !== target ? search : null;
}

/** Puts `text` at the end of the search field as typing would (React's onChange sees it). */
export function typeIntoSearch(search: HTMLInputElement, text: string) {
  search.focus({ preventScroll: true });
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, search.value + text);
  search.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Where a typed character goes while a picker sheet is open or opening: the sheet's search when focus is
 * on another place in the sheet, or outside any sheet (the composer kept focus, or nothing has it in
 * the frame before the sheet focuses an emoji); `"wait"` while no sheet search exists yet (the picker's
 * code still loading: the key is held, then typed in); null to leave the key alone (focus in the
 * search itself, or in a sheet without one).
 */
export function routeTypedKey(active: Element | null, root: ParentNode): HTMLInputElement | "wait" | null {
  const inSheet = searchToTake(active);
  if (inSheet) return inSheet;
  if (active?.closest(".ui-sheet")) return null;
  const open = root.querySelector<HTMLInputElement>(`.ui-sheet ${SEARCH}`);
  if (open) return open === active ? null : open;
  return "wait";
}

/** How long keys typed before the sheet's search exists are held for it (a failed load drops them). */
export const HOLD_FOR_SEARCH_MS = 3_000;

/**
 * While `on` (a picker sheet is open or opening): a typed character goes to its search field. With
 * `openingOnly` (the wide popover, whose search has focus from the start): only the keys typed before
 * its search exists are held for it; once it is up, nothing here runs.
 */
export function useTypeToSearch(on: boolean, openingOnly = false) {
  useLayoutEffect(() => {
    if (!on) return undefined;
    let held = "";
    let frame = 0;
    let since = 0;
    const route = (): HTMLInputElement | "wait" | null => openingOnly ? document.querySelector<HTMLInputElement>(SEARCH) ?? "wait" : routeTypedKey(document.activeElement, document);
    const flush = () => {
      frame = 0;
      const to = route();
      if (to instanceof HTMLInputElement) { typeIntoSearch(to, held); held = ""; return; }
      if (to === "wait" && performance.now() - since < HOLD_FOR_SEARCH_MS) { frame = requestAnimationFrame(flush); return; }
      held = "";
    };
    const onKey = (event: KeyboardEvent) => {
      if (!typesIntoSearch(event)) return;
      const to = route();
      // The wide popover once up: its search has focus and takes keys itself.
      if (to === null || (openingOnly && to !== "wait" && !held)) return;
      event.preventDefault();
      if (to !== "wait" && !held) { typeIntoSearch(to, event.key); return; }
      if (!held) since = performance.now();
      held += event.key;
      if (!frame) frame = requestAnimationFrame(flush);
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (frame) cancelAnimationFrame(frame); };
  }, [on, openingOnly]);
}
