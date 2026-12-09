import { api, ApiError } from "../api";
import type { ReactionAggregate } from "../../shared/reactions";
import type {
  AddableUser, BootstrapResponse, BrowseChannel, ChannelMemberView, ChannelView, ConvertResult, ForwardResult, MemberRole, MembershipPatch, MembershipState, MentionableResponse, MentionsPage,
  MessageAuthor, MessageView, PinsPage, PostResult, ReadUpdatedData, SearchPage, SearchSuggestion, ThreadPage, ThreadsPage, TimelinePage
} from "../../shared/messages";

/** The Messages API (docs/plan/MESSAGES.md §5.3), base `/api/messages`. */
type ReadState = Omit<ReadUpdatedData, "type" | "channelId" | "channel">;

const base = "/messages";
const json = (method: string, body: unknown = {}): RequestInit => ({ method, body: JSON.stringify(body) });
const ref = (value: string) => encodeURIComponent(value);

export const loadBootstrap = () => api<BootstrapResponse>(`${base}/bootstrap`);
export const browseChannels = (q: string, cursor: string | null = null, archived = false) =>
  api<{ channels: BrowseChannel[]; nextCursor: string | null }>(`${base}/channels?${new URLSearchParams({ ...(q ? { q } : {}), ...(cursor ? { cursor } : {}), ...(archived ? { archived: "1" } : {}) })}`);
export const createChannel = (input: { name: string; kind: "public" | "private"; topic?: string }) => api<{ channel: ChannelView }>(`${base}/channels`, json("POST", input));
export const loadChannel = (channel: string) => api<{ channel: ChannelView }>(`${base}/channels/${ref(channel)}`);
export const updateChannel = (channel: string, patch: { name?: string; topic?: string }) => api<{ channel: ChannelView }>(`${base}/channels/${ref(channel)}`, json("PATCH", patch));
export const loadMembers = (channel: string) => api<{ members: ChannelMemberView[] }>(`${base}/channels/${ref(channel)}/members`);
export const loadAddable = (channel: string, q: string) => api<{ users: AddableUser[] }>(`${base}/channels/${ref(channel)}/addable?${new URLSearchParams({ q })}`);
export const addMembers = (channel: string, userIds: string[]) => api<{ added: ChannelMemberView[] }>(`${base}/channels/${ref(channel)}/members`, json("POST", { userIds }));
export const setMemberRole = (channel: string, userId: string, role: MemberRole) => api<{ member: ChannelMemberView }>(`${base}/channels/${ref(channel)}/members/${ref(userId)}`, json("PATCH", { role }));
export const removeMember = (channel: string, userId: string) => api<{ removed: true }>(`${base}/channels/${ref(channel)}/members/${ref(userId)}`, { method: "DELETE" });
export const joinChannel = (channel: string) => api<{ channel: ChannelView }>(`${base}/channels/${ref(channel)}/join`, json("POST"));
export const leaveChannel = (channel: string) => api<{ removed: true }>(`${base}/channels/${ref(channel)}/leave`, json("POST"));

export type PageQuery = { before?: number; after?: number; around?: number; limit?: number };
export function loadTimeline(channel: string, query: PageQuery = {}) {
  const params = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => value === undefined ? [] : [[key, String(value)]]));
  return api<TimelinePage>(`${base}/channels/${ref(channel)}/messages${params.size ? `?${params}` : ""}`);
}
export const postMessage = (channel: string, input: { markdown: string; clientId: string; threadRootId?: string; broadcast?: boolean; fileIds?: string[]; confirmFiles?: boolean }) =>
  api<PostResult & { duplicate: boolean }>(`${base}/channels/${ref(channel)}/messages`, json("POST", input));
