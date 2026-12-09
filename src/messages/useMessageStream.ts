import { useEffect, useState } from "react";
import { MESSAGE_EVENT_TYPES, type MessageEventData } from "../../shared/messages";
import { eventsUrl } from "./api";
import type { MessagesStore } from "./store";
import { forgetMentionables } from "./useComposerMentions";

/**
 * The live stream (docs/plan/MESSAGES.md §5.4, D1507): one EventSource per tab, opened after the
 * bootstrap at its `lastEventId`. The browser reconnects by itself and resumes with Last-Event-ID; a
 * `reset` (a gap the log no longer covers) refetches the bootstrap and marks every cached channel
 * stale. When the stream cannot open (429 TOO_MANY_STREAMS: too many tabs; a proxy that buffers) the
 * tab polls `/bootstrap` every 15 s and tries the stream again with a growing pause.
 *
 * `state` drives the reconnecting bar: "live", "connecting" (first open), "reconnecting" (dropped,
 * the browser is retrying), "polling" (no stream).
 */

export type StreamState = "connecting" | "live" | "reconnecting" | "polling" | "gone";

export const STREAM_POLL_MS = 15_000;

/** The pause before trying the stream again after it closed for good (1 s, 2 s, 4 s … 60 s). */
export const streamRetryMs = (failures: number) => Math.min(60_000, 1000 * 2 ** Math.max(0, Math.min(failures, 6)));

/**
 * MSG-F (T809): after a `mentionables.changed` frame the open conversation asks again whether agents may
 * be mentioned (`you.canMentionAgents`): once, a moment later, spread over a second (the frame reaches
 * every open stream at once, so the reloads do not all land together).
 */
export const mentionablesReloadMs = (random = Math.random()) => 400 + Math.round(random * 1000);

export function useMessageStream(store: MessagesStore, enabled: boolean, onReset: () => void, onMentionables?: () => void): StreamState {
  const [state, setState] = useState<StreamState>("connecting");
  useEffect(() => {
    if (!enabled) return undefined;
    let source: EventSource | null = null;
    let closed = false;
    let failures = 0;
    let retry: number | null = null;
    let poll: number | null = null;
    let reload: number | null = null;
    const stopPolling = () => { if (poll !== null) { window.clearInterval(poll); poll = null; } };
    const startPolling = () => {
      if (poll !== null) return;
      setState("polling");
      poll = window.setInterval(() => { if (document.visibilityState !== "hidden") onReset(); }, STREAM_POLL_MS);
    };
    const open = () => {
      if (closed) return;
      if (typeof EventSource === "undefined") { startPolling(); return; }
      source = new EventSource(eventsUrl(store.lastEventId), { withCredentials: true });
      source.addEventListener("open", () => {
        // A stream that had dropped may have missed what happened meanwhile only if it came back with a new
        // EventSource (the browser's own reconnect resumes from Last-Event-ID): refetch then.
        if (failures > 0) onReset();
        failures = 0;
        stopPolling();
        setState("live");
        // Nook answers again: sends that failed only because it was unreachable go now (same clientId).
        store.retryNetworkFailures();
      });
      for (const type of MESSAGE_EVENT_TYPES) {
        source.addEventListener(type, (event) => {
          const frame = event as MessageEvent<string>;
          try {
            store.applyEvent(JSON.parse(frame.data) as MessageEventData, Number(frame.lastEventId) || undefined);
          } catch { /* a torn frame: the next refetch repairs it */ }
        });
      }
      source.addEventListener("reset", (event) => {
        const id = Number((event as MessageEvent<string>).lastEventId);
        if (id) store.lastEventId = id;
        onReset();
      });
      source.addEventListener("mentionables.changed", () => {
        forgetMentionables();
        if (!onMentionables || reload !== null) return;
        reload = window.setTimeout(() => { reload = null; onMentionables(); }, mentionablesReloadMs());
      });
      source.addEventListener("gone", () => { closed = true; source?.close(); setState("gone"); });
      source.addEventListener("error", () => {
        if (closed) return;
        if (source && source.readyState === EventSource.CONNECTING) { setState("reconnecting"); return; }
        // Closed for good (429, a non-stream answer): poll, and try again later with a new stream.
        source?.close();
        failures += 1;
        startPolling();
        retry = window.setTimeout(() => { retry = null; open(); }, streamRetryMs(failures) + Math.random() * 500);
      });
    };
    // Leaving the page (a reload, a link, the back-forward cache) closes the stream at once: a stream
    // left open holds one of the browser's six connections to this origin, and a few quick reloads
    // then stalled every request (QA: the sixth reload hung). A page restored from the cache reopens it.
    const onPageHide = () => { source?.close(); source = null; };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted && !closed && !source) { onReset(); open(); } };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    open();
    return () => {
      closed = true;
      source?.close();
      stopPolling();
      if (retry !== null) window.clearTimeout(retry);
      if (reload !== null) window.clearTimeout(reload);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [store, enabled, onReset, onMentionables]);
  return state;
}
