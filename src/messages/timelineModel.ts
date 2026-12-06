import type { MessageAuthor, MessageFile, MessageView, SystemMessage } from "../../shared/messages";

/**
 * The timeline's rows (docs/plan/MESSAGES.md §5.6): day dividers, the "New" line, messages grouped
 * into compact rows, optimistic sends, and runs of system messages. Pure, so every rule is unit-tested
 * without a browser.
 *
 * Grouping (Slack): a message is compact under the one before it when both are by the same author with
 * the same identity (person or integration, the same "via" key), less than five minutes apart, and
 * nothing sits between them: no day divider, no "New" line, no system row, no failed send, no
 * tombstone, no reply that was also sent to the channel.
 */

/** Two messages this close (ms) by the same author group into compact rows. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** An optimistic send: shown at once, swapped in place by its acknowledged message (D1522). */
export type PendingMessage = {
  clientId: string;
  channelId: string;
  threadRootId: string | null;
  broadcast: boolean;
  markdown: string;
  status: "sending" | "failed";
  /** Why it failed (shown under the row, an alert). */
  error: string | null;
  /** It failed only because Nook was unreachable: sent again by itself when the stream is back. */
  retryable?: boolean;
  createdAt: string;
  author: MessageAuthor;
  /** MSG-C (D1553): the files sent with it, drawn as the sent message will draw them (same boxes). */
  files?: MessageFile[];
  /** Picked from Files after a confirm (sent as `confirmFiles`). */
  confirmFiles?: boolean;
  /** 409 CONFIRM_REQUIRED: the document the person must agree to share before it goes. */
  confirmName?: string | null;
};

export type TimelineItem =
  | { type: "day"; key: string; label: string }
  | { type: "new"; key: "new-line" }
  | { type: "message"; key: string; message: MessageView; compact: boolean }
  | { type: "pending"; key: string; pending: PendingMessage; compact: boolean }
  | { type: "system"; key: string; messages: MessageView[] };

/** The local calendar day of an ISO time, as YYYY-MM-DD. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "Today", "Yesterday", "Monday, December 1" (and the year when it is not this year). */
export function dayLabel(iso: string, now = new Date(), locale?: string): string {
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === dayKey(yesterday.toISOString())) return "Yesterday";
  const date = new Date(iso);
  return formatterFor(locale, { weekday: "long", month: "long", day: "numeric", ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) }).format(date);
}

/**
 * One Intl formatter per locale and pattern: `toLocaleTimeString` builds a new one on every call, which
 * was a fifth of a channel switch's script time (three labels on every row; QA profile).
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
export function formatterFor(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) { formatter = new Intl.DateTimeFormat(locale, options); formatters.set(key, formatter); }
  return formatter;
}
const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const FULL: Intl.DateTimeFormatOptions = { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" };

/** "3:04 PM" in the reader's locale. */
export const timeLabel = (iso: string, locale?: string) => formatterFor(locale, TIME).format(new Date(iso));

/** The full date and time, for a time's tooltip. */
export const fullTimeLabel = (iso: string, locale?: string) => formatterFor(locale, FULL).format(new Date(iso));

/** Who wrote it, as an identity: the same person through a key is a different identity ("via"). */
// A webhook's messages group only under the same shown name and picture: a `username` override (D1574)
// starts a full row, so the name it posted under (and its BOT badge) is never hidden in a compact one.
const identity = (author: MessageAuthor | null, via: string | null) => author ? `${author.kind}:${author.id}:${via ?? ""}${author.kind === "webhook" ? `:${author.name}:${author.emoji ?? ""}` : ""}` : "";

type Groupable = { identity: string; at: number; breaks: boolean };

const groupableOf = (message: MessageView): Groupable => ({
  identity: identity(message.author, message.via),
  at: Date.parse(message.createdAt),
  breaks: message.deleted || (message.threadRootId !== null && message.broadcast)
});

