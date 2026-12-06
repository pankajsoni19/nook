import { db } from "../db";
import { isShortId } from "../../shared/friendlyUrls";
import { CHANNEL_LEVEL_RANK, type ChannelKind, type ChannelLevel, type MemberRole } from "../../shared/messages";

/**
 * Who may read and do what in a channel: the one predicate of the Messages module (docs/plan/MESSAGES.md
 * §5.1, D1508, T760–T762). Every route, tool, stream frame, reaction, search hit, and key grant asks here.
 *
 * - A channel is readable when it is live (not in the Bin) and the person is not blocked, and either they
 *   have a `channel_members` row, or the channel is public and they are a person (not an integration)
 *   with the role admin, member, or viewer. Guests and integrations read only channels they were added
 *   to by name. There is no admin bypass: an admin outside a private channel is NOT_FOUND everywhere.
 * - `channelLevel`: `none` → `read` (a public channel one could join) → `post` (a member) → `manage`
 *   (channel role manager) → `owner`. The team role is a ceiling the callers apply on top (managing and
 *   creating need `content.write`, D71); posting needs only membership (viewers and guests post where
 *   they are members, D1508).
 * - Keys reach only channels their owner is a member of (`memberChannelSql`), never ones they could join.
 */

export type ChannelRow = {
  id: string; short_id: string; kind: ChannelKind; name: string | null; topic: string; created_by: string | null; last_seq: number; revision: number;
  archived_at: string | null; created_at: string; updated_at: string; deleted_at: string | null; deleted_by: string | null; purge_after: string | null; purge_started_at: string | null;
};

export type MemberRow = { channel_id: string; user_id: string; role: MemberRole; last_read_seq: number; notify: string; muted: number; added_by: string | null; joined_at: string; hidden: number; starred: number; opened_seq: number };

export type Account = { id: string; role: "admin" | "member" | "viewer" | "guest"; kind: "person" | "service"; disabled_at: string | null; display_name: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value.toLowerCase());

const accountQuery = db.query("SELECT id, role, kind, disabled_at, display_name FROM users WHERE id = ?");
const memberQuery = db.query("SELECT * FROM channel_members WHERE channel_id = ? AND user_id = ?");

/** The account as it is now (never cached, T79), or null. */
export const account = (userId: string): Account | null => isUuid(userId) ? accountQuery.get(userId.toLowerCase()) as Account | null : null;

export const memberRow = (channelId: string, userId: string): MemberRow | null => memberQuery.get(channelId, userId) as MemberRow | null;

/**
 * A channel by id, short id, or friendly segment (`general-k7f3q2ab01`), live or not; null for anything
 * else (a malformed reference is as unknown as a missing one, T5).
 */
export function channelRow(ref: string): ChannelRow | null {
  if (typeof ref !== "string" || ref.length > 200) return null;
  const value = ref.trim().toLowerCase();
  if (UUID.test(value)) return db.query("SELECT * FROM channels WHERE id = ?").get(value) as ChannelRow | null;
  const tail = value.includes("-") ? value.slice(value.lastIndexOf("-") + 1) : value;
  if (isShortId(tail)) return db.query("SELECT * FROM channels WHERE short_id = ?").get(tail) as ChannelRow | null;
  return null;
}

/** Whether a public channel is open to this account without being added (a person: admin, member, or viewer). */
export const mayBrowse = (user: Pick<Account, "kind" | "role" | "disabled_at"> | null) =>
  user !== null && user.disabled_at === null && user.kind === "person" && (user.role === "admin" || user.role === "member" || user.role === "viewer");

/** What `userId` may do in `channel` now (D1508). */
export function channelLevel(channel: ChannelRow | null, userId: string): ChannelLevel {
  if (!channel || channel.deleted_at !== null) return "none";
  const user = account(userId);
  if (!user || user.disabled_at !== null) return "none";
  const member = memberRow(channel.id, user.id);
  if (member) return member.role === "owner" ? "owner" : member.role === "manager" ? "manage" : "post";
  return channel.kind === "public" && mayBrowse(user) ? "read" : "none";
}

export const levelAtLeast = (level: ChannelLevel, needed: ChannelLevel) => CHANNEL_LEVEL_RANK[level] >= CHANNEL_LEVEL_RANK[needed];

/**
 * The same rule in SQL, for lists (alias `c` by default; binds `$userId`): channels the person can read.
 * Kept beside `channelLevel` so both change together (tests/messages.test.ts compares them).
 */
