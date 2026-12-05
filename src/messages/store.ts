import { useSyncExternalStore } from "react";
import type { ReactionKey } from "../../shared/reactions";
import { MESSAGE_LIMITS, type ChannelView, type MessageAuthor, type MessageView } from "../../shared/messages";
import * as messagesApi from "./api";
import {
  addPending, applyChannelView, applyEvent, applyThreadPage, applyTimelinePage, emptyCache, ensureThread, failPending, findPending, initialState,
  markThreadGone, newClientId, receiveMessage, removePending, renamePending, replaceMessage, retryPending, setReactions, trimCache, type MessagesState
} from "./storeModel";
import { acked } from "./perf";
import { firstUnreadSeq, type PendingMessage } from "./timelineModel";
import type { MessageEventData } from "../../shared/messages";

/**
 * The Messages store: one per signed-in person, kept for the tab's life, so leaving Messages and
 * coming back paints every visited channel from memory (D1518: a cached switch within 50 ms) while
 * it revalidates. The pure changes live in storeModel.ts; this file runs requests and applies them.
 */

type Listener = () => void;

export class MessagesStore {
  state: MessagesState;
  private listeners = new Set<Listener>();
  /** The last stream event id seen (resume point for a new EventSource). */
  lastEventId = 0;
  /** Requests in flight per key, so a fast double action sends once. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(readonly me: MessageAuthor) {
    this.state = initialState(me.id);
  }

  getState = () => this.state;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update(change: (state: MessagesState) => MessagesState) {
    const next = change(this.state);
    if (next === this.state) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const current = this.inFlight.get(key);
    if (current) return current as Promise<T>;
    const promise = run().finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, promise);
    return promise;
  }

  // ---------------------------------------------------------------- loading

  bootstrap() {
    return this.once("bootstrap", async () => {
      const result = await messagesApi.loadBootstrap();
      this.lastEventId = Math.max(this.lastEventId, result.lastEventId);
      this.update((state) => ({ ...state, channels: result.channels, ready: true }));
      return result;
    });
  }

  /** Every cache may have missed events (the stream reset or reconnected after a gap). */
  markAllStale() {
    this.update((state) => ({ ...state, caches: Object.fromEntries(Object.entries(state.caches).map(([id, cache]) => [id, cache.loaded ? { ...cache, stale: true } : cache])) }));
  }

  channelIdForShortId(shortId: string): string | null {
    const summary = this.state.channels.find((item) => item.shortId === shortId);
    if (summary) return summary.id;
    const cached = Object.values(this.state.caches).find((cache) => cache.view?.shortId === shortId);
    return cached?.channelId ?? null;
  }

  loadChannel(ref: string) {
    return this.once(`channel:${ref}`, async () => {
      const { channel } = await messagesApi.loadChannel(ref);
      this.update((state) => applyChannelView(state, channel));
      return channel;
    });
  }

  /**
   * The first page for a visit: around the first unread message when the channel is unread (so it
   * opens there), else the newest page. Sets the visit's "New" line.
   */
  loadInitial(view: ChannelView) {
    return this.once(`initial:${view.id}`, async () => {
      // The unread flag comes with your list: a deep link may arrive before it.
      if (!this.state.ready) await this.bootstrap().catch(() => undefined);
      const summary = this.state.channels.find((item) => item.id === view.id);
      const lastRead = view.you.lastReadSeq;
      const unread = Boolean(summary?.unread) && lastRead !== null;
      const page = unread ? await messagesApi.loadTimeline(view.id, { around: lastRead! + 1, limit: MESSAGE_LIMITS.pageMax }) : await messagesApi.loadTimeline(view.id, { limit: MESSAGE_LIMITS.pageDefault });
      this.update((state) => {
        const next = applyTimelinePage(state, view.id, page, unread ? "around" : "latest");
        const cache = next.caches[view.id]!;
        return { ...next, caches: { ...next.caches, [view.id]: { ...cache, newLineSeq: unread ? firstUnreadSeq(cache.messages, lastRead, state.me) : null } } };
      });
    });
  }

  /** Brings a cached channel up to date: anything after its newest message, or a fresh newest page when stale. */
  revalidate(channelId: string) {
    return this.once(`revalidate:${channelId}`, async () => {
      const cache = this.state.caches[channelId];
      if (!cache?.loaded) return;
      const last = cache.messages.at(-1)?.seq;
      // A window away from the newest page (a permalink, an unread jump) is left as it is: the reader is there.
      if (cache.hasMoreAfter) return;
      if (cache.stale || last === undefined) {
        const page = await messagesApi.loadTimeline(channelId, { limit: MESSAGE_LIMITS.pageDefault });
        this.update((state) => applyTimelinePage(state, channelId, page, "latest"));
        return;
      }
      const page = await messagesApi.loadTimeline(channelId, { after: last, limit: MESSAGE_LIMITS.pageMax });
      if (page.hasMoreAfter) {
        const latest = await messagesApi.loadTimeline(channelId, { limit: MESSAGE_LIMITS.pageDefault });
        this.update((state) => applyTimelinePage(state, channelId, latest, "latest"));
      } else this.update((state) => applyTimelinePage(state, channelId, page, "newer"));
    });
  }