/** Whether `current` shows as a compact row under `previous` (nothing between them). */
export function groupsWith(previous: Groupable | null, current: Groupable): boolean {
  if (!previous || previous.breaks || current.breaks || !current.identity || previous.identity !== current.identity) return false;
  const gap = current.at - previous.at;
  return gap >= 0 && gap < GROUP_WINDOW_MS;
}

/**
 * The first unread message for the "New" line: the first message after the read position that someone
 * else wrote (your own messages and system rows never count, as on the server, T768).
 */
export function firstUnreadSeq(messages: readonly MessageView[], lastReadSeq: number | null, me: string): number | null {
  if (lastReadSeq === null) return null;
  for (const message of messages) {
    if (message.seq > lastReadSeq && message.kind === "user" && !message.deleted && message.author?.id !== me) return message.seq;
  }
  return null;
}

/**
 * The rows to draw for a list of messages (oldest first) and the optimistic sends after them. A run of
 * consecutive system messages is one row; `newLineSeq` puts the "New" line before the first message at
 * or after it.
 */
export function timelineItems(messages: readonly MessageView[], pending: readonly PendingMessage[], options: { newLineSeq?: number | null; now?: Date; locale?: string } = {}): TimelineItem[] {
  const items: TimelineItem[] = [];
  const now = options.now ?? new Date();
  let day = "";
  let previous: Groupable | null = null;
  let newLinePlaced = options.newLineSeq === null || options.newLineSeq === undefined;
  let systemRun: MessageView[] | null = null;
  const startDay = (iso: string) => {
    const key = dayKey(iso);
    if (key === day) return false;
    day = key;
    items.push({ type: "day", key: `day-${key}`, label: dayLabel(iso, now, options.locale) });
    return true;
  };
  for (const message of messages) {
    let broke = startDay(message.createdAt);
    if (!newLinePlaced && message.seq >= options.newLineSeq!) {
      newLinePlaced = true;
      items.push({ type: "new", key: "new-line" });
      broke = true;
    }
    if (broke) { previous = null; systemRun = null; }
    if (message.kind === "system") {
      if (systemRun) systemRun.push(message);
      else {
        systemRun = [message];
        items.push({ type: "system", key: `system-${message.id}`, messages: systemRun });
      }
      previous = null;
      continue;
    }
    systemRun = null;
    const current = groupableOf(message);
    items.push({ type: "message", key: message.clientId ?? message.id, message, compact: groupsWith(previous, current) });
    previous = current;
  }
  for (const item of pending) {
    if (startDay(item.createdAt)) previous = null;
    const current: Groupable = { identity: identity(item.author, null), at: Date.parse(item.createdAt), breaks: item.status === "failed" || item.broadcast };
    items.push({ type: "pending", key: item.clientId, pending: item, compact: groupsWith(previous, current) });
    previous = current;
  }
  return items;
}

/**
 * The rows split by day: each day is its own group, so its sticky pill stays inside it (a later day's
 * pill never lands on top of an earlier, wider one).
 */
export function dayGroups(items: readonly TimelineItem[]): Array<{ key: string; label: string | null; items: TimelineItem[] }> {
  const groups: Array<{ key: string; label: string | null; items: TimelineItem[] }> = [];
  for (const item of items) {
    if (item.type === "day") { groups.push({ key: item.key, label: item.label, items: [] }); continue; }
    if (!groups.length) groups.push({ key: "rows", label: null, items: [] });
    groups.at(-1)!.items.push(item);
  }
  return groups;
}

/** Rows a channel opening at its bottom draws in its first frame; the rest follow right after it painted (D1518: a switch within 50 ms). */
export const FIRST_FRAME_ROWS = 30;
/**
 * D1534: only a list longer than a page paints progressively (a channel evicted from the kept panes,
 * back with up to 200 cached rows). A first page (50 rows) paints whole in its first frame: the day
 * holding it never grows after first paint, so loading a channel makes no layout shift.
 */
export const PROGRESSIVE_FROM_ROWS = 120;
/** Whether a visit opening at the bottom paints the newest rows first (the rest a frame later). */
export const paintsProgressively = (rows: number) => rows > PROGRESSIVE_FROM_ROWS;

