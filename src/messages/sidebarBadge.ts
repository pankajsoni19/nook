import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import type { UnreadCounts } from "../../shared/messages";
import type { SidebarBadge, SidebarBadgeContext } from "../workspaceModules/types";
import { messagesBadge, sameCounts } from "./badgeModel";

/**
 * The Messages row's sidebar badge (D1536), in the main bundle (small: no store, no stream). While the
 * Messages screen is mounted it publishes its live counts here (from the store the stream keeps
 * current); anywhere else the badge polls `GET /api/messages/unread` every 60 s, on window focus and
 * when the tab becomes visible again, as the bell does. The stream is never opened outside the module.
 */

export const UNREAD_POLL_MS = 60_000;

let live: UnreadCounts | null = null;
/**
 * The screen's last counts, shown at once when polling takes over right after leaving Messages (no
 * stale badge before the first poll). Only for a moment: after a sign-out the next person's sidebar
 * must never start from them.
 */
let lastLive: { counts: UnreadCounts; at: number } | null = null;
const SEED_MS = 2000;

/** Tests: forget the published counts. */
export function resetSidebarBadgeForTests() {
  live = null;
  lastLive = null;
  for (const listener of [...listeners]) listener();
}
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => live;

/** The Messages screen's counts, or null when it unmounts (the badge goes back to polling). */
export function publishLiveUnread(counts: UnreadCounts | null) {
  if (sameCounts(live, counts)) return;
  if (live && !counts) lastLive = { counts: live, at: Date.now() };
  live = counts;
  for (const listener of [...listeners]) listener();
}

export const loadUnreadCounts = () => api<UnreadCounts>("/messages/unread");

export function useMessagesSidebarBadge(_context: SidebarBadgeContext): SidebarBadge | null {
  const liveCounts = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [polled, setPolled] = useState<UnreadCounts | null>(null);
  const polling = liveCounts === null;
  useEffect(() => {
    if (!polling) return undefined;
    let alive = true;
    if (lastLive && Date.now() - lastLive.at < SEED_MS) { const seed = lastLive.counts; setPolled((current) => sameCounts(current, seed) ? current : seed); }
    lastLive = null;
    const refresh = () => {
      loadUnreadCounts().then((counts) => { if (alive) setPolled((current) => sameCounts(current, counts) ? current : counts); }, () => undefined);
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") refresh(); }, UNREAD_POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [polling]);
  return messagesBadge(liveCounts ?? polled);
}
