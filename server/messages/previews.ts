import { db } from "../db";
import { config } from "../config";
import { workKindAdapter } from "../links/adapters";
import { isShortId } from "../../shared/friendlyUrls";
import { parseWorkRef, WORK_KIND_LABELS, type ParsedWorkRef, type WorkKind, type WorkSummary } from "../../shared/workRefs";
import { blankCode, isDmKind, MESSAGE_LIMITS, messagePath, messagesPath, threadPath, type MessagePreview } from "../../shared/messages";
import { channelLevel, channelRow, isUuid, type ChannelRow } from "./access";

/**
 * Previews of Nook's own links (docs/plan/MESSAGES.md §10.2, D1587, T804, T805): part of the
 * per-reader message view, resolved when the view is built for that reader, never stored, never kept
 * across readers (one memo per call), and never fetched from anywhere: no request leaves the server.
 *
 * - **Which links.** Up to 3 per message, the first internal ones in the Markdown outside code (link
 *   targets `[label](target)`, `<autolinks>`, and bare `http(s)://` URLs): a relative app path, or an
 *   absolute URL whose origin is one of this instance's APP_ORIGINS. Anything else (another host, a
 *   `mailto:`, a malformed URL) is not a candidate and costs nothing. Which links are candidates depends
 *   on the text only, never on what the reader may open.
 * - **What they resolve through.** The resolvers the app's link chips use: the work-kind registry
 *   (`parseWorkRef`, each kind's `lookup` and `resolve(ids, viewer)`: notes, files, whiteboards,
 *   collections and rows, reports, boards and cards by key or id, the workspace modules' kinds),
 *   `/calendar/event/<id>` through the `event` kind, and Messages' own channel and message permalinks
 *   through the Messages predicate (`channelLevel`).
 * - **What a reader without access gets.** Nothing: no entry, no placeholder, no count. A missing item,
 *   an unreadable one and a malformed link take the same path (look up, check, drop) and produce the
 *   same view, byte for byte.
 * - **Cost.** Resolved for a whole page at once, each distinct reference once (≤ 100 messages × 3 links).
 */

