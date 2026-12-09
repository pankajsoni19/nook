import { audit, changedRows, db, now } from "../db";
import {
  MESSAGE_LIMITS, isDmKind,
  type ChannelBrief, type ChannelView, type FollowedThread, type MentionHit, type MentionableResponse, type MentionablePerson, type MentionsPage, type MessageBrief, type MessageView,
  type SearchHit, type SearchPage, type ThreadsPage
} from "../../shared/messages";
import { account, channelRow, isUuid, levelAtLeast, mayBrowse, readableChannelSql, type ChannelRow } from "./access";
import { integrationIds, pickableBots, pickablePeople } from "./people";
import { clearBell } from "./notifications";
import { searchRows, type SearchRow } from "./search";
import { filesOf } from "./files";
import { parseSearch, resolveOperators } from "./operators";
import { webhookAuthors } from "./webhookState";
import { agentAuthors } from "./agentState";
import { mentionableAgents } from "./agentRuns";
import {
  authorOf, channelBriefs, channelView, invalid, keyNames, mayMentionChannel, MessagesError, messageRow, messageViews, notFound, requireChannel, requireMessage,
  REPLY_ACTIVITY_SQL, threadStates, usersById, write, type MessageRow, type UserBits
} from "./service";

/**
 * Messages, wave MSG-B (docs/plan/MESSAGES.md §7.2–7.6): DMs and group DMs (D1537), the mention list
 * (D1538), thread follows and the Threads and Mentions views (D1540), and message search (D1541). The
 * access predicate stays the one in access.ts: a DM is readable by its members only, so nobody else,
 * admins included, can tell it exists (T772).
 */

// ---------------------------------------------------------------- DMs and group DMs (D1537)

/** New DMs and group DMs a person may start per minute (T772). */
export const DM_CREATES_PER_MINUTE = 20;
const dmCreates = new Map<string, number[]>();
/** Charges one new conversation to `userId`; Retry-After seconds when over the limit, else 0. */
function dmCreateRetryAfter(userId: string, time = Date.now()) {
  const since = time - 60_000;
  if (dmCreates.size > 2000) for (const [key, stamps] of dmCreates) if ((stamps.at(-1) ?? 0) <= since) dmCreates.delete(key);
  const stamps = (dmCreates.get(userId) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= DM_CREATES_PER_MINUTE) {
    dmCreates.set(userId, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + 60_000 - time) / 1000));
  }
  stamps.push(time);
  dmCreates.set(userId, stamps);
  return 0;
}
/** Tests only. */
export const resetDmCreateLimit = () => { dmCreates.clear(); };

/**
 * Opens the conversation of the caller and `userIds` (0–8 others): the existing one for that exact set
 * of people, or a new one (`dm` for one or two people, `group_dm` for three to nine). People the caller
 * may not pick (people.ts) are refused like unknown ids. A new conversation shows in the others' lists
 * only once it has a message; opening one the caller closed shows it again for them.
 */
