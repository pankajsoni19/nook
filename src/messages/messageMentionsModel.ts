import { blankCode, CHANNEL_MENTION_PATTERN, channelMentionMarkdown, type MentionablePerson, type MessageMentions, type MessageView } from "../../shared/messages";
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

/** One chip `chipPlan` kept: who (or `@channel`) and the label as written. */
export type PlannedChip = { kind: "user" | "channel"; id: string; label: string };

/**
 * The Markdown the renderer is given, with chips only where they are real (MSG-B review B1): a mention
 * written `@[Name](user:<id>)` whose id the message's `mentions.users` lists (or, on an unsent row with
 * `mentions` null, any), and `@[channel](channel:<this conversation>)` when `mentions.channel` (or
 * unsent). Each becomes a link to `<nonce>:<index>` (the "@" dropped: the chip draws it), so the
 * renderer's `renderLink` knows it from any other link; the nonce is the caller's, unguessable per
 * mount. Everything else stays as written: a plain `[Admin](user:<id>)` link or a mention the server
 * did not record renders as plain text (MessageText), never as a chip.
 */
export function chipPlan(markdown: string, mentions: MessageMentions | null, channelId: string, nonce: string): { markdown: string; chips: PlannedChip[] } {
  if (!markdown.includes("@[")) return { markdown, chips: [] };
  const chips: PlannedChip[] = [];
  let out = "";
  let last = 0;
  const here = channelId.toLowerCase();
  for (const mention of findMentions(markdown)) {
    const real = mention.kind === "user"
      ? mentions === null || Object.prototype.hasOwnProperty.call(mentions.users ?? {}, mention.id)
      : mention.id === here && (mentions === null || mentions.channel);
    if (!real) continue;
    out += `${markdown.slice(last, mention.start)}[${mention.label}](${nonce}:${chips.length})`;
    chips.push({ kind: mention.kind, id: mention.id, label: mention.label });
    last = mention.end;
  }
  return { markdown: out + markdown.slice(last), chips };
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

/**
 * The list's order (MSG-B review): `@channel` where `mentionRows` put it; members by their latest
 * activity in the conversation when it is known (`activity`: author id → newest seq seen), the rest
 * alphabetically; yourself after the other members; people not in the conversation last (as the server
 * sent them, alphabetically).
 */
export function orderMentionRows(rows: readonly MentionRow[], me: string, activity: ReadonlyMap<string, number> = new Map()): MentionRow[] {
  const rank = (row: MentionRow) => row.kind === "channel" ? 0 : !row.person.member ? 3 : row.person.id === me ? 2 : 1;
  const people = rows.filter((row): row is Extract<MentionRow, { kind: "person" }> => row.kind === "person");
  const sorted = [...people].sort((left, right) => rank(left) - rank(right)
    || (activity.get(right.person.id) ?? -1) - (activity.get(left.person.id) ?? -1)
    || left.person.name.localeCompare(right.person.name));
  const channelAt = rows.findIndex((row) => row.kind === "channel");
  if (channelAt < 0) return sorted;
  return channelAt === 0 ? [{ kind: "channel" }, ...sorted] : [...sorted, { kind: "channel" }];
}

/** Who wrote last in a conversation (author id → their newest seq), for the @ list's order. */
export function authorActivity(messages: ReadonlyArray<Pick<MessageView, "seq" | "author" | "kind">>): Map<string, number> {
  const activity = new Map<string, number>();
  for (const message of messages) {
    if (message.kind !== "user" || !message.author) continue;
    if ((activity.get(message.author.id) ?? -1) < message.seq) activity.set(message.author.id, message.seq);
  }
  return activity;
}

/**
 * Whether the @ list closes for this query (MSG-B review B4): it contains a space and nobody matches
 * ("@ana and", "email me @ 5"), or it has run on over two spaces in a row or a fourth word (people's
 * names are at most three words in practice), whatever the list says.
 */
export function mentionListCloses(query: string, matches: number | null): boolean {
  if (/\s{2}/.test(query) || (query.trim().match(/\s+/g)?.length ?? 0) >= 3) return true;
  return matches === 0 && /\s/.test(query);
}

// ---------------------------------------------------------------- @Name in the text boxes (D1545)

/**
 * A mention picked (or opened for editing) in one text box: what the box shows (`@Daniel Kim`,
 * `@channel`) and what it stands for. `at` is where it was inserted (two people with the same name are
 * told apart by order).
 */
export type MentionToken = { text: string; kind: "user" | "channel"; id: string; at: number };

const displayName = (name: string) => name.replace(/[\n\r]+/g, " ").trim();
/** What a box shows for a row: "@Name" or "@channel". */
export const tokenText = (row: MentionRow) => row.kind === "channel" ? "@channel" : `@${displayName(row.person.name)}`;

/**
 * The text after a row is picked at the "@query": the person's `@Name` (or `@channel`) and a space (one
 * already there is not doubled), the caret after it, and the token the box keeps for the send. Never
 * the stored syntax: no id is ever shown in a text box (D1545).
 */
export function insertMentionRow(text: string, trigger: MentionTrigger, caret: number, row: MentionRow, channelId: string): { text: string; caret: number; token: MentionToken } {
  const shown = tokenText(row);
  const after = text.slice(caret);
  const insert = after.startsWith(" ") ? shown : `${shown} `;
  const token: MentionToken = row.kind === "channel" ? { text: shown, kind: "channel", id: channelId.toLowerCase(), at: trigger.start } : { text: shown, kind: "user", id: row.person.id.toLowerCase(), at: trigger.start };
  return { text: `${text.slice(0, trigger.start)}${insert}${after}`, caret: trigger.start + insert.length + (after.startsWith(" ") ? 1 : 0), token };
}

/** Members' names the @ list resolved for a conversation: name → id, or null when two members share it. */
export function mergeKnownNames(known: ReadonlyMap<string, string | null>, people: readonly MentionablePerson[]): Map<string, string | null> {
  const next = new Map(known);
  for (const person of people) {
    if (!person.member) continue;
    const name = displayName(person.name);
    if (!name) continue;
    const id = person.id.toLowerCase();
    next.set(name, next.has(name) && next.get(name) !== id ? null : id);
  }
  return next;
}

const BEFORE_AT = /[\s(]/;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * The box's text as it is stored and sent (D1545). Each `@Name` that matches a token picked in this
 * box and still stands whole (an "@" at the start or after a space or "(", and no letter, digit or "_"
 * right after) becomes `@[Name](user:<id>)`; `@channel` becomes `@[channel](channel:<id>)` when picked,
 * or typed while you may use it (`canMentionChannel`); a typed `@Full Name` of a member converts only
 * when the @ list resolved that exact name, to one person, for this conversation (`known`). A token
 * whose text was edited no longer matches and stays plain text; code spans and blocks, and mentions
 * already in the stored syntax, are left exactly as written. The longest name wins ("@Dan" vs "@Dan
 * Kim"); the same name picked for two people goes to them in the order they were picked in the text.
 */
export function storedMentions(text: string, tokens: readonly MentionToken[], options: { channelId: string; canMentionChannel?: boolean; known?: ReadonlyMap<string, string | null> } = { channelId: "" }): string {
  if (!text.includes("@")) return text;
  const byText = new Map<string, Array<{ kind: "user" | "channel"; id: string }>>();
  for (const token of [...tokens].sort((left, right) => left.at - right.at)) {
    const list = byText.get(token.text) ?? [];
    if (!list.some((item) => item.kind === token.kind && item.id === token.id)) list.push({ kind: token.kind, id: token.id });
    byText.set(token.text, list);
  }
  if (options.canMentionChannel && options.channelId && !byText.has("@channel")) byText.set("@channel", [{ kind: "channel", id: options.channelId.toLowerCase() }]);
  for (const [name, id] of options.known ?? []) {
    const shown = `@${name}`;
    if (id && !byText.has(shown) && shown !== "@channel") byText.set(shown, [{ kind: "user", id }]);
  }
  if (!byText.size) return text;
  const candidates = [...byText.keys()].sort((left, right) => right.length - left.length);
  const blanked = blankCode(text);
  const stored = findMentions(text);
  const used = new Map<string, number>();
  let out = "";
  let last = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (blanked[index] !== "@" || (index > 0 && !BEFORE_AT.test(text[index - 1]!))) continue;
    if (stored.some((mention) => index >= mention.start && index < mention.end)) continue;
    const shown = candidates.find((candidate) => text.startsWith(candidate, index)
      && blanked.slice(index, index + candidate.length) === candidate
      && !WORD_CHAR.test(text[index + candidate.length] ?? ""));
    if (!shown) continue;
    const targets = byText.get(shown)!;
    const count = used.get(shown) ?? 0;
    used.set(shown, count + 1);
    const target = targets[Math.min(count, targets.length - 1)]!;
    out += text.slice(last, index) + (target.kind === "channel" ? channelMentionMarkdown(target.id) : mentionMarkdown(shown.slice(1), target.id));
    last = index + shown.length;
    index = last - 1;
  }
  return out + text.slice(last);
}

/**
 * Stored text as a box shows it (an inline edit, a saved draft): each mention outside code as `@Name`
 * (the person's current name from `mentions.users`, else the label written) or `@channel`, with the
 * tokens that turn them back on save. Code is left as written.
 */
export function displayMentions(markdown: string, mentions: MessageMentions | null | undefined): { text: string; tokens: MentionToken[] } {
  if (!markdown.includes("@[")) return { text: markdown, tokens: [] };
  const tokens: MentionToken[] = [];
  let out = "";
  let last = 0;
  for (const mention of findMentions(markdown)) {
    out += markdown.slice(last, mention.start);
    const shown = mention.kind === "channel" ? "@channel" : `@${displayName(mentionName(mentions, mention.id, mention.label)) || displayName(mention.label)}`;
    tokens.push({ text: shown, kind: mention.kind, id: mention.id, at: out.length });
    out += shown;
    last = mention.end;
  }
  return { text: out + markdown.slice(last), tokens };
}

/** The next row in a direction, wrapping (every row can be picked). */
export const moveRow = (count: number, current: number, direction: 1 | -1) => count ? ((current < 0 ? (direction === 1 ? -1 : 0) : current) + direction + count) % count : -1;
