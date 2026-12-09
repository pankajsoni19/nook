import { db } from "../db";
import { config } from "../config";
import { workKindAdapter } from "../links/adapters";
import { isShortId } from "../../shared/friendlyUrls";
import { parseWorkRef, WORK_KIND_LABELS, type ParsedWorkRef, type WorkKind, type WorkSummary } from "../../shared/workRefs";
import { Marked, type Token, type Tokens } from "marked";
import { isDmKind, MESSAGE_LIMITS, messagePath, messagesPath, threadPath, type MessagePreview } from "../../shared/messages";
import { channelLevel, channelRow, isUuid, type ChannelRow } from "./access";

/**
 * Previews of Nook's own links (docs/plan/MESSAGES.md §10.2, D1587, T804, T805): part of the
 * per-reader message view, resolved when the view is built for that reader, never stored, never kept
 * across readers (one memo per call), and never fetched from anywhere: no request leaves the server.
 *
 * - **Which links.** The first 10 internal link DESTINATIONS are considered and, of those, the first 3
 *   the READER can open get a card (MSG-E fixes B6: a link they cannot open never takes a place); the
 *   destinations are those of the Markdown as the
 *   view's renderer parses it (marked, GFM: `[label](target)`, reference links, `<autolinks>`, bare
 *   `http(s)://` URLs in running text; never a URL inside a link's label or in code; review E
 *   finding 8): a relative app path, or an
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
 * - **Cost.** Resolved for a whole page at once, each distinct reference once (≤ 100 messages × 10 links).
 */

type Candidate = { href: string; ref: ParsedWorkRef | { kind: "channel" | "message"; channelRef: string; messageId?: string } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** The Markdown the message view renders (src/chat/markdown/render.tsx: GFM, soft breaks), lexed only. */
const lexer = new Marked({ gfm: true, breaks: true });

/** Texts' link destinations (by length and hash; at most 2,000 texts, oldest out first): a page re-read lexes nothing again. */
const destinationsMemo = new Map<string, string[]>();

/** Every link DESTINATION of the tokens, in document order (inline links, reference links, autolinks, GFM bare URLs). */
function linkDestinations(tokens: readonly Token[], out: string[]) {
  for (const token of tokens) {
    if (out.length >= 50) return;
    if (token.type === "link" && typeof (token as Tokens.Link).href === "string") out.push((token as Tokens.Link).href);
    const nested = token as { tokens?: Token[]; items?: Token[]; header?: Array<{ tokens: Token[] }>; rows?: Array<Array<{ tokens: Token[] }>> };
    if (nested.tokens) linkDestinations(nested.tokens, out);
    if (nested.items) linkDestinations(nested.items, out);
    if (nested.header) for (const cell of nested.header) linkDestinations(cell.tokens, out);
    if (nested.rows) for (const row of nested.rows) for (const cell of row) linkDestinations(cell.tokens, out);
  }
}

/**
 * The first `previewsPerMessage` internal links of a message's Markdown, in order, distinct (MSG-E
 * review finding 8, T804): only where a link GOES counts, as the renderer parses it (link labels and
 * code are never read for URLs), so a label that looks like a Nook link but points elsewhere never
 * puts a Nook card beside it.
 */
export function previewCandidates(markdown: string): Candidate[] {
  if (!markdown || (!markdown.includes("/") && !markdown.includes("http"))) return [];
  // Which links a text holds depends on the text only: kept per text (never anything a reader sees),
  // keyed by the text's SHA-256 (MSG-E fixes B6: no collision can hand one text another's links).
  const key = new Bun.CryptoHasher("sha256").update(markdown).digest("base64");
  let found = destinationsMemo.get(key);
  if (!found) {
    found = [];
    try {
      linkDestinations(lexer.lexer(markdown), found);
    } catch {
      found = [];
    }
    if (destinationsMemo.size >= 2_000) destinationsMemo.delete(destinationsMemo.keys().next().value!);
    destinationsMemo.set(key, found);
  }
  const result: Candidate[] = [];
  const seen = new Set<string>();
  for (const href of found) {
    if (result.length >= MESSAGE_LIMITS.previewCandidates) break;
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
  // MSG-E fixes (B6): the first 3 of the considered links THIS reader can open (an unreadable one never takes a place).
  for (const { id, candidates } of perRow) {
    const previews = candidates.flatMap((candidate) => memo.get(keyOf(candidate)) ?? []).slice(0, MESSAGE_LIMITS.previewsPerMessage);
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
    // MSG-E fixes (C): the card says who wrote what; where it is goes underneath.
    kind: "message", title: line ? `${author}: ${line}` : author, subtitle: isDmKind(channel.kind) ? `with ${title}` : `in ${title}`, icon: MESSAGE_ICON
  };
}
