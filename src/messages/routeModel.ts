import { shortIdOfSegment, slugSegment } from "../../shared/friendlyUrls";
import { channelNameProblem, normalizeChannelName } from "../../shared/messages";

/**
 * Messages routes (docs/plan/MESSAGES.md §5.6, D1515). Pure. `/messages` is the channel list (and, on a
 * computer, the empty timeline); `/messages/<name>-<shortId>` a channel; `…/t/<messageId>` its thread
 * pane; `…/m/<messageId>` a permalink that opens the channel at that message. The short id is
 * authoritative and the name only cosmetic, so a renamed channel's old links keep working. Every pane
 * is a real history entry, so Back and Forward unwind thread → channel → list.
 */

export type MessagesRoute =
  | { view: "home" }
  | { view: "threads" }
  | { view: "mentions" }
  | { view: "search"; query: SearchQuery }
  | { view: "channel"; segment: string; shortId: string; threadId: string | null; messageId: string | null; panel?: "pins" | "integrations" | null; webhookId?: string | null };

/** The search page's query (`/messages/search?q=&channel=&from=`): the words, a conversation's ref, a person's id. */
export type SearchQuery = { q: string; channel: string; from: string };

/** The module's own views that are not a conversation (MSG-B, D1540, D1541): real routes, so Back and Forward reach them. */
export const VIEW_SEGMENTS = ["threads", "mentions", "search"] as const;
type ViewSegment = typeof VIEW_SEGMENTS[number];
const isViewSegment = (value: string | undefined): value is ViewSegment => (VIEW_SEGMENTS as readonly string[]).includes(value ?? "");

const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEGMENT = /^[a-z0-9_-]{1,140}$/;

export const isMessageId = (value: string | undefined): value is string => typeof value === "string" && MESSAGE_ID.test(value);

/** MSG-I (D1617): a thread route's id that cannot name a message (the pane shows "not available" and asks nothing). */
export const malformedThreadId = (id: string | null | undefined) => typeof id === "string" && !isMessageId(id);

/** The module's canonical segments for a URL's segments after `/messages` (anything malformed is the list). */
export function parseMessagesSegments(segments: readonly string[]): string[] {
  const [first, kind, id] = segments.map((segment) => segment.toLowerCase());
  if (isViewSegment(first)) return segments.length === 1 ? [first] : [];
  if (!first || !SEGMENT.test(first) || !shortIdOfSegment(first)) return [];
  if ((kind === "t" || kind === "m") && isMessageId(id) && segments.length === 3) return [first, kind, id];
  // MSG-I (D1617): a malformed thread id keeps its address and says "This thread is not available" (as an
  // unknown id does), without asking the server; any other unknown trailing segment opens the channel.
  if (kind === "t" && segments.length === 3 && segments[2]) return [first, "t", segments[2]];
  // MSG-C (D1555): the Pins panel is a route of its own (the thread pane's place; a full pane on phones, Back closes it).
  if (kind === "pins" && segments.length === 2) return [first, "pins"];
  // MSG-D (review B4): a webhook's bell row opens the channel's details at Integrations, that webhook highlighted.
  if (kind === "integrations" && segments.length === 2) return [first, "integrations"];
  if (kind === "integrations" && isMessageId(id) && segments.length === 3) return [first, "integrations", id];
  return [first];
}

/** A route from the module's canonical segments. */
export function messagesRoute(path: readonly string[], search = ""): MessagesRoute {
  const [segment, kind, id] = path;
  if (segment === "threads" || segment === "mentions") return { view: segment };
  if (segment === "search") return { view: "search", query: parseSearchQuery(search) };
  const shortId = shortIdOfSegment(segment);
  if (!segment || !shortId) return { view: "home" };
  if (kind === "integrations") return { view: "channel", segment, shortId, threadId: null, messageId: null, panel: "integrations", webhookId: isMessageId(id) ? id : null };
  return { view: "channel", segment, shortId, threadId: kind === "t" && id ? id : null, messageId: kind === "m" && isMessageId(id) ? id : null, ...(kind === "pins" ? { panel: "pins" as const } : {}) };
}

/** A route's segments (what WorkspaceRoute.path holds). */
export function routeSegments(route: MessagesRoute): string[] {
  if (route.view === "home") return [];
  if (route.view !== "channel") return [route.view];
  if (route.threadId) return [route.segment, "t", route.threadId];
  if (route.messageId) return [route.segment, "m", route.messageId];
  if (route.panel === "pins") return [route.segment, "pins"];
  if (route.panel === "integrations") return route.webhookId ? [route.segment, "integrations", route.webhookId] : [route.segment, "integrations"];
  return [route.segment];
}

