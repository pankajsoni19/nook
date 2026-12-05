import type { ReactionAggregate } from "../../shared/reactions";
import type { ChannelSummary, ChannelView, MessageEventData, MessageView, ThreadPage, TimelinePage } from "../../shared/messages";
import type { PendingMessage } from "./timelineModel";

/**
 * The Messages client cache and the pure functions that change it (docs/plan/MESSAGES.md §5.4, §5.6):
 * pages merged in, stream events applied, and the optimistic send queue. Everything here returns a new
 * state (or the same one when nothing changed, so React skips the render).
 *
 * D1522: a send is a pending row keyed by its clientId. Whichever arrives first, the POST's answer or
 * the stream's `message.created` (whose message carries your own clientId), replaces it; the other one
 * then finds the message already there (by id) and changes nothing. The row keeps its React key (the
 * clientId), so it swaps in place: no duplicate and no re-sort.
 */

export type ChannelCache = {
  channelId: string;
  view: ChannelView | null;
  /** Timeline messages (top-level, and replies also sent to the channel), oldest first by seq. */
  messages: MessageView[];
  pending: PendingMessage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  /** The first page arrived (the timeline can paint from memory). */
  loaded: boolean;
  /** Events may have been missed (a reset, a reconnect): revalidate when shown. */
  stale: boolean;
  /** Where the "New" line sits during this visit (the first unread message's seq), or null. */
  newLineSeq: number | null;
};

export type ThreadCache = {
  rootId: string;
  channelId: string | null;
  root: MessageView | null;
  replies: MessageView[];
  pending: PendingMessage[];
  hasMore: boolean;
  loaded: boolean;
  /** The root is gone (deleted, or never readable). */
  gone: boolean;
};

export type MessagesState = {
  me: string;
  /** Your channels (bootstrap), by name. */
  channels: ChannelSummary[];
  /** The bootstrap arrived. */
  ready: boolean;
  caches: Record<string, ChannelCache>;
  threads: Record<string, ThreadCache>;
};

export const initialState = (me: string): MessagesState => ({ me, channels: [], ready: false, caches: {}, threads: {} });

export const emptyCache = (channelId: string): ChannelCache => ({ channelId, view: null, messages: [], pending: [], hasMoreBefore: false, hasMoreAfter: false, loaded: false, stale: false, newLineSeq: null });
export const emptyThread = (rootId: string, channelId: string | null = null): ThreadCache => ({ rootId, channelId, root: null, replies: [], pending: [], hasMore: false, loaded: false, gone: false });

const byName = (left: ChannelSummary, right: ChannelSummary) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id);

/** Adds or replaces one of your channels in the list (kept in name order). */
export function upsertSummary(list: readonly ChannelSummary[], summary: ChannelSummary): ChannelSummary[] {
  return [...list.filter((item) => item.id !== summary.id), summary].sort(byName);
}

/** Inserts or replaces a message by seq (ids decide sameness). */
export function insertMessage(list: readonly MessageView[], message: MessageView): MessageView[] {
  const at = list.findIndex((item) => item.id === message.id);
  if (at >= 0) {
    const next = [...list];
    next[at] = message;
    return next;
  }
  // Almost always the newest: walk back from the end.
  let index = list.length;
  while (index > 0 && list[index - 1]!.seq > message.seq) index -= 1;
  return [...list.slice(0, index), message, ...list.slice(index)];
}

/** Whether two views of one message draw the same (a revalidation that changed nothing keeps the old object, so its row does not re-render). */
export const sameView = (left: MessageView, right: MessageView) => left === right || JSON.stringify(left) === JSON.stringify(right);

/** Merges a page of messages into a sorted list, dropping duplicates. */
export function mergeMessages(list: readonly MessageView[], page: readonly MessageView[]): MessageView[] {
  const byId = new Map(list.map((item) => [item.id, item]));
  for (const message of page) {
    const known = byId.get(message.id);
    byId.set(message.id, known && sameView(known, message) ? known : message);
  }
  return [...byId.values()].sort((left, right) => left.seq - right.seq);
}

const isTimelineMessage = (message: MessageView) => message.threadRootId === null || message.broadcast;

function withCache(state: MessagesState, channelId: string, change: (cache: ChannelCache) => ChannelCache): MessagesState {
  const current = state.caches[channelId] ?? emptyCache(channelId);
  const next = change(current);
  return next === current ? state : { ...state, caches: { ...state.caches, [channelId]: next } };
}

function withThread(state: MessagesState, rootId: string, change: (thread: ThreadCache) => ThreadCache): MessagesState {
  const current = state.threads[rootId];
  if (!current) return state;
  const next = change(current);
  return next === current ? state : { ...state, threads: { ...state.threads, [rootId]: next } };
}

