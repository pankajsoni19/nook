import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import type { UnreadCounts } from "../../shared/messages";
import type { SidebarBadge, SidebarBadgeContext } from "../workspaceModules/types";
import { createUnreadPoller, messagesBadge, sameCounts } from "./badgeModel";

/**
 * The Messages row's sidebar badge (D1536, polling amended by the MSG-B review), in the main bundle
 * (small: no store, no stream). While the Messages screen is mounted it publishes its live counts here
 * (from the store the stream keeps current); anywhere else the badge polls `GET /api/messages/unread`
 * every 15 s while the tab is visible, at once on window focus and when the tab becomes visible again,
 * and not at all while it is hidden; a 429 or a failure keeps the last counts and waits 60 s
 * (badgeModel's `createUnreadPoller`). Tabs of the same person share each fetch over a BroadcastChannel,
 * so several open tabs together ask about every 15 s. The stream is never opened outside the module.
 */

export { UNREAD_BACKOFF_MS, UNREAD_POLL_MS } from "./badgeModel";

let live: UnreadCounts | null = null;
/**
 * The screen's last counts, shown at once when polling takes over right after leaving Messages (no
 * stale badge before the first poll). Only for a moment, only to the person whose screen it was, and
 * only in the sidebar that showed them live: after a sign-out the next person's sidebar never starts
 * from them (MSG-B review B8).
 */
let lastLive: { counts: UnreadCounts; at: number; userId: string | null } | null = null;
let liveUser: string | null = null;
const SEED_MS = 2000;

/** Tests: forget the published counts. */
export function resetSidebarBadgeForTests() {
  live = null;
  lastLive = null;
  liveUser = null;
  for (const listener of [...listeners]) listener();
}
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => live;

/** The Messages screen's counts (for `userId`), or null when it unmounts (the badge goes back to polling). */
export function publishLiveUnread(counts: UnreadCounts | null, userId: string | null = null) {
  if (counts && userId !== liveUser) { lastLive = null; liveUser = userId; }
  if (sameCounts(live, counts)) return;
  if (live && !counts) lastLive = { counts: live, at: Date.now(), userId: liveUser };
  live = counts;
  for (const listener of [...listeners]) listener();
}

/** A different person's Messages started on this tab (an in-app sign-out and sign-in): nothing of the last one's counts is kept. */
export function forgetLiveUnread(userId: string) {
  if (liveUser === userId) return;
  lastLive = null;
  liveUser = userId;
}

export const loadUnreadCounts = () => api<UnreadCounts>("/messages/unread");

const CHANNEL_NAME = "nook.messages.unread";
/** The session cookie is the browser's: every tab is the same person, so any tab's counts are ours. */
type Shared = { counts: UnreadCounts };

export function useMessagesSidebarBadge(_context: SidebarBadgeContext): SidebarBadge | null {
  const liveCounts = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [polled, setPolled] = useState<UnreadCounts | null>(null);
  // This sidebar showed the screen's live counts (the same person): it may start from them.
  const sawLive = useRef(false);
  if (liveCounts) sawLive.current = true;
  const polling = liveCounts === null;
  useEffect(() => {
    if (!polling) return undefined;
    const seed = lastLive;
    if (seed && sawLive.current && seed.userId === liveUser && Date.now() - seed.at < SEED_MS) setPolled((current) => sameCounts(current, seed.counts) ? current : seed.counts);
    lastLive = null;
    const show = (counts: UnreadCounts) => setPolled((current) => sameCounts(current, counts) ? current : counts);
    const broadcast = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL_NAME) : null;
    const poller = createUnreadPoller({
      load: loadUnreadCounts,
      onCounts: show,
      onShare: (counts) => { try { broadcast?.postMessage({ counts } satisfies Shared); } catch { /* closed */ } },
      visible: () => document.visibilityState === "visible",
      clock: { setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: (handle) => window.clearTimeout(handle as number), now: () => Date.now() }
    });
    const onShared = (event: MessageEvent<Shared>) => { if (event.data?.counts) poller.receive(event.data.counts); };
    broadcast?.addEventListener("message", onShared);
    const poke = () => poller.poke();
    const onVisible = () => { if (document.visibilityState === "visible") poller.poke(); };
    poller.start();
    window.addEventListener("focus", poke);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      poller.stop();
      broadcast?.removeEventListener("message", onShared);
      broadcast?.close();
      window.removeEventListener("focus", poke);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [polling]);
  return messagesBadge(liveCounts ?? polled);
}
