import { blankCode, CHANNEL_MENTION_PATTERN, channelMentionMarkdown, type MentionablePerson, type MessageMentions } from "../../shared/messages";
import { MENTION_PATTERN, mentionMarkdown } from "../../shared/itemActivity";
import type { MentionTrigger } from "../ui/mentions/mentionModel";

/**
 * @mentions in Messages (docs/plan/MESSAGES.md §7.3, D1538). Pure. Messages store the app's mention
 * syntax (`@[Name](user:<id>)`, `@[channel](channel:<id>)`); the timeline draws each as a chip with the
 * person's CURRENT name (the message's `mentions.users`), so the stored label and the raw syntax never
 * show. Code spans and fenced blocks are left exactly as written.
 */

type Found = { start: number; end: number; kind: "user" | "channel"; id: string; label: string };

/** Every mention outside code, in order (positions in the original text). */
export function findMentions(markdown: string): Found[] {
  const text = blankCode(markdown);
  const found: Found[] = [];
  for (const match of text.matchAll(new RegExp(MENTION_PATTERN.source, "gi"))) found.push({ start: match.index!, end: match.index! + match[0].length, kind: "user", id: match[2]!.toLowerCase(), label: match[1]! });
  for (const match of text.matchAll(new RegExp(CHANNEL_MENTION_PATTERN.source, "gi"))) found.push({ start: match.index!, end: match.index! + match[0].length, kind: "channel", id: match[2]!.toLowerCase(), label: match[1]! });
  return found.sort((left, right) => left.start - right.start);
}

/**
 * The Markdown the renderer is given: each mention's leading "@" dropped, so `[Name](user:<id>)` is
 * one link the Messages renderer draws as a chip (with the "@" inside it). Nothing else changes.
 */
export function chipMarkdown(markdown: string): string {
  if (!markdown.includes("@[")) return markdown;
  const found = findMentions(markdown);
  if (!found.length) return markdown;
  let out = "";
  let last = 0;
  for (const mention of found) {
    out += markdown.slice(last, mention.start);
    last = mention.start + 1;
  }
  return out + markdown.slice(last);
}

/** A mention link's target (`user:<id>`, `channel:<id>`), or null for any other link. */
export function mentionTarget(href: string): { kind: "user" | "channel"; id: string } | null {
  const match = /^(user|channel):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(href.trim());
  return match ? { kind: match[1]!.toLowerCase() as "user" | "channel", id: match[2]!.toLowerCase() } : null;
}

/** The name a person's chip shows: their current name, else the label stored when the message was written. */
export const mentionName = (mentions: MessageMentions | null | undefined, id: string, label: string) => mentions?.users?.[id] ?? label;

/**
 * The text with each mention as "@Name" (Copy text, a one-line preview): current names, "@channel".
 * Code is left as written.
 */
export function plainMentions(markdown: string, mentions: MessageMentions | null | undefined): string {
  if (!markdown.includes("@[")) return markdown;
  let out = "";
  let last = 0;
  for (const mention of findMentions(markdown)) {
    out += markdown.slice(last, mention.start);
    out += mention.kind === "channel" ? "@channel" : `@${mentionName(mentions, mention.id, mention.label)}`;
    last = mention.end;
  }
  return out + markdown.slice(last);
}

/** "Priya is not in this channel.", "Priya and Bo are…", "Priya, Bo and 2 others are…". */
export function notInChannelText(names: readonly string[], where: "channel" | "conversation"): string {
  if (!names.length) return "";
  const shown = names.length <= 3 ? names : [...names.slice(0, 2), `${names.length - 2} others`];
  const list = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return `${list} ${names.length === 1 ? "is" : "are"} not in this ${where}.`;
}

// ---------------------------------------------------------------- the @ list

/** One row of the composer's @ list: a person (members first, then people not in the conversation) or `@channel`. */
export type MentionRow = { kind: "person"; person: MentionablePerson } | { kind: "channel" };

/**
 * The rows for a query: people as the server ordered them (members first), and `@channel` when you may
 * use it here: first when the query is a start of "channel" (or "here", "everyone", as people type in
 * Slack), last when nothing is typed, absent otherwise.
 */
export function mentionRows(people: readonly MentionablePerson[], canMentionChannel: boolean, query: string): MentionRow[] {
  const rows: MentionRow[] = people.map((person) => ({ kind: "person", person }));
  if (!canMentionChannel) return rows;
  const typed = query.trim().toLowerCase();
  if (!typed) return [...rows, { kind: "channel" }];
  if (["channel", "here", "everyone"].some((word) => word.startsWith(typed))) return [{ kind: "channel" }, ...rows];
  return rows;
}

/** The text after a row is picked at the "@query" (a space follows; one already there is not doubled), and the caret. */
export function insertMentionRow(text: string, trigger: MentionTrigger, caret: number, row: MentionRow, channelId: string): { text: string; caret: number } {
  const mention = `${row.kind === "channel" ? channelMentionMarkdown(channelId) : mentionMarkdown(row.person.name, row.person.id)} `;
  const after = text.slice(caret);
  const insert = after.startsWith(" ") ? mention.trimEnd() : mention;
  return { text: `${text.slice(0, trigger.start)}${insert}${after}`, caret: trigger.start + insert.length + (after.startsWith(" ") ? 1 : 0) };
}

/** The next row in a direction, wrapping (every row can be picked). */
export const moveRow = (count: number, current: number, direction: 1 | -1) => count ? ((current < 0 ? (direction === 1 ? -1 : 0) : current) + direction + count) % count : -1;