/** A page of the timeline into the cache. `latest` replaces (the newest page); the others extend. */
export function applyTimelinePage(state: MessagesState, channelId: string, page: TimelinePage, mode: "latest" | "older" | "newer" | "around"): MessagesState {
  return withCache(state, channelId, (cache) => {
    if (mode === "older") return { ...cache, messages: mergeMessages(cache.messages, page.messages), hasMoreBefore: page.hasMoreBefore, loaded: true };
    if (mode === "newer") return { ...cache, messages: mergeMessages(cache.messages, page.messages), hasMoreAfter: page.hasMoreAfter, loaded: true, stale: false };
    // A fresh window: older messages kept in memory join it only when they touch it (no gap).
    const oldest = page.messages[0]?.seq ?? Infinity;
    const kept = mode === "latest" && page.messages.length && cache.loaded && !cache.hasMoreAfter && cache.messages.some((item) => item.seq >= oldest)
      ? cache.messages.filter((item) => item.seq < oldest) : [];
    const keptMore = kept.length ? cache.hasMoreBefore : page.hasMoreBefore;
    return { ...cache, messages: mergeMessages(kept, page.messages), hasMoreBefore: keptMore, hasMoreAfter: page.hasMoreAfter, loaded: true, stale: false,
      pending: cache.pending.filter((item) => !page.messages.some((message) => message.clientId === item.clientId)) };
  });
}

/** Drops the oldest messages beyond `keep` (a channel you left at its bottom), so memory stays bounded. */
export function trimCache(state: MessagesState, channelId: string, keep: number): MessagesState {
  return withCache(state, channelId, (cache) => cache.messages.length <= keep || cache.hasMoreAfter ? cache : { ...cache, messages: cache.messages.slice(-keep), hasMoreBefore: true });
}

export function applyChannelView(state: MessagesState, view: ChannelView): MessagesState {
  const next = withCache(state, view.id, (cache) => ({ ...cache, view }));
  // Your channel's name and topic in the list follow the channel.
  const summary = next.channels.find((item) => item.id === view.id);
  if (!summary || (summary.name === view.name && summary.topic === view.topic && summary.href === view.href)) return next;
  return { ...next, channels: upsertSummary(next.channels, { ...summary, name: view.name, topic: view.topic, href: view.href, revision: view.revision }) };
}

export function applyThreadPage(state: MessagesState, rootId: string, page: ThreadPage, append = false): MessagesState {
  const current = state.threads[rootId] ?? emptyThread(rootId, page.root.channelId);
  const replies = append ? mergeMessages(current.replies, page.replies) : mergeMessages([], page.replies);
  const pending = current.pending.filter((item) => !replies.some((message) => message.clientId === item.clientId));
  return { ...state, threads: { ...state.threads, [rootId]: { ...current, channelId: page.root.channelId, root: page.root, replies, pending, hasMore: page.hasMore, loaded: true, gone: false } } };
}

export const ensureThread = (state: MessagesState, rootId: string, channelId: string | null): MessagesState =>
  state.threads[rootId] ? state : { ...state, threads: { ...state.threads, [rootId]: emptyThread(rootId, channelId) } };

export const markThreadGone = (state: MessagesState, rootId: string): MessagesState =>
  ({ ...state, threads: { ...state.threads, [rootId]: { ...(state.threads[rootId] ?? emptyThread(rootId)), gone: true, loaded: true } } });

/** Changes one message wherever it is cached (timelines, thread roots, replies). */
export function patchMessage(state: MessagesState, messageId: string, change: (message: MessageView) => MessageView): MessagesState {
  let next = state;
  for (const [channelId, cache] of Object.entries(state.caches)) {
    const at = cache.messages.findIndex((item) => item.id === messageId);
    if (at < 0) continue;
    const messages = [...cache.messages];
    messages[at] = change(messages[at]!);
    next = { ...next, caches: { ...next.caches, [channelId]: { ...cache, messages } } };
  }
  for (const [rootId, thread] of Object.entries(state.threads)) {
    if (thread.root?.id === messageId) next = { ...next, threads: { ...next.threads, [rootId]: { ...thread, root: change(thread.root) } } };
    const at = thread.replies.findIndex((item) => item.id === messageId);
    if (at >= 0) {
      const current = next.threads[rootId]!;
      const replies = [...current.replies];
      replies[at] = change(replies[at]!);
      next = { ...next, threads: { ...next.threads, [rootId]: { ...current, replies } } };
    }
  }
  return next;
}

/** The message as the server sent it, everywhere it is cached. */
export const replaceMessage = (state: MessagesState, message: MessageView) => patchMessage(state, message.id, () => message);

export const setReactions = (state: MessagesState, messageId: string, reactions: ReactionAggregate[]) => patchMessage(state, messageId, (message) => ({ ...message, reactions }));