/**
 * The newest `count` rows, starting with the day they fall in (so the top one keeps its day band).
 * Everything when there are not more.
 */
export function tailItems(items: readonly TimelineItem[], count: number): readonly TimelineItem[] {
  if (items.length <= count) return items;
  const start = items.length - count;
  const tail = items.slice(start);
  if (tail[0]!.type === "day") return tail;
  for (let index = start - 1; index >= 0; index -= 1) if (items[index]!.type === "day") return [items[index]!, ...tail];
  return tail;
}

/** A row's height for space held before it is drawn (between a compact row and a full one). */
export const RESERVED_ROW_PX = 40;

/**
 * The rows of the first frame's top day that `tailItems` left out (D1534): the first frame holds their
 * place, so the day (its band, its box) does not grow from where it first painted when they arrive,
 * which the browser counts as a layout shift. 0 when the cut falls on a day's start.
 */
export function omittedInFirstDay(items: readonly TimelineItem[], count: number): number {
  if (items.length <= count) return 0;
  const start = items.length - count;
  if (items[start]!.type === "day") return 0;
  let omitted = 0;
  for (let index = start - 1; index >= 0 && items[index]!.type !== "day"; index -= 1) if (items[index]!.type !== "new") omitted += 1;
  return omitted;
}

/** The `nook.blocks/v1` block types this client draws (Blocks.tsx). */
export const KNOWN_BLOCK_TYPES: ReadonlySet<string> = new Set(["header", "section", "divider", "context", "table", "code", "list", "status", "actions"]);

/** Whether a card has at least one block this client can draw; if not, the message's text is shown instead (A9). */
export const hasKnownBlock = (blocks: readonly { type: string }[]) => blocks.some((block) => KNOWN_BLOCK_TYPES.has(block.type));

const names = (people: readonly MessageAuthor[]) => {
  const list = people.map((person) => person.name);
  if (list.length <= 1) return list[0] ?? "someone";
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, and ${list.at(-1)}`;
};

/** A system message as a sentence. */
export function systemText(system: SystemMessage | null): string {
  if (!system) return "";
  const actor = system.actor?.name ?? "Someone";
  switch (system.type) {
    case "joined": return `${actor} joined.`;
    case "left": return `${actor} left.`;
    case "added": return `${actor} added ${names(system.users)}.`;
    case "removed": return `${actor} removed ${names(system.users)}.`;
    case "renamed": return system.from && system.to ? `${actor} renamed the channel from #${system.from} to #${system.to}.` : `${actor} renamed the channel.`;
    // MSG-C system lines (D1555, D1556, D1559, D1543), final wording (review C).
    case "pinned": return `${actor} pinned a message.`;
    case "archived": return `${actor} archived this channel. It is read-only now.`;
    case "unarchived": return `${actor} unarchived this channel.`;
    case "converted": return system.from === "group_dm" ? `${actor} turned this conversation into a private channel.`
      : system.to === "public" ? `${actor} made this channel public.` : `${actor} made this channel private.`;
    case "owner": return `${actor} is now the owner of this channel.`;
    default: return "";
  }
}

/** A thread summary's second half: "Last reply today at 3:04 PM" / "Last reply Monday, December 1". */
export function lastReplyLabel(iso: string | null, now = new Date(), locale?: string): string {
  if (!iso) return "";
  const day = dayLabel(iso, now, locale);
  return day === "Today" || day === "Yesterday" ? `Last reply ${day.toLowerCase()} at ${timeLabel(iso, locale)}` : `Last reply ${day}`;
}

/** "1 reply" / "12 replies". */
export const repliesLabel = (count: number) => `${count} ${count === 1 ? "reply" : "replies"}`;

/** Under an incoming webhook's message whose payload had parts Nook cannot show (D1574). */
export const droppedText = (count: number) => count === 1 ? "1 part of this message could not be shown." : `${count} parts of this message could not be shown.`;
