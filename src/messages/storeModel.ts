import type { ReactionAggregate } from "../../shared/reactions";
import type { AgentLimitWindow, AgentRefusalCode, ChannelSummary, ChannelView, FollowedThread, MembershipState, MessageAuthor, MessageEventData, MessageView, PinsPage, PostResult, PostWarning, ReadUpdatedData, ThreadPage, TimelinePage } from "../../shared/messages";
import type { PendingMessage } from "./timelineModel";
import { forgetThreadPriors, noteThreadPrior, settleCoveredThreads, threadsBaseFrom, trackThreadBadge, type ThreadsBase } from "./viewsModel";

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
  /** The last load failed (offline, 5xx): the pane offers Retry (B4). */
  failed: boolean;
};

export type MessagesState = {
  me: string;
  /** Your channels (bootstrap), by name. */
  channels: ChannelSummary[];
  /** The bootstrap arrived. */
  ready: boolean;
  caches: Record<string, ChannelCache>;
  threads: Record<string, ThreadCache>;
  /**
   * How many times each channel's cache was dropped because your access ended (removed, left, a 404).
   * A request started before a drop carries the old number and its answer is ignored, so a late page
   * never brings back what you may no longer read (MSG-A review A2).
   */
  dropped: Record<string, number>;
  /**
   * What the author should know after a post or an edit (D1538), by message id: people the message
   * mentions who are not in the conversation, and refused `@channel`s. Shown under that message, to
   * its author only, until dismissed.
   */
  notices: Record<string, PostNotice>;
  /** Your followed threads with unread replies, by root id (the Threads row's count, D1540). */
  threadBadges: Record<string, number>;
  /** MSG-F: the bootstrap's exact Threads count and which known threads it had (viewsModel `threadsUnreadCount`); absent until a bootstrap says. */
  threadsBase?: ThreadsBase | null;
  /** MSG-C (D1555): each conversation's pinned messages once loaded, newest pin first; kept live from `message.updated`. */
  pins?: Record<string, PinEntry[]>;
  /** MSG-E (D1586): the agent answering in a thread, by root id, as frames and thread pages showed it (the summary's "… is thinking…" and avatar). */
  agentThreads?: Record<string, AgentThread>;
  /** MSG-E (D1588): the newest copy of each message a frame changed (the Threads view's copies follow it), at most LIVE_MAX. */
  live?: Record<string, MessageView>;
  /** MSG-E fixes (B5): "Cancelled. <Agent> did not answer." under the message whose run you cancelled, by message id (this session only). */
  cancelNotes?: Record<string, string>;
};

/**
 * MSG-E (D1586), fixes B3/B4: `id`/`author` the newest agent reply (the summary's avatar); `runs` every
 * reply still "Thinking…" (id → agent name; `running` while any is); `channelId` (dropped with it);
 * `seen` frames showed a run end here (a root's older `agentRunning` no longer counts).
 */
export type AgentThread = { id: string; author: MessageAuthor; running: boolean; channelId?: string; runs?: Record<string, string>; seen?: boolean; gone?: boolean };
const LIVE_MAX = 200;

export type PinEntry = PinsPage["pins"][number];

/** `agent` (MSG-E, D1584): why the message's agent mention started nothing, told to the poster only. */
/** `agentRetryAfterS` (MSG-F): the wait the server computed from the limiter's own state, said as "Try again in about a minute." (up to 90 s, MSG-G) or "… about 25 minutes." */
export type PostNotice = { notInChannel: MessageAuthor[]; warnings: PostWarning[]; agent?: AgentRefusalCode | null; agentWindow?: AgentLimitWindow | null; agentRetryAfterS?: number | null };

/** The notice a post's answer leaves under your own message (D1538; MSG-E refusals with their window and wait). */
export function postNoticeOf(result: Pick<PostResult, "notInChannel" | "warnings" | "agent">): PostNotice {
  const refused = result.agent && "refused" in result.agent ? result.agent : null;
  const wait = refused?.retryAfterS;
  return { notInChannel: result.notInChannel ?? [], warnings: result.warnings ?? [], agent: refused?.refused ?? null, agentWindow: refused?.window ?? null, agentRetryAfterS: typeof wait === "number" && Number.isFinite(wait) && wait > 0 ? wait : null };
}

export const initialState = (me: string): MessagesState => ({ me, channels: [], ready: false, caches: {}, threads: {}, dropped: {}, notices: {}, threadBadges: {}, pins: {} });

// ---------------------------------------------------------------- MSG-C: pins, archive, your settings

/** A conversation's pins as loaded (`GET /channels/:ref/pins`). */
export function setPins(state: MessagesState, channelId: string, pins: PinEntry[]): MessagesState {
  return { ...state, pins: { ...(state.pins ?? {}), [channelId]: pins } };
}

/**
 * A message's pin changed (a `message.updated` frame, your own pin or unpin): the conversation's loaded
 * pins follow (a new pin first, an unpin out, a pinned message's new text in place). Unloaded: unchanged.
 */