function removeMessage(state: MessagesState, channelId: string, messageId: string): MessagesState {
  let next = withCache(state, channelId, (cache) => cache.messages.some((item) => item.id === messageId) ? { ...cache, messages: cache.messages.filter((item) => item.id !== messageId) } : cache);
  for (const [rootId, thread] of Object.entries(next.threads)) {
    if (rootId === messageId) next = { ...next, threads: { ...next.threads, [rootId]: { ...thread, root: null, gone: true } } };
    else if (thread.replies.some((item) => item.id === messageId)) next = { ...next, threads: { ...next.threads, [rootId]: { ...thread, replies: thread.replies.filter((item) => item.id !== messageId) } } };
  }
  return next;
}

/**
 * A new or acknowledged message: into its channel's timeline (when the cache holds the newest page, so
 * no gap opens) and its thread, replacing the pending row with the same clientId.
 */
export function receiveMessage(state: MessagesState, message: MessageView): MessagesState {
  let next = withCache(state, message.channelId, (cache) => {
    const pendingAt = message.clientId ? cache.pending.findIndex((item) => item.clientId === message.clientId) : -1;
    const known = cache.messages.some((item) => item.id === message.id);
    if (!isTimelineMessage(message) || (!cache.loaded && pendingAt < 0) || (cache.hasMoreAfter && pendingAt < 0 && !known)) {
      return pendingAt >= 0 ? { ...cache, pending: cache.pending.filter((_, index) => index !== pendingAt) } : cache;
    }
    return { ...cache, messages: insertMessage(cache.messages, message), pending: pendingAt >= 0 ? cache.pending.filter((_, index) => index !== pendingAt) : cache.pending };
  });
  if (message.threadRootId) {
    next = withThread(next, message.threadRootId, (thread) => ({
      ...thread,
      replies: thread.loaded ? insertMessage(thread.replies, message) : thread.replies,
      pending: message.clientId ? thread.pending.filter((item) => item.clientId !== message.clientId) : thread.pending
    }));
  }
  return next;
}

/** Applies one stream frame (D1507). */
export function applyEvent(state: MessagesState, event: MessageEventData): MessagesState {
  switch (event.type) {
    case "message.created": {
      if (!event.message) return state;
      let next = receiveMessage(state, event.message);
      const message = event.message;
      // Someone else's message in the timeline makes the channel unread until you read it (the server's rule).
      if (isTimelineMessage(message) && message.kind === "user" && message.author?.id !== state.me) {
        const summary = next.channels.find((item) => item.id === message.channelId);
        if (summary && !summary.unread && message.seq > summary.lastReadSeq) next = { ...next, channels: next.channels.map((item) => item.id === summary.id ? { ...item, unread: true } : item) };
      }
      return next;
    }
    case "message.updated":
    case "thread.updated":
      return event.message ? replaceMessage(state, event.message) : state;
    case "message.deleted":
      return event.message ? replaceMessage(state, event.message) : removeMessage(state, event.channelId, event.messageId);
    case "reaction.changed":
      return event.reactions ? setReactions(state, event.messageId, event.reactions) : state;
    case "channel.created":
    case "channel.updated": {
      if (!event.channel) return state;
      const summary = event.channel;
      let next: MessagesState = { ...state, channels: upsertSummary(state.channels, summary) };
      next = withCache(next, summary.id, (cache) => cache.view && (cache.view.name !== summary.name || cache.view.topic !== summary.topic)
        ? { ...cache, view: { ...cache.view, name: summary.name, topic: summary.topic, href: summary.href, revision: summary.revision } } : cache);
      return next;
    }
    case "member.changed": {
      if (event.userId === state.me) {
        if (event.removed) {
          // You left or were removed: the channel leaves your list; its cache is dropped (nothing of it stays readable).
          const caches = { ...state.caches };
          delete caches[event.channelId];
          return { ...state, channels: state.channels.filter((item) => item.id !== event.channelId), caches };
        }
        if (event.channel) return { ...state, channels: upsertSummary(state.channels, event.channel) };
        return state;
      }
      return withCache(state, event.channelId, (cache) => cache.view && typeof event.memberCount === "number" && cache.view.memberCount !== event.memberCount
        ? { ...cache, view: { ...cache.view, memberCount: event.memberCount } } : cache);
    }
    case "read.updated": {
      const channels = state.channels.map((item) => item.id === event.channelId && (item.lastReadSeq !== event.lastReadSeq || item.unread !== event.unread) ? { ...item, lastReadSeq: event.lastReadSeq, unread: event.unread } : item);
      const next = channels.some((item, index) => item !== state.channels[index]) ? { ...state, channels } : state;
      return withCache(next, event.channelId, (cache) => cache.view && cache.view.you.lastReadSeq !== event.lastReadSeq ? { ...cache, view: { ...cache.view, you: { ...cache.view.you, lastReadSeq: event.lastReadSeq } } } : cache);
    }
  }
}