export function openDm(userId: string, userIds: readonly string[]): { channel: ChannelView; created: boolean } {
  const me = account(userId);
  if (!me || me.disabled_at !== null || me.kind !== "person") throw notFound();
  const others = [...new Set(userIds.map((id) => id.toLowerCase()))].filter((id) => id !== me.id);
  if (others.length > MESSAGE_LIMITS.dmOthersMax) throw invalid(`A conversation has at most ${MESSAGE_LIMITS.dmOthersMax + 1} people`, "TOO_MANY_PEOPLE");
  if (others.some((id) => !isUuid(id))) throw invalid("One of the people was not found", "UNKNOWN_USER");
  // A bot (D1573): one integration, alone with an admin or member, in a 1:1 DM; never in a group.
  const bots = integrationIds(others);
  if (bots.size) {
    // The right first (review MSG-D L9): a caller who may not DM these bots (a guest, a viewer, a retired
    // bot) gets the uniform UNKNOWN_USER, so the answer never tells whether an id is an integration.
    if (pickableBots(me.id, [...bots]).length !== bots.size) throw invalid("One of the people was not found", "UNKNOWN_USER");
    if (others.length !== 1) throw invalid("A bot can be in a direct message with one person only", "BOT_DM_ONE_TO_ONE");
    if (pickableBots(me.id, others).length !== 1) throw invalid("One of the people was not found", "UNKNOWN_USER");
  } else if (pickablePeople(me.id, others).length !== others.length) {
    throw invalid("One of the people was not found", "UNKNOWN_USER");
  }
  const members = [me.id, ...others].sort();
  const key = members.join(",");
  const find = () => db.query("SELECT * FROM channels WHERE dm_key = ?").get(key) as ChannelRow | null;
  let created = false;
  const open = () => write((events) => {
    const existing = find();
    if (existing) {
      // Re-opening a closed one puts it back where it was just opened (`activitySeq`, D1562).
      if (changedRows(db.query("UPDATE channel_members SET hidden = 0, opened_seq = (SELECT value FROM message_seq WHERE id = 1) WHERE channel_id = ? AND user_id = ? AND hidden = 1"), existing.id, me.id)) {
        events.push({ channelId: existing.id, type: "read.updated", actorId: me.id, targetUserId: me.id });
      }
      return existing.id;
    }
    // New conversations only (re-opening one is never limited): each notifies nobody yet, but costs rows.
    const wait = dmCreateRetryAfter(me.id);
    if (wait) throw new MessagesError(429, "RATE_LIMITED", "Slow down a little.", { retryAfter: wait });
    const id = Bun.randomUUIDv7();
    const at = now();
    db.query("INSERT INTO channels (id, kind, name, topic, created_by, dm_key, created_at, updated_at) VALUES (?, ?, NULL, '', ?, ?, ?, ?)")
      .run(id, members.length <= 2 ? "dm" : "group_dm", me.id, key, at, at);
    // The opener's `opened_seq` keeps a new, empty DM in its place in their list after a reload (D1562).
    const insert = db.query("INSERT INTO channel_members (channel_id, user_id, role, last_read_seq, added_by, joined_at, hidden, opened_seq) VALUES (?, ?, 'member', 0, ?, ?, ?, ?)");
    const openedSeq = (db.query("SELECT value FROM message_seq WHERE id = 1").get() as { value: number }).value;
    for (const member of members) insert.run(id, member, me.id, at, member === me.id ? 0 : 1, member === me.id ? openedSeq : 0);
    // The opener's own frame only (it carries their summary): nobody else hears of it before a message (T772).
    events.push({ channelId: id, type: "read.updated", actorId: me.id, targetUserId: me.id });
    // Ids only; who is in it stays in the conversation (D1526's "ids only" rule).
    audit(me.id, null, "messages.dm_opened", { channelId: id, people: members.length, ...(bots.size ? { bot: true } : {}) });
    created = true;
    return id;
  });
  let id: string;
  try {
    id = open();
  } catch (error) {
    // Two opens of one set at once: the unique key keeps one; the loser opens it.
    if (!(error instanceof Error && /UNIQUE constraint failed/i.test(error.message))) throw error;
    created = false;
    id = open();
  }
  const channel = channelRow(id)!;
  if (channel.deleted_at !== null) throw new MessagesError(409, "DM_UNAVAILABLE", "This conversation is in the Bin");
  return { channel: channelView(channel, me.id), created };
}

/** "Close conversation" (D1537): hides a DM or group DM from the caller's own list until its next message. */
export function hideConversation(ref: string, userId: string): { hidden: true } {
  const { channel } = requireChannel(ref, userId, "post");
  if (!isDmKind(channel.kind)) throw invalid("Only direct messages can be closed; leave a channel instead", "NOT_A_DM");
  write((events) => {
    if (changedRows(db.query("UPDATE channel_members SET hidden = 1 WHERE channel_id = ? AND user_id = ? AND hidden = 0"), channel.id, userId)) {
      events.push({ channelId: channel.id, type: "read.updated", actorId: userId, targetUserId: userId });
    }
  });
  return { hidden: true };
}