export function trackPin(state: MessagesState, message: MessageView): MessagesState {
  const list = state.pins?.[message.channelId];
  if (!list) return state;
  const at = list.findIndex((entry) => entry.message.id === message.id);
  if (!message.pinned || message.deleted) return at < 0 ? state : setPins(state, message.channelId, list.filter((_, index) => index !== at));
  const entry: PinEntry = { message, pinnedBy: message.pinned.by, pinnedAt: message.pinned.at };
  if (at >= 0) {
    if (list[at]!.message === message) return state;
    return setPins(state, message.channelId, list.map((item, index) => index === at ? entry : item));
  }
  return setPins(state, message.channelId, [entry, ...list].sort((left, right) => right.pinnedAt.localeCompare(left.pinnedAt)));
}

/** A message removed (deleted without replies): out of its conversation's pins. */
const untrackPin = (state: MessagesState, channelId: string, messageId: string): MessagesState => {
  const list = state.pins?.[channelId];
  return list?.some((entry) => entry.message.id === messageId) ? setPins(state, channelId, list.filter((entry) => entry.message.id !== messageId)) : state;
};

/** Your own level, mute and star (D1557, D1558) on the list row and the open conversation's `you`. */
export function applyMembership(state: MessagesState, channelId: string, membership: MembershipState): MessagesState {
  let next = state;
  const listed = state.channels.find((item) => item.id === channelId);
  if (listed && (listed.notify !== membership.notify || listed.notifyIsDefault !== membership.notifyIsDefault || listed.muted !== membership.muted || listed.starred !== membership.starred)) {
    // Muted: no longer unread (the server's rule, review C B6); its mention count is the server's to send.
    next = { ...next, channels: next.channels.map((item) => item.id === channelId ? { ...item, ...membership, ...(membership.muted ? { unread: false } : {}) } : item) };
  }
  return withCache(next, channelId, (cache) => {
    const you = cache.view?.you;
    if (!cache.view || !you || (you.notify === membership.notify && you.notifyIsDefault === membership.notifyIsDefault && you.muted === membership.muted && you.starred === membership.starred)) return cache;
    return { ...cache, view: { ...cache.view, you: { ...you, ...membership } } };
  });
}

/** A conversation's archived state, kind or name changed (D1556, D1559): the open view follows; an archived one leaves your list. */
function applySummaryToView(state: MessagesState, summary: ChannelSummary): MessagesState {
  return withCache(state, summary.id, (cache) => {
    const view = cache.view;
    if (!view) return cache;
    const archivedAt = summary.archivedAt ?? null;
    if (view.name === summary.name && view.topic === summary.topic && view.kind === summary.kind && (view.archivedAt ?? null) === archivedAt) return cache;
    return { ...cache, view: { ...view, name: summary.name, topic: summary.topic, href: summary.href, revision: summary.revision, kind: summary.kind, archivedAt } };
  });
}

/** A root seen in a frame or an answer keeps the Threads row's count current. */
export function withThreadBadge(state: MessagesState, root: MessageView): MessagesState {
  const current = state.threadBadges ?? {};
  const next = trackThreadBadge(current, root);
  if (next === current) return state;
  // MSG-F: a thread first seen in a frame was in the server's count if it was unread before this change: a
  // new reply moves its unread by one, so more than one now means it already had some.
  const base = noteThreadPrior(state.threadsBase, current, root.id, Boolean(root.following) && (root.threadUnread ?? 0) > 1);
  return { ...state, threadBadges: next, ...(base !== state.threadsBase ? { threadsBase: base } : {}) };
}

/** Threads seen on a Threads page (the first one after the bootstrap, or the view's): their unread counts join the row's (MSG-F: as the server counted them). */
export function trackThreadsPage(state: MessagesState, threads: readonly FollowedThread[]): MessagesState {
  const badges = { ...(state.threadBadges ?? {}) };
  let base = state.threadsBase;
  for (const thread of threads) {
    base = noteThreadPrior(base, badges, thread.root.id, thread.unread > 0);
    if (thread.unread > 0) badges[thread.root.id] = thread.unread;
    else delete badges[thread.root.id];
  }
  return { ...state, threadBadges: badges, threadsBase: base };
}

/** MSG-G (D1608): `next` is `state` after a frame the bootstrap's count already has; the Threads number does not move for it. */
export function settleCoveredFrame(state: MessagesState, next: MessagesState): MessagesState {
  const base = settleCoveredThreads(state.threadsBase, next.threadsBase, state.threadBadges ?? {}, next.threadBadges ?? {});
  return base === next.threadsBase ? next : { ...next, threadsBase: base };
}

/** MSG-F: the bootstrap's `threadsUnread` (absent from an older server: the count stays the threads known here). */
export function applyThreadsUnread(state: MessagesState, count: number | undefined): MessagesState {
  if (typeof count !== "number" || !Number.isFinite(count)) return state;
  return { ...state, threadsBase: threadsBaseFrom(count, state.threadBadges ?? {}) };
}

/** Keeps (or clears, when there is nothing to say) a message's post notice. */
export function setNotice(state: MessagesState, messageId: string, notice: PostNotice | null): MessagesState {
  const empty = !notice || (!notice.notInChannel.length && !notice.warnings.length && !notice.agent);
  const current = state.notices ?? {};
  if (empty) {
    if (!current[messageId]) return state;
    const notices = { ...current };
    delete notices[messageId];
    return { ...state, notices };
  }
  return { ...state, notices: { ...current, [messageId]: notice } };
}