export const markRead = (channel: string, seq: number) => api<ReadState>(`${base}/channels/${ref(channel)}/read`, json("POST", { seq }));
export const markUnread = (channel: string, seq: number) => api<ReadState>(`${base}/channels/${ref(channel)}/unread`, json("POST", { seq }));
export const loadMessage = (id: string) => api<{ message: MessageView }>(`${base}/messages/${ref(id)}`);
export const loadThread = (id: string, after?: number) => api<ThreadPage>(`${base}/messages/${ref(id)}/thread${after !== undefined ? `?after=${after}` : ""}`);
export const editMessage = (id: string, markdown: string, removeFileIds: string[] = []) =>
  api<PostResult>(`${base}/messages/${ref(id)}`, json("PATCH", { markdown, ...(removeFileIds.length ? { removeFileIds } : {}) }));

// MSG-C (docs/plan/MESSAGES.md §8, D1552–D1562): pins, forward, archive, Bin, conversions, your settings, search suggestions.
export const setPin = (id: string, on: boolean) => api<{ message: MessageView }>(`${base}/messages/${ref(id)}/pin`, on ? json("PUT") : { method: "DELETE" });
export const loadPins = (channel: string) => api<PinsPage>(`${base}/channels/${ref(channel)}/pins`);
export const forwardMessage = (id: string, targets: string[], comment: string, confirmFiles = false) =>
  api<ForwardResult>(`${base}/messages/${ref(id)}/forward`, json("POST", { targets, ...(comment.trim() ? { comment } : {}), ...(confirmFiles ? { confirmFiles: true } : {}) }));
export const archiveChannel = (channel: string, on: boolean) => api<{ channel: ChannelView }>(`${base}/channels/${ref(channel)}/${on ? "archive" : "unarchive"}`, json("POST"));
/** T807: a removed chip's own upload goes to the Bin now (fire and forget; the sweeper is the fallback). */
export const discardUpload = (id: string) => void api(`${base}/uploads/${ref(id)}`, { method: "DELETE" }).catch(() => {});
export const binChannel = (channel: string) => api<{ deleted: true; purgeAfter: string }>(`${base}/channels/${ref(channel)}`, { method: "DELETE" });
export const convertChannel = (channel: string, body: { to: "public" | "private"; name?: string; confirmName?: string }) => api<ConvertResult>(`${base}/channels/${ref(channel)}/convert`, json("POST", body));
export const updateMembership = (channel: string, patch: MembershipPatch) => api<MembershipState>(`${base}/channels/${ref(channel)}/membership`, json("PATCH", patch));
export const searchSuggest = (q: string, signal?: AbortSignal) => api<{ suggestions: SearchSuggestion[] }>(`${base}/search/suggest?${new URLSearchParams({ q })}`, { signal });

// MSG-B (docs/plan/MESSAGES.md §7.2–7.6): DMs, the mention list, thread follows, the Threads and Mentions views, search.
export type ThreadState = { threadRootId: string; following: boolean; threadUnread: number; lastReadSeq: number };
export const openDm = (userIds: string[]) => api<{ channel: ChannelView; created: boolean }>(`${base}/dms`, json("POST", { userIds }));
export const dmCandidates = (q: string, signal?: AbortSignal) => api<{ people: MessageAuthor[]; bots?: MessageAuthor[] }>(`${base}/dm-candidates?${new URLSearchParams(q ? { q } : {})}`, { signal });
export const hideConversation = (channel: string) => api<{ hidden: true }>(`${base}/channels/${ref(channel)}/hide`, json("POST"));
export const mentionable = (channel: string, q: string, signal?: AbortSignal) => api<MentionableResponse>(`${base}/channels/${ref(channel)}/mentionable?${new URLSearchParams(q ? { q } : {})}`, { signal });
export const setFollow = (messageId: string, on: boolean) => api<ThreadState>(`${base}/messages/${ref(messageId)}/follow`, on ? json("PUT") : { method: "DELETE" });
export const markThreadRead = (messageId: string, seq: number, activity?: number | null) => api<ThreadState>(`${base}/messages/${ref(messageId)}/thread/read`, json("POST", activity === undefined || activity === null ? { seq } : { seq, activity }));
export const loadThreads = (cursor: string | null = null) => api<ThreadsPage>(`${base}/threads${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`);
export const loadMentions = (cursor: string | null = null) => api<MentionsPage>(`${base}/mentions${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`);
export const searchMessages = (query: { q: string; channel?: string; from?: string; cursor?: string | null; limit?: number }, signal?: AbortSignal) => {
  const params = new URLSearchParams({ q: query.q });
  if (query.channel) params.set("channel", query.channel);
  if (query.from) params.set("from", query.from);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit) params.set("limit", String(query.limit));
  return api<SearchPage>(`${base}/search?${params}`, { signal });
};
/** MSG-E (D1586): stops an agent's answer under way (`id`: the agent's reply). */
/** MSG-E fixes (B5): a cancel removes the "Thinking…" row for everyone (`cancelled: true`). */
export const cancelAgentRun = (id: string) => api<{ cancelled: true; messageId: string; threadRootId: string | null }>(`${base}/messages/${ref(id)}/agent/cancel`, json("POST"));
export const deleteMessage = (id: string) => api<{ deleted: true }>(`${base}/messages/${ref(id)}`, { method: "DELETE" });
export const setMessageReaction = (id: string, emoji: string, on: boolean) =>
  api<{ reactions: ReactionAggregate<string>[] }>(`/reactions/message/${ref(id)}/${ref(emoji)}`, { method: on ? "PUT" : "DELETE" });

