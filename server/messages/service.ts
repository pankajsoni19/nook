import { audit, db, now } from "../db";
import { config } from "../config";
import { avatarUrlFor } from "../avatars";
import { canWriteContent } from "../team/userRole";
import { readPolicies } from "../team/policies";
import { reactionAggregates } from "../reactions/service";
import { parseMessageBlocks, blocksToText, hasButtons, type MessageBlock } from "../../shared/messageBlocks";
import {
  CHANNEL_NAME, MESSAGE_LIMITS, effectiveNotifyLevel, extractMentions, isDmKind, messagePath, messagesPath, threadPath,
  type AddableUser, type AgentLimitWindow, type AgentRefusalCode, type BootstrapResponse, type UnreadCounts, type BrowseChannel, type ChannelBrief, type ChannelKind, type ChannelLevel, type ChannelMemberView, type ChannelSummary, type ChannelView,
  type ForwardSource, type ForwardView, type MemberRole, type MessageAuthor, type MessagePin, type MessagePreview, type MessageView, type PostResult, type PostWarning, type ReadUpdatedData, type SystemEventType, type SystemMessage, type ThreadPage, type TimelinePage
} from "../../shared/messages";
import { fileCount, filesOf, FileRefusal, linkFiles, mayAttach, unlinkFiles, type PreparedFile } from "./files";
import {
  account, channelLevel, channelRow, isUuid, levelAtLeast, mayBrowse, memberRow, readableChannelSql,
  type ChannelRow, type MemberRow
} from "./access";
import { appendEvents, lastEventId, wakeStreams, type EventInput } from "./events";
import { outgoingHosts, webhookAuthors } from "./webhookState";
import { agentAuthors, agentAvailability, agentReplyState, isAgentReply, recordedAgentMentions, threadAgents } from "./agentState";
import { messagePreviews } from "./previews";
import { cancelConversationRun } from "../agents/conversation";
import { pickablePeople } from "./people";
import { bellKey, clearBell, notifyMessage } from "./notifications";
import { indexMessage, unindexMessage } from "./search";
import { setMessageFileWithdrawn } from "../attachments/hosts";

/**
 * The Messages service (docs/plan/MESSAGES.md §5, D1500–D1522). Every write runs in one transaction
 * with its event rows (and, for structural changes, an audit row with ids only), then wakes the open
 * streams, so the web app, MCP, and REST v1 behave the same.
 */

export class MessagesError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

/** Missing, unreadable, and malformed all look the same (T5, T760). */
export const notFound = () => new MessagesError(404, "NOT_FOUND", "Not found");

/** An archived conversation is read-only (D1556, T782): every write but leaving, reading, and one's own settings. */
export function refuseArchived(channel: Pick<ChannelRow, "archived_at">) {
  if (channel.archived_at !== null) throw new MessagesError(403, "CHANNEL_ARCHIVED", "This conversation is archived; unarchive it to make changes");
}

/** A file problem (files.ts) as a Messages error. */
const fileError = (error: unknown) => error instanceof FileRefusal ? new MessagesError(error.status, error.code, error.message, error.details) : error;
export const invalid = (message: string, code = "INVALID", details?: Record<string, unknown>) => new MessagesError(400, code, message, details);
export const readOnly = () => new MessagesError(403, "READ_ONLY", "Your team role is read-only");

/** Who acts: a person in the web app, or a key (MCP / REST v1) acting as its owner. */
export type Actor = { userId: string; keyId?: string | null };

export type MessageRow = {
  id: string; seq: number; channel_id: string; thread_root_id: string | null; broadcast: number; author_kind: "user" | "system"; author_user_id: string | null;
  via_key_id: string | null; client_id: string | null; body_md: string; blocks_json: string | null; text_fallback: string; system_json: string | null;
  reply_count: number; last_reply_at: string | null; reply_user_ids: string; created_at: string; edited_at: string | null; deleted_at: string | null;
  forward_json: string | null; has_link: number;
  /** MSG-D (migration 176): an incoming webhook's message (D1574), its dropped parts, and a key's last replacement (D1571). */
  webhook_id?: string | null; webhook_name?: string | null; webhook_emoji?: string | null; dropped_parts?: number; updated_at?: string | null;
  /** MSG-E (migration 177): an agent's reply (D1586): the agent and its snapshot, who ran it, the run, and its state. */
  agent_id?: string | null; agent_name?: string | null; agent_icon?: string | null; agent_color?: string | null; run_by_user_id?: string | null;
  agent_run_id?: string | null; agent_state?: "running" | "done" | "failed" | "cancelled" | null; agent_error?: string | null;
};

type StoredSystem = { type: SystemEventType; actorId?: string | null; userIds?: string[]; from?: string; to?: string; messageId?: string };

/**
 * A forward's stored snapshot (D1554, migration 175): never changed after the post. The source's
 * conversation id is kept (never sent) so each reader's view can tell whether they may follow the link.
 * The plain text is not stored (review C finding 2: with it, a large multi-byte message passed the
 * column's 256 KiB cap): it is derived from the Markdown and blocks when read (`forwardText`).
 * Snapshots written before that keep their stored `text`.
 */
export type StoredForward = {
  v: 1; sourceMessageId: string; sourceChannelId: string; author: { name: string; kind: "person" | "integration" | "agent"; runBy?: string }; createdAt: string;
  text?: string; markdown: string; blocks: MessageBlock[] | null; source: { kind: ForwardSource["kind"]; name?: string }; files: Array<{ name: string; notShared: true }>;
  /**
   * The people the source message's mention rows recorded when it was forwarded (id → name then), so
   * the card draws only those as chips (review C A2, D1548). Absent on snapshots stored before it:
   * every mention token then shows as plain `@label` text.
   */
  mentions?: Record<string, string>;
};

/** A forward snapshot's plain text: as stored by an older snapshot, else from its Markdown and blocks. */
export const forwardText = (stored: Pick<StoredForward, "text" | "markdown" | "blocks">) => stored.text ?? fallbackText(stored.markdown, stored.blocks);

/** The byte cap of `messages.forward_json` (migration 175's CHECK). */
export const FORWARD_SNAPSHOT_MAX_BYTES = 262_144;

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

export type UserBits = { id: string; display_name: string; kind: "person" | "service"; avatar_id: string | null };