/** Drops people from a notice (they were added to the conversation). */
export function removeFromNotice(state: MessagesState, messageId: string, userIds: readonly string[]): MessagesState {
  const notice = state.notices?.[messageId];
  if (!notice) return state;
  return setNotice(state, messageId, { ...notice, notInChannel: notice.notInChannel.filter((person) => !userIds.includes(person.id)) });
}

export const emptyCache = (channelId: string): ChannelCache => ({ channelId, view: null, messages: [], pending: [], hasMoreBefore: false, hasMoreAfter: false, loaded: false, stale: false, newLineSeq: null });
export const emptyThread = (rootId: string, channelId: string | null = null): ThreadCache => ({ rootId, channelId, root: null, replies: [], pending: [], hasMore: false, loaded: false, gone: false, failed: false });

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

/**
 * Reaction chips keep their places (MSG-A review B3): an emoji already shown stays where it is, a new
 * one is added at the end, so a chip never moves under the pointer when a count changes. Returns
 * `next` itself when its order already matches.
 */
export function stableReactions<T extends ReactionAggregate<string>>(previous: readonly T[], next: T[]): T[] {
  if (!previous.length || next.length < 2) return next;
  const place = new Map(previous.map((item, index) => [item.emoji as string, index]));
  const ordered = next.map((item, index) => ({ item, index, at: place.get(item.emoji) }))
    .sort((left, right) => left.at !== undefined && right.at !== undefined ? left.at - right.at : left.at !== undefined ? -1 : right.at !== undefined ? 1 : left.index - right.index)
    .map((entry) => entry.item);
  return ordered.every((item, index) => item === next[index]) ? next : ordered;
}

/** A newer view of a message, with its reaction chips in the places they already had. */
const keepReactionOrder = (known: MessageView, fresh: MessageView): MessageView => {
  const reactions = stableReactions(known.reactions, fresh.reactions);
  return reactions === fresh.reactions ? fresh : { ...fresh, reactions };
};

/** Merges a page of messages into a sorted list, dropping duplicates. */
export function mergeMessages(list: readonly MessageView[], page: readonly MessageView[]): MessageView[] {
  const byId = new Map(list.map((item) => [item.id, item]));
  for (const raw of page) {
    const known = byId.get(raw.id);
    const message = known ? keepReactionOrder(known, raw) : raw;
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
    // A revalidation that found nothing new changes nothing (no render; a kept pane stays as it was, D1534).
    if (mode === "newer" && !page.messages.length && cache.loaded && !cache.stale && cache.hasMoreAfter === page.hasMoreAfter) return cache;
    if (mode === "newer") return { ...cache, messages: mergeMessages(cache.messages, page.messages), hasMoreAfter: page.hasMoreAfter, loaded: true, stale: false };
    // A fresh window: older messages kept in memory join it only when they touch it (no gap), and never
    // after events may have been missed (stale): a message deleted or edited meanwhile must not linger (A4).
    const oldest = page.messages[0]?.seq ?? Infinity;
    const kept = mode === "latest" && page.messages.length && cache.loaded && !cache.stale && !cache.hasMoreAfter && cache.messages.some((item) => item.seq >= oldest)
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
  if (!summary) return next;
  // Archived meanwhile (another device, a stream gap): it leaves your list (D1556).
  if (view.archivedAt) return { ...next, channels: next.channels.filter((item) => item.id !== view.id) };
  const you = view.you;
  const settings = you.notify ? { notify: you.notify, notifyIsDefault: you.notifyIsDefault, muted: you.muted, starred: you.starred } : {};
  if (summary.name === view.name && summary.topic === view.topic && summary.href === view.href && summary.kind === view.kind
    && (!you.notify || (summary.notify === you.notify && summary.notifyIsDefault === you.notifyIsDefault && summary.muted === you.muted && summary.starred === you.starred))) return next;
  return { ...next, channels: upsertSummary(next.channels, { ...summary, name: view.name, topic: view.topic, href: view.href, revision: view.revision, kind: view.kind, ...settings }) };
}

export function applyThreadPage(state: MessagesState, rootId: string, page: ThreadPage, append = false): MessagesState {
  const current = state.threads[rootId] ?? emptyThread(rootId, page.root.channelId);
  const replies = append ? mergeMessages(current.replies, page.replies) : mergeMessages([], page.replies);
  const pending = current.pending.filter((item) => !replies.some((message) => message.clientId === item.clientId));
  // MSG-E fixes (B4): every agent reply of the page (two runs in one thread both count).
  for (const reply of page.replies) if (reply.author?.kind === "agent") state = trackAgentReply(state, reply);
  return { ...state, threads: { ...state.threads, [rootId]: { ...current, channelId: page.root.channelId, root: page.root, replies, pending, hasMore: page.hasMore, loaded: true, gone: false, failed: false } } };
}

/** A thread's load failed (or is being tried again): shown as "Could not load" with Retry, not a skeleton. */
export const setThreadFailed = (state: MessagesState, rootId: string, failed: boolean): MessagesState =>
  withThread(state, rootId, (thread) => thread.failed === failed ? thread : { ...thread, failed });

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

/** Changes one message where it is cached when `change` returns a new view (null leaves everything as it is). */
export function patchFound(state: MessagesState, messageId: string, change: (message: MessageView) => MessageView | null): MessagesState {
  const current = findCachedMessage(state, messageId);
  const next = current ? change(current) : null;
  return next ? patchMessage(state, messageId, () => next) : state;
}

/** A message wherever it is cached (a timeline, a thread root, a reply). */
export function findCachedMessage(state: MessagesState, messageId: string): MessageView | null {
  for (const cache of Object.values(state.caches)) { const hit = cache.messages.find((item) => item.id === messageId); if (hit) return hit; }
  for (const thread of Object.values(state.threads)) {
    if (thread.root?.id === messageId) return thread.root;
    const hit = thread.replies.find((item) => item.id === messageId);
    if (hit) return hit;
  }
  return null;
}

/** The message as the server sent it, everywhere it is cached (its reaction chips keep their places). */
export const replaceMessage = (state: MessagesState, message: MessageView) => trackAgentReply(patchMessage(state, message.id, (known) => keepReactionOrder(known, message)), message);

export const setReactions = (state: MessagesState, messageId: string, reactions: MessageView["reactions"]) => patchMessage(state, messageId, (message) => ({ ...message, reactions: stableReactions(message.reactions, reactions) }));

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
 * no gap opens) and its thread, replacing the pending row with the same clientId. A window that does
 * not reach the newest page (a permalink, an unread jump) never gains one, not even your own: the
 * messages between would be skipped and the window later taken as complete (A3). Sending from such a
 * window loads the newest page first (store.send).
 */
