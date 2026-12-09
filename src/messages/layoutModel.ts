/**
 * The Messages module's pane layout (docs/plan/MESSAGES.md §7.1, D1534, D1535). Pure: the CSS in
 * messages.css carries the same thresholds as container queries on the module (`msg-app`), and
 * tests/messagesModel.test.ts checks that the two agree.
 *
 * The thread never covers the timeline (D1535). By the module's content width W:
 * 1. `three`: the channel column, the timeline (at least 440 px) and the thread
 *    (`clamp(340px, 30%, 400px)` of W) fit side by side;
 * 2. `side`: otherwise, while a thread is open, the channel column collapses (a header button brings it
 *    back by closing the thread) and the timeline and the thread share the width;
 * 3. `replace`: when even those two do not fit (W < 780), the thread replaces the timeline, as on
 *    phones, as a route (Back returns).
 * Without a thread the layout is the channel column and the timeline (`columns`).
 *
 * Keep-alive panes (D1534): the three most recently used channel panes stay mounted, so a switch back
 * to one is a visibility flip. The list is in the order the panes were first opened (a pane never moves
 * in the DOM, which would lose its scroll position); `recent` orders them by use for eviction.
 */

export const LIST_WIDTH = 260;
export const LIST_WIDTH_NARROW = 232;
/** Under this module width the channel column is the narrow one. */
export const LIST_NARROW_BELOW = 1100;
export const TIMELINE_MIN = 440;
export const THREAD_MIN = 340;
export const THREAD_MAX = 400;
export const THREAD_SHARE = 0.3;

export type MessagesLayout = "columns" | "three" | "side" | "replace";

export const listWidth = (width: number) => width < LIST_NARROW_BELOW ? LIST_WIDTH_NARROW : LIST_WIDTH;
export const threadWidth = (width: number) => Math.min(THREAD_MAX, Math.max(THREAD_MIN, width * THREAD_SHARE));

/** The layout for a module content width W (px) and whether a thread is open. */
export function messagesLayout(width: number, threadOpen: boolean): MessagesLayout {
  if (!threadOpen) return "columns";
  const thread = threadWidth(width);
  if (listWidth(width) + TIMELINE_MIN + thread <= width) return "three";
  if (TIMELINE_MIN + thread <= width) return "side";
  return "replace";
}

/** The smallest whole width at which a thread layout applies (the container queries' thresholds). */
export function layoutFrom(mode: "three" | "side"): number {
  for (let width = 0; width <= 4000; width += 1) {
    const layout = messagesLayout(width, true);
    if (layout === mode || (mode === "side" && layout === "three")) return width;
  }
  return Infinity;
}

// ---------------------------------------------------------------- keep-alive panes (D1534)

// MSG-E fixes: 4 (was 3). Rotating through four channels remounted the fourth every time (p95 164 ms, an
// 80–180 ms long task per switch, QA 1585); with four kept: p95 52 ms, no long task after the first round,
// about 2,000 more DOM nodes (10,070 in all with four long channels) and no heap growth measured.
export const KEEP_ALIVE_PANES = 4;

/** One kept channel pane: its short id, the route it last showed, and when it was last used. */
export type KeptPane<R> = { shortId: string; route: R; used: number };

/**
 * The kept panes after `route` (a channel's) is shown: its entry takes the route and the newest use;
 * a new one is appended; past `limit`, the least recently used other pane goes. Returns `panes` itself
 * when nothing changed (no re-render).
 */
export function keepPane<R>(panes: readonly KeptPane<R>[], shortId: string, route: R, same: (left: R, right: R) => boolean, limit = KEEP_ALIVE_PANES): KeptPane<R>[] {
  const newest = panes.reduce((max, pane) => Math.max(max, pane.used), 0);
  const at = panes.findIndex((pane) => pane.shortId === shortId);
  if (at >= 0) {
    const pane = panes[at]!;
    if (pane.used === newest && same(pane.route, route)) return panes as KeptPane<R>[];
    return panes.map((item, index) => index === at ? { shortId, route, used: pane.used === newest ? newest : newest + 1 } : item);
  }
  let next = [...panes, { shortId, route, used: newest + 1 }];
  while (next.length > limit) {
    const oldest = next.filter((pane) => pane.shortId !== shortId).reduce((min, pane) => pane.used < min.used ? pane : min);
    next = next.filter((pane) => pane !== oldest);
  }
  return next;
}

/** The kept panes without those `alive` refuses (a channel removed, left, lost; the active one always stays). */
export function prunePanes<R>(panes: readonly KeptPane<R>[], activeShortId: string | null, alive: (shortId: string) => boolean): KeptPane<R>[] {
  const next = panes.filter((pane) => pane.shortId === activeShortId || alive(pane.shortId));
  return next.length === panes.length ? panes as KeptPane<R>[] : next;
}