export function usersById(ids: Iterable<string>): Map<string, MessageAuthor> {
  const list = [...new Set([...ids].filter(Boolean))];
  const result = new Map<string, MessageAuthor>();
  if (!list.length) return result;
  const rows = db.query("SELECT id, display_name, kind, avatar_id FROM users WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(list)) as UserBits[];
  for (const row of rows) result.set(row.id, authorOf(row));
  return result;
}

/** Author kind is the account's own (`users.kind`), never input (T765). Integrations get no picture. */
export const authorOf = (row: UserBits): MessageAuthor => ({
  id: row.id, name: row.display_name, kind: row.kind === "service" ? "integration" : "person", avatarUrl: row.kind === "service" ? null : avatarUrlFor(row.id, row.avatar_id)
});

export function keyNames(ids: Iterable<string>): Map<string, string> {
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
export const parseForward = (value: string | null): StoredForward | null => {
  try { const parsed = value ? JSON.parse(value) as StoredForward : null; return parsed && parsed.v === 1 ? parsed : null; } catch { return null; }
};

/**
 * A forward as `viewerId` sees it (D1554, T780): the snapshot as stored; the source's name only when it
 * was a public channel and still is (or is gone); the link back and the source id only when the viewer
 * can read the source message now. `readable` caches per call.
 */
function forwardView(stored: StoredForward, viewerId: string, readable: Map<string, boolean>): ForwardView {
  const key = `${stored.sourceChannelId} ${stored.sourceMessageId}`;
  let href: string | null = null;
  const source = db.query("SELECT * FROM channels WHERE id = ?").get(stored.sourceChannelId) as ChannelRow | null;
  if (!readable.has(key)) {
    const message = source ? db.query("SELECT id, thread_root_id, deleted_at, channel_id FROM messages WHERE id = ?").get(stored.sourceMessageId) as { id: string; thread_root_id: string | null; deleted_at: string | null; channel_id: string } | null : null;
    readable.set(key, Boolean(source && message && message.deleted_at === null && message.channel_id === source.id && channelLevel(source, viewerId) !== "none"));
  }
  if (readable.get(key) && source) {
    const message = db.query("SELECT thread_root_id FROM messages WHERE id = ?").get(stored.sourceMessageId) as { thread_root_id: string | null } | null;
    href = message?.thread_root_id ? threadPath(source.name, source.short_id, message.thread_root_id) : messagePath(source.name, source.short_id, stored.sourceMessageId);
  }
  const showName = stored.source.kind === "public" && stored.source.name !== undefined && (source === null || source.kind === "public");
  return {
    ...(href ? { sourceMessageId: stored.sourceMessageId } : {}),
    author: stored.author, createdAt: stored.createdAt, text: forwardText(stored), markdown: stored.markdown, blocks: stored.blocks,
    source: { kind: stored.source.kind, ...(showName ? { name: stored.source.name } : {}), ...(href ? { href } : {}) },
    files: stored.files,
    // A forward never mentions anyone (D1548): only the mentions recorded on the source, never @channel, never "you".
    mentions: { users: { ...(stored.mentions ?? {}) }, channel: false, me: false }
  };
}

/** Each message's pin (D1555) and who made it. */
function pinsOf(ids: readonly string[]): Map<string, { by: string | null; at: string }> {
  if (!ids.length) return new Map();
  const rows = db.query("SELECT message_id, pinned_by, created_at FROM message_pins WHERE message_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as Array<{ message_id: string; pinned_by: string | null; created_at: string }>;
  return new Map(rows.map((row) => [row.message_id, { by: row.pinned_by, at: row.created_at }]));
}

export const channelHref = (channel: Pick<ChannelRow, "name" | "short_id">) => messagesPath(channel.name, channel.short_id);

/**
 * Message views for one reader, built in a few queries (authors, keys, reactions). `previews: false`
 * skips the link previews (D1587) where nobody reads them (a search hit's href).
 */
export function messageViews(rows: readonly MessageRow[], channel: Pick<ChannelRow, "name" | "short_id">, viewerId: string, options: { previews?: boolean } = {}): MessageView[] {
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
  // Mentioned people's current names (D1538: renames apply), read from the Markdown outside code; only
  // for people the message's mention rows record or who are in the conversation now (T776): any other
  // id someone typed stays unnamed, so a mention cannot look up an account's name.
  // An incoming webhook's text never mentions anyone (D1574): its tokens are escaped when posted, and none is read here.
  // MSG-E (D1586): neither does an agent's reply: its tokens read as text.
  const written = new Map(rows.map((row) => [row.id, row.deleted_at === null && row.author_kind === "user" && !row.webhook_id && !isAgentReply(row) ? extractMentions(row.body_md).userIds : []]));
  const mentioned = namedMentions(rows, written);
  for (const ids of mentioned.values()) for (const id of ids) userIds.add(id);
  const live = rows.filter((row) => row.deleted_at === null).map((row) => row.id);
  const pins = pinsOf(live);
  for (const pin of pins.values()) if (pin.by) userIds.add(pin.by);
  const users = usersById(userIds);
  const files = filesOf(live);
  const forwardReadable = new Map<string, boolean>();
  const keys = keyNames(rows.flatMap((row) => row.via_key_id ? [row.via_key_id] : []));
  const reactions = reactionAggregates("message", viewerId, rows.filter((row) => row.deleted_at === null).map((row) => row.id));
  const ids = JSON.stringify(rows.map((row) => row.id));
  // The reader's own mention rows, and which messages carry an allowed @channel (never anyone else's state, T768).
  const mine = new Set((db.query("SELECT message_id FROM message_mentions WHERE user_id = ? AND message_id IN (SELECT value FROM json_each(?))").all(viewerId, ids) as Array<{ message_id: string }>).map((item) => item.message_id));
  const channelWide = new Set((db.query("SELECT value AS id FROM json_each(?) WHERE EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = value AND mm.kind = 'channel')").all(ids) as Array<{ id: string }>).map((item) => item.id));
  const follows = threadStates(viewerId, rows.filter((row) => row.thread_root_id === null && row.author_kind === "user").map((row) => row.id));
  const hooks = webhookAuthors(rows);
  // MSG-E: agents' replies (author from the row's own columns, T802), their state for this reader, and
  // the agent mentions recorded (only those render as chips, D1548 extended).
  const agents = agentAuthors(rows);
  const managerOf = new Map<string, boolean>();
  const manages = (channelId: string) => {
    if (!managerOf.has(channelId)) managerOf.set(channelId, levelAtLeast(channelLevel(db.query("SELECT * FROM channels WHERE id = ?").get(channelId) as ChannelRow | null, viewerId), "manage"));
    return managerOf.get(channelId)!;
  };
  const agentMentions = recordedAgentMentions(live);
  // MSG-E fixes (B4): the agents among each thread's repliers (their tiles in the summary) and one still thinking there.
  const inThreads = threadAgents(rows.filter((row) => row.thread_root_id === null && row.reply_count > 0).map((row) => row.id));
  // D1587: previews of Nook links, resolved for this reader now (never stored, never shared across readers).
  const previews = options.previews === false ? new Map<string, MessagePreview[]>() : messagePreviews(rows, viewerId);
  return rows.map((row) => {
    const author = row.author_user_id ? users.get(row.author_user_id) ?? null : hooks.get(row.id) ?? agents.get(row.id) ?? null;
    const stored = systems.get(row.id);
    const system: SystemMessage | null = row.author_kind === "system" && stored ? {
      type: stored.type, actor: stored.actorId ? users.get(stored.actorId) ?? null : null,
      users: (stored.userIds ?? []).flatMap((id) => users.get(id) ?? []),
      ...(stored.from !== undefined ? { from: stored.from } : {}), ...(stored.to !== undefined ? { to: stored.to } : {}), ...(stored.messageId !== undefined ? { messageId: stored.messageId } : {})
    } : null;
    // "via <key name>" marks a person's key; an integration is its own name with a BOT badge (D1503).
    const via = row.via_key_id && author?.kind === "person" ? keys.get(row.via_key_id) ?? "API key" : null;
    return {
      id: row.id, seq: row.seq, channelId: row.channel_id, threadRootId: row.thread_root_id, broadcast: row.broadcast === 1, kind: row.author_kind,
      author, via, markdown: row.body_md, blocks: parseBlocks(row.blocks_json), text: row.text_fallback, system,
      clientId: row.author_user_id === viewerId ? row.client_id : null,
      createdAt: row.created_at, editedAt: row.edited_at, deleted: row.deleted_at !== null,
      replyCount: row.reply_count, lastReplyAt: row.last_reply_at,
      replyUsers: [...(inThreads.get(row.id)?.agents ?? []), ...parseJsonArray(row.reply_user_ids).flatMap((id) => users.get(id) ?? [])].slice(0, MESSAGE_LIMITS.replyUsers),
      ...(row.thread_root_id === null && row.author_kind === "user" ? { agentRunning: inThreads.get(row.id)?.running ?? null } : {}),
      reactions: reactions.get(row.id) ?? [],
      href: row.thread_root_id ? threadPath(channel.name, channel.short_id, row.thread_root_id) : messagePath(channel.name, channel.short_id, row.id),
      mentions: {
        users: Object.fromEntries((mentioned.get(row.id) ?? []).flatMap((id) => { const user = users.get(id); return user ? [[id, user.name]] : []; })),
        channel: channelWide.has(row.id), me: mine.has(row.id),
        // Only on a message whose agent mention was recorded (it started a run).
        ...(agentMentions.has(row.id) ? { agents: agentMentions.get(row.id)! } : {})
      },
      following: row.thread_root_id === null && row.author_kind === "user" ? follows.get(row.id)?.following ?? false : null,
      threadUnread: row.thread_root_id === null && row.author_kind === "user" ? follows.get(row.id)?.unread ?? 0 : null,
      files: files.get(row.id) ?? [],
      pinned: pinOf(pins.get(row.id), users),
      forward: row.deleted_at === null && row.forward_json ? (() => { const stored = parseForward(row.forward_json); return stored ? forwardView(stored, viewerId, forwardReadable) : null; })() : null,
      updatedAt: row.updated_at ?? null,
      droppedParts: row.deleted_at === null ? row.dropped_parts ?? 0 : 0,
      agent: isAgentReply(row) ? agentReplyState(row, viewerId, row.agent_state === "running" && manages(row.channel_id)) : null,
      previews: previews.get(row.id) ?? []
    } satisfies MessageView;
  });
}

const pinOf = (pin: { by: string | null; at: string } | undefined, users: ReadonlyMap<string, MessageAuthor>): MessagePin | null =>
  pin ? { by: pin.by ? users.get(pin.by) ?? null : null, at: pin.at } : null;

/** Of the ids written in each message's mentions, those it may name (T776): its mention rows, and members of its conversation now. */
function namedMentions(rows: readonly MessageRow[], written: ReadonlyMap<string, readonly string[]>): Map<string, string[]> {
  const ids = [...new Set([...written.values()].flat())];
  if (!ids.length) return new Map(rows.map((row) => [row.id, []]));
  const recorded = new Set((db.query(`SELECT message_id || ' ' || user_id AS pair FROM message_mentions
    WHERE message_id IN (SELECT value FROM json_each(?)) AND user_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rows.map((row) => row.id)), JSON.stringify(ids)) as Array<{ pair: string }>).map((item) => item.pair));
  const members = new Set((db.query(`SELECT channel_id || ' ' || user_id AS pair FROM channel_members
    WHERE channel_id IN (SELECT value FROM json_each(?)) AND user_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(rows.map((row) => row.channel_id))]), JSON.stringify(ids)) as Array<{ pair: string }>).map((item) => item.pair));
  return new Map(rows.map((row) => [row.id, (written.get(row.id) ?? []).filter((id) => recorded.has(`${row.id} ${id}`) || members.has(`${row.channel_id} ${id}`))]));
}

/**
 * A thread reply's activity mark (D1595, migration 178): its `seq`, or the counter value taken when an
 * agent's answer (or its failure sentence) was written. Thread unread counts compare this with a
 * reader's thread read position; the reply keeps its place by `seq`.
 */
export const REPLY_ACTIVITY_SQL = (alias: string) => `COALESCE(${alias}.activity_seq, ${alias}.seq)`;
/** Replies that count as unread: a "Thinking…" (running) agent row never does; an answer or a failure sentence does. */
export const REPLY_COUNTS_SQL = (alias: string) => `(${alias}.agent_state IS NULL OR ${alias}.agent_state IN ('done','failed'))`;

/** The reader's follow and unread count for each of these thread roots (their own rows only, T768). */
export function threadStates(userId: string, rootIds: readonly string[]): Map<string, { following: boolean; unread: number; lastReadSeq: number }> {
  if (!rootIds.length) return new Map();
  const rows = db.query(`SELECT tf.root_id, tf.following, tf.last_read_seq,
      CASE WHEN tf.following = 1 THEN (SELECT COUNT(*) FROM messages r WHERE r.thread_root_id = tf.root_id AND ${REPLY_ACTIVITY_SQL("r")} > tf.last_read_seq AND r.deleted_at IS NULL
        AND r.author_kind = 'user' AND r.author_user_id IS NOT tf.user_id AND ${REPLY_COUNTS_SQL("r")}) ELSE 0 END AS unread
    FROM thread_follows tf WHERE tf.user_id = ? AND tf.root_id IN (SELECT value FROM json_each(?))`).all(userId, JSON.stringify(rootIds)) as Array<{ root_id: string; following: number; last_read_seq: number; unread: number }>;
  return new Map(rows.map((row) => [row.root_id, { following: row.following === 1, unread: row.unread, lastReadSeq: row.last_read_seq }]));
}

export function messageView(row: MessageRow, viewerId: string, options: { previews?: boolean } = {}): MessageView {
  const channel = db.query("SELECT name, short_id FROM channels WHERE id = ?").get(row.channel_id) as Pick<ChannelRow, "name" | "short_id">;
  return messageViews([row], channel, viewerId, options)[0]!;
}

const memberCountQuery = db.query("SELECT COUNT(*) AS count FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = ?");
export const memberCount = (channelId: string) => (memberCountQuery.get(channelId) as { count: number }).count;

/** Whether the person has timeline messages from others after their read position (D1512: their own state only). Muted: never (D1557). */
const UNREAD_SQL = `(cm.muted = 0 AND EXISTS (SELECT 1 FROM messages um WHERE um.channel_id = c.id AND um.seq > cm.last_read_seq AND (um.thread_root_id IS NULL OR um.broadcast = 1)
  AND um.author_kind = 'user' AND (um.author_user_id IS NULL OR um.author_user_id <> cm.user_id) AND um.deleted_at IS NULL))`;

/**
 * The person's badge count for a conversation (D1539; alias `c`, member row `cm`): unread messages that
 * mention them (directly or by @channel; a reply kept in its thread counts against their thread read
 * position, else the channel's) plus, in a DM or group DM, every unread timeline message from others.
 * Muted, or the level "Nothing" (D1557, Slack; review C B6): only direct @mentions count, in channels
 * and DMs alike: an `@channel` (and, in a DM, an ordinary message) neither notifies nor counts.
 */
const MENTION_COUNT_SQL = `((CASE WHEN c.kind IN ('dm','group_dm') AND cm.muted = 0 AND cm.notify <> 'none' THEN (SELECT COUNT(*) FROM messages dm WHERE dm.channel_id = c.id AND dm.seq > cm.last_read_seq
      AND (dm.thread_root_id IS NULL OR dm.broadcast = 1) AND dm.author_kind = 'user' AND dm.author_user_id IS NOT cm.user_id AND dm.deleted_at IS NULL) ELSE 0 END)
  + (SELECT COUNT(*) FROM message_mentions mm JOIN messages mu ON mu.id = mm.message_id
      WHERE mm.user_id = cm.user_id AND mu.channel_id = c.id AND mu.deleted_at IS NULL AND mu.author_user_id IS NOT cm.user_id
        AND ((cm.muted = 0 AND cm.notify <> 'none') OR mm.kind = 'user')
        AND (c.kind NOT IN ('dm','group_dm') OR cm.muted = 1 OR cm.notify = 'none' OR (mu.thread_root_id IS NOT NULL AND mu.broadcast = 0))
        AND mu.seq > CASE WHEN mu.thread_root_id IS NULL OR mu.broadcast = 1 THEN cm.last_read_seq
          ELSE COALESCE((SELECT tf.last_read_seq FROM thread_follows tf WHERE tf.root_id = mu.thread_root_id AND tf.user_id = cm.user_id), cm.last_read_seq) END))`;

/**
 * A DM's or group DM's people as `viewerId` sees them: the other members by name (blocked ones too:
 * the conversation was with them), or the viewer alone in a DM with themselves. [] for channels.
 */
export function conversationPeople(channels: ReadonlyArray<Pick<ChannelRow, "id" | "kind">>, viewerId: string): Map<string, MessageAuthor[]> {
  const result = new Map<string, MessageAuthor[]>();
  const dms = channels.filter((channel) => isDmKind(channel.kind)).map((channel) => channel.id);
  if (!dms.length) return result;
  const rows = db.query(`SELECT m.channel_id, u.id, u.display_name, u.kind, u.avatar_id FROM channel_members m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id IN (SELECT value FROM json_each(?)) ORDER BY u.display_name COLLATE NOCASE, u.id`).all(JSON.stringify(dms)) as Array<UserBits & { channel_id: string }>;
  for (const id of dms) {
    const members = rows.filter((row) => row.channel_id === id);
    const others = members.filter((row) => row.id !== viewerId);
    result.set(id, (others.length ? others : members).map(authorOf));
  }
  return result;
}

const titleOf = (channel: Pick<ChannelRow, "kind" | "name">, people: readonly MessageAuthor[]) =>
  isDmKind(channel.kind) ? people.map((person) => person.name).join(", ") : channel.name ?? "";

/** How lists outside the channel list name a conversation (Threads, Mentions, search, D1540, D1541). */
export function channelBriefs(channels: readonly ChannelRow[], viewerId: string): Map<string, ChannelBrief> {
  const people = conversationPeople(channels, viewerId);
  return new Map(channels.map((channel) => {
    const list = people.get(channel.id) ?? [];
    return [channel.id, { id: channel.id, shortId: channel.short_id, kind: channel.kind, name: channel.name ?? "", title: titleOf(channel, list), href: channelHref(channel), people: list }];
  }));
}

/** Whether `userId` may use @channel here (D1538): a person posting in the web app; ≤ 30 members anyone, above managers and owners. */
export function mayMentionChannel(channel: ChannelRow, userId: string, level: ChannelLevel, viaKey: boolean) {
  const person = account(userId);
  if (viaKey || !person || person.kind !== "person" || !levelAtLeast(level, "post")) return false;
  return memberCount(channel.id) <= MESSAGE_LIMITS.channelMentionOpenMax || levelAtLeast(level, "manage");
}

const pinCountQuery = db.query(`SELECT COUNT(*) AS count FROM message_pins p JOIN messages m ON m.id = p.message_id AND m.deleted_at IS NULL WHERE p.channel_id = ?`);
/** A conversation's live pins (the Pins panel's list, capped as it is). */
const pinCountOf = (channelId: string) => Math.min(MESSAGE_LIMITS.pinsPerChannel, (pinCountQuery.get(channelId) as { count: number }).count);

export function channelView(channel: ChannelRow, userId: string, level = channelLevel(channel, userId)): ChannelView {
  const member = memberRow(channel.id, userId);
  const writer = canWriteContent(userId);
  const dm = isDmKind(channel.kind);
  const live = channel.archived_at === null;
  const people = conversationPeople([channel], userId).get(channel.id) ?? [];
  // MSG-E (D1584): whether the composer offers agents here, and why not.
  const agentsReason = agentAvailability(channel, userId, level);
  return {
    id: channel.id, shortId: channel.short_id, kind: channel.kind, name: channel.name ?? "", title: titleOf(channel, people), people, topic: channel.topic, href: channelHref(channel), revision: channel.revision,
    memberCount: memberCount(channel.id), pinCount: pinCountOf(channel.id), createdAt: channel.created_at, updatedAt: channel.updated_at, archivedAt: channel.archived_at,
    you: {
      level, role: dm ? null : member?.role ?? null,
      // An archived conversation is read-only (D1556): nothing below that writes is offered.
      canPost: live && levelAtLeast(level, "post"),
      // A DM has no name, topic, roles, or membership changes (D1537).
      canManage: live && !dm && writer && levelAtLeast(level, "manage"),
      canChangeRoles: live && !dm && writer && level === "owner",
      canAddPeople: live && !dm && writer && (channel.kind === "public" ? levelAtLeast(level, "post") : levelAtLeast(level, "manage")),
      canJoin: live && !dm && level === "read",
      canLeave: !dm && levelAtLeast(level, "post"),
      canClaimOwnership: live && !dm && member !== null && member.role !== "owner" && otherLiveOwners(channel.id, null) === 0 && ownershipClaimant(channel.id) === userId,
      lastReadSeq: member?.last_read_seq ?? null,
      canHide: dm && member !== null,
      canMentionChannel: live && mayMentionChannel(channel, userId, level, false),
      notify: member ? effectiveNotifyLevel(channel.kind, member.notify) : null,
      notifyIsDefault: member ? member.notify === "default" : true,
      muted: member?.muted === 1,
      starred: member?.starred === 1,
      canAttach: live && levelAtLeast(level, "post") && mayAttach(userId),
      canPin: live && levelAtLeast(level, "post"),
      canArchive: !dm && writer && levelAtLeast(level, "manage"),
      canDelete: !dm && writer && level === "owner",
      canConvertTo: !live || !writer ? [] : channel.kind === "group_dm" ? (member ? ["private"] : []) : dm ? [] : level === "owner" ? [channel.kind === "public" ? "private" : "public"] : [],
      canMentionAgents: agentsReason === null,
      agentsReason
    },
    // MSG-D (D1575): where this channel's messages are sent, for every reader (the banner).
    outgoing: { hosts: dm ? [] : outgoingHosts(channel.id) }
  };
}

type SummaryRow = ChannelRow & { role: MemberRole; last_read_seq: number; unread: number; mention_count: number; hidden: number; notify: string; muted: number; starred: number; opened_seq: number };

const SUMMARY_COLUMNS = `c.*, cm.role, cm.last_read_seq, cm.hidden, cm.notify, cm.muted, cm.starred, cm.opened_seq, ${UNREAD_SQL} AS unread, ${MENTION_COUNT_SQL} AS mention_count`;

const summariesOf = (rows: readonly SummaryRow[], userId: string): ChannelSummary[] => {
  const people = conversationPeople(rows, userId);
  return rows.map((row) => {
    const list = people.get(row.id) ?? [];
    return {
      id: row.id, shortId: row.short_id, kind: row.kind, name: row.name ?? "", topic: row.topic, href: channelHref(row), role: row.role, unread: row.unread === 1,
      mentionCount: row.mention_count, lastReadSeq: row.last_read_seq, revision: row.revision, title: titleOf(row, list), people: list, lastSeq: row.last_seq,
      activitySeq: Math.max(row.last_seq, row.opened_seq), notify: effectiveNotifyLevel(row.kind, row.notify), notifyIsDefault: row.notify === "default",
      muted: row.muted === 1, starred: row.starred === 1, archivedAt: row.archived_at
    };
  });
};

/**
 * One of the person's conversations as the bootstrap lists it, or null when they are not a member (or,
 * unless `includeHidden`, when they closed this DM).
 */
export function channelSummary(channelId: string, userId: string, options: { includeHidden?: boolean } = {}): ChannelSummary | null {
  const row = db.query(`SELECT ${SUMMARY_COLUMNS} FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId
    JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL WHERE c.id = $channelId AND c.deleted_at IS NULL`).get({ userId, channelId }) as SummaryRow | null;
  if (!row || (row.hidden === 1 && !options.includeHidden)) return null;
  return summariesOf([row], userId)[0]!;
}

/** The web app's start: my conversations (channels and DMs I have not closed, with my unread flag and count) and the event id to stream after. */
export function bootstrap(userId: string): BootstrapResponse {
  // Read first, so an event written while the list is built is streamed rather than lost.
  const after = lastEventId();
  const rows = db.query(`SELECT ${SUMMARY_COLUMNS} FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId
    JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND cm.hidden = 0 ORDER BY c.name, c.id`).all({ userId }) as SummaryRow[];
  // The upload size limit (review C): the composer refuses a larger file before sending any byte.
  return { channels: summariesOf(rows, userId), lastEventId: after, uploadLimitBytes: config.maxUploadBytes, threadsUnread: followedThreadsUnread(userId) };
}

/**
 * The Threads row's count (MSG-F): followed threads with unread replies, exactly the threads
 * `GET /threads` lists (followed, replies, a conversation the person can read now: membership, binned
 * and archived as that list treats them) whose unread count (`threadStates`) is above 0.
 */
export function followedThreadsUnread(userId: string): number {
  return (db.query(`SELECT COUNT(*) AS count FROM thread_follows tf JOIN messages r ON r.id = tf.root_id JOIN channels c ON c.id = r.channel_id
    WHERE tf.user_id = $userId AND tf.following = 1 AND ${readableChannelSql("c")} AND r.reply_count > 0
      AND EXISTS (SELECT 1 FROM messages x WHERE x.thread_root_id = tf.root_id AND ${REPLY_ACTIVITY_SQL("x")} > tf.last_read_seq AND x.deleted_at IS NULL
        AND x.author_kind = 'user' AND x.author_user_id IS NOT tf.user_id AND ${REPLY_COUNTS_SQL("x")})`).get({ userId }) as { count: number }).count;
}

/**
 * The sidebar badge's counts (D1536): the caller's own, counts only (T778). The bootstrap's rows and
 * expressions summed in SQL (no summaries built per poll), so the badge and the channel list never
 * disagree; mentions are the sum of each conversation's `mentionCount` (D1539).
 */
export function unreadCounts(userId: string): UnreadCounts {
  const row = db.query(`SELECT COALESCE(SUM(${UNREAD_SQL}), 0) AS unread, COALESCE(SUM(${MENTION_COUNT_SQL}), 0) AS mentions
    FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId
    JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND cm.hidden = 0`).get({ userId }) as { unread: number; mentions: number };
  return { unreadChannels: row.unread, mentions: row.mentions };
}

// ---------------------------------------------------------------- writes: plumbing

/** Runs a write in one transaction, then wakes the streams. */
export function write<T>(operation: (events: EventInput[]) => T): T {
  const events: EventInput[] = [];
  const result = db.transaction(() => {
    const value = operation(events);
    appendEvents(events, now());
    return value;
  })();
  if (events.length) wakeStreams();
  return result;
}

const nextSeqQuery = db.query("UPDATE message_seq SET value = value + 1 WHERE id = 1 RETURNING value");
export const nextSeq = () => (nextSeqQuery.get() as { value: number }).value;

/** A system message (joined, left, added, removed, renamed, pinned, archived, converted) on the timeline. */
export function systemMessage(channelId: string, system: StoredSystem, events: EventInput[], actorId: string | null) {
  const id = Bun.randomUUIDv7();
  const seq = nextSeq();
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, system_json, created_at) VALUES (?, ?, ?, 'system', NULL, ?, ?)")
    .run(id, seq, channelId, JSON.stringify(system), now());
  db.query("UPDATE channels SET last_seq = ? WHERE id = ?").run(seq, channelId);
  events.push({ channelId, type: "message.created", messageId: id, actorId });
  return id;
}