// ---------------------------------------------------------------- the mention list (D1538)

/**
 * `GET /channels/:ref/mentionable?q=`: the conversation's members (people only) first, then, in a
 * public channel and for callers who may browse it (never guests, T776), other people who could read
 * it (`member: false`: mentioning them notifies nobody until they are added). At most 20.
 */
export function mentionable(ref: string, userId: string, q: string): MentionableResponse {
  const { channel, level } = requireChannel(ref, userId);
  const text = q.trim().toLowerCase().slice(0, 40);
  const limit = MESSAGE_LIMITS.pickerMax;
  const order = "ORDER BY CASE WHEN $q <> '' AND substr(lower(u.display_name), 1, length($q)) = $q THEN 0 ELSE 1 END, u.display_name COLLATE NOCASE, u.id";
  const members = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id FROM channel_members m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = $channelId AND u.disabled_at IS NULL AND u.kind = 'person' AND ($q = '' OR instr(lower(u.display_name), $q) > 0) ${order} LIMIT ${limit}`)
    .all({ channelId: channel.id, q: text }) as UserBits[];
  const people: MentionablePerson[] = members.map((row) => ({ ...authorOf(row), member: true }));
  if (channel.kind === "public" && mayBrowse(account(userId)) && people.length < limit) {
    const others = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id FROM users u
      WHERE u.disabled_at IS NULL AND u.kind = 'person' AND u.role IN ('admin','member','viewer')
        AND NOT EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = $channelId AND m.user_id = u.id)
        AND ($q = '' OR instr(lower(u.display_name), $q) > 0) ${order} LIMIT ${limit - people.length}`).all({ channelId: channel.id, q: text }) as UserBits[];
    people.push(...others.map((row) => ({ ...authorOf(row), member: false })));
  }
  // MSG-E (D1584): the agents the caller may use, where they may mention agents ([] elsewhere).
  return { people, canMentionChannel: mayMentionChannel(channel, userId, level, false), agents: mentionableAgents(channel, userId, level, text) };
}

// ---------------------------------------------------------------- thread follows (D1540)

/** The thread's first message for any message of it (404 when unreadable; system messages have no thread). */
function threadRoot(messageId: string, userId: string) {
  const { message, channel, level } = requireMessage(messageId, userId);
  const root = message.thread_root_id ? messageRow(message.thread_root_id) : message;
  if (!root) throw notFound();
  if (root.author_kind === "system") throw invalid("System messages have no threads", "THREAD_NOT_ALLOWED");
  return { root, channel, level };
}

/**
 * The read position for "read up to `seq`" (D1595): a reader who has read to the thread's last reply
 * has read its latest activity too (an agent's answer that finished after it got its place); a reader
 * who stopped earlier keeps exactly what they read. Never above the thread's latest activity.
 */
function threadReadValue(rootId: string, rootSeq: number, seq: number, rendered?: number) {
  const row = db.query(`SELECT MAX(seq) AS last, MAX(${REPLY_ACTIVITY_SQL("m")}) AS activity FROM messages m WHERE m.thread_root_id = ?`).get(rootId) as { last: number | null; activity: number | null };
  const last = row.last ?? rootSeq;
  const activity = Math.max(row.activity ?? rootSeq, last);
  return readValueWithin(seq >= last ? activity : seq, seq, rendered);
}

/**
 * MSG-G (review L2, T813): the position a thread read stores when the reader says the highest activity
 * mark it rendered (`rendered`): at most that, so an answer that finished after the reader's screen
 * drew the thread (inside its one-second read timer) stays unread. Clamped: never above what the rule
 * without it gives (`value`: at most the thread's real latest activity), never below the `seq` read.
 * Without `rendered` (an older client, a key): `value`, as before.
 */
