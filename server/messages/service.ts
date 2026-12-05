import { audit, db, now } from "../db";
import { avatarUrlFor } from "../avatars";
import { canWriteContent } from "../team/userRole";
import { readPolicies } from "../team/policies";
import { reactionAggregates } from "../reactions/service";
import { parseMessageBlocks, blocksToText, type MessageBlock } from "../../shared/messageBlocks";
import {
  CHANNEL_NAME, MESSAGE_LIMITS, messagePath, messagesPath, threadPath,
  type AddableUser, type BootstrapResponse, type UnreadCounts, type BrowseChannel, type ChannelKind, type ChannelLevel, type ChannelMemberView, type ChannelSummary, type ChannelView,
  type MemberRole, type MessageAuthor, type MessageView, type SystemEventType, type SystemMessage, type ThreadPage, type TimelinePage
} from "../../shared/messages";
import {
  account, channelLevel, channelRow, isUuid, levelAtLeast, mayBrowse, memberRow, readableChannelSql,
  type ChannelRow, type MemberRow
} from "./access";
import { appendEvent, lastEventId, wakeStreams, type EventInput } from "./events";

/**
 * The Messages service (docs/plan/MESSAGES.md §5, D1500–D1522). Every write runs in one transaction
 * with its event rows (and, for structural changes, an audit row with ids only), then wakes the open
 * streams, so the web app, MCP, and REST v1 behave the same.
 */

export class MessagesError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 429, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

/** Missing, unreadable, and malformed all look the same (T5, T760). */
export const notFound = () => new MessagesError(404, "NOT_FOUND", "Not found");
const invalid = (message: string, code = "INVALID", details?: Record<string, unknown>) => new MessagesError(400, code, message, details);
const readOnly = () => new MessagesError(403, "READ_ONLY", "Your team role is read-only");

/** Who acts: a person in the web app, or a key (MCP / REST v1) acting as its owner. */
export type Actor = { userId: string; keyId?: string | null };

type MessageRow = {
  id: string; seq: number; channel_id: string; thread_root_id: string | null; broadcast: number; author_kind: "user" | "system"; author_user_id: string | null;
  via_key_id: string | null; client_id: string | null; body_md: string; blocks_json: string | null; text_fallback: string; system_json: string | null;
  reply_count: number; last_reply_at: string | null; reply_user_ids: string; created_at: string; edited_at: string | null; deleted_at: string | null;
};

type StoredSystem = { type: SystemEventType; actorId?: string | null; userIds?: string[]; from?: string; to?: string };

// ---------------------------------------------------------------- reading rows

/** A live channel the person can read at `needed` or above; 404 when unreadable, 403 with a code when readable but short. */
export function requireChannel(ref: string, userId: string, needed: ChannelLevel = "read"): { channel: ChannelRow; level: ChannelLevel } {
  const channel = channelRow(ref);
  const level = channelLevel(channel, userId);
  if (!channel || level === "none") throw notFound();
  if (!levelAtLeast(level, needed)) {
    if (needed === "post") throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
    if (needed === "manage") throw new MessagesError(403, "NOT_MANAGER", "Only the channel's managers can do this");
    throw new MessagesError(403, "NOT_OWNER", "Only the channel's owners can do this");
  }
  return { channel, level };
}

const messageQuery = db.query("SELECT * FROM messages WHERE id = ?");
export const messageRow = (id: string): MessageRow | null => isUuid(id) ? messageQuery.get(id.toLowerCase()) as MessageRow | null : null;

/** A message the person can read now, with its channel and their level (404 otherwise). */
export function requireMessage(id: string, userId: string): { message: MessageRow; channel: ChannelRow; level: ChannelLevel } {
  const message = messageRow(id);
  if (!message) throw notFound();
  const channel = db.query("SELECT * FROM channels WHERE id = ?").get(message.channel_id) as ChannelRow | null;
  const level = channelLevel(channel, userId);
  if (!channel || level === "none") throw notFound();
  return { message, channel, level };
}

// ---------------------------------------------------------------- views

type UserBits = { id: string; display_name: string; kind: "person" | "service"; avatar_id: string | null };

