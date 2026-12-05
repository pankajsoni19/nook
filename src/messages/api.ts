import { api, ApiError } from "../api";
import type { ReactionAggregate } from "../../shared/reactions";
import type {
  AddableUser, BootstrapResponse, BrowseChannel, ChannelMemberView, ChannelView, MemberRole, MessageView, ReadUpdatedData, ThreadPage, TimelinePage
} from "../../shared/messages";

/** The Messages API (docs/plan/MESSAGES.md §5.3), base `/api/messages`. */
type ReadState = Omit<ReadUpdatedData, "type" | "channelId" | "channel">;

const base = "/messages";
const json = (method: string, body: unknown = {}): RequestInit => ({ method, body: JSON.stringify(body) });
const ref = (value: string) => encodeURIComponent(value);

export const loadBootstrap = () => api<BootstrapResponse>(`${base}/bootstrap`);
export const browseChannels = (q: string, cursor: string | null = null) =>
  api<{ channels: BrowseChannel[]; nextCursor: string | null }>(`${base}/channels?${new URLSearchParams({ ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) })}`);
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
export const postMessage = (channel: string, input: { markdown: string; clientId: string; threadRootId?: string; broadcast?: boolean }) =>
  api<{ message: MessageView; duplicate: boolean }>(`${base}/channels/${ref(channel)}/messages`, json("POST", input));
export const markRead = (channel: string, seq: number) => api<ReadState>(`${base}/channels/${ref(channel)}/read`, json("POST", { seq }));
export const markUnread = (channel: string, seq: number) => api<ReadState>(`${base}/channels/${ref(channel)}/unread`, json("POST", { seq }));
export const loadMessage = (id: string) => api<{ message: MessageView }>(`${base}/messages/${ref(id)}`);
export const loadThread = (id: string, after?: number) => api<ThreadPage>(`${base}/messages/${ref(id)}/thread${after !== undefined ? `?after=${after}` : ""}`);
export const editMessage = (id: string, markdown: string) => api<{ message: MessageView }>(`${base}/messages/${ref(id)}`, json("PATCH", { markdown }));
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
