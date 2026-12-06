import { db } from "../db";
import { readPolicies } from "../team/policies";
import { todayIn } from "../../shared/reportParams";
import { zonedToUtc, isValidTimeZone } from "../../shared/calendarRecurrence";
import { CHANNEL_NAME, MESSAGE_LIMITS, type SearchSuggestion } from "../../shared/messages";
import { account, channelLevel, isUuid, readableChannelSql, type ChannelRow } from "./access";

/**
 * Search operators (docs/plan/MESSAGES.md §8.6, D1560, T785), parsed on the server for the search
 * page, ⌘K's `messages` scope and `search_messages`:
 *
 * `in:#name` / `in:name` (a conversation by name), `in:@person` (the caller's 1:1 DM with them),
 * `from:@person` / `from:me`, `has:file|link|pin|reaction`, `before:`, `after:`, `on:` (`YYYY-MM-DD`,
 * `today`, `yesterday`, in the caller's time zone: the one they chose for mail in Settings, else UTC),
 * `is:thread`. Values may be quoted (`from:"Priya Patel"`). Anything else, including an operator with a
 * value it does not take, stays a plain word. An operator naming a conversation or person the caller
 * cannot read or see resolves to "matches nothing": the same empty page as no hits, never an error that
 * would confirm it exists (T785). Names are resolved with one indexed lookup each, readable or not.
 */

export type HasOperator = "file" | "link" | "pin" | "reaction";
const HAS = new Set<HasOperator>(["file", "link", "pin", "reaction"]);

export type ParsedSearch = {
  /** The words left for the full-text match. */
  words: string;
  in: string[];
  from: string[];
  has: HasOperator[];
  before: string | null;
  after: string | null;
  on: string | null;
  isThread: boolean;
  /** Whether any operator was given. */
  any: boolean;
};

