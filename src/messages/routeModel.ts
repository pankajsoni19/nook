import { shortIdOfSegment, slugSegment } from "../../shared/friendlyUrls";

/**
 * Messages routes (docs/plan/MESSAGES.md §5.6, D1515). Pure. `/messages` is the channel list (and, on a
 * computer, the empty timeline); `/messages/<name>-<shortId>` a channel; `…/t/<messageId>` its thread
 * pane; `…/m/<messageId>` a permalink that opens the channel at that message. The short id is
 * authoritative and the name only cosmetic, so a renamed channel's old links keep working. Every pane
 * is a real history entry, so Back and Forward unwind thread → channel → list.
 */

export type MessagesRoute =
  | { view: "home" }
  | { view: "channel"; segment: string; shortId: string; threadId: string | null; messageId: string | null };

const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEGMENT = /^[a-z0-9_-]{1,140}$/;

export const isMessageId = (value: string | undefined): value is string => typeof value === "string" && MESSAGE_ID.test(value);

/** The module's canonical segments for a URL's segments after `/messages` (anything malformed is the list). */
export function parseMessagesSegments(segments: readonly string[]): string[] {
  const [first, kind, id] = segments.map((segment) => segment.toLowerCase());
  if (!first || !SEGMENT.test(first) || !shortIdOfSegment(first)) return [];
  if ((kind === "t" || kind === "m") && isMessageId(id) && segments.length === 3) return [first, kind, id];
  return [first];
}

/** A route from the module's canonical segments. */
export function messagesRoute(path: readonly string[]): MessagesRoute {
  const [segment, kind, id] = path;
  const shortId = shortIdOfSegment(segment);
  if (!segment || !shortId) return { view: "home" };
  return { view: "channel", segment, shortId, threadId: kind === "t" && isMessageId(id) ? id : null, messageId: kind === "m" && isMessageId(id) ? id : null };
}

/** A route's segments (what WorkspaceRoute.path holds). */
export function routeSegments(route: MessagesRoute): string[] {
  if (route.view === "home") return [];
  if (route.threadId) return [route.segment, "t", route.threadId];
  if (route.messageId) return [route.segment, "m", route.messageId];
  return [route.segment];
}

/** The URL of a route. */
export function formatMessagesPath(path: readonly string[]): string {
  return `/messages${path.length ? `/${path.join("/")}` : ""}`;
}

/** A channel's segment from its current name (the short id decides; the name is cosmetic). */
export const channelSegment = (channel: { name: string; shortId: string }) => slugSegment(channel.name, channel.shortId);

/** Which pane a phone shows (≤ 760 px: one pane at a time). */
export function phonePane(route: MessagesRoute): "list" | "channel" | "thread" {
  if (route.view === "home") return "list";
  return route.threadId ? "thread" : "channel";
}

/** A message link (Copy link) on this origin. */
export const absoluteHref = (href: string, origin: string) => `${origin.replace(/\/$/, "")}${href}`;