export const isUniqueViolation = (error: unknown) => error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

/**
 * DMs and group DMs have no name, topic or roles and fixed membership (D1537): a member asking for
 * any of that gets 403 with a clear code; anyone else still gets 404 from the usual check after this.
 */
function refuseDm(ref: string, userId: string, code: "DM_NO_NAME" | "DM_FIXED_MEMBERSHIP" | "DM_CANNOT_LEAVE") {
  const channel = channelRow(ref);
  if (!channel || !isDmKind(channel.kind) || channelLevel(channel, userId) === "none") return;
  const message = code === "DM_NO_NAME" ? "Direct messages have no name or topic"
    : code === "DM_CANNOT_LEAVE" ? "You cannot leave a direct message; close the conversation instead" : "The people in a direct message cannot change; start a new one";
  throw new MessagesError(403, code, message);
}

// ---------------------------------------------------------------- channels

export type ChannelInput = { name: string; kind?: "public" | "private"; topic?: string; memberIds?: string[] };

export function checkName(name: string) {
  if (!CHANNEL_NAME.test(name)) throw invalid("Use 1 to 80 lower-case letters, numbers, - and _", "INVALID_NAME");
}

export const nameTaken = (name: string, except?: string) =>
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
  refuseDm(ref, userId, "DM_NO_NAME");
  const { channel } = requireChannel(ref, userId, "manage");
  if (!canWriteContent(userId)) throw readOnly();
  refuseArchived(channel);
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

