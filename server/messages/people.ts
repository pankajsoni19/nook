import { db } from "../db";
import { avatarUrlFor } from "../avatars";
import { readPolicies } from "../team/policies";
import { MESSAGE_LIMITS, type MessageAuthor } from "../../shared/messages";
import { account, isUuid } from "./access";

/**
 * Who a person may pick in Messages (docs/plan/MESSAGES.md §7.2–7.3, D1537, D1538, T776): the DM
 * people picker, the people a DM can be opened with, and the "not in this channel" names an author is
 * told about. One rule:
 *
 * - only people (integrations only as the other party of a 1:1 DM, for admins and members: D1573,
 *   `pickableBots`), never blocked accounts;
 * - an admin, member or viewer may pick anyone on the team; guests only while the workspace shares
 *   with guests, or when the guest already shares a conversation with the picker;
 * - a guest may pick only people who share a live conversation with them (no directory, T776).
 */

type UserBits = { id: string; display_name: string; kind: "person" | "service"; avatar_id: string | null; role: string };

export const personAuthor = (row: Pick<UserBits, "id" | "display_name" | "kind" | "avatar_id">): MessageAuthor => ({
  id: row.id, name: row.display_name, kind: row.kind === "service" ? "integration" : "person", avatarUrl: row.kind === "service" ? null : avatarUrlFor(row.id, row.avatar_id)
});

/** People who share a live conversation with `userId` (binds `$userId`; alias `u`). */
const SHARES_A_CONVERSATION = `EXISTS (SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id JOIN channels sc ON sc.id = a.channel_id AND sc.deleted_at IS NULL
  WHERE a.user_id = $userId AND b.user_id = u.id)`;

/** The SQL condition for "`$userId` may pick `u`" (also binds `$guest`: 1 when the picker is a guest; `$shareGuests`). */
const PICKABLE = `(u.kind = 'person' AND u.disabled_at IS NULL AND (
    ($guest = 1 AND (u.id = $userId OR ${SHARES_A_CONVERSATION}))
    OR ($guest = 0 AND (u.role <> 'guest' OR $shareGuests = 1 OR ${SHARES_A_CONVERSATION}))))`;

function pickerParams(userId: string) {
  const picker = account(userId);
  if (!picker || picker.disabled_at !== null || picker.kind !== "person") return null;
  return { userId: picker.id, guest: picker.role === "guest" ? 1 : 0, shareGuests: readPolicies().shareWithGuests ? 1 : 0 };
}

/** Of `ids`, the people `userId` may pick, in the order given. */
export function pickablePeople(userId: string, ids: readonly string[]): MessageAuthor[] {
  const params = pickerParams(userId);
  const list = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  if (!params || !list.length) return [];
  const rows = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id, u.role FROM users u WHERE u.id IN (SELECT value FROM json_each($ids)) AND ${PICKABLE}`)
    .all({ ...params, ids: JSON.stringify(list) }) as UserBits[];
  const byId = new Map(rows.map((row) => [row.id, personAuthor(row)]));
  return list.flatMap((id) => byId.get(id) ?? []);
}

/** Whether `userId` may open a DM with an integration (D1573): admins and members, not viewers or guests. */
export function mayDmBots(userId: string) {
  const picker = account(userId);
  return picker !== null && picker.disabled_at === null && picker.kind === "person" && (picker.role === "admin" || picker.role === "member");
}

/** SQL (alias `u`): an integration a person may DM (D1573): live, not retired. */
const DMABLE_BOT = "(u.kind = 'service' AND u.disabled_at IS NULL AND u.retired_at IS NULL)";

/** Of `ids`, the integrations `userId` may open a DM with (none unless they may DM bots at all). */
export function pickableBots(userId: string, ids: readonly string[]): MessageAuthor[] {
  const list = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  if (!list.length || !mayDmBots(userId)) return [];
  const rows = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id, u.role FROM users u WHERE u.id IN (SELECT value FROM json_each(?)) AND ${DMABLE_BOT}`)
    .all(JSON.stringify(list)) as UserBits[];
  return rows.map(personAuthor);
}

/** The ids among `ids` that are integration accounts (any state). */
export const integrationIds = (ids: readonly string[]) => {
  const list = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  if (!list.length) return new Set<string>();
  return new Set((db.query("SELECT id FROM users WHERE kind = 'service' AND id IN (SELECT value FROM json_each(?))").all(JSON.stringify(list)) as Array<{ id: string }>).map((row) => row.id));
};

/**
 * `GET /dm-candidates?q=`: people `userId` may start a DM with, by name, yourself excluded; and, for
 * admins and members, the integrations they may DM (`bots`, D1573; [] for everyone else).
 */
export function dmCandidates(userId: string, q: string): { people: MessageAuthor[]; bots: MessageAuthor[] } {
  const params = pickerParams(userId);
  if (!params) return { people: [], bots: [] };
  const text = q.trim().toLowerCase().slice(0, 40);
  const rows = db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id, u.role FROM users u
    WHERE u.id <> $userId AND ${PICKABLE} AND ($q = '' OR instr(lower(u.display_name), $q) > 0)
    ORDER BY CASE WHEN $q <> '' AND substr(lower(u.display_name), 1, length($q)) = $q THEN 0 ELSE 1 END, u.display_name COLLATE NOCASE, u.id
    LIMIT ${MESSAGE_LIMITS.pickerMax}`).all({ ...params, q: text }) as UserBits[];
  const bots = mayDmBots(userId) ? db.query(`SELECT u.id, u.display_name, u.kind, u.avatar_id, u.role FROM users u
    WHERE ${DMABLE_BOT} AND ($q = '' OR instr(lower(u.display_name), $q) > 0)
    ORDER BY CASE WHEN $q <> '' AND substr(lower(u.display_name), 1, length($q)) = $q THEN 0 ELSE 1 END, u.display_name COLLATE NOCASE, u.id
    LIMIT ${MESSAGE_LIMITS.pickerMax}`).all({ q: text }) as UserBits[] : [];
  return { people: rows.map(personAuthor), bots: bots.map(personAuthor) };
}
