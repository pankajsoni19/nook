/**
 * Messages client fixtures: channels, views, and messages shaped like the server's (shared/messages.ts),
 * for the model and component tests (tests/messagesModel*.test.ts, tests/messagesUi*.test.tsx).
 */
import type { ChannelSummary, ChannelView, ChannelYou, MessageAuthor, MessageView } from "../../shared/messages";

export const ME: MessageAuthor = { id: "00000000-0000-4000-8000-000000000001", name: "Ada Admin", avatarUrl: null, kind: "person" };
export const PRIYA: MessageAuthor = { id: "00000000-0000-4000-8000-000000000002", name: "Priya Patel", avatarUrl: null, kind: "person" };
export const BOT: MessageAuthor = { id: "00000000-0000-4000-8000-000000000003", name: "Deploy Bot", avatarUrl: null, kind: "integration" };

export const CHANNEL_ID = "01a2451e-53d2-751e-b208-1302a86d00e5";
export const SHORT_ID = "630yduhnbh";

let counter = 0;
/** A UUID-shaped message id from a number (routes accept only UUIDs). */
export const messageId = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

export const BASE_TIME = Date.parse("2026-12-05T10:00:00.000Z");

export function message(seq: number, overrides: Partial<MessageView> = {}): MessageView {
  counter += 1;
  const id = overrides.id ?? messageId(seq);
  return {
    id, seq, channelId: CHANNEL_ID, threadRootId: null, broadcast: false, kind: "user", author: PRIYA, via: null,
    markdown: `Message ${seq}`, blocks: null, text: `Message ${seq}`, system: null, clientId: null,
    createdAt: new Date(BASE_TIME + seq * 60_000).toISOString(), editedAt: null, deleted: false, replyCount: 0, lastReplyAt: null,
    replyUsers: [], reactions: [], href: `/messages/engineering-${SHORT_ID}/m/${id}`,
    mentions: { users: {}, channel: false, me: false }, following: overrides.threadRootId ? null : false, threadUnread: overrides.threadRootId ? null : 0, ...overrides
  };
}

export const ACCESS: Record<"owner" | "manager" | "member" | "nonMember" | "viewerMember" | "guestMember", ChannelYou> = {
  owner: { level: "owner", role: "owner", canPost: true, canManage: true, canChangeRoles: true, canAddPeople: true, canJoin: false, canLeave: true, canClaimOwnership: false, lastReadSeq: 0, canHide: false, canMentionChannel: true },
  manager: { level: "manage", role: "manager", canPost: true, canManage: true, canChangeRoles: false, canAddPeople: true, canJoin: false, canLeave: true, canClaimOwnership: false, lastReadSeq: 0, canHide: false, canMentionChannel: true },
  member: { level: "post", role: "member", canPost: true, canManage: false, canChangeRoles: false, canAddPeople: true, canJoin: false, canLeave: true, canClaimOwnership: false, lastReadSeq: 0, canHide: false, canMentionChannel: true },
  nonMember: { level: "read", role: null, canPost: false, canManage: false, canChangeRoles: false, canAddPeople: false, canJoin: true, canLeave: false, canClaimOwnership: false, lastReadSeq: null, canHide: false, canMentionChannel: false },
  viewerMember: { level: "post", role: "member", canPost: true, canManage: false, canChangeRoles: false, canAddPeople: false, canJoin: false, canLeave: true, canClaimOwnership: false, lastReadSeq: 0, canHide: false, canMentionChannel: true },
  guestMember: { level: "post", role: "member", canPost: true, canManage: false, canChangeRoles: false, canAddPeople: false, canJoin: false, canLeave: true, canClaimOwnership: false, lastReadSeq: 0, canHide: false, canMentionChannel: true }
};

export function channelView(overrides: Partial<ChannelView> = {}, you: Partial<ChannelYou> = {}): ChannelView {
  return {
    id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", topic: "Builds and deploys", href: `/messages/engineering-${SHORT_ID}`,
    title: "engineering", people: [], revision: 1, memberCount: 3, createdAt: new Date(BASE_TIME).toISOString(), updatedAt: new Date(BASE_TIME).toISOString(),
    you: { ...ACCESS.owner, ...you }, ...overrides
  };
}

export function summary(overrides: Partial<ChannelSummary> = {}): ChannelSummary {
  return { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", topic: "Builds and deploys", href: `/messages/engineering-${SHORT_ID}`, role: "owner", unread: false, mentionCount: 0, lastReadSeq: 0, revision: 1, title: "engineering", people: [], lastSeq: 0, ...overrides };
}

export const resetFixtureCounter = () => { counter = 0; };
