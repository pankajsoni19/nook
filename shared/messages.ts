import { slugSegment } from "./friendlyUrls";
import type { ReactionAggregate } from "./reactions";
import type { MessageBlock } from "./messageBlocks";

/**
 * Messages (docs/plan/MESSAGES.md, decisions D1500–D1522): the vocabulary the server, the client, and
 * the tests share. Pure.
 */

export const CHANNEL_KINDS = ["public", "private", "dm", "group_dm"] as const;
export type ChannelKind = typeof CHANNEL_KINDS[number];
/** The kinds people create in MSG-A (DMs come in MSG-B; the database accepts all four, D1509). */
export const CREATABLE_CHANNEL_KINDS = ["public", "private"] as const;

export const MEMBER_ROLES = ["owner", "manager", "member"] as const;
export type MemberRole = typeof MEMBER_ROLES[number];

/** What one person may do in a channel (server/messages/access.ts `channelLevel`, D1508). */
export const CHANNEL_LEVELS = ["none", "read", "post", "manage", "owner"] as const;
export type ChannelLevel = typeof CHANNEL_LEVELS[number];
export const CHANNEL_LEVEL_RANK: Record<ChannelLevel, number> = { none: 0, read: 1, post: 2, manage: 3, owner: 4 };

export const MESSAGE_LIMITS = {
  /** Characters of Markdown (people) or text (keys). */
  body: 40_000,
  channelName: 80,
  topic: 250,
  clientId: 64,
  /** Timeline and thread pages. */
  pageDefault: 50,
  pageMax: 100,
  /** Channels a browse page lists. */
  browsePage: 50,
  /** People added in one request. */
  addAtOnce: 50,
  /** Distinct repliers a thread summary names. */
  replyUsers: 5,
  /** Posts a minute per person in the web app (T770). */
  postsPerMinute: 30,
  /** Open event streams per person and per instance (T770). */
  streamsPerUser: 8,
  streamsPerInstance: 500,
  /** Events a stream replays on resume before it sends `reset` instead (D1507). */
  replayMax: 1_000,
  /** How long the event log keeps a row (D1505). */
  eventRetentionDays: 7,
  /** Events list_message_events returns at most. */
  eventPageMax: 100
} as const;

/** Lower-case letters, digits, `-` and `_`, 1–80 (Slack's rule, without the 21-character limit). */
export const CHANNEL_NAME = /^[a-z0-9_-]{1,80}$/;