type Candidate = { href: string; ref: ParsedWorkRef | { kind: "channel" | "message"; channelRef: string; messageId?: string } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Link targets, autolinks and bare URLs (each pattern linear: no class re-scans what an earlier attempt crossed). */
const LINK_TARGET = /\]\(\s*<?([^()\s<>]{1,2048})>?(?:\s+"[^"\n]*")?\s*\)/g;
const AUTOLINK = /<(https?:\/\/[^<>\s]{1,2048})>/gi;
const BARE_URL = /(?:^|[\s(])(https?:\/\/[^\s<>()[\]]{1,2048})/gi;

/** The path of an internal href ("/notes/x"), or null for anything outside this instance. */
function internalPath(href: string): string | null {
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return config.appOrigins.has(url.origin) ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

/** Messages' own paths (D1515): `/messages/<seg>`, `…/m/<id>`, `…/t/<id>`. */
function messagesRef(path: string): Candidate["ref"] | null {
  const segments = path.split(/[?#]/)[0]!.split("/").filter(Boolean);
  if (segments[0] !== "messages" || !segments[1]) return null;
  let segment: string;
  try { segment = decodeURIComponent(segments[1]).toLowerCase(); } catch { return null; }
  const tail = segment.includes("-") ? segment.slice(segment.lastIndexOf("-") + 1) : segment;
  if (!isShortId(tail) && !UUID.test(segment)) return null;
  if ((segments[2] === "m" || segments[2] === "t") && segments[3] && UUID.test(segments[3])) return { kind: "message", channelRef: segment, messageId: segments[3].toLowerCase() };
  if (segments.length > 2) return null;
  return { kind: "channel", channelRef: segment };
}

/** `/calendar/event/<uuid>` (events keep id paths, D782). */
function eventRef(path: string): ParsedWorkRef | null {
  const match = /^\/calendar\/event\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(path);
  return match && UUID.test(match[1]!) ? { kind: "event", ref: match[1]!.toLowerCase(), by: "id" } : null;
}

/** The first `previewsPerMessage` internal links of a message's Markdown (outside code), in order, distinct. */
export function previewCandidates(markdown: string): Candidate[] {
  if (!markdown || (!markdown.includes("/") && !markdown.includes("http"))) return [];
  const text = blankCode(markdown);
  const found: Array<{ at: number; href: string }> = [];
  for (const pattern of [LINK_TARGET, AUTOLINK, BARE_URL]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) found.push({ at: match.index ?? 0, href: match[1]!.replace(/[.,;:!?'"]+$/, "") });
  }
  found.sort((a, b) => a.at - b.at);
  const result: Candidate[] = [];
  const seen = new Set<string>();
  for (const { href } of found) {
    if (result.length >= MESSAGE_LIMITS.previewsPerMessage) break;
    const path = internalPath(href);
    if (!path || seen.has(path)) continue;
    const ref = messagesRef(path) ?? eventRef(path) ?? parseWorkRef(path, []);
    if (!ref) continue;
    seen.add(path);
    result.push({ href, ref });
  }
  return result;
}

type Row = { id: string; body_md: string; deleted_at: string | null; agent_state?: string | null };

const MESSAGE_ICON = "message-square";

/**
 * Each message's previews for `viewerId` (message id → previews, in link order). Running agent
 * replies and deleted messages have none. One resolve per distinct reference in the page.
 */
export function messagePreviews(rows: readonly Row[], viewerId: string): Map<string, MessagePreview[]> {
  const result = new Map<string, MessagePreview[]>();
  const perRow = rows.flatMap((row) => row.deleted_at === null && row.agent_state !== "running" ? [{ id: row.id, candidates: previewCandidates(row.body_md) }] : []);
  if (!perRow.some((item) => item.candidates.length)) return result;
  const memo = new Map<string, MessagePreview | null>();
  const keyOf = (candidate: Candidate) => candidate.ref.kind === "channel" || candidate.ref.kind === "message"
    ? `${candidate.ref.kind}:${(candidate.ref as { channelRef: string }).channelRef}:${(candidate.ref as { messageId?: string }).messageId ?? ""}`
    : `${candidate.ref.kind}:${(candidate.ref as ParsedWorkRef).by}:${(candidate.ref as ParsedWorkRef).ref}`;
  // Work kinds: look each reference up, then resolve every kind's ids in one call for the viewer.
  const work = new Map<WorkKind, Map<string, string>>();
  const messagesRefs: Candidate[] = [];
  for (const { candidates } of perRow) {
    for (const candidate of candidates) {
      const key = keyOf(candidate);
      if (memo.has(key)) continue;
      memo.set(key, null);
      if (candidate.ref.kind === "channel" || candidate.ref.kind === "message") { messagesRefs.push(candidate); continue; }
      const parsed = candidate.ref as ParsedWorkRef;
      const adapter = workKindAdapter(parsed.kind);
      const id = !adapter ? null : parsed.by === "id" ? parsed.ref : adapter.lookup?.(parsed) ?? null;
      if (!id) continue;
      const ids = work.get(parsed.kind) ?? new Map<string, string>();
      ids.set(key, id);
      work.set(parsed.kind, ids);
    }
  }
  for (const [kind, ids] of work) {
    const resolved = workKindAdapter(kind)!.resolve([...new Set(ids.values())], { userId: viewerId });
    for (const [key, id] of ids) {
      const summary = resolved.get(id) ?? null;
      if (summary) memo.set(key, fromSummary(summary));
    }
  }
  for (const candidate of messagesRefs) memo.set(keyOf(candidate), messagesPreview(candidate.ref as { kind: "channel" | "message"; channelRef: string; messageId?: string }, viewerId));
  for (const { id, candidates } of perRow) {
    const previews = candidates.flatMap((candidate) => memo.get(keyOf(candidate)) ?? []);
    if (previews.length) result.set(id, previews);
  }
  return result;
}

const fromSummary = (summary: WorkSummary): MessagePreview => ({
  href: summary.href, kind: summary.kind, title: summary.title || WORK_KIND_LABELS[summary.kind],
  ...(summary.subtitle ? { subtitle: summary.subtitle } : summary.key ? { subtitle: summary.key } : {}), icon: summary.icon
});

/** "#name" or a DM's people, as the viewer sees them (members only for DMs: the predicate ensures that). */
function conversationTitle(channel: ChannelRow, viewerId: string) {
  if (!isDmKind(channel.kind)) return `#${channel.name ?? ""}`;
  const names = db.query(`SELECT u.id, u.display_name FROM channel_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ? ORDER BY u.display_name COLLATE NOCASE, u.id`)
    .all(channel.id) as Array<{ id: string; display_name: string }>;
  const others = names.filter((row) => row.id !== viewerId);
  return (others.length ? others : names).map((row) => row.display_name).join(", ");
}

const firstLine = (text: string) => {
  const line = text.split("\n").find((value) => value.trim()) ?? "";
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

/** A channel or a message permalink, through the Messages predicate (the viewer can read it now) and nothing else. */
function messagesPreview(ref: { kind: "channel" | "message"; channelRef: string; messageId?: string }, viewerId: string): MessagePreview | null {
  const channel = channelRow(ref.channelRef);
  if (!channel || channelLevel(channel, viewerId) === "none") return null;
  const title = conversationTitle(channel, viewerId);
  if (ref.kind === "channel") {
    return { href: messagesPath(channel.name, channel.short_id), kind: "channel", title, ...(channel.topic && !isDmKind(channel.kind) ? { subtitle: channel.topic } : {}), icon: channel.kind === "private" ? "lock" : isDmKind(channel.kind) ? "messages-square" : "hash" };
  }
  if (!ref.messageId || !isUuid(ref.messageId)) return null;
  const message = db.query("SELECT id, channel_id, thread_root_id, author_kind, author_user_id, webhook_name, agent_name, text_fallback, deleted_at, agent_state FROM messages WHERE id = ?")
    .get(ref.messageId) as { id: string; channel_id: string; thread_root_id: string | null; author_kind: string; author_user_id: string | null; webhook_name: string | null; agent_name: string | null; text_fallback: string; deleted_at: string | null; agent_state: string | null } | null;
  if (!message || message.channel_id !== channel.id || message.deleted_at !== null || message.author_kind !== "user" || message.agent_state === "running") return null;
  const author = message.author_user_id
    ? (db.query("SELECT display_name FROM users WHERE id = ?").get(message.author_user_id) as { display_name: string } | null)?.display_name ?? "Someone"
    : message.webhook_name ?? message.agent_name ?? "Someone";
  const line = firstLine(message.text_fallback);
  return {
    href: message.thread_root_id ? threadPath(channel.name, channel.short_id, message.thread_root_id) : messagePath(channel.name, channel.short_id, message.id),
    kind: "message", title: isDmKind(channel.kind) ? `Message with ${title}` : `Message in ${title}`, subtitle: line ? `${author}: ${line}` : author, icon: MESSAGE_ICON
  };
}