export function readValueWithin(value: number, seq: number, rendered?: number) {
  return rendered === undefined ? value : Math.min(value, Math.max(seq, rendered));
}

export type ThreadState = { threadRootId: string; following: boolean; threadUnread: number; lastReadSeq: number };

function threadState(rootId: string, userId: string): ThreadState {
  const state = threadStates(userId, [rootId]).get(rootId);
  return { threadRootId: rootId, following: state?.following ?? false, threadUnread: state?.unread ?? 0, lastReadSeq: state?.lastReadSeq ?? 0 };
}

/** `PUT|DELETE /messages/:id/follow`: anyone who can read the thread may follow or unfollow it. Following starts with the replies so far read. */
export function setFollow(messageId: string, userId: string, on: boolean): ThreadState {
  const { root, channel, level } = threadRoot(messageId, userId);
  write((events) => {
    const latest = threadReadValue(root.id, root.seq, Number.MAX_SAFE_INTEGER);
    // An unfollow is remembered (following = 0), so a later mention does not quietly follow again.
    db.query(`INSERT INTO thread_follows (root_id, user_id, following, unfollowed, last_read_seq) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (root_id, user_id) DO UPDATE SET following = excluded.following, unfollowed = excluded.unfollowed,
        last_read_seq = CASE WHEN excluded.following = 1 THEN MAX(last_read_seq, excluded.last_read_seq) ELSE last_read_seq END`)
      .run(root.id, userId, on ? 1 : 0, on ? 0 : 1, latest);
    if (levelAtLeast(level, "post")) events.push({ channelId: channel.id, type: "read.updated", messageId: root.id, actorId: userId, targetUserId: userId });
  });
  return threadState(root.id, userId);
}

/**
 * `POST /messages/:id/thread/read {seq}`: the caller's thread read position, forward only; reading a
 * thread reads its bell row. Someone who does not follow the thread gets a row too (`following = 0`)
 * holding the position, so a mention in a reply (an @channel, or an edit adding them) stops counting
 * and its mail resolves to skipped once they read the thread.
 */
export function markThreadRead(messageId: string, userId: string, seq: number, rendered?: number): ThreadState {
  const { root, channel, level } = threadRoot(messageId, userId);
  write((events) => {
    const value = threadReadValue(root.id, root.seq, seq, rendered);
    const changed = changedRows(db.query(`INSERT INTO thread_follows (root_id, user_id, following, last_read_seq) VALUES (?, ?, 0, ?)
      ON CONFLICT (root_id, user_id) DO UPDATE SET last_read_seq = excluded.last_read_seq WHERE last_read_seq < excluded.last_read_seq`), root.id, userId, value);
    clearBell(userId, [`messages:t:${root.id}`]);
    if (changed && levelAtLeast(level, "post")) events.push({ channelId: channel.id, type: "read.updated", messageId: root.id, actorId: userId, targetUserId: userId });
  });
  return threadState(root.id, userId);
}

// ---------------------------------------------------------------- Threads and Mentions views (D1540)

const THREAD_CURSOR = /^(\d{4}-\d{2}-\d{2}T[0-9:.]{8,16}Z)~([0-9a-f-]{36})$/;