/** A typed name as a channel name: lower case, spaces and dots to dashes, anything else dropped. */
export function normalizeChannelName(value: string): string {
  return value.trim().toLowerCase().replace(/^#+/, "").replace(/[\s.]+/g, "-").replace(/[^a-z0-9_-]/g, "").slice(0, MESSAGE_LIMITS.channelName);
}

/** Why a name cannot be a channel's, or null when it can. */
export function channelNameProblem(value: string): string | null {
  if (!value) return "Enter a name";
  if (value.length > MESSAGE_LIMITS.channelName) return `Names are at most ${MESSAGE_LIMITS.channelName} characters`;
  if (!CHANNEL_NAME.test(value)) return "Use lower-case letters, numbers, - and _ only";
  return null;
}

/** The friendly paths (D1515): the short id is authoritative, the name only cosmetic. */
export const messagesPath = (name: string | null, shortId: string) => `/messages/${slugSegment(name, shortId)}`;
export const threadPath = (name: string | null, shortId: string, messageId: string) => `${messagesPath(name, shortId)}/t/${messageId}`;
export const messagePath = (name: string | null, shortId: string, messageId: string) => `${messagesPath(name, shortId)}/m/${messageId}`;

export type AuthorKind = "person" | "integration";
export type MessageAuthor = { id: string; name: string; avatarUrl: string | null; kind: AuthorKind };

export type SystemEventType = "joined" | "left" | "added" | "removed" | "renamed";
/** A system message as readers see it: names resolved when read. */
export type SystemMessage = {
  type: SystemEventType;
  actor: MessageAuthor | null;
  users: MessageAuthor[];
  from?: string;
  to?: string;
};

export type MessageView = {
  id: string;
  seq: number;
  channelId: string;
  threadRootId: string | null;
  broadcast: boolean;
  kind: "user" | "system";
  author: MessageAuthor | null;
  /** The key's name when it was posted through a person's key (server-derived, T765); null otherwise. */
  via: string | null;
  markdown: string;
  blocks: MessageBlock[] | null;
  /** Plain text: the Markdown's words and the blocks' projection. */
  text: string;
  system: SystemMessage | null;
  /** Your own message's client id (the optimistic row's key, D1522); null on everyone else's. */
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  /** A deleted message that still has replies: an empty tombstone (D1511). */
  deleted: boolean;
  replyCount: number;
  lastReplyAt: string | null;
  replyUsers: MessageAuthor[];
  reactions: ReactionAggregate[];
  href: string;
};

export type ChannelYou = {
  level: ChannelLevel;
  role: MemberRole | null;
  canPost: boolean;
  canManage: boolean;
  canChangeRoles: boolean;
  canAddPeople: boolean;
  canJoin: boolean;
  canLeave: boolean;
  /**
   * The channel has no live owner and you are the one person who may take ownership (D1524, D1543):
   * the longest-standing live manager, else member, with the team role admin or member.
   */
  canClaimOwnership: boolean;
  /** Your own read position (null when you are not a member). Nobody else's is ever sent (T768). */
  lastReadSeq: number | null;
};

export type ChannelView = {
  id: string;
  shortId: string;
  kind: ChannelKind;
  name: string;
  topic: string;
  href: string;
  revision: number;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
  you: ChannelYou;
};

/** One of your channels in the bootstrap list. */
export type ChannelSummary = {
  id: string;
  shortId: string;
  kind: ChannelKind;
  name: string;
  topic: string;
  href: string;
  role: MemberRole;
  unread: boolean;
  /** Always 0 until mentions arrive (MSG-B). */
  mentionCount: number;
  lastReadSeq: number;
  revision: number;
};

/** A public channel in Browse. */
export type BrowseChannel = { id: string; shortId: string; name: string; topic: string; href: string; memberCount: number; joined: boolean };

export type ChannelMemberView = { user: MessageAuthor; role: MemberRole; joinedAt: string };

/** Someone a manager may add (GET …/addable). */
export type AddableUser = MessageAuthor & { role: "admin" | "member" | "viewer" | "guest" };

export type BootstrapResponse = { channels: ChannelSummary[]; lastEventId: number };
/**
 * `GET /api/messages/unread` (D1536): the caller's own counts only, for the sidebar badge outside the
 * Messages screen. `unreadChannels`: your channels with unread messages; `mentions`: the sum of your
 * channels' `mentionCount` (0 until mentions ship).
 */
export type UnreadCounts = { unreadChannels: number; mentions: number };
export type TimelinePage = { messages: MessageView[]; hasMoreBefore: boolean; hasMoreAfter: boolean };
export type ThreadPage = { root: MessageView; replies: MessageView[]; hasMore: boolean };

export const MESSAGE_EVENT_TYPES = [
  "message.created", "message.updated", "message.deleted", "thread.updated", "reaction.changed",
  "channel.created", "channel.updated", "member.changed", "read.updated"
] as const;
export type MessageEventType = typeof MESSAGE_EVENT_TYPES[number];

/**
 * The `data` of each stream frame (`GET /api/messages/events`), built when the frame is sent for the
 * person it is sent to (D1507). `message` is absent when the row is gone.
 */
export type MessageEventData =
  | { type: "message.created" | "message.updated"; channelId: string; messageId: string; message?: MessageView }
  | { type: "message.deleted"; channelId: string; messageId: string; message?: MessageView }
  | { type: "thread.updated"; channelId: string; messageId: string; message?: MessageView }
  | { type: "reaction.changed"; channelId: string; messageId: string; reactions?: ReactionAggregate[] }
  | { type: "channel.created" | "channel.updated"; channelId: string; channel?: ChannelSummary }
  | { type: "member.changed"; channelId: string; userId: string; member?: ChannelMemberView | null; removed?: true; memberCount?: number; channel?: ChannelSummary }
  | { type: "read.updated"; channelId: string; lastReadSeq: number; unread: boolean };
