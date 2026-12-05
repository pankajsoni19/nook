/**
 * Timeline scrolling (docs/plan/MESSAGES.md §5.6 "Scrolling", D1518): manual anchoring, so nothing
 * jumps. Pure maths over measured numbers; the component measures and applies.
 *
 * - Within 80 px of the bottom the timeline sticks to it: new rows, a reaction, an image settling keep
 *   the newest message in view.
 * - Older messages prepended above keep the first visible row exactly where it was (0 px drift).
 * - Scrolled up, new messages never move the view; a pill counts them.
 * - A channel opens at its first unread message when that is above the fold, else at the bottom.
 * - The bottom must be visible for one second before the channel is marked read.
 */

export const STICK_THRESHOLD_PX = 80;
/** Load older messages when the top is this close. */
export const LOAD_OLDER_PX = 600;
export const READ_AFTER_MS = 1000;
/** Space kept above the first unread row when a channel opens at it. */
export const UNREAD_TOP_MARGIN_PX = 48;

export type ScrollMetrics = { scrollTop: number; scrollHeight: number; clientHeight: number };

export const distanceFromBottom = (metrics: ScrollMetrics) => Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);

/** Whether the view sticks to the bottom (within the threshold). */
export const isPinned = (metrics: ScrollMetrics, threshold = STICK_THRESHOLD_PX) => distanceFromBottom(metrics) <= threshold;

/** The bottom is on screen (for marking read): a pixel of slack for fractional layouts. */
export const bottomVisible = (metrics: ScrollMetrics) => distanceFromBottom(metrics) <= 2;

export const shouldLoadOlder = (metrics: ScrollMetrics, hasMoreBefore: boolean, loading: boolean) => hasMoreBefore && !loading && metrics.scrollTop <= LOAD_OLDER_PX;
export const shouldLoadNewer = (metrics: ScrollMetrics, hasMoreAfter: boolean, loading: boolean) => hasMoreAfter && !loading && distanceFromBottom(metrics) <= LOAD_OLDER_PX;

/** A row's box relative to the scroller's content (offsetTop-style). */
export type RowBox = { key: string; top: number; height: number };

/** The anchor to keep while content changes above it: the first row whose bottom is below the viewport's top. */
export type ScrollAnchor = { key: string; offset: number };

export function captureAnchor(rows: readonly RowBox[], scrollTop: number): ScrollAnchor | null {
  for (const row of rows) {
    if (row.top + row.height > scrollTop) return { key: row.key, offset: row.top - scrollTop };
  }
  return null;
}

/** The scrollTop that puts the anchor row back where it was. */
export const restoreScrollTop = (anchor: ScrollAnchor, rowTopNow: number) => Math.max(0, rowTopNow - anchor.offset);

/**
 * Where a channel opens: a permalink's message; else the first unread (the "New" line) when messages
 * arrived since you were last here, even if you had left it scrolled up (MSG-A review B2, Slack); else
 * where you left it (Back/Forward, switching back); else the bottom.
 */
export type OpenTarget = { kind: "bottom" } | { kind: "top" } | { kind: "row"; key: string } | { kind: "anchor"; anchor: ScrollAnchor };

/**
 * `headFirst`: a thread whose replies fit in the view opens at its top, so its first message is whole
 * under the header (QA 390: a tall card root opened with its name and avatar cut off); a long thread
 * opens at its newest replies.
 */
export function openTarget(options: { saved: ScrollAnchor | "bottom" | null; permalinkKey: string | null; unreadKey: string | null; headFirst?: boolean }): OpenTarget {
  if (options.permalinkKey) return { kind: "row", key: options.permalinkKey };
  if (options.unreadKey) return { kind: "row", key: options.unreadKey };
  if (options.saved && options.saved !== "bottom") return { kind: "anchor", anchor: options.saved };
  if (options.saved === null && options.headFirst) return { kind: "top" };
  return { kind: "bottom" };
}

/**
 * The scrollTop for opening at a row: the row near the top with a margin, unless the rest of the
 * channel fits under it, in which case the bottom (so a short unread run reads like any other open).
 */
export function rowOpenScrollTop(rowTop: number, metrics: ScrollMetrics, margin = UNREAD_TOP_MARGIN_PX): number {
  const bottom = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  return Math.min(bottom, Math.max(0, rowTop - margin));
}

/**
 * What the jump pill says: new messages below while scrolled up, else the way back to the newest. It
 * shows whenever the view is not at the bottom (MSG-A review B2: a reader opened at the "New" line, or
 * left a little above the bottom, had no way down but scrolling).
 */
export function jumpPill(options: { pinned: boolean; hasMoreAfter: boolean; newBelow: number }): { label: string } | null {
  if (options.newBelow > 0 && (!options.pinned || options.hasMoreAfter)) return { label: options.newBelow === 1 ? "1 new message" : `${options.newBelow > 99 ? "99+" : options.newBelow} new messages` };
  if (options.hasMoreAfter || !options.pinned) return { label: "Jump to recent" };
  return null;
}

/**
 * The scrollTop that shows a whole row (an inline edit with its Save and Cancel, B1): unchanged when it
 * is already in view; else the least scroll that brings its bottom (or, when taller than the view, its
 * top) on screen.
 */
export function revealScrollTop(rowTop: number, rowHeight: number, metrics: ScrollMetrics, margin = 8): number {
  const top = metrics.scrollTop;
  const bottom = top + metrics.clientHeight;
  const max = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  if (rowHeight + margin * 2 > metrics.clientHeight) return Math.min(max, Math.max(0, rowTop - margin));
  if (rowTop + rowHeight + margin > bottom) return Math.min(max, rowTop + rowHeight + margin - metrics.clientHeight);
  if (rowTop - margin < top) return Math.max(0, rowTop - margin);
  return top;
}

/** The seq to mark read up to, or null when nothing newer than the read position is shown. */
export function readTarget(lastSeq: number | null, lastReadSeq: number | null, unread: boolean): number | null {
  if (lastSeq === null || lastReadSeq === null) return null;
  return lastSeq > lastReadSeq || unread ? Math.max(lastSeq, lastReadSeq) : null;
}