/** `name:value`, `name:"a value"` or `name:@"a value"` / `name:#"…"`; anything else is a word. */
const TOKEN = /([A-Za-z]+):(?:([#@]?)"([^"]{0,120})"|(\S{1,200}))|("[^"]{0,200}"|\S+)/g;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isDateWord = (value: string) => value === "today" || value === "yesterday" || DATE.test(value);

/** Splits a query into operators and plain words (pure). */
export function parseSearch(q: string): ParsedSearch {
  const parsed: ParsedSearch = { words: "", in: [], from: [], has: [], before: null, after: null, on: null, isThread: false, any: false };
  const words: string[] = [];
  for (const match of q.slice(0, 400).matchAll(TOKEN)) {
    const [whole, name, sigil, quoted, bare, plain] = match;
    if (plain !== undefined) { words.push(plain); continue; }
    const operator = name!.toLowerCase();
    const value = quoted !== undefined ? `${sigil ?? ""}${quoted.trim()}` : (bare ?? "").trim();
    const lower = value.toLowerCase();
    let taken = value !== "";
    if (taken) {
      switch (operator) {
        case "in": parsed.in.push(value); break;
        case "from": parsed.from.push(value); break;
        case "has": if (HAS.has(lower as HasOperator)) { if (!parsed.has.includes(lower as HasOperator)) parsed.has.push(lower as HasOperator); } else taken = false; break;
        case "before": if (isDateWord(lower)) parsed.before = lower; else taken = false; break;
        case "after": if (isDateWord(lower)) parsed.after = lower; else taken = false; break;
        case "on": if (isDateWord(lower)) parsed.on = lower; else taken = false; break;
        case "is": if (lower === "thread") parsed.isThread = true; else taken = false; break;
        default: taken = false;
      }
    }
    if (taken) parsed.any = true;
    else words.push(whole);
  }
  parsed.words = words.join(" ");
  return parsed;
}

/** The SQL filter an operator set resolves to for one caller. `nothing`: an operator matched nothing the caller may read or see. */
export type OperatorFilter = {
  nothing: boolean;
  channelId: string | null;
  authorIds: string[] | null;
  has: HasOperator[];
  isThread: boolean;
  since: string | null;
  until: string | null;
};

export const NO_FILTER: OperatorFilter = { nothing: false, channelId: null, authorIds: null, has: [], isThread: false, since: null, until: null };

/** The caller's time zone for dates (D1560): their mail zone (Settings → Notifications), else UTC. */
export function searchTimeZone(userId: string): string {
  try {
    const row = db.query("SELECT tz FROM email_prefs WHERE user_id = ?").get(userId) as { tz: string | null } | null;
    return row?.tz && isValidTimeZone(row.tz) ? row.tz : "UTC";
  } catch {
    return "UTC";
  }
}

const addDays = (day: string, days: number) => {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
};

/** A date word as a calendar day in `tz`, or null when it is not a real date. */
function dayOf(word: string, tz: string, nowMs: number): string | null {
  if (word === "today") return todayIn(tz, new Date(nowMs));
  if (word === "yesterday") return addDays(todayIn(tz, new Date(nowMs)), -1);
  const match = DATE.exec(word);
  if (!match) return null;
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  return addDays(day, 0) === day ? day : null;
}

const startOf = (day: string, tz: string) => new Date(zonedToUtc(`${day}T00:00`, tz)).toISOString();

/** People `userId` may name in `from:` or `in:@`: people they may pick (people.ts's rule) and integrations in a conversation they read. */
const VISIBLE_AUTHOR = `u.disabled_at IS NULL AND (
    (u.kind = 'person' AND ($guest = 0 AND (u.role <> 'guest' OR $shareGuests = 1) OR u.id = $userId OR EXISTS (
      SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id JOIN channels sc ON sc.id = a.channel_id AND sc.deleted_at IS NULL
      WHERE a.user_id = $userId AND b.user_id = u.id)))
    OR (u.kind = 'service' AND EXISTS (
      SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id JOIN channels sc ON sc.id = a.channel_id AND sc.deleted_at IS NULL
      WHERE a.user_id = $userId AND b.user_id = u.id)))`;

/** The ids of people (and integrations) `userId` may see whose name is `value` (`@` dropped; `me`; or an id). */
export function visibleAuthors(userId: string, value: string): string[] {
  const me = account(userId);
  if (!me || me.disabled_at !== null) return [];
  const name = value.replace(/^@/, "").trim();
  if (!name) return [];
  if (name.toLowerCase() === "me") return [me.id];
  const params = { userId: me.id, guest: me.role === "guest" ? 1 : 0, shareGuests: readPolicies().shareWithGuests ? 1 : 0 };
  const rows = isUuid(name)
    ? db.query(`SELECT u.id FROM users u WHERE u.id = $id AND ${VISIBLE_AUTHOR}`).all({ ...params, id: name.toLowerCase() })
    : db.query(`SELECT u.id FROM users u WHERE u.display_name = $name COLLATE NOCASE AND ${VISIBLE_AUTHOR} LIMIT 20`).all({ ...params, name });
  return (rows as Array<{ id: string }>).map((row) => row.id);
}

/** The conversation `in:` names for the caller, or null when it names nothing they can read. */
function conversationOf(userId: string, value: string): string | null {
  if (value.startsWith("@")) {
    const people = visibleAuthors(userId, value);
    const ids = people.length ? people.map((other) => [userId, other].filter((id, index, list) => list.indexOf(id) === index).sort().join(",")) : [];
    for (const key of ids) {
      const channel = db.query("SELECT * FROM channels WHERE dm_key = ? AND kind = 'dm'").get(key) as ChannelRow | null;
      if (channel && channelLevel(channel, userId) !== "none") return channel.id;
    }
    return null;
  }
  const name = value.replace(/^#/, "").toLowerCase();
  if (!CHANNEL_NAME.test(name)) return null;
  const channel = db.query("SELECT * FROM channels WHERE name = ? AND deleted_at IS NULL").get(name) as ChannelRow | null;
  return channel && channelLevel(channel, userId) !== "none" ? channel.id : null;
}

/** Resolves the operators for one caller (`nowMs` for tests). */
export function resolveOperators(userId: string, parsed: ParsedSearch, nowMs = Date.now()): OperatorFilter {
  const filter: OperatorFilter = { ...NO_FILTER, has: parsed.has, isThread: parsed.isThread };
  if (parsed.in.length) {
    const ids = [...new Set(parsed.in.map((value) => conversationOf(userId, value)))];
    if (ids.length !== 1 || ids[0] === null) return { ...filter, nothing: true };
    filter.channelId = ids[0]!;
  }
  if (parsed.from.length) {
    // Several from: operators narrow (each must match): the people named by all of them.
    let authors: string[] | null = null;
    for (const value of parsed.from) {
      const ids = visibleAuthors(userId, value);
      authors = authors === null ? ids : authors.filter((id) => ids.includes(id));
    }
    if (!authors || !authors.length) return { ...filter, nothing: true };
    filter.authorIds = authors;
  }
  if (parsed.before || parsed.after || parsed.on) {
    const tz = searchTimeZone(userId);
    const bounds: { since: string | null; until: string | null } = { since: null, until: null };
    const narrow = (since: string | null, until: string | null) => {
      if (since && (!bounds.since || since > bounds.since)) bounds.since = since;
      if (until && (!bounds.until || until < bounds.until)) bounds.until = until;
    };
    for (const [word, kind] of [[parsed.before, "before"], [parsed.after, "after"], [parsed.on, "on"]] as const) {
      if (!word) continue;
      const day = dayOf(word, tz, nowMs);
      if (!day) return { ...filter, nothing: true };
      if (kind === "before") narrow(null, startOf(day, tz));
      if (kind === "after") narrow(startOf(addDays(day, 1), tz), null);
      if (kind === "on") narrow(startOf(day, tz), startOf(addDays(day, 1), tz));
    }
    filter.since = bounds.since;
    filter.until = bounds.until;
    if (filter.since && filter.until && filter.since >= filter.until) return { ...filter, nothing: true };
  }
  return filter;
}

/** The filter as SQL over `m` (the message; binds `$opAuthors`, `$opSince`, `$opUntil`). */
export function operatorSql(filter: OperatorFilter): string {
  const parts: string[] = [];
  if (filter.authorIds) parts.push("m.author_user_id IN (SELECT value FROM json_each($opAuthors))");
  if (filter.since) parts.push("m.created_at >= $opSince");
  if (filter.until) parts.push("m.created_at < $opUntil");
  if (filter.isThread) parts.push("(m.thread_root_id IS NOT NULL OR m.reply_count > 0)");
  for (const has of filter.has) {
    if (has === "file") parts.push("EXISTS (SELECT 1 FROM attachment_links hl WHERE hl.host_kind = 'message' AND hl.host_id = m.id)");
    if (has === "link") parts.push("m.has_link = 1");
    if (has === "pin") parts.push("EXISTS (SELECT 1 FROM message_pins hp WHERE hp.message_id = m.id)");
    if (has === "reaction") parts.push("EXISTS (SELECT 1 FROM reactions hr WHERE hr.target_kind = 'message' AND hr.target_id = m.id)");
  }
  return parts.length ? `AND ${parts.join(" AND ")}` : "";
}

export const operatorParams = (filter: OperatorFilter) => ({
  opAuthors: filter.authorIds ? JSON.stringify(filter.authorIds) : null, opSince: filter.since, opUntil: filter.until
});

/**
 * `GET /search/suggest?q=` (D1560): values the caller may use after `in:` or `from:` (or both, for a
 * bare word): conversations they can read by name, people they may see by name. At most 10 of each.
 */
export function suggestValues(userId: string, q: string): { suggestions: SearchSuggestion[] } {
  const me = account(userId);
  if (!me || me.disabled_at !== null) return { suggestions: [] };
  const raw = q.trim().slice(0, 60);
  const operator = /^(in|from):/i.exec(raw)?.[1]?.toLowerCase() ?? null;
  const rest = raw.replace(/^(in|from):/i, "").replace(/^"/, "");
  const person = rest.startsWith("@");
  const text = rest.replace(/^[#@]/, "").toLowerCase();
  const suggestions: SearchSuggestion[] = [];
  if ((operator === null || operator === "in") && !person) {
    const rows = db.query(`SELECT c.id, c.name, c.kind FROM channels c WHERE ${readableChannelSql("c")} AND c.name IS NOT NULL AND ($q = '' OR instr(c.name, $q) > 0)
      ORDER BY instr(c.name, $q) = 1 DESC, c.name LIMIT ${MESSAGE_LIMITS.suggestMax}`).all({ userId: me.id, q: text }) as Array<{ id: string; name: string; kind: string }>;
    for (const row of rows) suggestions.push({ kind: "channel", operator: `in:#${row.name}`, label: `#${row.name}`, id: row.id, ...(row.kind === "private" ? { private: true } : {}) });
  }
  if (operator === null || operator === "from" || person) {
    const params = { userId: me.id, guest: me.role === "guest" ? 1 : 0, shareGuests: readPolicies().shareWithGuests ? 1 : 0, q: text };
    const rows = db.query(`SELECT u.id, u.display_name FROM users u WHERE ${VISIBLE_AUTHOR} AND ($q = '' OR instr(lower(u.display_name), $q) > 0)
      ORDER BY CASE WHEN $q <> '' AND substr(lower(u.display_name), 1, length($q)) = $q THEN 0 ELSE 1 END, u.display_name COLLATE NOCASE, u.id LIMIT ${MESSAGE_LIMITS.suggestMax}`)
      .all(params) as Array<{ id: string; display_name: string }>;
    const prefix = operator === "in" ? "in:" : "from:";
    for (const row of rows) {
      const value = /\s/.test(row.display_name) ? `"@${row.display_name.replace(/"/g, "")}"` : `@${row.display_name}`;
      suggestions.push({ kind: "person", operator: `${prefix}${value}`, label: row.display_name, id: row.id });
    }
  }
  return { suggestions };
}