export function readableChannelSql(alias = "c") {
  return `(${alias}.deleted_at IS NULL AND EXISTS (SELECT 1 FROM users ru WHERE ru.id = $userId AND ru.disabled_at IS NULL AND (
    EXISTS (SELECT 1 FROM channel_members rm WHERE rm.channel_id = ${alias}.id AND rm.user_id = ru.id)
    OR (${alias}.kind = 'public' AND ru.kind = 'person' AND ru.role IN ('admin','member','viewer')))))`;
}

/** Channels the person is a live member of (alias `c`; binds `$userId`): what keys and the stream reach. */
export function memberChannelSql(alias = "c") {
  return `(${alias}.deleted_at IS NULL AND EXISTS (SELECT 1 FROM users mu WHERE mu.id = $userId AND mu.disabled_at IS NULL)
    AND EXISTS (SELECT 1 FROM channel_members mm WHERE mm.channel_id = ${alias}.id AND mm.user_id = $userId))`;
}

/** Whether `userId` is a live member of a live channel (keys, the stream, reactions). */
export function isLiveMember(channelId: string, userId: string) {
  return levelAtLeast(channelLevel(db.query("SELECT * FROM channels WHERE id = ?").get(channelId) as ChannelRow | null, userId), "post");
}

/** For key grants (server/apiKeys.ts): a channel the holder is a member of now. Posting needs only membership. */
export function channelReachableForKey(userId: string, channelId: string) {
  return isUuid(channelId) && isLiveMember(channelId.toLowerCase(), userId);
}

/** For key grants and the key picker: the channel's name when the holder is a member, else null. */
export function channelNameForKey(userId: string, channelId: string): string | null {
  if (!channelReachableForKey(userId, channelId)) return null;
  const row = db.query("SELECT name FROM channels WHERE id = ?").get(channelId.toLowerCase()) as { name: string | null } | null;
  if (!row) return null;
  return row.name !== null ? `#${row.name}` : dmLabel(channelId.toLowerCase(), userId);
}

/** "DM: Asha, Bo" as the holder sees one of their own DMs (the other members' names; yourself in a DM with yourself). */
function dmLabel(channelId: string, userId: string) {
  const names = (db.query(`SELECT u.id, u.display_name FROM channel_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ? ORDER BY u.display_name COLLATE NOCASE, u.id`)
    .all(channelId) as Array<{ id: string; display_name: string }>);
  const others = names.filter((row) => row.id !== userId);
  return `DM: ${(others.length ? others : names).map((row) => row.display_name).join(", ")}`;
}

/**
 * The person's own DMs and group DMs for their key picker (D1537): a key reaches a DM only when its
 * grant names it, so the picker offers them by name. Never for integrations' keys: an integration's key
 * reaches its own DMs through a grant for every conversation (D1573), never by name.
 */
export function memberDmsForPicker(userId: string, limit = 200) {
  // A conversation someone else opened with you shows once it has a message (T772), as in your list.
  const rows = db.query(`SELECT c.id FROM channels c WHERE ${memberChannelSql("c")} AND c.kind IN ('dm','group_dm')
      AND (c.last_seq > 0 OR EXISTS (SELECT 1 FROM channel_members hm WHERE hm.channel_id = c.id AND hm.user_id = $userId AND hm.hidden = 0))
    ORDER BY c.last_seq DESC LIMIT ${Math.max(1, Math.min(limit, 200))}`)
    .all({ userId }) as Array<{ id: string }>;
  return rows.map((row) => ({ id: row.id, name: dmLabel(row.id, userId) }));
}

/**
 * Whether a key's reach covers a channel (D1537): a grant for every channel covers channels, not DMs;
 * a DM or group DM is reached only when the grant names it. `named`: the grant's named channel ids.
 * MSG-D (D1573): an integration's key with a grant for every conversation also reaches the
 * integration's own 1:1 DMs (people DM a bot to be read by it); a person's key still needs the DM named.
 */
export const keyReachesKind = (kind: ChannelKind, reach: "all" | ReadonlySet<string>, channelId: string, ownerKind: "person" | "service" = "person") =>
  reach === "all" ? (kind !== "dm" && kind !== "group_dm") || (kind === "dm" && ownerKind === "service") : reach.has(channelId);

/** The owner kind of a key's holder (`service` for an integration), for `keyReachesKind`. */
export const ownerKindOf = (userId: string): "person" | "service" => account(userId)?.kind === "service" ? "service" : "person";

/** The channels a person (or integration) is a member of, by name, for the key pickers. */
export function memberChannelsForPicker(userId: string, limit = 500) {
  return db.query(`SELECT c.id, c.name FROM channels c WHERE ${memberChannelSql("c")} AND c.name IS NOT NULL ORDER BY c.name LIMIT ${Math.max(1, Math.min(limit, 500))}`)
    .all({ userId }) as Array<{ id: string; name: string }>;
}