/** The stream's URL (EventSource; resumes with Last-Event-ID after a drop). */
export const eventsUrl = (after: number) => `/api${base}/events?after=${after}`;

export const errorCode = (reason: unknown): string | null => {
  const payload = reason instanceof ApiError ? reason.payload as { code?: unknown } | undefined : undefined;
  return typeof payload?.code === "string" ? payload.code : null;
};
export const errorStatus = (reason: unknown): number | null => reason instanceof ApiError ? reason.status : null;

/** A 429's wait (the body's `retryAfter`, the same number as the Retry-After header), or null. */
export const retryAfterSeconds = (reason: unknown): number | null => {
  const payload = reason instanceof ApiError ? reason.payload as { retryAfter?: unknown } | undefined : undefined;
  return typeof payload?.retryAfter === "number" && payload.retryAfter > 0 ? Math.ceil(payload.retryAfter) : null;
};

/** A failure in words for a toast or an inline error. */
export function failureText(reason: unknown, fallback: string): string {
  const code = errorCode(reason);
  if (code === "RATE_LIMITED") {
    const seconds = retryAfterSeconds(reason);
    return seconds ? `Slow down a little: try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.` : "Slow down a little: try again in a moment.";
  }
  if (code === "LAST_OWNER") return "Make someone else an owner before you leave.";
  if (code === "NAME_TAKEN") return "That name is taken.";
  if (code === "TOO_MANY_REACTIONS") return "A message can have at most 20 different emoji.";
  if (code === "INVALID_EMOJI") return "That emoji can't be used as a reaction.";
  if (code === "TOO_MANY_PEOPLE") return "A conversation can have at most 8 other people.";
  if (code === "PIN_LIMIT") return "A conversation can have at most 100 pinned messages. Unpin one first.";
  if (code === "CHANNEL_ARCHIVED") return "This channel is archived: it can be read but not changed.";
  if (code === "TOO_MANY_FILES") return "A message can have at most 10 files.";
  if (code === "FILE_NOT_FOUND") return "One of the files is no longer available. Remove it and try again.";
  if (code === "UPLOAD_NOT_ALLOWED") return "Your role can't attach files. Send the text on its own.";
  if (code === "CONFIRM_NAME_MISMATCH") return "Type the channel's name exactly to confirm.";
  if (errorStatus(reason) === 404) return "This is no longer available.";
  if ((errorStatus(reason) ?? 0) >= 500) return "The server did not answer. Try again in a moment.";
  if (reason instanceof ApiError && reason.message) return reason.message;
  // A request that never got an answer: the device is offline, or Nook is (a restart, the network on its side).
  if (reason instanceof TypeError) return unreachableText();
  return fallback;
}

/** Offline when the browser says so; otherwise the device is online and it is Nook that did not answer. */
export const unreachableText = (online: boolean = typeof navigator === "undefined" || navigator.onLine !== false) =>
  online ? "Couldn't reach Nook." : "You appear to be offline.";