  loadOlder(channelId: string) {
    return this.once(`older:${channelId}`, async () => {
      const first = this.state.caches[channelId]?.messages[0]?.seq;
      if (first === undefined) return;
      const page = await messagesApi.loadTimeline(channelId, { before: first, limit: MESSAGE_LIMITS.pageDefault });
      this.update((state) => applyTimelinePage(state, channelId, page, "older"));
    });
  }

  loadNewer(channelId: string) {
    return this.once(`newer:${channelId}`, async () => {
      const last = this.state.caches[channelId]?.messages.at(-1)?.seq;
      if (last === undefined) return;
      const page = await messagesApi.loadTimeline(channelId, { after: last, limit: MESSAGE_LIMITS.pageDefault });
      this.update((state) => applyTimelinePage(state, channelId, page, "newer"));
    });
  }

  /** The newest page, replacing a window that does not reach it ("Jump to recent"). */
  loadLatest(channelId: string) {
    return this.once(`latest:${channelId}`, async () => {
      const page = await messagesApi.loadTimeline(channelId, { limit: MESSAGE_LIMITS.pageDefault });
      this.update((state) => applyTimelinePage({ ...state, caches: { ...state.caches, [channelId]: { ...(state.caches[channelId] ?? emptyCache(channelId)), hasMoreAfter: false, messages: state.caches[channelId]?.hasMoreAfter ? [] : state.caches[channelId]?.messages ?? [] } } }, channelId, page, "latest"));
    });
  }

  /** A permalink's message and the page around it. Returns the message, or null when it is gone. */
  loadAround(channelId: string, messageId: string) {
    return this.once(`around:${messageId}`, async () => {
      const cached = this.state.caches[channelId]?.messages.find((item) => item.id === messageId);
      if (cached) return cached;
      let message: MessageView;
      try { ({ message } = await messagesApi.loadMessage(messageId)); } catch (reason) {
        if (messagesApi.errorStatus(reason) === 404) return null;
        throw reason;
      }
      if (message.channelId !== channelId) return null;
      const page = await messagesApi.loadTimeline(channelId, { around: message.seq, limit: MESSAGE_LIMITS.pageMax });
      this.update((state) => applyTimelinePage({ ...state, caches: { ...state.caches, [channelId]: { ...(state.caches[channelId] ?? emptyCache(channelId)), messages: [] } } }, channelId, page, "around"));
      return message;
    });
  }

  loadThread(rootId: string, channelId: string | null) {
    this.update((state) => ensureThread(state, rootId, channelId));
    return this.once(`thread:${rootId}`, async () => {
      try {
        const page = await messagesApi.loadThread(rootId);
        this.update((state) => applyThreadPage(state, rootId, page));
        let after = page.replies.at(-1)?.seq;
        let more = page.hasMore;
        while (more && after !== undefined) {
          const next = await messagesApi.loadThread(rootId, after);
          this.update((state) => applyThreadPage(state, rootId, next, true));
          after = next.replies.at(-1)?.seq;
          more = next.hasMore;
        }
      } catch (reason) {
        if (messagesApi.errorStatus(reason) === 404) this.update((state) => markThreadGone(state, rootId));
        else throw reason;
      }
    });
  }

  /** Keeps a channel you leave small (the newest 200) unless you were reading older history. */
  trim(channelId: string, keep = 200) {
    this.update((state) => trimCache(state, channelId, keep));
  }

  setNewLine(channelId: string, seq: number | null) {
    this.update((state) => {
      const cache = state.caches[channelId];
      return cache && cache.newLineSeq !== seq ? { ...state, caches: { ...state.caches, [channelId]: { ...cache, newLineSeq: seq } } } : state;
    });
  }

  // ---------------------------------------------------------------- the stream

  applyEvent(event: MessageEventData, id?: number) {
    if (id !== undefined && id > this.lastEventId) this.lastEventId = id;
    if (event.type === "message.created" && event.message?.clientId) acked(event.message.clientId);
    this.update((state) => applyEvent(state, event));
  }

  // ---------------------------------------------------------------- sending (D1522)

  /** Shows the message at once and posts it; the answer (or the stream) swaps the row in place. */
  send(channelId: string, markdown: string, options: { threadRootId?: string | null; broadcast?: boolean } = {}): PendingMessage {
    const pending: PendingMessage = {
      clientId: newClientId(), channelId, threadRootId: options.threadRootId ?? null, broadcast: Boolean(options.threadRootId && options.broadcast),
      markdown, status: "sending", error: null, createdAt: new Date().toISOString(), author: this.me
    };
    this.update((state) => addPending(state, pending));
    void this.post(pending);
    return pending;
  }