// ---------------------------------------------------------------- the send queue

/** Adds an optimistic send to its timeline or thread. */
export function addPending(state: MessagesState, pending: PendingMessage): MessagesState {
  let next = state;
  if (!pending.threadRootId || pending.broadcast) next = withCache(next, pending.channelId, (cache) => ({ ...cache, pending: [...cache.pending, pending] }));
  if (pending.threadRootId) next = withThread(next, pending.threadRootId, (thread) => ({ ...thread, pending: [...thread.pending, pending] }));
  return next;
}

function changePending(state: MessagesState, clientId: string, change: (item: PendingMessage) => PendingMessage | null): MessagesState {
  const edit = (list: PendingMessage[]) => {
    const at = list.findIndex((item) => item.clientId === clientId);
    if (at < 0) return list;
    const changed = change(list[at]!);
    return changed ? list.map((item, index) => index === at ? changed : item) : list.filter((_, index) => index !== at);
  };
  let next = state;
  for (const [channelId, cache] of Object.entries(state.caches)) {
    const pending = edit(cache.pending);
    if (pending !== cache.pending) next = { ...next, caches: { ...next.caches, [channelId]: { ...cache, pending } } };
  }
  for (const [rootId, thread] of Object.entries(state.threads)) {
    const pending = edit(thread.pending);
    if (pending !== thread.pending) next = { ...next, threads: { ...next.threads, [rootId]: { ...thread, pending } } };
  }
  return next;
}

export const failPending = (state: MessagesState, clientId: string, error: string) => changePending(state, clientId, (item) => ({ ...item, status: "failed", error }));
export const retryPending = (state: MessagesState, clientId: string) => changePending(state, clientId, (item) => ({ ...item, status: "sending", error: null }));
export const removePending = (state: MessagesState, clientId: string) => changePending(state, clientId, () => null);
/** A send that must go again under a new clientId (409 CLIENT_ID_REUSED): same place, same text. */
export const renamePending = (state: MessagesState, clientId: string, next: string) => changePending(state, clientId, (item) => ({ ...item, clientId: next }));

/** Finds a pending send by its clientId. */
export function findPending(state: MessagesState, clientId: string): PendingMessage | null {
  for (const cache of Object.values(state.caches)) { const hit = cache.pending.find((item) => item.clientId === clientId); if (hit) return hit; }
  for (const thread of Object.values(state.threads)) { const hit = thread.pending.find((item) => item.clientId === clientId); if (hit) return hit; }
  return null;
}

/** A clientId for a new send (server: 1–64 of `A-Za-z0-9_:.-`). */
export function newClientId(random: () => number = Math.random, time = Date.now()): string {
  return `w-${time.toString(36)}-${Math.floor(random() * 2 ** 48).toString(36)}`;
}

/** A channel's id from its short id: your list, or a channel previewed in this tab. */
export function channelIdForShortId(state: MessagesState, shortId: string): string | null {
  const summary = state.channels.find((item) => item.shortId === shortId);
  if (summary) return summary.id;
  for (const cache of Object.values(state.caches)) if (cache.view?.shortId === shortId) return cache.channelId;
  return null;
}

// ---------------------------------------------------------------- channel navigation

/** The channel before or after the current one in the list (wrapping), for Alt+↑/↓. */
export function adjacentChannel(channels: readonly ChannelSummary[], currentId: string | null, direction: 1 | -1): ChannelSummary | null {
  if (!channels.length) return null;
  const at = channels.findIndex((item) => item.id === currentId);
  if (at < 0) return direction === 1 ? channels[0]! : channels.at(-1)!;
  return channels[(at + direction + channels.length) % channels.length]!;
}

/** The next unread channel in that direction (wrapping, never the current one), for Alt+Shift+↑/↓. */
export function nextUnreadChannel(channels: readonly ChannelSummary[], currentId: string | null, direction: 1 | -1): ChannelSummary | null {
  const at = channels.findIndex((item) => item.id === currentId);
  for (let step = 1; step <= channels.length; step += 1) {
    const index = ((at < 0 ? (direction === 1 ? -1 : 0) : at) + direction * step + channels.length * 2) % channels.length;
    const candidate = channels[index]!;
    if (candidate.unread && candidate.id !== currentId) return candidate;
  }
  return null;
}

/** The newest timeline message of your own you may still edit (Up in an empty composer). */
export function lastOwnEditable(messages: readonly MessageView[], me: string): MessageView | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.kind === "user" && !message.deleted && message.author?.id === me) return message;
  }
  return null;
}