/**
 * Public channels to browse (people with the role admin, member, or viewer; never guests, T762). Keyset
 * by name. Archived ones are left out; `archived` lists instead the archived channels the person can
 * read (D1556: public ones, and private ones they are in; a guest only the ones they are in).
 */
export function browseChannels(userId: string, input: { q?: string; cursor?: string | null; limit?: number; archived?: boolean }): { channels: BrowseChannel[]; nextCursor: string | null } {
  const browser = mayBrowse(account(userId));
  if (!browser && !input.archived) throw new MessagesError(403, "NO_DIRECTORY", "Guests see only the channels they were added to");
  const limit = Math.max(1, Math.min(input.limit ?? MESSAGE_LIMITS.browsePage, MESSAGE_LIMITS.browsePage));
  const q = (input.q ?? "").trim().toLowerCase().slice(0, 100);
  const which = input.archived
    ? `c.archived_at IS NOT NULL AND c.kind IN ('public','private') AND (c.kind = 'private' OR $browser = 1 OR EXISTS (SELECT 1 FROM channel_members am WHERE am.channel_id = c.id AND am.user_id = $userId))`
    : "c.kind = 'public' AND c.archived_at IS NULL";
  const rows = db.query(`SELECT c.*, EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = $userId) AS joined,
      (SELECT COUNT(*) FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = c.id) AS members
    FROM channels c WHERE ${which} AND c.deleted_at IS NULL AND ${readableChannelSql("c")}
      AND ($cursor = '' OR c.name > $cursor) AND ($q = '' OR instr(c.name, $q) > 0 OR instr(lower(c.topic), $q) > 0)
    ORDER BY c.name LIMIT $limit`).all({ userId, browser: browser ? 1 : 0, cursor: input.cursor ?? "", q, limit: limit + 1 }) as Array<ChannelRow & { joined: number; members: number }>;
  const page = rows.slice(0, limit);
  return {
    channels: page.map((row) => ({
      id: row.id, shortId: row.short_id, name: row.name ?? "", topic: row.topic, href: channelHref(row), memberCount: row.members, joined: row.joined === 1,
      ...(input.archived ? { kind: row.kind, archivedAt: row.archived_at } : {})
    })),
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
  refuseDm(ref, userId, "DM_FIXED_MEMBERSHIP");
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
  refuseDm(ref, actorId, "DM_FIXED_MEMBERSHIP");
  const { channel, level } = requireChannel(ref, actorId, "post");
  refuseArchived(channel);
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
    // Members see who runs the channel now (review C): "Daniel is now the owner of this channel."
    systemMessage(channel.id, { type: "owner", actorId }, events, actorId);
    events.push({ channelId: channel.id, type: "member.changed", actorId, targetUserId: actorId });
    audit(actorId, null, "messages.owner_claimed", { channelId: channel.id });
  });
  return { member: memberView(channel.id, actorId)! };
}

