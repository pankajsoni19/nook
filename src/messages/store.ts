import { useSyncExternalStore } from "react";
import type { ReactionKey } from "../../shared/reactions";
import { defaultNotifyLevel, MESSAGE_LIMITS, type ChannelView, type FollowedThread, type MembershipPatch, type MessageAuthor, type MessageFile, type MessageView } from "../../shared/messages";
import * as messagesApi from "./api";
import {
  addPending, applyBootstrap, applyChannelView, applyEvent, applyIfCurrent, applyThreadPage, applyTimelinePage, channelEpoch, dropChannel, emptyCache, ensureThread,
  failPending, findPending, initialState, markThreadGone, networkFailedSends, newClientId, receiveMessage, removePending, renamePending, replaceMessage, retryPending,
  patchFound, setReactions, bumpOpened, forgetChannelExtras, setThreadFailed, trimCache, setNotice, removeFromNotice, applyThreadState, setPins, trackPin, applyMembership,
  changePendingFor, findCachedMessage, noteCancelled, removeAgentReply, postNoticeOf, receiveOwnReply, applyThreadsUnread, trackThreadsPage, settleCoveredFrame, type MessagesState
} from "./storeModel";
import { purgeOtherUsersStorage } from "./composerModel";
import { acked } from "./perf";
import { setUploadLimit } from "./attachModel";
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
  /** MSG-G (D1608): the stream id the last bootstrap's Threads count already has (a frame at or below it does not move the number). */
  countedThrough = 0;
  /** Requests in flight per key, so a fast double action sends once. */
  private inFlight = new Map<string, Promise<unknown>>();

  /** Per message, how many `reaction.changed` frames arrived: an answer from before a later frame is stale (A7). */
  private reactionFrames = new Map<string, number>();
  private channelFrames = new Map<string, number>();
  /** How many channel.updated frames a channel has had (a version for what reloads on any of them). */
  channelFrame(channelId: string) { return this.channelFrames.get(channelId) ?? 0; }

  constructor(readonly me: MessageAuthor) {
    this.state = initialState(me.id);
    // This browser's Messages storage is this person's alone from now on (A1).
    purgeOtherUsersStorage(me.id);
  }

  /** The channel's epoch now: pass it to `current` when the answer arrives. */
  private epoch(channelId: string) { return channelEpoch(this.state, channelId); }

  /** Applies a channel request's answer unless the channel was dropped meanwhile (A2). */
  private current(channelId: string, epoch: number, change: (state: MessagesState) => MessagesState) {
    this.update((state) => applyIfCurrent(state, channelId, epoch, change));
  }

  /**
   * A channel request refused with 403 or 404: your access ended (removed while the stream was down, a
   * private channel, a deleted one). Everything cached of it goes, and the open pane reloads and says it
   * is not available (A2). The error is passed on.
   */
  private refused(channelId: string, reason: unknown): never {
    const status = messagesApi.errorStatus(reason);
    if (status === 403 || status === 404) this.update((state) => dropChannel(state, channelId, false));
    throw reason;
  }

  /** The total of drops so far: part of a request's dedupe key, so a request after a drop never joins one from before it. */
  private get drops() { return Object.values(this.state.dropped).reduce((sum, value) => sum + value, 0); }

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
      setUploadLimit(result.uploadLimitBytes);
      this.lastEventId = Math.max(this.lastEventId, result.lastEventId);
      this.countedThrough = result.lastEventId;
      // MSG-F: the exact Threads count comes with it (after the list: a dropped conversation's threads are gone first).
      this.update((state) => applyThreadsUnread(applyBootstrap(state, result.channels), result.threadsUnread));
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
    return this.once(`channel:${ref}@${this.drops}`, async () => {
      const before = this.state.dropped;
      let channel: ChannelView;
      try { ({ channel } = await messagesApi.loadChannel(ref)); } catch (reason) {
        const known = this.state.channels.find((item) => item.id === ref || item.shortId === ref)?.id ?? Object.values(this.state.caches).find((cache) => cache.channelId === ref || cache.view?.shortId === ref)?.channelId;
        if (known) this.refused(known, reason);
        throw reason;
      }
      this.current(channel.id, before[channel.id] ?? 0, (state) => applyChannelView(state, channel));
      return channel;
    });
  }

  /** A page of a channel's timeline; a 403 or 404 drops what is cached of it (A2). */
  private async page(channelId: string, query: messagesApi.PageQuery) {
    try { return await messagesApi.loadTimeline(channelId, query); } catch (reason) { return this.refused(channelId, reason); }
  }

  /**
   * The first page for a visit: around the first unread message when the channel is unread (so it
   * opens there), else the newest page. Sets the visit's "New" line.
   */
  loadInitial(view: ChannelView) {
    return this.once(`initial:${view.id}@${this.epoch(view.id)}`, async () => {
      const epoch = this.epoch(view.id);
      // The unread flag comes with your list: a deep link may arrive before it.
      if (!this.state.ready) await this.bootstrap().catch(() => undefined);
      const summary = this.state.channels.find((item) => item.id === view.id);
      const lastRead = view.you.lastReadSeq;
      const unread = Boolean(summary?.unread) && lastRead !== null;
      const page = unread ? await this.page(view.id, { around: lastRead! + 1, limit: MESSAGE_LIMITS.pageMax }) : await this.page(view.id, { limit: MESSAGE_LIMITS.pageDefault });
      this.current(view.id, epoch, (state) => {
        const next = applyTimelinePage(state, view.id, page, unread ? "around" : "latest");
        const cache = next.caches[view.id]!;
        return { ...next, caches: { ...next.caches, [view.id]: { ...cache, newLineSeq: unread ? firstUnreadSeq(cache.messages, lastRead, state.me) : null } } };
      });
    });
  }

  /** Brings a cached channel up to date: anything after its newest message, or a fresh newest page when stale. */
  revalidate(channelId: string) {
    return this.once(`revalidate:${channelId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const cache = this.state.caches[channelId];
      if (!cache?.loaded) return;
      const last = cache.messages.at(-1)?.seq;
      // A window away from the newest page (a permalink, an unread jump) is left as it is: the reader is there.
      if (cache.hasMoreAfter) return;
      if (cache.stale || last === undefined) {
        const page = await this.page(channelId, { limit: MESSAGE_LIMITS.pageDefault });
        this.current(channelId, epoch, (state) => applyTimelinePage(state, channelId, page, "latest"));
        return;
      }
      const page = await this.page(channelId, { after: last, limit: MESSAGE_LIMITS.pageMax });
      if (page.hasMoreAfter) {
        // Too much happened to append: the newest page alone (what is kept could no longer be shown as one run).
        const latest = await this.page(channelId, { limit: MESSAGE_LIMITS.pageDefault });
        this.current(channelId, epoch, (state) => applyTimelinePage(state, channelId, latest, "latest"));
      } else this.current(channelId, epoch, (state) => applyTimelinePage(state, channelId, page, "newer"));
    });
  }

  loadOlder(channelId: string) {
    return this.once(`older:${channelId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const first = this.state.caches[channelId]?.messages[0]?.seq;
      if (first === undefined) return;
      const page = await this.page(channelId, { before: first, limit: MESSAGE_LIMITS.pageDefault });
      this.current(channelId, epoch, (state) => applyTimelinePage(state, channelId, page, "older"));
    });
  }

  loadNewer(channelId: string) {
    return this.once(`newer:${channelId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const last = this.state.caches[channelId]?.messages.at(-1)?.seq;
      if (last === undefined) return;
      const page = await this.page(channelId, { after: last, limit: MESSAGE_LIMITS.pageDefault });
      this.current(channelId, epoch, (state) => applyTimelinePage(state, channelId, page, "newer"));
    });
  }

  /** The newest page, replacing a window that does not reach it ("Jump to recent", a send from such a window). */
  loadLatest(channelId: string) {
    return this.once(`latest:${channelId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const page = await this.page(channelId, { limit: MESSAGE_LIMITS.pageDefault });
      this.current(channelId, epoch, (state) => applyTimelinePage({ ...state, caches: { ...state.caches, [channelId]: { ...(state.caches[channelId] ?? emptyCache(channelId)), hasMoreAfter: false, messages: state.caches[channelId]?.hasMoreAfter ? [] : state.caches[channelId]?.messages ?? [] } } }, channelId, page, "latest"));
    });
  }

  /** A permalink's message and the page around it. Returns the message, or null when it is gone. */
  loadAround(channelId: string, messageId: string) {
    return this.once(`around:${messageId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const cached = this.state.caches[channelId]?.messages.find((item) => item.id === messageId);
      if (cached) return cached;
      let message: MessageView;
      try { ({ message } = await messagesApi.loadMessage(messageId)); } catch (reason) {
        if (messagesApi.errorStatus(reason) === 404) return null;
        throw reason;
      }
      if (message.channelId !== channelId) return null;
      const page = await this.page(channelId, { around: message.seq, limit: MESSAGE_LIMITS.pageMax });
      this.current(channelId, epoch, (state) => applyTimelinePage({ ...state, caches: { ...state.caches, [channelId]: { ...(state.caches[channelId] ?? emptyCache(channelId)), messages: [] } } }, channelId, page, "around"));
      return message;
    });
  }

  /**
   * A thread and all its replies. A 404 (the root deleted, or no longer readable) shows "not available";
   * any other failure shows "Could not load" with Retry (B4), never an endless skeleton.
   */
  /** MSG-F (D1596): a thread whose own conversation could not be opened shows "not available" (T810), also when that refusal dropped its cache. */
  /** MSG-F: a quick reply from a Threads card: the thread gets a place for its pending row (it may not be open), then the usual send. */
  replyFromCard(channelId: string, rootId: string, markdown: string): PendingMessage {
    this.update((state) => ensureThread(state, rootId, channelId));
    return this.send(channelId, markdown, { threadRootId: rootId });
  }

  threadGone(rootId: string) {
    this.update((state) => markThreadGone(ensureThread(state, rootId, null), rootId));
  }

  loadThread(rootId: string, channelId: string | null) {
    this.update((state) => setThreadFailed(ensureThread(state, rootId, channelId), rootId, false));
    const scope = channelId ?? rootId;
    return this.once(`thread:${rootId}@${this.epoch(scope)}`, async () => {
      const epoch = this.epoch(scope);
      try {
        const page = await messagesApi.loadThread(rootId);
        this.current(scope, epoch, (state) => applyThreadPage(state, rootId, page));
        let after = page.replies.at(-1)?.seq;
        let more = page.hasMore;
        while (more && after !== undefined) {
          const next = await messagesApi.loadThread(rootId, after);
          this.current(scope, epoch, (state) => state.threads[rootId] ? applyThreadPage(state, rootId, next, true) : state);
          after = next.replies.at(-1)?.seq;
          more = next.hasMore;
        }
      } catch (reason) {
        const status = messagesApi.errorStatus(reason);
        if (status === 404 || status === 403) this.current(scope, epoch, (state) => markThreadGone(state, rootId));
        else {
          this.current(scope, epoch, (state) => setThreadFailed(state, rootId, true));
          throw reason;
        }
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
    // Archived, unarchived or converted (D1556, D1559): what you may do changed with it, so the channel is fetched again.
    const known = event.type === "channel.updated" && event.channel ? this.state.caches[event.channelId]?.view : null;
    // MSG-D (D1575): a frame that changes nothing the list shows (an outgoing webhook added, paused or removed) refetches too, so the banner follows.
    const quiet = Boolean(known && event.type === "channel.updated" && event.channel && known.name === event.channel.name && known.topic === event.channel.topic);
    const refetch = Boolean(known && event.type === "channel.updated" && event.channel && ((known.archivedAt ?? null) !== (event.channel.archivedAt ?? null) || known.kind !== event.channel.kind || quiet));
    if (event.type === "message.created" && event.message?.clientId) acked(event.message.clientId);
    if (event.type === "reaction.changed") this.reactionFrames.set(event.messageId, (this.reactionFrames.get(event.messageId) ?? 0) + 1);
    // Every channel.updated, even one that changes nothing shown (an admin's webhook switch): open Integrations reload (review MSG-D B9).
    if (event.type === "channel.updated") this.channelFrames.set(event.channelId, (this.channelFrames.get(event.channelId) ?? 0) + 1);
    const covered = id !== undefined && id <= this.countedThrough;
    this.update((state) => covered ? settleCoveredFrame(state, applyEvent(state, event)) : applyEvent(state, event));
    if (refetch) void this.loadChannel(event.channelId).catch(() => undefined);
    // Your own role changed (promoted, demoted): every control follows `you`, so the channel is fetched again (A5).
    if (event.type === "member.changed" && event.userId === this.me.id && !event.removed && this.state.caches[event.channelId]?.view) {
      void this.loadChannel(event.channelId).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- sending (D1522)

  /**
   * Shows the message at once and posts it; the answer (or the stream) swaps the row in place. From a
   * window that does not reach the newest messages (a permalink, an unread jump), the newest page loads
   * first and the row shows under it, as in Slack (A3): a message is never placed after a gap.
   */
  send(channelId: string, markdown: string, options: { threadRootId?: string | null; broadcast?: boolean; files?: MessageFile[]; confirmFiles?: boolean } = {}): PendingMessage {
    const pending: PendingMessage = {
      clientId: newClientId(), channelId, threadRootId: options.threadRootId ?? null, broadcast: Boolean(options.threadRootId && options.broadcast),
      markdown, status: "sending", error: null, createdAt: new Date().toISOString(), author: this.me,
      ...(options.files?.length ? { files: options.files, confirmFiles: Boolean(options.confirmFiles) } : {})
    };
    const inTimeline = !pending.threadRootId || pending.broadcast;
    if (inTimeline && this.state.caches[channelId]?.hasMoreAfter) {
      void this.loadLatest(channelId).catch(() => undefined).then(() => {
        this.update((state) => addPending(state, pending));
        void this.post(pending);
      });
      return pending;
    }
    this.update((state) => addPending(state, pending));
    void this.post(pending);
    return pending;
  }

  private async post(pending: PendingMessage, fresh = false): Promise<void> {
    try {
      const result = await messagesApi.postMessage(pending.channelId, {
        markdown: pending.markdown, clientId: pending.clientId,
        ...(pending.threadRootId ? { threadRootId: pending.threadRootId, broadcast: pending.broadcast } : {}),
        ...(pending.files?.length ? { fileIds: pending.files.map((file) => file.id), ...(pending.confirmFiles ? { confirmFiles: true } : {}) } : {})
      });
      const { message } = result;
      acked(pending.clientId);
      this.update((state) => setNotice(receiveOwnReply(state, message), message.id, postNoticeOf(result)));
      // The newest page did not load before the send (offline then): load it now, so the message shows.
      if ((!pending.threadRootId || pending.broadcast) && this.state.caches[pending.channelId]?.hasMoreAfter) void this.loadLatest(pending.channelId).catch(() => undefined);
    } catch (reason) {
      // 409 CLIENT_ID_REUSED: that id names another message (another surface used it). Once, under a new id.
      if (!fresh && messagesApi.errorCode(reason) === "CLIENT_ID_REUSED") {
        const clientId = newClientId();
        this.update((state) => renamePending(state, pending.clientId, clientId));
        return this.post({ ...pending, clientId }, true);
      }
      // 409 CONFIRM_REQUIRED (D1553): a file from Files outside your Attachments folder. The row asks, naming it.
      if (messagesApi.errorCode(reason) === "CONFIRM_REQUIRED") {
        const name = (reason as { payload?: { documentName?: unknown } }).payload?.documentName;
        this.update((state) => changePendingFor(failPending(state, pending.clientId, "Not sent yet"), pending.clientId, { confirmName: typeof name === "string" ? name : "this file" }));
        return;
      }
      // Unreachable (offline, the server down or restarting): sent again by itself when the stream is back.
      // (No answer at all, or a proxy saying Nook is down or restarting; not a 500, which a retry would repeat.)
      const status = messagesApi.errorStatus(reason);
      const retryable = reason instanceof TypeError || status === 502 || status === 503 || status === 504;
      this.update((state) => failPending(state, pending.clientId, messagesApi.failureText(reason, "Not sent"), retryable));
    }
  }

  /** The stream is live again: every send that failed only because Nook was unreachable goes again (same clientId). */
  retryNetworkFailures() {
    for (const clientId of networkFailedSends(this.state)) this.retry(clientId);
  }

  /** Sends a failed message again with the same clientId (a retry never duplicates). `confirm`: the person agreed to share the file it asked about. */
  retry(clientId: string, confirm = false) {
    const pending = findPending(this.state, clientId);
    if (!pending || pending.status !== "failed") return;
    this.update((state) => retryPending(state, clientId));
    if (confirm) this.update((state) => changePendingFor(state, clientId, { confirmFiles: true, confirmName: null }));
    void this.post({ ...pending, status: "sending", error: null, ...(confirm ? { confirmFiles: true, confirmName: null } : {}) });
  }

  discard(clientId: string) {
    this.update((state) => removePending(state, clientId));
  }

  /**
   * An edit (optimistic). On failure the message is fetched again rather than a snapshot put back over
   * it: a reaction or another change that arrived meanwhile stays (A7). Only when that fetch fails too is
   * the text from before the edit restored, and only if nothing newer replaced the optimistic view.
   */
  async edit(message: MessageView, markdown: string, removeFileIds: string[] = []) {
    const optimistic = { ...message, markdown, editedAt: message.editedAt ?? new Date().toISOString(), ...(removeFileIds.length ? { files: (message.files ?? []).filter((file) => !removeFileIds.includes(file.id)) } : {}) };
    this.update((state) => replaceMessage(state, optimistic));
    try {
      const result = await messagesApi.editMessage(message.id, markdown, removeFileIds);
      this.update((state) => setNotice(replaceMessage(state, result.message), message.id, { notInChannel: result.notInChannel ?? [], warnings: result.warnings ?? [] }));
    } catch (reason) {
      await this.refetchMessage(message.id, (current) => current.markdown === markdown ? { ...current, markdown: message.markdown, editedAt: message.editedAt, files: message.files } : null);
      throw reason;
    }
  }

  /** A card whose button answered 404 (replaced or removed since drawn): the message as it is now (review MSG-D B6). */
  refreshMessage(messageId: string) { void this.refetchMessage(messageId, () => null); }

  /** The message as the server has it now; when it cannot be fetched, `fallback` decides (null: leave it). */
  private async refetchMessage(messageId: string, fallback: (current: MessageView) => MessageView | null) {
    try {
      const { message } = await messagesApi.loadMessage(messageId);
      this.update((state) => replaceMessage(state, message));
    } catch {
      this.update((state) => patchFound(state, messageId, fallback));
    }
  }

  async remove(message: MessageView) {
    await messagesApi.deleteMessage(message.id);
    // The stream sends the same change; applying it now makes the delete feel instant on a slow stream.
    this.update((state) => applyEvent(state, message.replyCount > 0
      ? { type: "message.deleted", channelId: message.channelId, messageId: message.id, message: { ...message, deleted: true, markdown: "", blocks: null, text: "", reactions: [] } }
      : { type: "message.deleted", channelId: message.channelId, messageId: message.id }));
  }

  /**
   * A reaction toggled from the hover toolbar or the action sheet (optimistic). An answer is applied only
   * when no `reaction.changed` frame for the message came after the request started (the frame is newer);
   * a failure fetches the message again instead of restoring a snapshot (A7).
   */
  async react(message: MessageView, emoji: string, on: boolean, optimistic: MessageView["reactions"]) {
    const before = message.reactions;
    const frames = this.reactionFrames.get(message.id) ?? 0;
    const fresh = () => (this.reactionFrames.get(message.id) ?? 0) === frames;
    this.update((state) => setReactions(state, message.id, optimistic));
    try {
      const { reactions } = await messagesApi.setMessageReaction(message.id, emoji, on);
      if (fresh()) this.update((state) => setReactions(state, message.id, reactions));
    } catch (reason) {
      if (fresh()) await this.refetchMessage(message.id, (current) => fresh() ? { ...current, reactions: before } : null);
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
    if (bootstrap) this.update((state) => applyBootstrap(state, bootstrap.channels));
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
    if (bootstrap) this.update((state) => applyBootstrap(state, bootstrap.channels));
    return channel;
  }

  async rename(channelId: string, patch: { name?: string; topic?: string }) {
    const { channel } = await messagesApi.updateChannel(channelId, patch);
    this.update((state) => applyChannelView(state, channel));
    return channel;
  }

  // ---------------------------------------------------------------- MSG-B: DMs, notices, thread follows

  /** Opens (or finds) the DM or group DM with these people (D1537); your list gains it. */
  async openDm(userIds: string[]) {
    const { channel } = await messagesApi.openDm(userIds);
    this.update((state) => applyChannelView(state, channel));
    const bootstrap = await messagesApi.loadBootstrap().catch(() => null);
    if (bootstrap) this.update((state) => applyBootstrap(state, bootstrap.channels));
    // Just opened: the top of Direct messages (a new conversation has no activity to sort by yet).
    this.update((state) => bumpOpened(state, channel.id));
    return channel;
  }

  /** "Close conversation": the DM leaves your list until its next message (D1537). */
  async hide(channelId: string) {
    await messagesApi.hideConversation(channelId);
    this.update((state) => {
      const next = forgetChannelExtras(state, channelId);
      return next.channels.some((item) => item.id === channelId) ? { ...next, channels: next.channels.filter((item) => item.id !== channelId) } : next;
    });
  }

  /**
   * MSG-E (D1586), fixes B5: Cancel on an agent's "Thinking…" row. The row goes for everyone (no
   * "Cancelled." reply); you see a quiet note under your message for this session. Rejects with why not.
   */
  async cancelAgent(messageId: string) {
    const reply = findCachedMessage(this.state, messageId);
    await messagesApi.cancelAgentRun(messageId);
    this.update((state) => {
      const noted = reply ? noteCancelled(state, reply) : state;
      return removeAgentReply(noted, { id: messageId, channelId: reply?.channelId ?? "" });
    });
  }

  dismissNotice(messageId: string) {
    this.update((state) => setNotice(state, messageId, null));
  }

  /** People were added to the conversation from a notice: they leave it. */
  noticeAdded(messageId: string, userIds: string[]) {
    this.update((state) => removeFromNotice(state, messageId, userIds));
  }

  /** Follow or unfollow a thread (D1540); the root's state follows the answer. */
  async follow(rootId: string, on: boolean) {
    this.update((state) => applyThreadState(state, rootId, { following: on }));
    try {
      const result = await messagesApi.setFollow(rootId, on);
      this.update((state) => applyThreadState(state, result.threadRootId, { following: result.following, threadUnread: result.threadUnread }));
      return result;
    } catch (reason) {
      this.update((state) => applyThreadState(state, rootId, { following: !on }));
      throw reason;
    }
  }

  /**
   * The first page of your followed threads (D1540): the threads it names are known here from then on, so
   * frames move the row's count; since MSG-F the number itself starts from the bootstrap's exact count.
   */
  loadThreadBadges() {
    return this.once("thread-badges", async () => {
      const page = await messagesApi.loadThreads();
      this.trackThreads(page.threads);
      return page;
    });
  }

  /** Threads seen on a Threads page: their unread counts join the row's. */
  trackThreads(threads: FollowedThread[]) {
    this.update((state) => trackThreadsPage(state, threads));
  }

  /** Your read position in a thread (forward only; the badge and the thread's bell row follow). */
  /** The newest reply seq this tab marked read per thread (a non-follower's read position is not sent to the client, B3). */
  readonly markedThreads = new Map<string, number>();

  // ---------------------------------------------------------------- MSG-C (D1553–D1559)

  /** Pins or unpins (D1555); the answer's view replaces the message everywhere (the stream says the same). */
  async pin(message: MessageView, on: boolean) {
    const { message: fresh } = await messagesApi.setPin(message.id, on);
    this.update((state) => trackPin(replaceMessage(state, fresh), fresh));
    return fresh;
  }

  /** A conversation's pins (the header's count and the Pins panel). */
  loadPins(channelId: string) {
    return this.once(`pins:${channelId}@${this.epoch(channelId)}`, async () => {
      const epoch = this.epoch(channelId);
      const page = await messagesApi.loadPins(channelId);
      this.current(channelId, epoch, (state) => setPins(state, channelId, page.pins));
      return page.pins;
    });
  }

  /** Your level, mute or star (D1557, D1558): shown at once, put back when the server refuses. */
  async setMembership(channelId: string, patch: MembershipPatch) {
    const listed = this.state.channels.find((item) => item.id === channelId);
    const view = this.state.caches[channelId]?.view;
    const before = listed?.notify ? { notify: listed.notify, notifyIsDefault: listed.notifyIsDefault, muted: listed.muted, starred: listed.starred }
      : view?.you.notify ? { notify: view.you.notify, notifyIsDefault: view.you.notifyIsDefault, muted: view.you.muted, starred: view.you.starred } : null;
    if (before) {
      const kind = listed?.kind ?? view!.kind;
      const notify = patch.notify === "default" ? defaultNotifyLevel(kind) : patch.notify ?? before.notify;
      this.update((state) => applyMembership(state, channelId, { notify, notifyIsDefault: patch.notify ? patch.notify === "default" || patch.notify === defaultNotifyLevel(kind) : before.notifyIsDefault, muted: patch.muted ?? before.muted, starred: patch.starred ?? before.starred }));
    }
    try {
      const result = await messagesApi.updateMembership(channelId, patch);
      this.update((state) => applyMembership(state, channelId, result));
      return result;
    } catch (reason) {
      if (before) this.update((state) => applyMembership(state, channelId, before));
      throw reason;
    }
  }

  /** Archive or unarchive (D1556): the view follows; an archived channel leaves your list, an unarchived one comes back. */
  async archive(channelId: string, on: boolean) {
    const { channel } = await messagesApi.archiveChannel(channelId, on);
    this.update((state) => applyChannelView(state, channel));
    if (!on) {
      const bootstrap = await messagesApi.loadBootstrap().catch(() => null);
      if (bootstrap) this.update((state) => applyBootstrap(state, bootstrap.channels));
    }
    return channel;
  }

  /** To the Bin (D1556): everything cached of it goes (it is 404 for everyone while binned). */
  async binChannel(channelId: string) {
    const result = await messagesApi.binChannel(channelId);
    this.update((state) => dropChannel(state, channelId));
    return result;
  }

  /** A group DM made a private channel, or a channel switched kind (D1559). */
  async convert(channelId: string, body: { to: "public" | "private"; name?: string; confirmName?: string }) {
    const result = await messagesApi.convertChannel(channelId, body);
    this.update((state) => applyChannelView(state, result.channel));
    const bootstrap = await messagesApi.loadBootstrap().catch(() => null);
    if (bootstrap) this.update((state) => applyBootstrap(state, bootstrap.channels));
    return result;
  }

  /**
   * Forwards one message (D1554); the new messages arrive in their conversations through the stream too.
   * `confirmFiles`: you agreed that your Files items on it open to the targets (after 409 CONFIRM_REQUIRED).
   */
  async forward(messageId: string, targets: string[], comment: string, confirmFiles = false) {
    const result = await messagesApi.forwardMessage(messageId, targets, comment, confirmFiles);
    this.update((state) => result.messages.reduce((next, message) => receiveMessage(next, message), state));
    return result;
  }

  /** `activity` (MSG-G, review L2): the highest activity mark drawn in the thread; the server stores no more. */
  markThreadRead(rootId: string, seq: number, activity: number | null = null) {
    return this.once(`thread-read:${rootId}:${seq}:${activity ?? ""}`, async () => {
      const result = await messagesApi.markThreadRead(rootId, seq, activity);
      this.markedThreads.set(rootId, Math.max(seq, this.markedThreads.get(rootId) ?? 0));
      this.update((state) => applyThreadState(state, result.threadRootId, { following: result.following, threadUnread: result.threadUnread }));
      return result;
    });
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
