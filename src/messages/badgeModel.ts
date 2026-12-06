import type { ChannelSummary, UnreadCounts } from "../../shared/messages";
import type { SidebarBadge } from "../workspaceModules/types";

/**
 * The Messages row's sidebar badge (D1536). Pure. A yellow count for what is addressed to you (unread
 * mentions; unread DM messages join it when DMs ship), else a dot when any channel has unread
 * messages, else nothing. The counts come from the live store inside Messages and from
 * `GET /api/messages/unread` elsewhere.
 */

/** Your counts from the channel list (what the server sums for the unread endpoint). */
export function unreadCountsOf(channels: readonly (Pick<ChannelSummary, "unread" | "mentionCount"> & { muted?: boolean })[]): UnreadCounts {
  let unreadChannels = 0;
  let mentions = 0;
  for (const channel of channels) {
    // A muted conversation is never a dot (D1557); a direct mention in it still counts (the server sends that count).
    if (channel.unread && !channel.muted) unreadChannels += 1;
    mentions += Math.max(0, channel.mentionCount || 0);
  }
  return { unreadChannels, mentions };
}

export function messagesBadge(counts: UnreadCounts | null): SidebarBadge | null {
  if (!counts) return null;
  if (counts.mentions > 0) {
    const amount = counts.mentions >= 100 ? "100 or more" : String(counts.mentions);
    return { kind: "count", count: counts.mentions, label: `${amount} ${counts.mentions === 1 ? "mention" : "mentions"}` };
  }
  if (counts.unreadChannels > 0) return { kind: "dot", label: "unread messages" };
  return null;
}

/** Two counts the same (a poll or a store change that changed nothing keeps the badge as it is). */
export const sameCounts = (left: UnreadCounts | null, right: UnreadCounts | null) =>
  left === right || Boolean(left && right && left.unreadChannels === right.unreadChannels && left.mentions === right.mentions);

// ---------------------------------------------------------------- polling outside Messages (D1536 as amended)

/** How often the badge asks outside Messages while the tab is visible. */
export const UNREAD_POLL_MS = 15_000;
/** After a 429 or a failure: wait this long (the endpoint allows 30 a minute per person). */
export const UNREAD_BACKOFF_MS = 60_000;

export type PollClock = { setTimeout: (run: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void; now: () => number };

/**
 * The badge's poll outside Messages (pure apart from the injected clock and loader, so it is tested with
 * fake timers): asks at once, then every UNREAD_POLL_MS while the tab is visible; nothing while it is
 * hidden (it asks again the moment it is visible); a focus or a visible tab asks at once unless it is
 * backing off. A 429 or a failure keeps the last counts and waits UNREAD_BACKOFF_MS. Counts another tab
 * of the same person just fetched (`receive`, over a BroadcastChannel) count as a poll here: the next
 * one waits a full interval, so several open tabs together still ask about every 15 s, not each.
 */
export function createUnreadPoller(options: {
  load: () => Promise<UnreadCounts>;
  onCounts: (counts: UnreadCounts) => void;
  /** After a poll of this tab that worked: tell the other tabs. */
  onShare?: (counts: UnreadCounts) => void;
  visible: () => boolean;
  clock: PollClock;
}) {
  const { clock } = options;
  let timer: unknown = null;
  let inFlight = false;
  let stopped = true;
  let backoffUntil = 0;
  let due = false;

  const schedule = (ms: number) => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => { timer = null; tick(); }, ms);
  };
  const tick = () => {
    if (stopped) return;
    if (!options.visible()) { due = true; return; }
    poll();
  };
  const poll = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    due = false;
    options.load().then((counts) => {
      inFlight = false;
      if (stopped) return;
      options.onCounts(counts);
      options.onShare?.(counts);
      schedule(UNREAD_POLL_MS);
    }, () => {
      inFlight = false;
      if (stopped) return;
      // A 429 or any failure: the last counts stay on the badge; ask again after the back-off.
      backoffUntil = clock.now() + UNREAD_BACKOFF_MS;
      schedule(UNREAD_BACKOFF_MS);
    });
  };
  return {
    start() { stopped = false; poll(); },
    stop() { stopped = true; if (timer !== null) clock.clearTimeout(timer); timer = null; },
    /** Window focus, or the tab became visible: ask now (not while backing off: the timer will). */
    poke() {
      if (stopped || !options.visible() || inFlight) return;
      if (clock.now() < backoffUntil) { if (due && timer === null) schedule(backoffUntil - clock.now()); return; }
      poll();
    },
    /** Another tab's fresh counts: shown here, and this tab's next poll waits a full interval. */
    receive(counts: UnreadCounts) {
      if (stopped) return;
      options.onCounts(counts);
      if (!inFlight && clock.now() >= backoffUntil) schedule(UNREAD_POLL_MS);
    }
  };
}
