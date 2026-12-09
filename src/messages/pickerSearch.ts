import { useEffect } from "react";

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

/** While `on` (a picker sheet is open): a typed character in the sheet goes to its search field. */
export function useTypeToSearch(on: boolean) {
  useEffect(() => {
    if (!on) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (!typesIntoSearch(event)) return;
      const search = searchToTake(document.activeElement);
      if (!search) return;
      event.preventDefault();
      typeIntoSearch(search, event.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on]);
}