  private async post(pending: PendingMessage, fresh = false): Promise<void> {
    try {
      const { message } = await messagesApi.postMessage(pending.channelId, {
        markdown: pending.markdown, clientId: pending.clientId,
        ...(pending.threadRootId ? { threadRootId: pending.threadRootId, broadcast: pending.broadcast } : {})
      });
      acked(pending.clientId);
      this.update((state) => receiveMessage(state, message));
    } catch (reason) {
      // 409 CLIENT_ID_REUSED: that id names another message (another surface used it). Once, under a new id.
      if (!fresh && messagesApi.errorCode(reason) === "CLIENT_ID_REUSED") {
        const clientId = newClientId();
        this.update((state) => renamePending(state, pending.clientId, clientId));
        return this.post({ ...pending, clientId }, true);
      }
      this.update((state) => failPending(state, pending.clientId, messagesApi.failureText(reason, "Not sent")));
    }
  }

  /** Sends a failed message again with the same clientId (a retry never duplicates). */
  retry(clientId: string) {
    const pending = findPending(this.state, clientId);
    if (!pending || pending.status !== "failed") return;
    this.update((state) => retryPending(state, clientId));
    void this.post({ ...pending, status: "sending", error: null });
  }

  discard(clientId: string) {
    this.update((state) => removePending(state, clientId));
  }

  async edit(message: MessageView, markdown: string) {
    const before = message;
    this.update((state) => replaceMessage(state, { ...message, markdown, editedAt: message.editedAt ?? new Date().toISOString() }));
    try {
      const { message: saved } = await messagesApi.editMessage(message.id, markdown);
      this.update((state) => replaceMessage(state, saved));
    } catch (reason) {
      this.update((state) => replaceMessage(state, before));
      throw reason;
    }
  }

  async remove(message: MessageView) {
    await messagesApi.deleteMessage(message.id);
    // The stream sends the same change; applying it now makes the delete feel instant on a slow stream.
    this.update((state) => applyEvent(state, message.replyCount > 0
      ? { type: "message.deleted", channelId: message.channelId, messageId: message.id, message: { ...message, deleted: true, markdown: "", blocks: null, text: "", reactions: [] } }
      : { type: "message.deleted", channelId: message.channelId, messageId: message.id }));
  }

  /** A reaction toggled from the hover toolbar or the action sheet (optimistic, restored on failure). */
  async react(message: MessageView, emoji: ReactionKey, on: boolean, optimistic: MessageView["reactions"]) {
    const before = message.reactions;
    this.update((state) => setReactions(state, message.id, optimistic));
    try {
      const { reactions } = await messagesApi.setMessageReaction(message.id, emoji, on);
      this.update((state) => setReactions(state, message.id, reactions));
    } catch (reason) {
      this.update((state) => setReactions(state, message.id, before));
      throw reason;
    }
  }

  setReactions(messageId: string, reactions: MessageView["reactions"]) {
    this.update((state) => setReactions(state, messageId, reactions));
  }

  async markRead(channelId: string, seq: number) {
    return this.once(`read:${channelId}:${seq}`, async () => {
      const result = await messagesApi.markRead(channelId, seq);
      this.update((state) => applyEvent(state, { type: "read.updated", channelId, ...result }));
    });
  }

  async markUnread(channelId: string, message: MessageView) {
    const result = await messagesApi.markUnread(channelId, message.seq);
    this.update((state) => applyEvent(state, { type: "read.updated", channelId, ...result }));
    this.setNewLine(channelId, message.seq);
  }

  // ---------------------------------------------------------------- channels

  async join(channelId: string) {
    const { channel } = await messagesApi.joinChannel(channelId);
    this.update((state) => applyChannelView(state, channel));
    // Your list gains it (the stream also says so).
    const bootstrap = await messagesApi.loadBootstrap().catch(() => null);
    if (bootstrap) this.update((state) => ({ ...state, channels: bootstrap.channels }));
    return channel;
  }

  async leave(channelId: string) {
    await messagesApi.leaveChannel(channelId);
    this.update((state) => applyEvent(state, { type: "member.changed", channelId, userId: state.me, removed: true }));
  }

  async create(input: { name: string; kind: "public" | "private"; topic?: string }) {
    const { channel } = await messagesApi.createChannel(input);
    this.update((state) => applyChannelView(state, channel));
    const bootstrap = await messagesApi.loadBootstrap().catch(() => null);
    if (bootstrap) this.update((state) => ({ ...state, channels: bootstrap.channels }));
    return channel;
  }

  async rename(channelId: string, patch: { name?: string; topic?: string }) {
    const { channel } = await messagesApi.updateChannel(channelId, patch);
    this.update((state) => applyChannelView(state, channel));
    return channel;
  }
}

let shared: MessagesStore | null = null;

/** The tab's store for this person (a new one after a sign-in as someone else). */
export function messagesStoreFor(me: MessageAuthor): MessagesStore {
  if (!shared || shared.me.id !== me.id) shared = new MessagesStore(me);
  return shared;
}

/** Tests: forget the shared store. */
export function resetMessagesStoreForTests() {
  shared = null;
}

export function useMessagesState<T>(store: MessagesStore, select: (state: MessagesState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.state), () => select(store.state));
}