function briefsFor(rows: readonly MessageRow[], userId: string) {
  const ids = [...new Set(rows.map((row) => row.channel_id))];
  const channels = ids.length ? db.query("SELECT * FROM channels WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as ChannelRow[] : [];
  return { channels: new Map(channels.map((channel) => [channel.id, channel])), briefs: channelBriefs(channels, userId) };
}

/**
 * `GET /threads?cursor=`: threads (messages with replies) the caller follows in conversations they can
 * read now, newest activity first, each with its latest replies and the caller's unread count.
 */
export function followedThreads(userId: string, cursor: string | null): ThreadsPage {
  const parsed = cursor ? THREAD_CURSOR.exec(cursor) : null;
  if (cursor && !parsed) throw invalid("Invalid cursor", "INVALID_CURSOR");
  const limit = MESSAGE_LIMITS.threadsPage;
  const rows = db.query(`SELECT r.*, COALESCE(r.last_reply_at, r.created_at) AS activity FROM thread_follows tf JOIN messages r ON r.id = tf.root_id JOIN channels c ON c.id = r.channel_id
    WHERE tf.user_id = $userId AND tf.following = 1 AND ${readableChannelSql("c")} AND r.reply_count > 0
      AND ($at = '' OR COALESCE(r.last_reply_at, r.created_at) < $at OR (COALESCE(r.last_reply_at, r.created_at) = $at AND r.id < $id))
    ORDER BY activity DESC, r.id DESC LIMIT $limit`).all({ userId, at: parsed?.[1] ?? "", id: parsed?.[2] ?? "", limit: limit + 1 }) as Array<MessageRow & { activity: string }>;
  const page = rows.slice(0, limit);
  const { channels, briefs } = briefsFor(page, userId);
  // Every thread's latest replies in one query, and the views built once per conversation (no query per thread).
  const replies = page.length ? db.query(`SELECT * FROM (SELECT m.*, ROW_NUMBER() OVER (PARTITION BY m.thread_root_id ORDER BY m.seq DESC) AS rank
      FROM messages m WHERE m.thread_root_id IN (SELECT value FROM json_each(?))) WHERE rank <= ? ORDER BY seq`)
    .all(JSON.stringify(page.map((root) => root.id)), MESSAGE_LIMITS.latestReplies) as Array<MessageRow & { rank: number }> : [];
  const views = new Map<string, MessageView>();
  for (const channel of channels.values()) {
    const own = [...page, ...replies].filter((row) => row.channel_id === channel.id);
    for (const view of messageViews(own, channel, userId)) views.set(view.id, view);
  }
  const threads: FollowedThread[] = page.map((root) => {
    const view = views.get(root.id)!;
    return {
      root: view, latestReplies: replies.filter((reply) => reply.thread_root_id === root.id).map((reply) => views.get(reply.id)!),
      unread: view.threadUnread ?? 0, channel: briefs.get(root.channel_id)!
    };
  });
  const last = page.at(-1);
  return { threads, nextCursor: rows.length > limit && last ? `${last.activity}~${last.id}` : null };
}

/** `GET /mentions?cursor=`: messages that mention the caller (directly or by @channel), newest first, in conversations they can read now. */
export function mentionsOf(userId: string, cursor: string | null): MentionsPage {
  if (cursor && !/^\d{1,15}$/.test(cursor)) throw invalid("Invalid cursor", "INVALID_CURSOR");
  const limit = MESSAGE_LIMITS.mentionsPage;
  // (Mentions in archived conversations are still listed: archived is read-only, not hidden, D1556.)
  const rows = db.query(`SELECT m.* FROM message_mentions mm JOIN messages m ON m.id = mm.message_id JOIN channels c ON c.id = m.channel_id
    WHERE mm.user_id = $userId AND m.deleted_at IS NULL AND ${readableChannelSql("c")} AND ($before IS NULL OR m.seq < $before)
    ORDER BY m.seq DESC LIMIT $limit`).all({ userId, before: cursor ? Number(cursor) : null, limit: limit + 1 }) as MessageRow[];
  const page = rows.slice(0, limit);
  const { channels, briefs } = briefsFor(page, userId);
  // One view build per conversation of the page (previews resolved together), not one per message.
  const byChannel = new Map<string, MessageRow[]>();
  for (const row of page) byChannel.set(row.channel_id, [...(byChannel.get(row.channel_id) ?? []), row]);
  const views = new Map<string, MessageView>();
  for (const [channelId, rowsOfChannel] of byChannel) for (const view of messageViews(rowsOfChannel, channels.get(channelId)!, userId)) views.set(view.id, view);
  const mentions: MentionHit[] = page.map((row) => ({ message: views.get(row.id)!, channel: briefs.get(row.channel_id)! }));
  return { mentions, nextCursor: rows.length > limit ? String(page.at(-1)!.seq) : null };
}

// ---------------------------------------------------------------- search (D1541)

/** Search hits as the caller sees them: a brief of each message, its snippet, and its conversation. */
export function searchHits(rows: readonly SearchRow[], userId: string): SearchHit[] {
  if (!rows.length) return [];
  const messages = db.query("SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(rows.map((row) => row.id))) as MessageRow[];
  const byId = new Map(messages.map((row) => [row.id, row]));
  const { channels, briefs } = briefsFor(messages, userId);
  const authors = usersById(messages.flatMap((row) => row.author_user_id ? [row.author_user_id] : []));
  const keys = keyNames(messages.flatMap((row) => row.via_key_id ? [row.via_key_id] : []));
  // The hits' files (review C B4): a file-only message has no words, so its hit shows what it carries.
  // Hits are readable rows only (searchRows' access predicate); a file in its owner's Bin is left out.
  const files = filesOf(messages.map((row) => row.id));
  const hooks = webhookAuthors(messages);
  const agents = agentAuthors(messages);
  return rows.flatMap((hit) => {
    const row = byId.get(hit.id);
    const channel = row ? channels.get(row.channel_id) : undefined;
    if (!row || !channel) return [];
    const author = row.author_user_id ? authors.get(row.author_user_id) ?? null : hooks.get(row.id) ?? agents.get(row.id) ?? null;
    const brief: MessageBrief = {
      id: row.id, seq: row.seq, channelId: row.channel_id, threadRootId: row.thread_root_id, author,
      via: row.via_key_id && author?.kind === "person" ? keys.get(row.via_key_id) ?? "API key" : null,
      createdAt: row.created_at, editedAt: row.edited_at, href: messageViews([row], channel, userId, { previews: false })[0]!.href
    };
    const live = (files.get(row.id) ?? []).filter((file) => !file.removed && file.name);
    return [{ message: brief, snippet: hit.snippet, channel: briefs.get(channel.id)! as ChannelBrief,
      ...(live.length ? { files: { items: live.slice(0, 3).map((file) => ({ name: file.name!, previewKind: file.previewKind })), count: live.length } } : {}) }];
  });
}

/**
 * `GET /search?q=&channel=&from=&cursor=&limit=`: what the caller can read, newest first. `q` may hold
 * operators (operators.ts, D1560); `channel=` and `from=` keep working beside them.
 */
export function searchMessages(userId: string, input: { q: string; channel?: string | null; from?: string | null; cursor?: string | null; limit?: number }): SearchPage {
  const q = input.q.trim();
  if (q.length > 200) throw invalid("Search for at most 200 characters", "INVALID");
  if (input.cursor && !/^\d{1,15}$/.test(input.cursor)) throw invalid("Invalid cursor", "INVALID_CURSOR");
  const channel = input.channel ? requireChannel(input.channel, userId).channel : null;
  const parsed = parseSearch(q);
  const { rows, next } = searchRows({
    userId, q: parsed.words, channelId: channel?.id ?? null, fromUserId: input.from ?? null, before: input.cursor ? Number(input.cursor) : null,
    limit: Math.max(1, Math.min(input.limit ?? MESSAGE_LIMITS.searchPage, MESSAGE_LIMITS.searchMax)),
    operators: parsed.any ? resolveOperators(userId, parsed) : undefined
  });
  // A page may hold fewer hits than asked and still have a cursor (search.ts: the candidates ran out first).
  return { hits: searchHits(rows, userId), nextCursor: next === null ? null : String(next) };
}