export function receiveMessage(state: MessagesState, message: MessageView): MessagesState {
  let next = withCache(state, message.channelId, (cache) => {
    const pendingAt = message.clientId ? cache.pending.findIndex((item) => item.clientId === message.clientId) : -1;
    const at = cache.messages.findIndex((item) => item.id === message.id);
    if (!isTimelineMessage(message) || (!cache.loaded && pendingAt < 0) || (cache.hasMoreAfter && at < 0)) {
      return pendingAt >= 0 ? { ...cache, pending: cache.pending.filter((_, index) => index !== pendingAt) } : cache;
    }
    const fresh = at >= 0 ? keepReactionOrder(cache.messages[at]!, message) : message;
    return { ...cache, messages: insertMessage(cache.messages, fresh), pending: pendingAt >= 0 ? cache.pending.filter((_, index) => index !== pendingAt) : cache.pending };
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

/**
 * MSG-E (D1586): an agent's reply seen in a frame or a page: its thread's summary shows who answers and
 * whether it is still thinking. A reply that went (deleted, the mention deleted) leaves it.
 */
export function trackAgentReply(state: MessagesState, message: MessageView): MessagesState {
  if (message.author?.kind !== "agent" || !message.threadRootId) return state;
  if (message.deleted) return forgetAgentReply(state, message.id);
  const current = state.agentThreads ?? {};
  const known = current[message.threadRootId];
  const running = message.agent?.state === "running";
  // MSG-E fixes (B4): every run under way in the thread, so it thinks while ANY is running.
  const runs = { ...(known?.runs ?? {}) };
  if (running) runs[message.id] = message.author.name;
  else delete runs[message.id];
  const anyRunning = Object.keys(runs).length > 0;
  // The avatar is the newest agent's; an older reply's update never replaces a run under way.
  const keepFace = known && known.id !== message.id && known.running && !running;
  const next: AgentThread = keepFace ? { ...known, runs, running: anyRunning } : { id: message.id, author: message.author, channelId: message.channelId, runs, running: anyRunning };
  if (known && known.id === next.id && known.running === next.running && sameRuns(known.runs, runs) && known.author === next.author) return state;
  return { ...state, agentThreads: { ...current, [message.threadRootId]: next } };
}

const sameRuns = (left: Record<string, string> | undefined, right: Record<string, string>) => {
  const keys = Object.keys(left ?? {});
  return keys.length === Object.keys(right).length && keys.every((key) => left![key] === right[key]);
};

/**
 * MSG-E fixes (B4): a thread summary's tiles (at most 3): the server's repliers, agents among them
 * (`kind: "agent"`, from the moment one thinks, so its slot is there before the answer lands), and an
 * agent frames showed that the root does not list yet, first.
 */
export function summaryTiles(replyUsers: readonly MessageAuthor[], thread: AgentThread | null | undefined): MessageAuthor[] {
  const listed = (author: MessageAuthor) => replyUsers.some((user) => user.kind === "agent" && user.id === author.id && user.name === author.name);
  const extra = thread && !thread.gone && !listed(thread.author) ? [thread.author] : [];
  return [...extra, ...replyUsers].slice(0, 3);
}

/** The thread's "… is thinking…" name (MSG-E fixes B4): a run seen in frames, else the server's `agentRunning` on the root (a reload). */
export function thinkingName(thread: AgentThread | null | undefined, root: Pick<MessageView, "agentRunning">): string | null {
  // What frames and pages showed of the thread's agent replies is newer than a root loaded before them.
  if (thread) return Object.values(thread.runs ?? {}).at(-1) ?? null;
  return root.agentRunning?.name ?? null;
}

/** A reply removed (its "Thinking…" row with the mentioning message, cancelled, or deleted): its thread's summary forgets it. */
export function forgetAgentReply(state: MessagesState, messageId: string): MessagesState {
  const current = state.agentThreads ?? {};
  const rootId = Object.keys(current).find((id) => current[id]!.id === messageId || Object.prototype.hasOwnProperty.call(current[id]!.runs ?? {}, messageId));
  if (!rootId) return state;
  const known = current[rootId]!;
  const runs = { ...(known.runs ?? {}) };
  delete runs[messageId];
  // Another run still under way keeps the thread thinking (MSG-E fixes B4); the entry stays, marked `seen`,
  // so the root's older `agentRunning` cannot bring "… is thinking…" back; `gone`: its avatar's reply went.
  const next: AgentThread = { ...known, runs, running: Object.keys(runs).length > 0, seen: true, gone: known.gone || known.id === messageId };
  return { ...state, agentThreads: { ...current, [rootId]: next } };
}

/**
 * MSG-E fixes (B3): a conversation's entries outside its cache that MSG-E added, by channel: the views'
 * live copies (`live`) and the agents answering in its threads (`agentThreads`). Dropped with it.
 */
function forgetAgentExtras(state: MessagesState, channelId: string): MessagesState {
  const live = state.live ?? {};
  const threads = state.agentThreads ?? {};
  const liveIds = Object.keys(live).filter((id) => live[id]!.channelId === channelId);
  const threadIds = Object.keys(threads).filter((id) => threads[id]!.channelId === channelId);
  if (!liveIds.length && !threadIds.length) return state;
  const keptLive = { ...live };
  for (const id of liveIds) delete keptLive[id];
  const keptThreads = { ...threads };
  for (const id of threadIds) delete keptThreads[id];
  return { ...state, live: keptLive, agentThreads: keptThreads };
}

/** MSG-E fixes (B5): the person who cancelled a run sees a quiet note under their message for the session. */
export function noteCancelled(state: MessagesState, reply: Pick<MessageView, "id" | "threadRootId" | "seq" | "author">): MessagesState {
  const rootId = reply.threadRootId;
  if (!rootId) return state;
  const thread = state.threads[rootId];
  const root = thread?.root ?? findCachedMessage(state, rootId);
  const agentId = reply.author?.id ?? "";
  // The message that asked: your newest message in the thread up to the reply that mentioned this agent; else the root.
  const asked = [root, ...(thread?.replies ?? [])].filter((item): item is MessageView => !!item && item.seq <= reply.seq && item.author?.id === state.me && Boolean(item.mentions.agents && agentId in item.mentions.agents)).at(-1);
  const target = asked?.id ?? rootId;
  return { ...state, cancelNotes: { ...(state.cancelNotes ?? {}), [target]: `Cancelled. ${reply.author?.name ?? "The agent"} did not answer.` } };
}

/** The reply of a cancelled run goes for everyone (MSG-E fixes B5): out of every cache, the thread's summary forgets it. */
export function removeAgentReply(state: MessagesState, reply: Pick<MessageView, "id" | "channelId">): MessagesState {
  return forgetLive(forgetAgentReply(removeMessage(state, reply.channelId, reply.id), reply.id), reply.id);
}

/**
 * MSG-F: your own reply as the server stored it (the post's answer): kept as a live copy too, so a Threads
 * card shows it even when its frame comes later (or the stream is polling).
 */
export const receiveOwnReply = (state: MessagesState, message: MessageView): MessagesState =>
  message.threadRootId ? keepLive(receiveMessage(state, message), message) : receiveMessage(state, message);

/** MSG-E (D1588): the newest copy of a message a frame changed, for copies outside the caches (the Threads view). */
function keepLive(state: MessagesState, message: MessageView): MessagesState {
  const live = { ...(state.live ?? {}) };
  delete live[message.id];
  live[message.id] = message;
  const ids = Object.keys(live);
  if (ids.length > LIVE_MAX) delete live[ids[0]!];
  return { ...state, live };
}

/**
 * MSG-E fixes (C): preview cards whose target went (a message deleted, a conversation dropped) leave
 * every loaded message at once, rather than showing the gone text until a reload.
 */
export function prunePreviews(state: MessagesState, gone: (preview: { href: string; kind: string }) => boolean): MessagesState {
  const prune = (message: MessageView) => message.previews?.some(gone) ? { ...message, previews: message.previews.filter((preview) => !gone(preview)) } : message;
  let next = state;
  for (const [channelId, cache] of Object.entries(state.caches)) {
    if (!cache.messages.some((message) => message.previews?.some(gone))) continue;
    next = { ...next, caches: { ...next.caches, [channelId]: { ...cache, messages: cache.messages.map(prune) } } };
  }
  for (const [rootId, thread] of Object.entries(state.threads)) {
    if (!thread.replies.some((message) => message.previews?.some(gone)) && !thread.root?.previews?.some(gone)) continue;
    next = { ...next, threads: { ...next.threads, [rootId]: { ...thread, root: thread.root ? prune(thread.root) : null, replies: thread.replies.map(prune) } } };
  }
  return next;
}
/** A message permalink's preview pointing at `messageId` (`…/m/<id>`, or its thread `…/t/<id>`). */
const previewOfMessage = (messageId: string) => (preview: { href: string; kind: string }) => preview.kind === "message" && /\/[mt]\/([0-9a-f-]{36})$/i.exec(preview.href.split(/[?#]/)[0]!)?.[1]?.toLowerCase() === messageId.toLowerCase();
/** A conversation's own previews (its channel card and its messages' cards), by its in-app path. */
const previewOfChannel = (href: string) => (preview: { href: string; kind: string }) => (preview.kind === "channel" || preview.kind === "message") && (preview.href === href || preview.href.startsWith(`${href}/`));

/** A message removed for good (no tombstone): its live copy goes (MSG-E fixes: a Threads card drops the reply). */
function forgetLive(state: MessagesState, messageId: string): MessagesState {
  if (!state.live?.[messageId]) return state;
  const live = { ...state.live };
  delete live[messageId];
  return { ...state, live };
}

/** Applies one stream frame (D1507). */
export function applyEvent(state: MessagesState, event: MessageEventData): MessagesState {
  let next = applyFrame(state, event);
  if (event.type === "message.deleted") next = prunePreviews(next, previewOfMessage(event.messageId));
  const message = "message" in event ? event.message : undefined;
  if (event.type === "message.deleted" && !message) return forgetLive(forgetAgentReply(next, event.messageId), event.messageId);
  if (!message || event.type === "reaction.changed") return next;
  const tracked = trackAgentReply(next, message);
  // A thread's new reply too (MSG-E fixes C): a Threads card shows replies that arrived after it loaded.
  return event.type === "message.updated" || event.type === "message.deleted" || (event.type === "message.created" && message.threadRootId) ? keepLive(tracked, message) : tracked;
}

function applyFrame(state: MessagesState, event: MessageEventData): MessagesState {
  switch (event.type) {
    case "message.created": {
      if (!event.message) return state;
      let next = receiveMessage(state, event.message);
      const message = event.message;
      // Someone else's message in the timeline makes the channel unread until you read it (the server's rule);
      // a muted conversation never turns unread (D1557: the server's UNREAD_SQL has `cm.muted = 0`, review C B6).
      if (isTimelineMessage(message) && message.kind === "user" && message.author?.id !== state.me) {
        const summary = next.channels.find((item) => item.id === message.channelId);
        if (summary && !summary.muted && !summary.unread && message.seq > summary.lastReadSeq) next = { ...next, channels: next.channels.map((item) => item.id === summary.id ? { ...item, unread: true } : item) };
      }
      // The conversation's newest sequence (DMs are listed by recent activity).
      if (isTimelineMessage(message)) {
        const summary = next.channels.find((item) => item.id === message.channelId);
        if (summary && (summary.lastSeq ?? 0) < message.seq) next = { ...next, channels: next.channels.map((item) => item.id === summary.id ? { ...item, lastSeq: message.seq } : item) };
      }
      return next;
    }
    case "message.updated":
    case "thread.updated":
      return event.message ? trackPin(withThreadBadge(replaceMessage(state, event.message), event.message), event.message) : state;
    case "message.deleted":
      return event.message ? trackPin(replaceMessage(state, event.message), event.message) : untrackPin(removeMessage(state, event.channelId, event.messageId), event.channelId, event.messageId);
    case "reaction.changed":
      return event.reactions ? setReactions(state, event.messageId, event.reactions) : state;
    case "channel.created":
    case "channel.updated": {
      if (!event.channel) return state;
      const summary = event.channel;
      // Archived (D1556): out of your list (Browse → Archived reaches it); unarchived: back in it.
      const listed = state.channels.some((item) => item.id === summary.id);
      let next: MessagesState = summary.archivedAt
        ? (listed ? { ...state, channels: state.channels.filter((item) => item.id !== summary.id) } : state)
        : { ...state, channels: upsertSummary(state.channels, summary) };
      next = applySummaryToView(next, summary);
      return next;
    }
    case "member.changed": {
      if (event.userId === state.me) {
        if (event.removed) {
          // You left or were removed: the channel leaves your list; its cache, its threads and its unsent
          // rows are dropped (nothing of it stays readable), and answers already on their way are ignored.
          return dropChannel(state, event.channelId);
        }
        // Your role changed: the list follows here; the store refetches the channel's `you` (A5).
        if (event.channel) return { ...state, channels: upsertSummary(state.channels, event.channel) };
        return state;
      }
      return withCache(state, event.channelId, (cache) => cache.view && typeof event.memberCount === "number" && cache.view.memberCount !== event.memberCount
        ? { ...cache, view: { ...cache.view, memberCount: event.memberCount } } : cache);
    }
    case "read.updated":
      return applyReadUpdated(state, event);
  }
}

/**
 * Your own state in one conversation (D1539, D1540): the read position, unread, the mention count (the
 * badges), hidden (a closed DM leaves your list; one that gets a new message comes back with its
 * `channel` summary), and, with `threadRootId`, your follow and unread replies in one of its threads.
 */
export function applyReadUpdated(state: MessagesState, event: ReadUpdatedData): MessagesState {
  let next = state;
  const listed = state.channels.find((item) => item.id === event.channelId);
  if (event.hidden) {
    if (listed) next = { ...next, channels: next.channels.filter((item) => item.id !== event.channelId) };
  } else if (event.channel?.archivedAt) {
    // An archived conversation stays out of your list (D1556); reading it does not bring it back.
    if (listed) next = { ...next, channels: next.channels.filter((item) => item.id !== event.channelId) };
  } else if (event.channel) {
    const summary = { ...event.channel, lastReadSeq: event.lastReadSeq, unread: event.unread, mentionCount: event.mentionCount };
    if (!listed || JSON.stringify(listed) !== JSON.stringify(summary)) next = { ...next, channels: upsertSummary(next.channels, summary) };
  } else if (listed && (listed.lastReadSeq !== event.lastReadSeq || listed.unread !== event.unread || listed.mentionCount !== event.mentionCount)) {
    next = { ...next, channels: next.channels.map((item) => item.id === event.channelId ? { ...item, lastReadSeq: event.lastReadSeq, unread: event.unread, mentionCount: event.mentionCount } : item) };
  }
  next = withCache(next, event.channelId, (cache) => cache.view && cache.view.you.lastReadSeq !== event.lastReadSeq ? { ...cache, view: { ...cache.view, you: { ...cache.view.you, lastReadSeq: event.lastReadSeq } } } : cache);
  // Your level, mute or star changed on another device (D1557): the summary carries them.
  if (event.channel && event.channel.notify) next = applyMembership(next, event.channelId, { notify: event.channel.notify, notifyIsDefault: event.channel.notifyIsDefault, muted: event.channel.muted, starred: event.channel.starred });
  if (event.threadRootId) next = applyThreadState(next, event.threadRootId, { following: event.following, threadUnread: event.threadUnread });
  return next;
}

/** Your follow and unread replies on a thread's root, wherever the root is cached (a timeline row, a thread pane's head). */
export function applyThreadState(state: MessagesState, rootId: string, change: { following?: boolean; threadUnread?: number }): MessagesState {
  const badges = state.threadBadges ?? {};
  if (change.following !== undefined || change.threadUnread !== undefined) {
    const known = badges[rootId] ?? 0;
    const unread = change.following === false ? 0 : change.threadUnread ?? known;
    // MSG-F: a thread first learnt about here was in the server's count if it was followed and unread just
    // before (its cached root says; else a read of a followed thread means it had unread replies). Noted
    // even when the row's own map does not change (a read of a thread it never listed still takes one off).
    if (state.threadsBase && !(rootId in state.threadsBase.prior) && known === 0) {
      const cached = findCachedMessage(state, rootId);
      const prior = cached ? Boolean(cached.following) && (cached.threadUnread ?? 0) > 0 : change.following === true;
      state = { ...state, threadsBase: noteThreadPrior(state.threadsBase, badges, rootId, prior) };
    }
    if (unread !== known) {
      const next = { ...badges };
      if (unread > 0) next[rootId] = unread;
      else delete next[rootId];
      state = { ...state, threadBadges: next };
    }
  }
  return patchFound(state, rootId, (message) => {
    const following = change.following ?? message.following;
    const threadUnread = change.threadUnread ?? message.threadUnread;
    return following === message.following && threadUnread === message.threadUnread ? null : { ...message, following, threadUnread };
  });
}

// ---------------------------------------------------------------- access ending (A2)

/** How many times this channel's cache was dropped (a request remembers it when it starts). */
export const channelEpoch = (state: MessagesState, channelId: string) => state.dropped[channelId] ?? 0;

/**
 * Forgets everything of a channel you may no longer read: its place in your list, its cache (messages,
 * pending sends), the threads opened from it, and moves its epoch on so a request already under way
 * changes nothing. Unless `always`, a channel with nothing cached is left as it is (so a repeated 404
 * does not keep moving the epoch, which the open pane follows).
 */
export function dropChannel(state: MessagesState, channelId: string, always = true): MessagesState {
  const listed = state.channels.some((item) => item.id === channelId);
  const threaded = Object.values(state.threads).some((thread) => thread.channelId === channelId);
  if (!always && !state.caches[channelId] && !threaded && !listed) return state;
  // Its cards in other conversations' messages go too (MSG-E fixes C; the server gives none once it is reloaded).
  const href = state.channels.find((item) => item.id === channelId)?.href ?? state.caches[channelId]?.view?.href ?? null;
  if (href) state = prunePreviews(state, previewOfChannel(href));
  state = forgetChannelExtras(state, channelId);
  const caches = { ...state.caches };
  delete caches[channelId];
  const threads = threaded ? Object.fromEntries(Object.entries(state.threads).filter(([, thread]) => thread.channelId !== channelId)) : state.threads;
  const channels = listed ? state.channels.filter((item) => item.id !== channelId) : state.channels;
  const pins = state.pins?.[channelId] ? Object.fromEntries(Object.entries(state.pins).filter(([id]) => id !== channelId)) : state.pins;
  return { ...state, channels, caches, threads, pins, dropped: { ...state.dropped, [channelId]: channelEpoch(state, channelId) + 1 } };
}

/**
 * A conversation's entries outside its cache (MSG-B review): the Threads row's unread threads whose
 * root is in it, and the post notices under its messages. Gone with the conversation (dropped, closed).
 */
export function forgetChannelExtras(state: MessagesState, channelId: string): MessagesState {
  const ids = new Set<string>();
  for (const message of state.caches[channelId]?.messages ?? []) ids.add(message.id);
  for (const [rootId, thread] of Object.entries(state.threads)) {
    if (thread.channelId !== channelId) continue;
    ids.add(rootId);
    for (const reply of thread.replies) ids.add(reply.id);
  }
  const badges = state.threadBadges ?? {};
  const notices = state.notices ?? {};
  const keptBadges = Object.keys(badges).some((id) => ids.has(id)) ? Object.fromEntries(Object.entries(badges).filter(([id]) => !ids.has(id))) : badges;
  const keptNotices = Object.keys(notices).some((id) => ids.has(id)) ? Object.fromEntries(Object.entries(notices).filter(([id]) => !ids.has(id))) : notices;
  const cancelNotes = state.cancelNotes ?? {};
  const keptCancelNotes = Object.keys(cancelNotes).some((id) => ids.has(id)) ? Object.fromEntries(Object.entries(cancelNotes).filter(([id]) => !ids.has(id))) : cancelNotes;
  // MSG-F: the server's count no longer has its threads either (each one known here counts no more).
  const base = forgetThreadPriors(state.threadsBase, ids);
  const kept = keptBadges === badges && keptNotices === notices && keptCancelNotes === cancelNotes && base === state.threadsBase ? state : { ...state, threadBadges: keptBadges, notices: keptNotices, cancelNotes: keptCancelNotes, threadsBase: base };
  // MSG-E fixes (B3): the views' live copies and the threads' agents of this conversation go too.
  return forgetAgentExtras(kept, channelId);
}

/**
 * A conversation you just opened (a new DM, an old one from the picker) goes to the top of the Direct
 * messages list (MSG-B review): its sort key becomes just above the newest activity in your list. The
 * key is local; a real message anywhere (a higher seq) still goes above it, and a refetched list keeps
 * the higher of the two (applyBootstrap).
 */
export function bumpOpened(state: MessagesState, channelId: string): MessagesState {
  const top = state.channels.reduce((max, item) => item.id === channelId ? max : Math.max(max, item.lastSeq ?? 0), 0);
  const own = state.channels.find((item) => item.id === channelId);
  if (!own || (own.lastSeq ?? 0) > top) return state;
  return { ...state, channels: state.channels.map((item) => item.id === channelId ? { ...item, lastSeq: top + 0.5 } : item) };
}

/** Applies a request's answer only when the channel was not dropped since the request started. */
export const applyIfCurrent = (state: MessagesState, channelId: string, epoch: number, change: (state: MessagesState) => MessagesState) =>
  channelEpoch(state, channelId) === epoch ? change(state) : state;

/**
 * Your channel list from a bootstrap (the first one, or after a reset, a reconnect, polling). A channel
 * you were in that the list no longer names was left or lost while the stream was down: its cache goes.
 * A public channel you are only previewing (not a member) stays; its own refresh says if it still loads.
 */
export function applyBootstrap(state: MessagesState, channels: ChannelSummary[]): MessagesState {
  // A conversation opened here keeps its place at the top until real activity passes it (bumpOpened).
  const local = new Map(state.channels.map((item) => [item.id, item.lastSeq ?? 0]));
  const merged = channels.map((item) => (local.get(item.id) ?? 0) > (item.lastSeq ?? 0) ? { ...item, lastSeq: local.get(item.id)! } : item);
  let next: MessagesState = { ...state, channels: merged, ready: true };
  const listed = new Set(channels.map((item) => item.id));
  for (const cache of Object.values(state.caches)) {
    // An archived conversation is out of the list but still readable (D1556): its cache stays.
    if (listed.has(cache.channelId) || cache.view?.you.role === null || cache.view?.archivedAt) continue;
    next = dropChannel(next, cache.channelId);
  }
  return next;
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

/** A send failed; `retryable` when only reaching Nook failed (offline, the server down), so it goes again when the stream is back. */
export const failPending = (state: MessagesState, clientId: string, error: string, retryable = false) => changePending(state, clientId, (item) => ({ ...item, status: "failed", error, retryable }));
export const retryPending = (state: MessagesState, clientId: string) => changePending(state, clientId, (item) => ({ ...item, status: "sending", error: null, retryable: false }));

/** The clientIds of sends that failed only because Nook was unreachable (sent again on reconnect). */
export function networkFailedSends(state: MessagesState): string[] {
  const ids = new Set<string>();
  for (const cache of Object.values(state.caches)) for (const item of cache.pending) if (item.status === "failed" && item.retryable) ids.add(item.clientId);
  for (const thread of Object.values(state.threads)) for (const item of thread.pending) if (item.status === "failed" && item.retryable) ids.add(item.clientId);
  return [...ids];
}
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
    if (candidate.unread && !candidate.muted && candidate.id !== currentId) return candidate;
  }
  return null;
}

/**
 * The newest timeline message of your own you may still edit (Up in an empty composer): never a card
 * (a message with blocks is not edited as text), in the channel and in a thread alike (A8).
 */
export function lastOwnEditable(messages: readonly MessageView[], me: string): MessageView | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.kind === "user" && !message.deleted && message.author?.id === me) return message.blocks ? null : message;
  }
  return null;
}

/** Changes fields of a pending send (MSG-C: the file it asks to share, the confirm given). */
export const changePendingFor = (state: MessagesState, clientId: string, patch: Partial<PendingMessage>) => changePending(state, clientId, (item) => ({ ...item, ...patch }));