/** The URL of a route (`search`: the search page's query string, "" or "?…"; ignored on every other route). */
export function formatMessagesPath(path: readonly string[], search = ""): string {
  return `/messages${path.length ? `/${path.join("/")}` : ""}${path[0] === "search" && search && search !== "?" ? search : ""}`;
}

/** The search page's query from a URL's query string (bounded: the server takes at most 200 characters). */
export function parseSearchQuery(search: string): SearchQuery {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = (name: string, max: number) => (params.get(name) ?? "").slice(0, max);
  return { q: value("q", 200), channel: value("channel", 140), from: value("from", 64) };
}

/** The query string for a search (only the parts that are set; "" when none). */
export function formatSearchQuery(query: Partial<SearchQuery>): string {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set("q", query.q.trim());
  if (query.channel) params.set("channel", query.channel);
  if (query.from) params.set("from", query.from);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/**
 * The module's route part for the shell (WorkspaceClientModule.parseRoute): the segments, and the query
 * only for the search page (every other route drops it).
 */
export function parseMessagesRoute(segments: readonly string[], search: string): { path: string[]; search: string } {
  const path = parseMessagesSegments(segments);
  return { path, search: path[0] === "search" ? formatSearchQuery(parseSearchQuery(search)) : "" };
}

/**
 * A conversation's segment: a channel's from its current name (the short id decides; the name is
 * cosmetic); a DM's or group DM's is `dm-<shortId>` (they have no name, D1537).
 */
export const channelSegment = (channel: { name: string; shortId: string }) => channel.name ? slugSegment(channel.name, channel.shortId) : `dm-${channel.shortId}`;

/**
 * MSG-F (D1596): where a thread opened at `/messages/<A>/t/<id>` belongs. The server reads a thread with
 * its own conversation's access rule, so a root it returned is readable: when that root is another
 * conversation's ("elsewhere"), the address is replaced with that conversation's and nothing of it shows
 * under A meanwhile. A thread the server refused (unreadable, or no such message) is "gone", which looks
 * exactly like a made-up id (T810). "wait" until the root is known.
 */
export type ThreadPlace = { kind: "wait" } | { kind: "here" } | { kind: "gone" } | { kind: "elsewhere"; channelId: string };
export function threadPlace(routeChannelId: string, thread: { loaded: boolean; gone: boolean; root: { channelId: string } | null } | null): ThreadPlace {
  if (thread?.gone) return { kind: "gone" };
  if (!thread?.loaded || !thread.root) return { kind: "wait" };
  return thread.root.channelId === routeChannelId ? { kind: "here" } : { kind: "elsewhere", channelId: thread.root.channelId };
}

/** The thread's address in its own conversation (the replace for "elsewhere"). */
export const threadPathIn = (channel: { name: string; shortId: string }, rootId: string) => [channelSegment(channel), "t", rootId];

/** Which pane a phone shows (≤ 760 px: one pane at a time); Threads, Mentions and Search are full panes ("view"). */
export function phonePane(route: MessagesRoute): "list" | "channel" | "thread" | "view" {
  if (route.view === "home") return "list";
  if (route.view !== "channel") return "view";
  return route.threadId || route.panel === "pins" ? "thread" : "channel";
}

/**
 * A channel name as typed, made a name (the shared normaliser), without the separators a cut at the
 * length limit can leave at its end ("…-limit-for-" read as broken, QA 1585) or the ones typed first.
 */
export const tidyChannelName = (raw: string) => normalizeChannelName(raw).replace(/^[-_]+|[-_]+$/gu, "");

/**
 * What the Name field says under it: why the name cannot be used (only once the field was left or the
 * form sent), what it will become, or the rule. Typing only symbols says what a name may contain, not
 * "Enter a name". A server refusal (that name is taken) wins.
 */
export function channelNameHint(raw: string, options: { touched: boolean; serverError?: string | null }): { text: string; invalid: boolean } {
  if (options.serverError) return { text: options.serverError, invalid: true };
  const name = tidyChannelName(raw);
  const problem = raw.trim() && !name ? "Use letters, numbers, - or _ in the name." : channelNameProblem(name);
  if (options.touched && problem) return { text: problem, invalid: true };
  if (raw && name !== raw) return { text: `Will be #${name || "…"}`, invalid: false };
  return { text: "Lower-case letters, numbers, - and _.", invalid: false };
}

/** A message link (Copy link) on this origin. */
export const absoluteHref = (href: string, origin: string) => `${origin.replace(/\/$/, "")}${href}`;