export function removeMember(ref: string, actorId: string, targetId: string): { removed: true } {
  refuseDm(ref, actorId, targetId.toLowerCase() === actorId ? "DM_CANNOT_LEAVE" : "DM_FIXED_MEMBERSHIP");
  if (targetId.toLowerCase() === actorId) return leaveChannel(ref, actorId);
  const { channel, level } = requireChannel(ref, actorId, "manage");
  if (!canWriteContent(actorId)) throw readOnly();
  refuseArchived(channel);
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
  refuseDm(ref, actorId, "DM_FIXED_MEMBERSHIP");
  if (role === "owner" && targetId.toLowerCase() === actorId) {
    // A member taking ownership of a channel left without a live owner (members only: no admin bypass).
    const { channel, level } = requireChannel(ref, actorId, "post");
    refuseArchived(channel);
    if (level !== "owner") return claimOwnership(channel, actorId);
  }
  const { channel } = requireChannel(ref, actorId, "owner");
  if (!canWriteContent(actorId)) throw readOnly();
  refuseArchived(channel);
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
  refuseDm(ref, userId, "DM_FIXED_MEMBERSHIP");
  const { channel, level } = requireChannel(ref, userId);
  if (level === "read") refuseArchived(channel);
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
  refuseDm(ref, userId, "DM_CANNOT_LEAVE");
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

/**
 * `files`: checked and measured by files.ts `prepareFiles` before the call (D1553); `forward`: a
 * forward's snapshot (D1554). With either, the Markdown may be empty.
 */
export type PostInput = {
  markdown: string; blocks?: unknown; clientId?: string | null; threadRootId?: string | null; broadcast?: boolean; files?: readonly PreparedFile[]; forward?: StoredForward | null;
  /**
   * MSG-E (D1585): the session route of a message a person typed passes the agent decision here; it is
   * called inside the post's transaction once the message row exists, and its `launch` runs after the
   * commit. Keys, webhooks, forwards and edits never pass it, so they never start a run.
   */
  agentDecision?: AgentHook;
};

/** What the agent hook gets (inside the write) and gives back (agentRuns.ts `decideAgentRun`). */
export type AgentHook = (context: { channel: ChannelRow; level: ChannelLevel; userId: string; message: MessageRow; events: EventInput[] }) =>
  ({ started: true; messageId: string; launch: () => void } | { refused: AgentRefusalCode; window?: AgentLimitWindow }) | null;

/** Whether the text holds a web link (`has:link`, D1560). */
export const hasLink = (...texts: string[]) => texts.some((text) => /https?:\/\//i.test(text));

/** The checks a post makes before its files are read (the route reads them only for a conversation the person may post in). */
export function requirePostable(actor: Actor, ref: string) {
  const { channel } = requireChannel(ref, actor.userId, "post");
  refuseArchived(channel);
  return channel;
}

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
export const trimBody = (markdown: string) => markdown.trimEnd();

/**
 * The stored text projection (search, snippets, notifications): the text, then the card's words
 * without its button labels, and without a header that only repeats the text's first line (review
 * MSG-D C: snippets read "Deploy?… [Approve] [Reject]" and repeated the title).
 */
export function fallbackText(markdown: string, blocks: readonly MessageBlock[] | null) {
  const text = markdownToText(markdown);
  const same = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const firstLine = same(text.split("\n")[0] ?? "");
  const parts = [text, blocks ? blocksToText(blocks, { buttons: false, skipHeader: (header) => same(header) === firstLine || same(header) === same(text) }) : ""].filter(Boolean);
  return parts.join("\n\n").slice(0, 110_000);
}

const CLIENT_ID = /^[A-Za-z0-9_:.-]{1,64}$/;

/** Posts a message or a thread reply (D1510, D1522). Returns the stored message, whether it was a retry, and what the author should know about its mentions (D1538). */
export function postMessage(actor: Actor, ref: string, input: PostInput): PostResult & { duplicate: boolean } {
  const { channel, level } = requireChannel(ref, actor.userId, "post");
  refuseArchived(channel);
  const markdown = trimBody(input.markdown);
  const files = input.files ?? [];
  const forward = input.forward ?? null;
  if (!markdown.trim() && !files.length && !forward) throw invalid("Write a message first", "EMPTY");
  if (files.length > MESSAGE_LIMITS.filesPerMessage) throw invalid(`A message can have up to ${MESSAGE_LIMITS.filesPerMessage} files`, "TOO_MANY_FILES");
  if (files.length && !mayAttach(actor.userId)) throw new MessagesError(403, "UPLOAD_NOT_ALLOWED", "Your team role cannot attach files; you can still post text");
  if (markdown.length > MESSAGE_LIMITS.body) throw invalid(`Messages are at most ${MESSAGE_LIMITS.body} characters`, "TOO_LONG");
  let blocks: MessageBlock[] | null = null;
  if (input.blocks !== undefined && input.blocks !== null) {
    const parsed = parseMessageBlocks(input.blocks);
    if (!parsed.ok) throw invalid("Invalid blocks", "INVALID_BLOCKS", { details: parsed.issues });
    blocks = parsed.blocks.length ? parsed.blocks : null;
    // Buttons come back to the card's author as events, so only a key (which has a feed) may post them (D1570).
    if (!actor.keyId && hasButtons(blocks)) throw invalid("Only messages posted with a key can carry buttons", "INVALID_BLOCKS", { details: ["buttons need a key"] });
  }
  const clientId = input.clientId ?? null;
  if (clientId !== null && !CLIENT_ID.test(clientId)) throw invalid("clientId: 1 to 64 letters, numbers, and _ : . -", "INVALID");
  const existing = () => clientId === null ? null : db.query("SELECT * FROM messages WHERE author_user_id = ? AND client_id = ?").get(actor.userId, clientId) as MessageRow | null;
  // The id is unique per person, but a retry is a retry only from the surface that sent it (the web app,
  // or one key): another key or the web app naming the same id gets CLIENT_ID_REUSED, never that message.
  const repeat = (row: MessageRow) => {
    if (row.channel_id !== channel.id || row.via_key_id !== (actor.keyId ?? null)) throw new MessagesError(409, "CLIENT_ID_REUSED", "This clientId was used for another message");
    return { message: messageView(row, actor.userId, { previews: !actor.keyId }), duplicate: true, notInChannel: [], warnings: [] };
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
  let outcome: MentionOutcome = { added: [], direct: [], notInChannel: [], warnings: [] };
  let agent: ReturnType<AgentHook> = null;
  try {
    write((events) => {
      const seq = nextSeq();
      const at = now();
      // A forward's snapshot text is searchable where it was forwarded to (its readers see it there).
      const text = [fallbackText(markdown, blocks), forward ? forwardText(forward) : ""].filter(Boolean).join("\n\n").slice(0, 110_000);
      db.query(`INSERT INTO messages (id, seq, channel_id, thread_root_id, broadcast, author_kind, author_user_id, via_key_id, client_id, body_md, blocks_json, text_fallback, created_at, forward_json, has_link)
        VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, seq, channel.id, root?.id ?? null, broadcast ? 1 : 0, actor.userId, actor.keyId ?? null, clientId, markdown, blocks ? JSON.stringify(blocks) : null, text, at,
          forward ? JSON.stringify(forward) : null, hasLink(markdown, text, forward?.markdown ?? "") ? 1 : 0);
      indexMessage(seq, text, true);
      try {
        linkFiles(id, actor.userId, files);
      } catch (error) {
        throw fileError(error);
      }
      events.push({ channelId: channel.id, type: "message.created", messageId: id, actorId: actor.userId });
      outcome = storeMentions(channel, id, actor, level, markdown);
      if (root) {
        const current = db.query("SELECT reply_user_ids FROM messages WHERE id = ?").get(root.id) as { reply_user_ids: string };
        const repliers = [actor.userId, ...parseJsonArray(current.reply_user_ids).filter((user) => user !== actor.userId)].slice(0, MESSAGE_LIMITS.replyUsers);
        db.query("UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ?, reply_user_ids = ? WHERE id = ?").run(at, JSON.stringify(repliers), root.id);
        events.push({ channelId: channel.id, type: "thread.updated", messageId: root.id, actorId: actor.userId });
        // D1540: the root's author and every replier follow the thread; the replier has read it up to here.
        if (root.author_user_id) followUnlessUnfollowed(root.id, root.author_user_id);
        db.query(`INSERT INTO thread_follows (root_id, user_id, following, last_read_seq) VALUES (?, ?, 1, ?)
          ON CONFLICT (root_id, user_id) DO UPDATE SET following = 1, unfollowed = 0, last_read_seq = MAX(last_read_seq, excluded.last_read_seq)`).run(root.id, actor.userId, seq);
      }
      followMentioned(root?.id ?? id, outcome.direct);
      if (!root || broadcast) {
        db.query("UPDATE channels SET last_seq = ? WHERE id = ?").run(seq, channel.id);
        // Posting reads the channel up to here (Slack), on every device.
        if (db.query("UPDATE channel_members SET last_read_seq = ? WHERE channel_id = ? AND user_id = ? AND last_read_seq < ?").run(seq, channel.id, actor.userId, seq).changes) {
          events.push({ channelId: channel.id, type: "read.updated", actorId: actor.userId, targetUserId: actor.userId });
        }
      }
      const posted = { id, seq, channel_id: channel.id, thread_root_id: root?.id ?? null, broadcast: broadcast ? 1 : 0 };
      // Posting reads the conversation (or thread) for the author: their bell rows for it go (D1539).
      clearBell(actor.userId, root ? [`messages:t:${root.id}`, ...(broadcast ? [`messages:c:${channel.id}`] : [])] : [bellKey(posted)]);
      // A new message opens a closed DM again for everyone in it (D1537).
      const reopened = isDmKind(channel.kind)
        ? (db.query("UPDATE channel_members SET hidden = 0 WHERE channel_id = ? AND hidden = 1 RETURNING user_id").all(channel.id) as Array<{ user_id: string }>).map((row) => row.user_id)
        : [];
      notifyMessage({ channel, row: posted, authorId: actor.userId, mentions: outcome.added, fresh: true });
      // Badges move live (D1539): each person whose count or list changed gets their own summary.
      const others = isDmKind(channel.kind) ? (db.query("SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id <> ?").all(channel.id, actor.userId) as Array<{ user_id: string }>).map((row) => row.user_id) : [];
      for (const userId of new Set([...outcome.added.map((item) => item.userId), ...others, ...reopened])) {
        if (userId === actor.userId && !reopened.includes(userId)) continue;
        events.push({ channelId: channel.id, type: "read.updated", actorId: actor.userId, targetUserId: userId });
      }
      if (actor.keyId) audit(actor.userId, null, "messages.message_posted", { channelId: channel.id, messageId: id, ...(root ? { threadRootId: root.id } : {}) });
      // MSG-E (D1585): a person's own typed message only (never a key, a forward, or an edit).
      if (input.agentDecision && !actor.keyId && !forward) agent = input.agentDecision({ channel, level, userId: actor.userId, message: messageRow(id)!, events });
    });
  } catch (error) {
    // Two sends of one clientId at once: the second gets the first's message.
    const raced = isUniqueViolation(error) ? existing() : null;
    if (raced) return repeat(raced);
    throw error;
  }
  // After the commit (D1585): the run starts; the poster alone learns a refusal.
  const decided = agent as ReturnType<AgentHook>;
  if (decided && "launch" in decided) decided.launch();
  return {
    // A key's post answer carries no previews: key tools drop them (D1587; MSG-E fixes B6).
    message: messageView(messageRow(id)!, actor.userId, { previews: !actor.keyId }), duplicate: false, notInChannel: pickablePeople(actor.userId, outcome.notInChannel), warnings: outcome.warnings,
    ...(decided ? { agent: "launch" in decided ? { started: true as const, messageId: decided.messageId } : { refused: decided.refused, ...(decided.window ? { window: decided.window } : {}), ...(decided.retryAfterS ? { retryAfterS: decided.retryAfterS } : {}) } } : {})
  };
}

type MentionOutcome = {
  /** Mention rows this write added (who to notify). */
  added: Array<{ userId: string; kind: "user" | "channel" }>;
  /** Members mentioned by name (they follow the thread, D1540). */
  direct: string[];
  /** Mentioned people who are not members (filtered to people the author may see before it is returned). */
  notInChannel: string[];
  warnings: PostWarning[];
};

/**
 * Stores a message's mentions (D1538; call inside the write): members only, the author never; an
 * allowed `@channel` of this conversation adds every other live member as `channel`. On an edit the
 * rows follow the new text (removed mentions go, so counts drop) and `added` holds only the people
 * who were not mentioned before.
 */
function storeMentions(channel: ChannelRow, messageId: string, actor: Actor, level: ChannelLevel, markdown: string): MentionOutcome {
  const { userIds, channelIds } = extractMentions(markdown);
  const members = new Set((db.query("SELECT m.user_id FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = ?").all(channel.id) as Array<{ user_id: string }>).map((row) => row.user_id));
  const direct = userIds.filter((id) => id !== actor.userId && members.has(id));
  const notInChannel = userIds.filter((id) => id !== actor.userId && !members.has(id));
  const warnings: PostWarning[] = [];
  const next = new Map<string, "user" | "channel">(direct.map((id) => [id, "user"]));
  if (channelIds.includes(channel.id)) {
    if (mayMentionChannel(channel, actor.userId, level, Boolean(actor.keyId))) {
      for (const id of members) if (id !== actor.userId && !next.has(id)) next.set(id, "channel");
    } else {
      warnings.push({ code: "CHANNEL_MENTION_NOT_ALLOWED", message: actor.keyId ? "Keys and integrations cannot use @channel; it was left as text" : `Only managers can use @channel in conversations of more than ${MESSAGE_LIMITS.channelMentionOpenMax} people; it was left as text` });
    }
  }
  const before = new Map((db.query("SELECT user_id, kind FROM message_mentions WHERE message_id = ?").all(messageId) as Array<{ user_id: string; kind: "user" | "channel" }>).map((row) => [row.user_id, row.kind]));
  for (const id of before.keys()) if (!next.has(id)) db.query("DELETE FROM message_mentions WHERE message_id = ? AND user_id = ?").run(messageId, id);
  const added: MentionOutcome["added"] = [];
  for (const [id, kind] of next) {
    if (before.get(id) === kind) continue;
    db.query("INSERT INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, ?) ON CONFLICT (message_id, user_id) DO UPDATE SET kind = excluded.kind").run(messageId, id, kind);
    if (!before.has(id)) added.push({ userId: id, kind });
  }
  return { added, direct, notInChannel, warnings };
}

/**
 * Follows a thread for someone (D1540) unless they unfollowed it: a row left by reading the thread
 * without following it (reach.ts `markThreadRead`) becomes a follow, keeping its read position.
 */
const followQuery = db.query(`INSERT INTO thread_follows (root_id, user_id, following, last_read_seq) VALUES (?, ?, 1, 0)
  ON CONFLICT (root_id, user_id) DO UPDATE SET following = 1 WHERE following = 0 AND unfollowed = 0`);
export function followUnlessUnfollowed(rootId: string, userId: string) {
  followQuery.run(rootId, userId);
}

/** People mentioned by name follow the thread the mention is in (D1540); an earlier unfollow stands. */
function followMentioned(rootId: string, userIds: readonly string[]) {
  for (const id of userIds) followUnlessUnfollowed(rootId, id);
}

/**
 * Edits your own message (D1511): its Markdown or text; blocks stay as posted. Mentions follow the new
 * text; only new ones notify (D1538). `removeFileIds` takes some of its files off (D1553; adding files
 * is not an edit in this wave). A message with files or a forward may have no text.
 */
export function editMessage(userId: string, messageId: string, input: { markdown?: string; removeFileIds?: readonly string[] }): PostResult {
  const { message, level, channel } = requireMessage(messageId, userId);
  if (!levelAtLeast(level, "post")) throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
  if (message.author_kind !== "user" || message.author_user_id !== userId || message.deleted_at !== null) throw new MessagesError(403, "NOT_AUTHOR", "You can edit only your own messages");
  refuseArchived(channel);
  const markdown = trimBody(input.markdown ?? message.body_md);
  const removing = [...new Set((input.removeFileIds ?? []).map((id) => id.toLowerCase()))];
  if (markdown.length > MESSAGE_LIMITS.body) throw invalid(`Messages are at most ${MESSAGE_LIMITS.body} characters`, "TOO_LONG");
  let outcome: MentionOutcome = { added: [], direct: [], notInChannel: [], warnings: [] };
  if (markdown !== message.body_md || removing.length) {
    write((events) => {
      const removed = removing.length ? unlinkFiles(message.id, removing) : [];
      if (!markdown.trim() && fileCount(message.id) === 0 && !message.forward_json) throw invalid("Write a message first, or delete it", "EMPTY");
      if (markdown === message.body_md && !removed.length) return;
      const forward = parseForward(message.forward_json);
      const text = [fallbackText(markdown, parseBlocks(message.blocks_json)), forward ? forwardText(forward) : ""].filter(Boolean).join("\n\n").slice(0, 110_000);
      db.query("UPDATE messages SET body_md = ?, text_fallback = ?, has_link = ?, edited_at = ? WHERE id = ?").run(markdown, text, hasLink(markdown, text, forward?.markdown ?? "") ? 1 : 0, now(), message.id);
      if (markdown === message.body_md) {
        events.push({ channelId: message.channel_id, type: "message.updated", messageId: message.id, actorId: userId });
        return;
      }
      indexMessage(message.seq, text);
      events.push({ channelId: message.channel_id, type: "message.updated", messageId: message.id, actorId: userId });
      // Edits come from the person in the web app (keys cannot edit), so the person's @channel rule applies.
      outcome = storeMentions(channel, message.id, { userId }, level, markdown);
      followMentioned(message.thread_root_id ?? message.id, outcome.added.filter((item) => item.kind === "user").map((item) => item.userId));
      notifyMessage({ channel, row: message, authorId: userId, mentions: outcome.added, fresh: false });
      for (const item of outcome.added) events.push({ channelId: message.channel_id, type: "read.updated", actorId: userId, targetUserId: item.userId });
    });
  }
  return { message: messageView(messageRow(message.id)!, userId), notInChannel: pickablePeople(userId, outcome.notInChannel), warnings: outcome.warnings };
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
  const { message, level, channel } = requireMessage(messageId, userId);
  if (message.deleted_at !== null) throw notFound();
  // MSG-E (D1586): an agent's reply is the person's who ran it, for deleting (managers may too).
  const own = message.author_kind === "user" && (message.author_user_id === userId || (isAgentReply(message) && message.run_by_user_id === userId));
  if (own ? !levelAtLeast(level, "post") : !(levelAtLeast(level, "manage") && canWriteContent(userId))) {
    if (!levelAtLeast(level, "post")) throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
    throw new MessagesError(403, "NOT_AUTHOR", "You can delete only your own messages");
  }
  refuseArchived(channel);
  write((events) => {
    removeMessage(message, channel, userId, events);
    if (!own) audit(userId, null, "messages.message_deleted", { channelId: message.channel_id, messageId: message.id });
  });
  return { deleted: true };
}

/**
 * The delete itself (call inside a write): its files, pins, mentions and search entry go; it becomes a
 * tombstone while replies hang from it, else it is removed; a tombstone root whose last reply this was
 * goes too. Events for its readers are pushed to `events`.
 */
function removeMessage(original: MessageRow, channel: ChannelRow, userId: string, events: EventInput[]) {
  // MSG-E (D1585): a running answer this message started is cancelled and its "Thinking…" row goes; a
  // running answer deleted itself is cancelled. The row is read again (its reply count may have dropped).
  const removedReplies = cancelAgentForDeleted(original, userId, events);
  if (removedReplies.length && original.thread_root_id === null) recountThread(original.id);
  const message = removedReplies.length ? messageRow(original.id) ?? original : original;
  const channelId = message.channel_id;
  // Its files go with it (D1553): the links, so nobody reads them through it; the documents stay in their owner's Files.
  unlinkFiles(message.id);
  db.query("DELETE FROM message_pins WHERE message_id = ?").run(message.id);
  // Its mentions go with its text (badges drop, D1539), and so does its search entry (T775).
  const mentioned = (db.query("DELETE FROM message_mentions WHERE message_id = ? RETURNING user_id").all(message.id) as Array<{ user_id: string }>).map((row) => row.user_id);
  unindexMessage(message.seq);
  const dmOthers = isDmKind(channel.kind) ? (db.query("SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id <> ?").all(channelId, userId) as Array<{ user_id: string }>).map((row) => row.user_id) : [];
  for (const target of new Set([...mentioned, ...dmOthers])) events.push({ channelId, type: "read.updated", actorId: userId, targetUserId: target });
  if (message.reply_count > 0) {
    db.query("UPDATE messages SET body_md = '', blocks_json = NULL, text_fallback = '', forward_json = NULL, has_link = 0, system_json = CASE WHEN author_kind = 'system' THEN system_json ELSE NULL END, deleted_at = ? WHERE id = ?").run(now(), message.id);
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
}

/**
 * MSG-E (D1585): a message is being deleted (inside its write). A running answer it started is
 * cancelled (the run's abort) and its "Thinking…" row removed; a finished answer stays (a normal reply
 * by the agent). A running answer deleted itself is cancelled. Returns the ids of rows removed here.
 */
function cancelAgentForDeleted(message: MessageRow, actorId: string, events: EventInput[]): string[] {
  const ids = (row: MessageRow) => ({ channelId: row.channel_id, messageId: row.id, agentId: row.agent_id ?? null, runId: row.agent_run_id ?? null, runBy: row.run_by_user_id ?? null, deleted: true });
  if (isAgentReply(message)) {
    if (message.agent_state === "running" && message.agent_run_id) {
      cancelConversationRun(message.agent_run_id);
      audit(actorId, null, "messages.agent_run_cancelled", ids(message));
    }
    return [];
  }
  const pending = db.query(`SELECT m.* FROM message_agent_mentions mam JOIN messages m ON m.id = mam.reply_id
    WHERE mam.message_id = ? AND m.agent_state = 'running'`).get(message.id) as MessageRow | null;
  if (!pending) return [];
  if (pending.agent_run_id) cancelConversationRun(pending.agent_run_id);
  // Reactions and pins on the "Thinking…" row go with it (MSG-E closing: no orphaned rows).
  db.query("DELETE FROM reactions WHERE target_kind = 'message' AND target_id = ?").run(pending.id);
  db.query("DELETE FROM message_pins WHERE message_id = ?").run(pending.id);
  db.query("DELETE FROM messages WHERE id = ?").run(pending.id);
  events.push({ channelId: pending.channel_id, type: "message.deleted", messageId: pending.id, actorId });
  audit(actorId, null, "messages.agent_run_cancelled", ids(pending));
  return [pending.id];
}

/**
 * MSG-E fixes (A1, B5): an agent's unfinished reply goes for everyone (a cancel, the mentioning message
 * gone): the row is removed, its thread's counters are recounted (as before the mention), and a
 * tombstone root left with no reply goes too. Call inside a write; events for readers go to `events`.
 */
export function removeAgentPlaceholder(reply: MessageRow, actorId: string | null, events: EventInput[]) {
  const current = db.query("SELECT agent_state FROM messages WHERE id = ?").get(reply.id) as { agent_state: string | null } | null;
  if (!current || current.agent_state === null || current.agent_state === "done") return false;
  db.query("DELETE FROM reactions WHERE target_kind = 'message' AND target_id = ?").run(reply.id);
  db.query("DELETE FROM message_pins WHERE message_id = ?").run(reply.id);
  db.query("DELETE FROM messages WHERE id = ?").run(reply.id);
  events.push({ channelId: reply.channel_id, type: "message.deleted", messageId: reply.id, actorId });
  if (!reply.thread_root_id) return true;
  const remaining = recountThread(reply.thread_root_id);
  const root = messageRow(reply.thread_root_id);
  if (root && root.deleted_at !== null && remaining === 0) {
    db.query("DELETE FROM messages WHERE id = ?").run(root.id);
    events.push({ channelId: reply.channel_id, type: "message.deleted", messageId: root.id, actorId });
  } else if (root) {
    events.push({ channelId: reply.channel_id, type: "thread.updated", messageId: root.id, actorId });
  }
  return true;
}

/**
 * A file's owner withdrew it from a message through the generic attachments route (review C finding 4;
 * registered with the host registry, called inside that route's transaction after the link is gone).
 * Readers hear `message.updated`; a message that held only files and is now empty takes the normal
 * deleted state (a tombstone while it has replies, else removed, with the usual events). Works whatever
 * the owner's access to the conversation is now (they may always withdraw their own file, review M1).
 */
export function fileWithdrawn(messageId: string, _documentId: string, userId: string) {
  const message = messageRow(messageId);
  if (!message || message.deleted_at !== null) return;
  const channel = db.query("SELECT * FROM channels WHERE id = ?").get(message.channel_id) as ChannelRow | null;
  if (!channel) return;
  const events: EventInput[] = [];
  const empty = message.author_kind === "user" && !message.body_md.trim() && message.blocks_json === null && !message.forward_json && fileCount(message.id) === 0;
  if (empty) removeMessage(message, channel, userId, events);
  else events.push({ channelId: message.channel_id, type: "message.updated", messageId: message.id, actorId: userId });
  appendEvents(events, now());
  wakeStreams();
}
setMessageFileWithdrawn(fileWithdrawn);

export function readMessage(messageId: string, userId: string): { message: MessageView } {
  const { message } = requireMessage(messageId, userId);
  return { message: messageView(message, userId) };
}

const clampLimit = (limit: number | undefined) => Math.max(1, Math.min(Math.trunc(limit ?? MESSAGE_LIMITS.pageDefault) || MESSAGE_LIMITS.pageDefault, MESSAGE_LIMITS.pageMax));
const TIMELINE = "channel_id = $channelId AND (thread_root_id IS NULL OR broadcast = 1)";

/** A page of the channel's timeline (top-level messages and replies also sent to the channel), oldest first. */
export function timeline(ref: string, userId: string, input: { before?: number; after?: number; around?: number; limit?: number; previews?: boolean }): TimelinePage {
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
  return { messages: messageViews(rows, channel, userId, { previews: input.previews }), hasMoreBefore, hasMoreAfter };
}

/** A thread: its first message and a page of replies after `after` (a reply's id opens its thread). */
export function thread(messageId: string, userId: string, input: { after?: number; limit?: number; previews?: boolean }): ThreadPage {
  const { message, channel } = requireMessage(messageId, userId);
  const root = message.thread_root_id ? messageRow(message.thread_root_id) : message;
  if (!root) throw notFound();
  const limit = clampLimit(input.limit ?? MESSAGE_LIMITS.pageMax);
  const rows = db.query("SELECT * FROM messages WHERE thread_root_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(root.id, input.after ?? 0, limit + 1) as MessageRow[];
  const views = messageViews([root, ...rows.slice(0, limit)], channel, userId, { previews: input.previews });
  return { root: views[0]!, replies: views.slice(1), hasMore: rows.length > limit };
}

// ---------------------------------------------------------------- read state (the person's own, T768)

function readState(channelId: string, userId: string): Omit<ReadUpdatedData, "type" | "channelId" | "channel"> | null {
  const row = db.query(`SELECT cm.last_read_seq, cm.hidden, ${UNREAD_SQL} AS unread, ${MENTION_COUNT_SQL} AS mention_count FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
    WHERE cm.channel_id = ? AND cm.user_id = ?`).get(channelId, userId) as { last_read_seq: number; hidden: number; unread: number; mention_count: number } | null;
  return row ? { lastReadSeq: row.last_read_seq, unread: row.unread === 1, mentionCount: row.mention_count, hidden: row.hidden === 1 } : null;
}
export { readState };

/**
 * A `read.updated` frame's data for the person it is sent to (own state only, T768): their read
 * position, unread flag and badge count here, whether they closed it, their summary (absent while
 * closed) and, for a thread event, their follow and unread count in that thread.
 */
export function readUpdate(channelId: string, userId: string, rootId: string | null): ReadUpdatedData | null {
  const state = readState(channelId, userId);
  if (!state) return null;
  const channel = state.hidden ? null : channelSummary(channelId, userId);
  const thread = rootId ? threadStates(userId, [rootId]).get(rootId) ?? { following: false, unread: 0, lastReadSeq: 0 } : null;
  return {
    type: "read.updated", channelId, ...state, ...(channel ? { channel } : {}),
    ...(rootId && thread ? { threadRootId: rootId, following: thread.following, threadUnread: thread.unread } : {})
  };
}

function moveReadPosition(ref: string, userId: string, next: (current: number, max: number) => number) {
  const { channel } = requireChannel(ref, userId, "post");
  write((events) => {
    const member = memberRow(channel.id, userId)!;
    const max = (db.query("SELECT value FROM message_seq WHERE id = 1").get() as { value: number }).value;
    const value = Math.max(0, Math.min(next(member.last_read_seq, max), max));
    if (value === member.last_read_seq) return;
    db.query("UPDATE channel_members SET last_read_seq = ? WHERE channel_id = ? AND user_id = ?").run(value, channel.id, userId);
    // Reading the conversation reads its bell row (D1539).
    if (value > member.last_read_seq) clearBell(userId, [`messages:c:${channel.id}`]);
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
