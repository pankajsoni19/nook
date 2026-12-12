import { useEffect, useLayoutEffect, useRef } from "react";
import { readHistoryDepth } from "../appShellNavigation";

/**
 * MSG-K (D1623): the Threads, Mentions and Search views and the Pins pane come back where they were left
 * when you go Back (or Forward) to them. The place is kept IN the history entry (`history.state`), with the
 * view's key and the entry's depth: a dialog's sentinel entry copies the current state (the shell's own
 * pushes build fresh state), so a copy carried into a newer entry has another depth and is not this
 * entry's (a fresh visit starts at the top). Applied when the view's first content is in (clamped to what
 * is there); MSG-L (D1625): when the place lies beyond what is loaded and the view has a next page, it is
 * kept, the next page asked for, and re-applied as pages arrive (only ever further down), up to
 * RESTORE_PAGES pages or the user's first own input. Content arriving after that never moves the view.
 * Loaded in the views' part, never in the Messages chunk.
 */

export const VIEW_SCROLL_STATE = "nook.msgViewScroll";
export type SavedViewScroll = { key: string; depth: number; top: number };
type Metrics = { scrollHeight: number; clientHeight: number };

/** This entry's saved place for the view `key`, or null (none, another view's, or a copy from an older entry). */
export function savedTop(state: unknown, key: string): number | null {
  if (!state || typeof state !== "object") return null;
  const saved = (state as Record<string, unknown>)[VIEW_SCROLL_STATE] as Partial<SavedViewScroll> | undefined;
  if (!saved || typeof saved !== "object" || saved.key !== key || saved.depth !== readHistoryDepth(state)) return null;
  return typeof saved.top === "number" && Number.isFinite(saved.top) && saved.top > 0 ? saved.top : null;
}

/** The entry's state with the view's place written in (every other key kept). */
export function withSavedTop(state: unknown, key: string, top: number): Record<string, unknown> {
  const base = state && typeof state === "object" ? state as Record<string, unknown> : {};
  return { ...base, [VIEW_SCROLL_STATE]: { key, depth: readHistoryDepth(state), top: Math.max(0, Math.round(top)) } satisfies SavedViewScroll };
}

/** Where to put the view: the saved place, or as far as the content now reaches. */
export const restoreTop = (saved: number, metrics: Metrics) => Math.min(saved, Math.max(0, metrics.scrollHeight - metrics.clientHeight));

const SAVE_AFTER_MS = 150;
/** MSG-L (D1625): at most this many pages are loaded to reach a saved place. */
export const RESTORE_PAGES = 5;

/** A paged view's next page, for a restore that reaches past what is loaded. */
export type RestorePaging = { hasNext: boolean; loading: boolean; loadMore: () => void };
export type RestoreStep = { top: number; keep: boolean; loadNext: boolean };

/**
 * One restore step: where to put the view, whether the place stays pending (short of it, a next page
 * exists, within the page bound) and whether to ask for the next page now (not while one is loading).
 */
export function restoreStep(saved: number, metrics: Metrics, paging: { hasNext: boolean; loading: boolean } | null, pagesAsked: number): RestoreStep {
  const top = restoreTop(saved, metrics);
  if (top >= saved || !paging?.hasNext) return { top, keep: false, loadNext: false };
  if (paging.loading) return { top, keep: true, loadNext: false };
  if (pagesAsked >= RESTORE_PAGES) return { top, keep: false, loadNext: false };
  return { top, keep: true, loadNext: true };
}

/**
 * The scroller's ref and handlers for a view keyed `key`; `ready` once its first content is laid out.
 * The place is written after scrolling settles, and at once on a pointer or key press inside the view
 * (the press that opens a thread or a message must not leave the last scroll unsaved).
 */
export function useViewScroll<T extends HTMLElement>(key: string, ready: boolean, paging: RestorePaging | null = null) {
  const ref = useRef<T>(null);
  const pending = useRef<number | null>(null);
  const pagesAsked = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const due = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { pending.current = savedTop(window.history.state, key); pagesAsked.current = 0; }, [key]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!ready || pending.current === null || !element) return;
    const step = restoreStep(pending.current, element, paging, pagesAsked.current);
    // Only ever further down: a re-apply after a page never pulls the view back.
    if (step.top > element.scrollTop) element.scrollTop = step.top;
    if (!step.keep) pending.current = null;
    if (step.loadNext && paging) { pagesAsked.current += 1; paging.loadMore(); }
  });
  useEffect(() => () => { window.clearTimeout(timer.current); due.current = null; }, []);
  const flush = () => { window.clearTimeout(timer.current); const write = due.current; due.current = null; write?.(); };
  /** The user's own input ends a restore still reaching for its place. */
  const own = () => { pending.current = null; };
  const onScroll = () => {
    const element = ref.current;
    if (!element || pending.current !== null) return;
    const href = window.location.href;
    const depth = readHistoryDepth(window.history.state);
    due.current = () => {
      // Only into the entry it was scrolled in: after a navigation the current entry is another one, and a
      // dialog's sentinel entry keeps the href but has another depth.
      if (window.location.href !== href || readHistoryDepth(window.history.state) !== depth) return;
      window.history.replaceState(withSavedTop(window.history.state, key, element.scrollTop), "", href);
    };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_AFTER_MS);
  };
  return {
    ref, onScroll,
    onPointerDownCapture: () => { own(); flush(); },
    onKeyDownCapture: () => { own(); flush(); },
    onWheelCapture: own,
    onTouchStartCapture: own,
  };
}