function usersById(ids: Iterable<string>): Map<string, MessageAuthor> {
  const list = [...new Set([...ids].filter(Boolean))];
  const result = new Map<string, MessageAuthor>();
  if (!list.length) return result;
  const rows = db.query("SELECT id, display_name, kind, avatar_id FROM users WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(list)) as UserBits[];
  for (const row of rows) result.set(row.id, authorOf(row));
  return result;
}

/** Author kind is the account's own (`users.kind`), never input (T765). Integrations get no picture. */
const authorOf = (row: UserBits): MessageAuthor => ({
  id: row.id, name: row.display_name, kind: row.kind === "service" ? "integration" : "person", avatarUrl: row.kind === "service" ? null : avatarUrlFor(row.id, row.avatar_id)
});

function keyNames(ids: Iterable<string>): Map<string, string> {
  const list = [...new Set([...ids].filter(Boolean))];
  if (!list.length) return new Map();
  const rows = db.query("SELECT id, name FROM mcp_api_keys WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(list)) as Array<{ id: string; name: string }>;
  return new Map(rows.map((row) => [row.id, row.name]));
}

const parseJsonArray = (value: string | null): string[] => {
  try { const parsed = value ? JSON.parse(value) : []; return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []; } catch { return []; }
};
const parseSystem = (value: string | null): StoredSystem | null => {
  try { return value ? JSON.parse(value) as StoredSystem : null; } catch { return null; }
};
const parseBlocks = (value: string | null): MessageBlock[] | null => {
  if (!value) return null;
  try { const parsed = parseMessageBlocks(JSON.parse(value)); return parsed.ok ? parsed.blocks : null; } catch { return null; }
};

const channelHref = (channel: Pick<ChannelRow, "name" | "short_id">) => messagesPath(channel.name, channel.short_id);

/** Message views for one reader, built in a few queries (authors, keys, reactions). */
export function messageViews(rows: readonly MessageRow[], channel: Pick<ChannelRow, "name" | "short_id">, viewerId: string): MessageView[] {
  if (!rows.length) return [];
  const systems = new Map(rows.map((row) => [row.id, parseSystem(row.system_json)]));
  const userIds = new Set<string>();
  for (const row of rows) {
    if (row.author_user_id) userIds.add(row.author_user_id);
    for (const id of parseJsonArray(row.reply_user_ids)) userIds.add(id);
    const system = systems.get(row.id);
    if (system?.actorId) userIds.add(system.actorId);
    for (const id of system?.userIds ?? []) userIds.add(id);
  }
  const users = usersById(userIds);
  const keys = keyNames(rows.flatMap((row) => row.via_key_id ? [row.via_key_id] : []));
  const reactions = reactionAggregates("message", viewerId, rows.filter((row) => row.deleted_at === null).map((row) => row.id));
  return rows.map((row) => {
    const author = row.author_user_id ? users.get(row.author_user_id) ?? null : null;
    const stored = systems.get(row.id);
    const system: SystemMessage | null = row.author_kind === "system" && stored ? {
      type: stored.type, actor: stored.actorId ? users.get(stored.actorId) ?? null : null,
      users: (stored.userIds ?? []).flatMap((id) => users.get(id) ?? []),
      ...(stored.from !== undefined ? { from: stored.from } : {}), ...(stored.to !== undefined ? { to: stored.to } : {})
    } : null;
    // "via <key name>" marks a person's key; an integration is its own name with a BOT badge (D1503).
    const via = row.via_key_id && author?.kind === "person" ? keys.get(row.via_key_id) ?? "API key" : null;
    return {
      id: row.id, seq: row.seq, channelId: row.channel_id, threadRootId: row.thread_root_id, broadcast: row.broadcast === 1, kind: row.author_kind,
      author, via, markdown: row.body_md, blocks: parseBlocks(row.blocks_json), text: row.text_fallback, system,
      clientId: row.author_user_id === viewerId ? row.client_id : null,
      createdAt: row.created_at, editedAt: row.edited_at, deleted: row.deleted_at !== null,
      replyCount: row.reply_count, lastReplyAt: row.last_reply_at, replyUsers: parseJsonArray(row.reply_user_ids).flatMap((id) => users.get(id) ?? []),
      reactions: reactions.get(row.id) ?? [],
      href: row.thread_root_id ? threadPath(channel.name, channel.short_id, row.thread_root_id) : messagePath(channel.name, channel.short_id, row.id)
    } satisfies MessageView;
  });
}

export function messageView(row: MessageRow, viewerId: string): MessageView {
  const channel = db.query("SELECT name, short_id FROM channels WHERE id = ?").get(row.channel_id) as Pick<ChannelRow, "name" | "short_id">;
  return messageViews([row], channel, viewerId)[0]!;
}

const memberCountQuery = db.query("SELECT COUNT(*) AS count FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = ?");
export const memberCount = (channelId: string) => (memberCountQuery.get(channelId) as { count: number }).count;

/** Whether the person has timeline messages from others after their read position (D1512: their own state only). */
const UNREAD_SQL = `EXISTS (SELECT 1 FROM messages um WHERE um.channel_id = c.id AND um.seq > cm.last_read_seq AND (um.thread_root_id IS NULL OR um.broadcast = 1)
  AND um.author_kind = 'user' AND (um.author_user_id IS NULL OR um.author_user_id <> cm.user_id) AND um.deleted_at IS NULL)`;

export function channelView(channel: ChannelRow, userId: string, level = channelLevel(channel, userId)): ChannelView {
  const member = memberRow(channel.id, userId);
  const writer = canWriteContent(userId);
  return {
    id: channel.id, shortId: channel.short_id, kind: channel.kind, name: channel.name ?? "", topic: channel.topic, href: channelHref(channel), revision: channel.revision,
    memberCount: memberCount(channel.id), createdAt: channel.created_at, updatedAt: channel.updated_at,
    you: {
      level, role: member?.role ?? null,
      canPost: levelAtLeast(level, "post"),
      canManage: writer && levelAtLeast(level, "manage"),
      canChangeRoles: writer && level === "owner",
      canAddPeople: writer && (channel.kind === "public" ? levelAtLeast(level, "post") : levelAtLeast(level, "manage")),
      canJoin: level === "read",
      canLeave: levelAtLeast(level, "post"),
      canClaimOwnership: member !== null && member.role !== "owner" && otherLiveOwners(channel.id, null) === 0 && ownershipClaimant(channel.id) === userId,
      lastReadSeq: member?.last_read_seq ?? null
    }
  };
}

type SummaryRow = ChannelRow & { role: MemberRole; last_read_seq: number; unread: number };

const summaryOf = (row: SummaryRow): ChannelSummary => ({
  id: row.id, shortId: row.short_id, kind: row.kind, name: row.name ?? "", topic: row.topic, href: channelHref(row), role: row.role, unread: row.unread === 1,
  mentionCount: 0, lastReadSeq: row.last_read_seq, revision: row.revision
});

/** One of the person's channels as the bootstrap lists it, or null when they are not a member. */
export function channelSummary(channelId: string, userId: string): ChannelSummary | null {
  const row = db.query(`SELECT c.*, cm.role, cm.last_read_seq, ${UNREAD_SQL} AS unread FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId
    JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL WHERE c.id = $channelId AND c.deleted_at IS NULL`).get({ userId, channelId }) as SummaryRow | null;
  return row ? summaryOf(row) : null;
}

/** The web app's start: my channels (with my unread flag) and the event id to stream after. */
export function bootstrap(userId: string): BootstrapResponse {
  // Read first, so an event written while the list is built is streamed rather than lost.
  const after = lastEventId();
  const rows = db.query(`SELECT c.*, cm.role, cm.last_read_seq, ${UNREAD_SQL} AS unread FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId
    JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL WHERE c.deleted_at IS NULL ORDER BY c.name, c.id`).all({ userId }) as SummaryRow[];
  return { channels: rows.map(summaryOf), lastEventId: after };
}

/**
 * The sidebar badge's counts (D1536): the caller's own, counts only (T778). Built from the same list
 * as the bootstrap, so the badge and the channel list never disagree; mentions are the sum of each
 * channel's `mentionCount`, which the mentions work fills in.
 */
export function unreadCounts(userId: string): UnreadCounts {
  const { channels } = bootstrap(userId);
  return { unreadChannels: channels.filter((item) => item.unread).length, mentions: channels.reduce((sum, item) => sum + item.mentionCount, 0) };
}

// ---------------------------------------------------------------- writes: plumbing

/** Runs a write in one transaction, then wakes the streams. */
function write<T>(operation: (events: EventInput[]) => T): T {
  const events: EventInput[] = [];
  const result = db.transaction(() => {
    const value = operation(events);
    const at = now();
    for (const event of events) appendEvent(event, at);
    return value;
  })();
  if (events.length) wakeStreams();
  return result;
}

const nextSeqQuery = db.query("UPDATE message_seq SET value = value + 1 WHERE id = 1 RETURNING value");
const nextSeq = () => (nextSeqQuery.get() as { value: number }).value;

/** A system message (joined, left, added, removed, renamed) on the timeline. */
function systemMessage(channelId: string, system: StoredSystem, events: EventInput[], actorId: string | null) {
  const id = Bun.randomUUIDv7();
  const seq = nextSeq();
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, system_json, created_at) VALUES (?, ?, ?, 'system', NULL, ?, ?)")
    .run(id, seq, channelId, JSON.stringify(system), now());
  db.query("UPDATE channels SET last_seq = ? WHERE id = ?").run(seq, channelId);
  events.push({ channelId, type: "message.created", messageId: id, actorId });
  return id;
}

const isUniqueViolation = (error: unknown) => error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

// ---------------------------------------------------------------- channels

export type ChannelInput = { name: string; kind?: "public" | "private"; topic?: string; memberIds?: string[] };

function checkName(name: string) {
  if (!CHANNEL_NAME.test(name)) throw invalid("Use 1 to 80 lower-case letters, numbers, - and _", "INVALID_NAME");
}

const nameTaken = (name: string, except?: string) =>
  db.query("SELECT 1 FROM channels WHERE name = ? AND deleted_at IS NULL AND id IS NOT ?").get(name, except ?? null) !== null;

export function createChannel(userId: string, input: ChannelInput): ChannelView {
  if (!canWriteContent(userId)) throw readOnly();
  checkName(input.name);
  const kind: ChannelKind = input.kind ?? "public";
  const topic = (input.topic ?? "").trim();
  if (topic.length > MESSAGE_LIMITS.topic) throw invalid(`Topics are at most ${MESSAGE_LIMITS.topic} characters`);
  const id = Bun.randomUUIDv7();
  try {
    write((events) => {
      if (nameTaken(input.name)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
      const at = now();
      db.query("INSERT INTO channels (id, kind, name, topic, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, kind, input.name, topic, userId, at, at);
      db.query("INSERT INTO channel_members (channel_id, user_id, role, added_by, joined_at) VALUES (?, ?, 'owner', ?, ?)").run(id, userId, userId, at);
      events.push({ channelId: id, type: "channel.created", actorId: userId });
      events.push({ channelId: id, type: "member.changed", actorId: userId, targetUserId: userId });
      audit(userId, null, "messages.channel_created", { channelId: id, kind });
      const added = insertMembers(db.query("SELECT * FROM channels WHERE id = ?").get(id) as ChannelRow, userId, "owner", input.memberIds ?? [], events);
      if (added.length) audit(userId, null, "messages.member_added", { channelId: id, userIds: added });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
    throw error;
  }
  return channelView(channelRow(id)!, userId);
}

export function readChannel(ref: string, userId: string): ChannelView {
  const { channel, level } = requireChannel(ref, userId);
  return channelView(channel, userId, level);
}

export function updateChannel(ref: string, userId: string, patch: { name?: string; topic?: string; expectedRevision?: number }): ChannelView {
  const { channel } = requireChannel(ref, userId, "manage");
  if (!canWriteContent(userId)) throw readOnly();
  if (patch.name !== undefined) checkName(patch.name);
  const topic = patch.topic === undefined ? undefined : patch.topic.trim();
  if (topic !== undefined && topic.length > MESSAGE_LIMITS.topic) throw invalid(`Topics are at most ${MESSAGE_LIMITS.topic} characters`);
  try {
    write((events) => {
      const current = db.query("SELECT * FROM channels WHERE id = ?").get(channel.id) as ChannelRow;
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.revision) {
        throw new MessagesError(409, "CHANNEL_CHANGED", "Someone else changed this channel; reload and try again", { revision: current.revision });
      }
      const renamed = patch.name !== undefined && patch.name !== current.name;
      const retopiced = topic !== undefined && topic !== current.topic;
      if (!renamed && !retopiced) return;
      if (renamed && nameTaken(patch.name!, channel.id)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
      db.query("UPDATE channels SET name = ?, topic = ?, revision = revision + 1, updated_at = ? WHERE id = ?")
        .run(renamed ? patch.name! : current.name, retopiced ? topic! : current.topic, now(), channel.id);
      if (renamed) systemMessage(channel.id, { type: "renamed", actorId: userId, from: current.name ?? "", to: patch.name! }, events, userId);
      events.push({ channelId: channel.id, type: "channel.updated", actorId: userId });
      audit(userId, null, "messages.channel_updated", { channelId: channel.id, fields: [...(renamed ? ["name"] : []), ...(retopiced ? ["topic"] : [])] });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
    throw error;
  }
  return readChannel(channel.id, userId);
}

/** Public channels to browse (people with the role admin, member, or viewer; never guests, T762). Keyset by name. */
export function browseChannels(userId: string, input: { q?: string; cursor?: string | null; limit?: number }): { channels: BrowseChannel[]; nextCursor: string | null } {
  if (!mayBrowse(account(userId))) throw new MessagesError(403, "NO_DIRECTORY", "Guests see only the channels they were added to");
  const limit = Math.max(1, Math.min(input.limit ?? MESSAGE_LIMITS.browsePage, MESSAGE_LIMITS.browsePage));
  const q = (input.q ?? "").trim().toLowerCase().slice(0, 100);
  const rows = db.query(`SELECT c.*, EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = $userId) AS joined,
      (SELECT COUNT(*) FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = c.id) AS members
    FROM channels c WHERE c.kind = 'public' AND c.deleted_at IS NULL AND ${readableChannelSql("c")}
      AND ($cursor = '' OR c.name > $cursor) AND ($q = '' OR instr(c.name, $q) > 0 OR instr(lower(c.topic), $q) > 0)
    ORDER BY c.name LIMIT $limit`).all({ userId, cursor: input.cursor ?? "", q, limit: limit + 1 }) as Array<ChannelRow & { joined: number; members: number }>;
  const page = rows.slice(0, limit);
  return {
    channels: page.map((row) => ({ id: row.id, shortId: row.short_id, name: row.name ?? "", topic: row.topic, href: channelHref(row), memberCount: row.members, joined: row.joined === 1 })),
    nextCursor: rows.length > limit ? page.at(-1)!.name : null
  };
}

// ---------------------------------------------------------------- members

const ROLE_ORDER = "CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END";

export function listMembers(ref: string, userId: string): { members: ChannelMemberView[] } {
  const { channel } = requireChannel(ref, userId);
  const rows = db.query(`SELECT m.role, m.joined_at, u.id, u.display_name, u.kind, u.avatar_id FROM channel_members m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? AND u.disabled_at IS NULL ORDER BY ${ROLE_ORDER}, u.display_name COLLATE NOCASE, u.id`).all(channel.id) as Array<UserBits & { role: MemberRole; joined_at: string }>;
  // Read positions are never listed (T768).
  return { members: rows.map((row) => ({ user: authorOf(row), role: row.role, joinedAt: row.joined_at })) };
}

function memberView(channelId: string, userId: string): ChannelMemberView | null {
  const row = db.query(`SELECT m.role, m.joined_at, u.id, u.display_name, u.kind, u.avatar_id FROM channel_members m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? AND m.user_id = ? AND u.disabled_at IS NULL`).get(channelId, userId) as (UserBits & { role: MemberRole; joined_at: string }) | null;
  return row ? { user: authorOf(row), role: row.role, joinedAt: row.joined_at } : null;
}
export { memberView };

/** Whether the person may add people here (public: any member who can write content; private: managers, D1508). */
const mayAddPeople = (channel: ChannelRow, level: ChannelLevel, userId: string) =>
  canWriteContent(userId) && (channel.kind === "public" ? levelAtLeast(level, "post") : levelAtLeast(level, "manage"));

/** People (and, for managers, guests and integrations) the person may add who are not members yet. */
export function addableUsers(ref: string, userId: string, q: string): { users: AddableUser[] } {
  const { channel, level } = requireChannel(ref, userId);
  if (!mayAddPeople(channel, level, userId)) throw new MessagesError(403, channel.kind === "public" ? "READ_ONLY" : "NOT_MANAGER", "You cannot add people to this channel");
  const manager = levelAtLeast(level, "manage");
  const guests = manager && readPolicies().shareWithGuests;
  const text = q.trim().toLowerCase().slice(0, 100);
  const rows = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id, u.role FROM users u
    WHERE u.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = $channelId AND m.user_id = u.id)
      AND ((u.kind = 'person' AND (u.role <> 'guest' OR $guests = 1)) OR (u.kind = 'service' AND $manager = 1))
      AND ($q = '' OR instr(lower(u.display_name), $q) > 0)
    ORDER BY u.kind = 'service', u.display_name COLLATE NOCASE LIMIT 30`).all({ channelId: channel.id, guests: guests ? 1 : 0, manager: manager ? 1 : 0, q: text }) as Array<UserBits & { role: AddableUser["role"] }>;
  return { users: rows.map((row) => ({ ...authorOf(row), role: row.role })) };
}

/** Inserts members (inside a write); returns the ids added. Checks each target against the adder's level. */
function insertMembers(channel: ChannelRow, actorId: string, level: ChannelLevel, userIds: readonly string[], events: EventInput[]) {
  const added: string[] = [];
  const manager = levelAtLeast(level, "manage");
  const at = now();
  for (const raw of [...new Set(userIds.map((id) => id.toLowerCase()))]) {
    const target = account(raw);
    if (!target || target.disabled_at !== null) throw invalid("One of the people was not found", "UNKNOWN_USER", { userId: raw });
    if (target.kind === "service" || target.role === "guest") {
      if (!manager) throw new MessagesError(403, "NOT_MANAGER", "Only the channel's managers can add guests and integrations");
      if (target.role === "guest" && target.kind === "person" && !readPolicies().shareWithGuests) throw new MessagesError(403, "GUESTS_NOT_ALLOWED", "Sharing with guests is turned off for this workspace");
    }
    if (memberRow(channel.id, target.id)) continue;
    db.query("INSERT INTO channel_members (channel_id, user_id, role, last_read_seq, added_by, joined_at) VALUES (?, ?, 'member', ?, ?, ?)").run(channel.id, target.id, 0, actorId, at);
    events.push({ channelId: channel.id, type: "member.changed", actorId, targetUserId: target.id });
    added.push(target.id);
  }
  return added;
}

export function addMembers(ref: string, actorId: string, userIds: readonly string[]): { added: ChannelMemberView[] } {
  const { channel, level } = requireChannel(ref, actorId, "post");
  if (!mayAddPeople(channel, level, actorId)) {
    if (!canWriteContent(actorId)) throw readOnly();
    throw new MessagesError(403, "NOT_MANAGER", "Only the channel's managers can add people to a private channel");
  }
  if (userIds.length > MESSAGE_LIMITS.addAtOnce) throw invalid(`Add at most ${MESSAGE_LIMITS.addAtOnce} people at once`);
  const added = write((events) => {
    const ids = insertMembers(channel, actorId, level, userIds, events);
    if (ids.length) {
      systemMessage(channel.id, { type: "added", actorId, userIds: ids }, events, actorId);
      audit(actorId, null, "messages.member_added", { channelId: channel.id, userIds: ids });
    }
    return ids;
  });
  return { added: added.flatMap((id) => memberView(channel.id, id) ?? []) };
}

/** Owners whose accounts are live (not blocked), other than `exceptUserId`. */
const otherLiveOwners = (channelId: string, exceptUserId: string | null) => (db.query(`SELECT COUNT(*) AS count FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
  WHERE m.channel_id = ? AND m.role = 'owner' AND m.user_id IS NOT ?`).get(channelId, exceptUserId) as { count: number }).count;
const lastOwner = () => new MessagesError(409, "LAST_OWNER", "Make someone else an owner first");
/** Removing or demoting an owner (or an owner leaving) needs another live owner to remain; a blocked co-owner never counts as one. */
const refuseLastOwner = (channelId: string, target: MemberRow) => {
  if (target.role === "owner" && otherLiveOwners(channelId, target.user_id) === 0) throw lastOwner();
};

/**
 * Who may take ownership of a channel that has no live owner (every owner blocked, or gone from the
 * team): its longest-standing manager, else its longest-standing member, who is a live person with
 * the team role admin or member (owners must be able to write content, D71). Ties by user id.
 */
function ownershipClaimant(channelId: string): string | null {
  const row = db.query(`SELECT m.user_id FROM channel_members m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? AND m.role IN ('manager', 'member') AND u.disabled_at IS NULL AND u.kind = 'person' AND u.role IN ('admin', 'member')
    ORDER BY m.role = 'manager' DESC, m.joined_at, m.user_id LIMIT 1`).get(channelId) as { user_id: string } | null;
  return row?.user_id ?? null;
}

/** The claim itself: `PATCH …/members/<me> {role: "owner"}` by the claimant, only while no live owner remains. */
function claimOwnership(channel: ChannelRow, actorId: string): { member: ChannelMemberView } {
  if (!canWriteContent(actorId)) throw readOnly();
  write((events) => {
    if (otherLiveOwners(channel.id, null) > 0 || ownershipClaimant(channel.id) !== actorId) {
      throw new MessagesError(403, "NOT_OWNER", "Only the channel's owners can do this");
    }
    db.query("UPDATE channel_members SET role = 'owner' WHERE channel_id = ? AND user_id = ?").run(channel.id, actorId);
    events.push({ channelId: channel.id, type: "member.changed", actorId, targetUserId: actorId });
    audit(actorId, null, "messages.owner_claimed", { channelId: channel.id });
  });
  return { member: memberView(channel.id, actorId)! };
}

export function removeMember(ref: string, actorId: string, targetId: string): { removed: true } {
  if (targetId.toLowerCase() === actorId) return leaveChannel(ref, actorId);
  const { channel, level } = requireChannel(ref, actorId, "manage");
  if (!canWriteContent(actorId)) throw readOnly();
  const target = isUuid(targetId) ? memberRow(channel.id, targetId.toLowerCase()) : null;
  if (!target) throw notFound();
  if (target.role === "owner" && level !== "owner") throw new MessagesError(403, "NOT_OWNER", "Only an owner can remove an owner");
  write((events) => {
    refuseLastOwner(channel.id, target);
    db.query("DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?").run(channel.id, target.user_id);
    systemMessage(channel.id, { type: "removed", actorId, userIds: [target.user_id] }, events, actorId);
    events.push({ channelId: channel.id, type: "member.changed", actorId, targetUserId: target.user_id });
    audit(actorId, null, "messages.member_removed", { channelId: channel.id, userId: target.user_id });
  });
  return { removed: true };
}

export function setMemberRole(ref: string, actorId: string, targetId: string, role: MemberRole): { member: ChannelMemberView } {
  if (role === "owner" && targetId.toLowerCase() === actorId) {
    // A member taking ownership of a channel left without a live owner (members only: no admin bypass).
    const { channel, level } = requireChannel(ref, actorId, "post");
    if (level !== "owner") return claimOwnership(channel, actorId);
  }
  const { channel } = requireChannel(ref, actorId, "owner");
  if (!canWriteContent(actorId)) throw readOnly();
  const target = isUuid(targetId) ? memberRow(channel.id, targetId.toLowerCase()) : null;
  if (!target) throw notFound();
  if (role !== "member") {
    const person = account(target.user_id);
    // Managing needs content.write (D71): never a viewer, a guest, or an integration.
    if (!person || person.kind !== "person" || (person.role !== "admin" && person.role !== "member")) throw invalid("Only people who can write content can manage a channel", "ROLE_NOT_ALLOWED");
  }
  if (target.role !== role) {
    write((events) => {
      refuseLastOwner(channel.id, target);
      db.query("UPDATE channel_members SET role = ? WHERE channel_id = ? AND user_id = ?").run(role, channel.id, target.user_id);
      events.push({ channelId: channel.id, type: "member.changed", actorId, targetUserId: target.user_id });
      audit(actorId, null, "messages.member_role_changed", { channelId: channel.id, userId: target.user_id, role });
    });
  }
  return { member: memberView(channel.id, target.user_id)! };
}

export function joinChannel(ref: string, userId: string): ChannelView {
  const { channel, level } = requireChannel(ref, userId);
  if (level === "read") {
    write((events) => {
      if (memberRow(channel.id, userId)) return;
      // A joiner starts with the history read (Slack): only what comes after is unread.
      db.query("INSERT INTO channel_members (channel_id, user_id, role, last_read_seq, added_by, joined_at) VALUES (?, ?, 'member', (SELECT value FROM message_seq WHERE id = 1), ?, ?)")
        .run(channel.id, userId, userId, now());
      events.push({ channelId: channel.id, type: "member.changed", actorId: userId, targetUserId: userId });
      systemMessage(channel.id, { type: "joined", actorId: userId, userIds: [userId] }, events, userId);
      audit(userId, null, "messages.member_joined", { channelId: channel.id });
    });
  }
  return readChannel(channel.id, userId);
}

export function leaveChannel(ref: string, userId: string): { removed: true } {
  const { channel } = requireChannel(ref, userId, "post");
  write((events) => {
    const member = memberRow(channel.id, userId);
    if (!member) return;
    refuseLastOwner(channel.id, member);
    db.query("DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?").run(channel.id, userId);
    systemMessage(channel.id, { type: "left", actorId: userId, userIds: [userId] }, events, userId);
    events.push({ channelId: channel.id, type: "member.changed", actorId: userId, targetUserId: userId });
    audit(userId, null, "messages.member_left", { channelId: channel.id });
  });
  return { removed: true };
}

// ---------------------------------------------------------------- messages

export type PostInput = { markdown: string; blocks?: unknown; clientId?: string | null; threadRootId?: string | null; broadcast?: boolean };

/**
 * Markdown as plain words (for `text_fallback`): marks, fences, and link targets dropped. Every pattern
 * here is linear on any input (bodies are 40,000 characters of anyone's text): no class can re-scan
 * what an earlier attempt already crossed (a link's label stops at the next bracket, its target at the
 * next parenthesis, both at a line end), and nothing backtracks over an unbounded run.
 */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!?\[([^[\]\n]*)\]\([^()\n]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .trim();
}

/** A body without its trailing white space. Not `/\s+$/`: that is quadratic on a long run of spaces followed by a letter. */
const trimBody = (markdown: string) => markdown.trimEnd();

function fallbackText(markdown: string, blocks: readonly MessageBlock[] | null) {
  const parts = [markdownToText(markdown), blocks ? blocksToText(blocks) : ""].filter(Boolean);
  return parts.join("\n\n").slice(0, 110_000);
}

const CLIENT_ID = /^[A-Za-z0-9_:.-]{1,64}$/;

/** Posts a message or a thread reply (D1510, D1522). Returns the stored message and whether it was a retry. */
export function postMessage(actor: Actor, ref: string, input: PostInput): { message: MessageView; duplicate: boolean } {
  const { channel } = requireChannel(ref, actor.userId, "post");
  const markdown = trimBody(input.markdown);
  if (!markdown.trim()) throw invalid("Write a message first", "EMPTY");
  if (markdown.length > MESSAGE_LIMITS.body) throw invalid(`Messages are at most ${MESSAGE_LIMITS.body} characters`, "TOO_LONG");
  let blocks: MessageBlock[] | null = null;
  if (input.blocks !== undefined && input.blocks !== null) {
    const parsed = parseMessageBlocks(input.blocks);
    if (!parsed.ok) throw invalid("Invalid blocks", "INVALID_BLOCKS", { details: parsed.issues });
    blocks = parsed.blocks.length ? parsed.blocks : null;
  }
  const clientId = input.clientId ?? null;
  if (clientId !== null && !CLIENT_ID.test(clientId)) throw invalid("clientId: 1 to 64 letters, numbers, and _ : . -", "INVALID");
  const existing = () => clientId === null ? null : db.query("SELECT * FROM messages WHERE author_user_id = ? AND client_id = ?").get(actor.userId, clientId) as MessageRow | null;
  // The id is unique per person, but a retry is a retry only from the surface that sent it (the web app,
  // or one key): another key or the web app naming the same id gets CLIENT_ID_REUSED, never that message.
  const repeat = (row: MessageRow) => {
    if (row.channel_id !== channel.id || row.via_key_id !== (actor.keyId ?? null)) throw new MessagesError(409, "CLIENT_ID_REUSED", "This clientId was used for another message");
    return { message: messageView(row, actor.userId), duplicate: true };
  };
  const before = existing();
  if (before) return repeat(before);
  let root: MessageRow | null = null;
  if (input.threadRootId) {
    root = messageRow(input.threadRootId);
    if (!root || root.channel_id !== channel.id || root.deleted_at !== null) throw notFound();
    if (root.thread_root_id !== null) throw invalid("Reply in the thread of the first message (threads are one level deep)", "THREAD_DEPTH");
    if (root.author_kind === "system") throw invalid("System messages have no threads", "THREAD_NOT_ALLOWED");
  } else if (input.broadcast) {
    throw invalid("Only a thread reply can also be sent to the channel", "INVALID");
  }
  const broadcast = Boolean(root && input.broadcast);
  const id = Bun.randomUUIDv7();
  try {
    write((events) => {
      const seq = nextSeq();
      const at = now();
      db.query(`INSERT INTO messages (id, seq, channel_id, thread_root_id, broadcast, author_kind, author_user_id, via_key_id, client_id, body_md, blocks_json, text_fallback, created_at)
        VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, seq, channel.id, root?.id ?? null, broadcast ? 1 : 0, actor.userId, actor.keyId ?? null, clientId, markdown, blocks ? JSON.stringify(blocks) : null, fallbackText(markdown, blocks), at);
      events.push({ channelId: channel.id, type: "message.created", messageId: id, actorId: actor.userId });
      if (root) {
        const current = db.query("SELECT reply_user_ids FROM messages WHERE id = ?").get(root.id) as { reply_user_ids: string };
        const repliers = [actor.userId, ...parseJsonArray(current.reply_user_ids).filter((user) => user !== actor.userId)].slice(0, MESSAGE_LIMITS.replyUsers);
        db.query("UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ?, reply_user_ids = ? WHERE id = ?").run(at, JSON.stringify(repliers), root.id);
        events.push({ channelId: channel.id, type: "thread.updated", messageId: root.id, actorId: actor.userId });
      }
      if (!root || broadcast) {
        db.query("UPDATE channels SET last_seq = ? WHERE id = ?").run(seq, channel.id);
        // Posting reads the channel up to here (Slack), on every device.
        if (db.query("UPDATE channel_members SET last_read_seq = ? WHERE channel_id = ? AND user_id = ? AND last_read_seq < ?").run(seq, channel.id, actor.userId, seq).changes) {
          events.push({ channelId: channel.id, type: "read.updated", actorId: actor.userId, targetUserId: actor.userId });
        }
      }
      if (actor.keyId) audit(actor.userId, null, "messages.message_posted", { channelId: channel.id, messageId: id, ...(root ? { threadRootId: root.id } : {}) });
    });
  } catch (error) {
    // Two sends of one clientId at once: the second gets the first's message.
    const raced = isUniqueViolation(error) ? existing() : null;
    if (raced) return repeat(raced);
    throw error;
  }
  return { message: messageView(messageRow(id)!, actor.userId), duplicate: false };
}

/** Edits your own message (D1511): its Markdown or text; blocks stay as posted. */
export function editMessage(userId: string, messageId: string, input: { markdown: string }): { message: MessageView } {
  const { message, level } = requireMessage(messageId, userId);
  if (!levelAtLeast(level, "post")) throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
  if (message.author_kind !== "user" || message.author_user_id !== userId || message.deleted_at !== null) throw new MessagesError(403, "NOT_AUTHOR", "You can edit only your own messages");
  const markdown = trimBody(input.markdown);
  if (!markdown.trim()) throw invalid("Write a message first, or delete it", "EMPTY");
  if (markdown.length > MESSAGE_LIMITS.body) throw invalid(`Messages are at most ${MESSAGE_LIMITS.body} characters`, "TOO_LONG");
  if (markdown !== message.body_md) {
    write((events) => {
      db.query("UPDATE messages SET body_md = ?, text_fallback = ?, edited_at = ? WHERE id = ?").run(markdown, fallbackText(markdown, parseBlocks(message.blocks_json)), now(), message.id);
      events.push({ channelId: message.channel_id, type: "message.updated", messageId: message.id, actorId: userId });
    });
  }
  return { message: messageView(messageRow(message.id)!, userId) };
}

/** Recounts a thread's summary from its remaining replies. */
function recountThread(rootId: string) {
  const replies = db.query("SELECT author_user_id, created_at FROM messages WHERE thread_root_id = ? ORDER BY seq DESC").all(rootId) as Array<{ author_user_id: string | null; created_at: string }>;
  const repliers = [...new Set(replies.flatMap((reply) => reply.author_user_id ? [reply.author_user_id] : []))].slice(0, MESSAGE_LIMITS.replyUsers);
  db.query("UPDATE messages SET reply_count = ?, last_reply_at = ?, reply_user_ids = ? WHERE id = ?").run(replies.length, replies[0]?.created_at ?? null, JSON.stringify(repliers), rootId);
  return replies.length;
}

/**
 * Deletes a message (D1511, T769): its author, or a manager of the channel. The content is wiped; the
 * row stays as an empty tombstone only while replies hang from it, and a tombstone whose last reply
 * goes is removed too.
 */
export function deleteMessage(userId: string, messageId: string): { deleted: true } {
  const { message, level } = requireMessage(messageId, userId);
  if (message.deleted_at !== null) throw notFound();
  const own = message.author_kind === "user" && message.author_user_id === userId;
  if (own ? !levelAtLeast(level, "post") : !(levelAtLeast(level, "manage") && canWriteContent(userId))) {
    if (!levelAtLeast(level, "post")) throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
    throw new MessagesError(403, "NOT_AUTHOR", "You can delete only your own messages");
  }
  write((events) => {
    const channelId = message.channel_id;
    if (message.reply_count > 0) {
      db.query("UPDATE messages SET body_md = '', blocks_json = NULL, text_fallback = '', system_json = CASE WHEN author_kind = 'system' THEN system_json ELSE NULL END, deleted_at = ? WHERE id = ?").run(now(), message.id);
      db.query("DELETE FROM reactions WHERE target_kind = 'message' AND target_id = ?").run(message.id);
    } else {
      db.query("DELETE FROM messages WHERE id = ?").run(message.id);
    }
    events.push({ channelId, type: "message.deleted", messageId: message.id, actorId: userId });
    if (message.thread_root_id) {
      const remaining = recountThread(message.thread_root_id);
      const root = messageRow(message.thread_root_id);
      if (root && root.deleted_at !== null && remaining === 0) {
        db.query("DELETE FROM messages WHERE id = ?").run(root.id);
        events.push({ channelId, type: "message.deleted", messageId: root.id, actorId: userId });
      } else if (root) {
        events.push({ channelId, type: "thread.updated", messageId: root.id, actorId: userId });
      }
    }
    if (!own) audit(userId, null, "messages.message_deleted", { channelId, messageId: message.id });
  });
  return { deleted: true };
}

export function readMessage(messageId: string, userId: string): { message: MessageView } {
  const { message } = requireMessage(messageId, userId);
  return { message: messageView(message, userId) };
}

const clampLimit = (limit: number | undefined) => Math.max(1, Math.min(Math.trunc(limit ?? MESSAGE_LIMITS.pageDefault) || MESSAGE_LIMITS.pageDefault, MESSAGE_LIMITS.pageMax));
const TIMELINE = "channel_id = $channelId AND (thread_root_id IS NULL OR broadcast = 1)";

/** A page of the channel's timeline (top-level messages and replies also sent to the channel), oldest first. */
export function timeline(ref: string, userId: string, input: { before?: number; after?: number; around?: number; limit?: number }): TimelinePage {
  const { channel } = requireChannel(ref, userId);
  const limit = clampLimit(input.limit);
  const params = { channelId: channel.id };
  const older = (below: number, count: number) => db.query(`SELECT * FROM messages WHERE ${TIMELINE} AND seq < $below ORDER BY seq DESC LIMIT $count`).all({ ...params, below, count: count + 1 }) as MessageRow[];
  const newer = (from: number, count: number) => db.query(`SELECT * FROM messages WHERE ${TIMELINE} AND seq > $from ORDER BY seq LIMIT $count`).all({ ...params, from, count: count + 1 }) as MessageRow[];
  let rows: MessageRow[];
  let hasMoreBefore = false;
  let hasMoreAfter = false;
  if (input.around !== undefined) {
    const half = Math.max(1, Math.floor(limit / 2));
    const before = older(input.around, half);
    const after = newer(input.around - 1, limit - half);
    hasMoreBefore = before.length > half;
    hasMoreAfter = after.length > limit - half;
    rows = [...before.slice(0, half).reverse(), ...after.slice(0, limit - half)];
  } else if (input.after !== undefined) {
    const after = newer(input.after, limit);
    hasMoreAfter = after.length > limit;
    hasMoreBefore = input.after > 0 && (db.query(`SELECT 1 FROM messages WHERE ${TIMELINE} AND seq <= $seq LIMIT 1`).get({ ...params, seq: input.after }) !== null);
    rows = after.slice(0, limit);
  } else {
    const before = older(input.before ?? Number.MAX_SAFE_INTEGER, limit);
    hasMoreBefore = before.length > limit;
    hasMoreAfter = input.before !== undefined && (db.query(`SELECT 1 FROM messages WHERE ${TIMELINE} AND seq >= $seq LIMIT 1`).get({ ...params, seq: input.before }) !== null);
    rows = before.slice(0, limit).reverse();
  }
  return { messages: messageViews(rows, channel, userId), hasMoreBefore, hasMoreAfter };
}

/** A thread: its first message and a page of replies after `after` (a reply's id opens its thread). */
export function thread(messageId: string, userId: string, input: { after?: number; limit?: number }): ThreadPage {
  const { message, channel } = requireMessage(messageId, userId);
  const root = message.thread_root_id ? messageRow(message.thread_root_id) : message;
  if (!root) throw notFound();
  const limit = clampLimit(input.limit ?? MESSAGE_LIMITS.pageMax);
  const rows = db.query("SELECT * FROM messages WHERE thread_root_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(root.id, input.after ?? 0, limit + 1) as MessageRow[];
  const views = messageViews([root, ...rows.slice(0, limit)], channel, userId);
  return { root: views[0]!, replies: views.slice(1), hasMore: rows.length > limit };
}

// ---------------------------------------------------------------- read state (the person's own, T768)

function readState(channelId: string, userId: string) {
  const row = db.query(`SELECT cm.last_read_seq, ${UNREAD_SQL} AS unread FROM channel_members cm JOIN channels c ON c.id = cm.channel_id WHERE cm.channel_id = ? AND cm.user_id = ?`)
    .get(channelId, userId) as { last_read_seq: number; unread: number } | null;
  return row ? { lastReadSeq: row.last_read_seq, unread: row.unread === 1 } : null;
}
export { readState };

function moveReadPosition(ref: string, userId: string, next: (current: number, max: number) => number) {
  const { channel } = requireChannel(ref, userId, "post");
  write((events) => {
    const member = memberRow(channel.id, userId)!;
    const max = (db.query("SELECT value FROM message_seq WHERE id = 1").get() as { value: number }).value;
    const value = Math.max(0, Math.min(next(member.last_read_seq, max), max));
    if (value === member.last_read_seq) return;
    db.query("UPDATE channel_members SET last_read_seq = ? WHERE channel_id = ? AND user_id = ?").run(value, channel.id, userId);
    events.push({ channelId: channel.id, type: "read.updated", actorId: userId, targetUserId: userId });
  });
  return readState(channel.id, userId)!;
}

/** Marks read up to `seq` (forward only). */
export const markRead = (ref: string, userId: string, seq: number) => moveReadPosition(ref, userId, (current) => Math.max(current, seq));
/** Marks unread from `seq` on ("Mark unread": everything from that message is new again; backward only). */
export const markUnread = (ref: string, userId: string, seq: number) => moveReadPosition(ref, userId, (current) => Math.min(current, seq - 1));

// ---------------------------------------------------------------- reactions

/** Records that a message's reactions changed (the reaction target's hook, after the write). */
export function reactionChanged(messageId: string, userId: string) {
  const row = messageRow(messageId);
  if (!row) return;
  write((events) => { events.push({ channelId: row.channel_id, type: "reaction.changed", messageId: row.id, actorId: userId }); });
}

/** The person's own member channels, for the key picker (names only). */
export { memberChannelsForPicker } from "./access";
