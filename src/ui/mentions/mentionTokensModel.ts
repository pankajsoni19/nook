import { AGENT_MENTION_PATTERN, agentMentionMarkdown, blankCode, CHANNEL_MENTION_PATTERN, channelMentionMarkdown, mentionScanText, MESSAGE_LIMITS, type ChannelKind, type MentionableAgent, type MentionablePerson, type MessageMentions, type MessageView } from "../../../shared/messages";
import { MENTION_PATTERN, mentionMarkdown } from "../../../shared/itemActivity";
import type { MentionTrigger } from "./mentionModel";

/**
 * @mentions in Messages (docs/plan/MESSAGES.md §7.3, D1538). Pure. Messages store the app's mention
 * syntax (`@[Name](user:<id>)`, `@[channel](channel:<id>)`); the timeline draws each as a chip with the
 * person's CURRENT name (the message's `mentions.users`), so the stored label and the raw syntax never
 * show. Code spans and fenced blocks are left exactly as written.
 *
 * Lives in src/ui/mentions/ (moved from src/messages/messageMentionsModel.ts in MSG-F, D1602) because
 * the shared mention box (MentionTextarea, mentionUnits) uses its tokens too: `MentionToken`,
 * `findMentions`, `textEdit`, `rebaseTokens`, `liveTokens`, `tokensAfterPick`, `storedMentions`,
 * `displayMentions`. Not to be confused with ./mentionModel.ts (the "@query" trigger and the people
 * picker's keyboard, shared with the rich editor).
 */

type Found = { start: number; end: number; kind: MentionKind; id: string; label: string };
/** MSG-E: `agent` is `@[Name](agent:<id>)` (D1581). */
export type MentionKind = "user" | "channel" | "agent";

/** Every mention outside code and outside a link's text (MSG-I, D1617: as the server reads them), in order (positions in the original text). */
export function findMentions(markdown: string): Found[] {
  const text = mentionScanText(markdown);
  const found: Found[] = [];
  for (const match of text.matchAll(new RegExp(MENTION_PATTERN.source, "gi"))) found.push({ start: match.index!, end: match.index! + match[0].length, kind: "user", id: match[2]!.toLowerCase(), label: match[1]! });
  for (const match of text.matchAll(new RegExp(CHANNEL_MENTION_PATTERN.source, "gi"))) found.push({ start: match.index!, end: match.index! + match[0].length, kind: "channel", id: match[2]!.toLowerCase(), label: match[1]! });
  if (text.includes("(agent:")) for (const match of text.matchAll(new RegExp(AGENT_MENTION_PATTERN.source, "gi"))) found.push({ start: match.index!, end: match.index! + match[0].length, kind: "agent", id: match[2]!.toLowerCase(), label: match[1]! });
  return found.sort((left, right) => left.start - right.start);
}

/** Mentions of a text the server recorded nothing for: every token renders as plain text (never `null`, which trusts every token). */
export const NO_MENTIONS: MessageMentions = Object.freeze({ users: Object.freeze({}) as Record<string, string>, channel: false, me: false });

/** One chip `chipPlan` kept: who (or `@channel`) and the label as written. */
export type PlannedChip = { kind: MentionKind; id: string; label: string };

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
  // MSG-E (D1548, D1585): an agent is a chip only for the FIRST agent token, and only when the server recorded it (it started a run).
  let agentSeen = false;
  for (const mention of findMentions(markdown)) {
    const firstAgent = mention.kind === "agent" && !agentSeen;
    if (mention.kind === "agent") agentSeen = true;
    const real = mention.kind === "user"
      ? mentions === null || Object.prototype.hasOwnProperty.call(mentions.users ?? {}, mention.id)
      // MSG-E fixes (C): an unsent row (`mentions` null) draws its agent token as plain "@Name" until the server records it (a failed send must not look like a started run).
      : mention.kind === "agent" ? firstAgent && mentions !== null && Object.prototype.hasOwnProperty.call(mentions.agents ?? {}, mention.id)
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

/** The name a person's (or, MSG-E, an agent's) chip shows: the current name, else the label stored when the message was written. */
export const mentionName = (mentions: MessageMentions | null | undefined, id: string, label: string, kind: MentionKind = "user") => (kind === "agent" ? mentions?.agents?.[id] : mentions?.users?.[id]) ?? label;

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
    out += mention.kind === "channel" ? "@channel" : `@${mentionName(mentions, mention.id, mention.label, mention.kind)}`;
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

/**
 * One row of the composer's @ list: a person (members first, then people not in the conversation) or
 * `@channel`; `disabled` says why `@channel` cannot be used here (review C B3: shown, not picked).
 */
export type MentionRow = { kind: "person"; person: MentionablePerson } | { kind: "channel"; disabled?: string }
  /** MSG-E (D1584): an agent you may ask here; `disabled` when the box already holds one ("One agent per message"). `more`: "Show all" agents. */
  | { kind: "agent"; agent: MentionableAgent; disabled?: string } | { kind: "more"; count: number };

/** With nothing typed, the agents shown under people before "Show all" (MSG-E). */
export const AGENTS_IDLE = 3;
export const ONE_AGENT = "One agent per message";

/**
 * MSG-E fixes (C): the @ list's one hint line when no one matches in a DM or a group DM (agents are not
 * asked there): known from the conversation's own view (`you.agentsReason`), no request, no agent names.
 */
export const DM_AGENTS_HINT = "Agents can be asked in channels and in your own notes.";
export const agentsHint = (reason: string | null | undefined) => reason === "dm" ? DM_AGENTS_HINT : null;

/** With nothing typed, the people shown before the Agents group (MSG-E fixes A3): the most recently active. */
export const PEOPLE_BEFORE_AGENTS = 4;

/** How well a name matches a typed query: 0 it starts with it, 1 a word does, 2 it contains it, 3 not at all. */
export function nameMatch(name: string, query: string): number {
  const typed = query.trim().toLowerCase();
  if (!typed) return 0;
  const lower = name.toLowerCase();
  return lower.startsWith(typed) ? 0 : lower.split(/\s+/).some((word) => word.startsWith(typed)) ? 1 : lower.includes(typed) ? 2 : 3;
}

/**
 * Where the Agents group goes among the people (MSG-E fixes A3; a 34-member channel had them at row 21).
 * Nothing typed: after the first PEOPLE_BEFORE_AGENTS people (the list's most recently active), then the
 * rest. Typed: an agent whose name STARTS with the query goes above every person whose name does not
 * (who only has a word starting with it, or contains it); the other agents follow the people who match
 * as well or better, and always come before people who are not in the conversation.
 */
export function withAgents(rows: readonly MentionRow[], agents: readonly MentionRow[], query = ""): MentionRow[] {
  if (!agents.length) return [...rows];
  const typed = query.trim();
  const insert = (list: readonly MentionRow[], at: number, items: readonly MentionRow[]) => at < 0 ? [...list, ...items] : [...list.slice(0, at), ...items, ...list.slice(at)];
  const outsider = (list: readonly MentionRow[]) => list.findIndex((row) => row.kind === "person" && !row.person.member);
  if (!typed) {
    // `@channel` (placed after the best three people) moves after the agents, so they start at row five (QA 1280/390: in view without scrolling).
    const channelAt = rows.findIndex((row) => row.kind === "channel");
    const people = channelAt > 0 ? rows.filter((_, index) => index !== channelAt) : [...rows];
    let seen = 0;
    let at = -1;
    for (let index = 0; index < people.length; index += 1) {
      const row = people[index]!;
      if (row.kind === "person" && !row.person.member) { at = index; break; }
      if (row.kind === "person") seen += 1;
      if (seen === PEOPLE_BEFORE_AGENTS) { at = index + 1; break; }
    }
    if (channelAt > 0 && (at < 0 || channelAt <= at)) return insert(people, at, [...agents, rows[channelAt]!]);
    // `@channel` already after the insertion point (or first): `people` and `rows` agree up to it.
    return insert(rows, at, agents);
  }
  const strong = agents.filter((row) => row.kind === "agent" && nameMatch(row.agent.name, typed) === 0);
  const rest = agents.filter((row) => !strong.includes(row));
  const weakestScore = rest.reduce((worst, row) => row.kind === "agent" ? Math.min(worst, nameMatch(row.agent.name, typed)) : worst, 3);
  // The weaker agents (and "Show all"): after the people who match at least as well, before people outside the conversation.
  let out = [...rows];
  if (rest.length) {
    const firstOutside = outsider(out);
    const worse = out.findIndex((row) => row.kind === "person" && nameMatch(row.person.name, typed) > weakestScore);
    const at = worse < 0 ? firstOutside : firstOutside < 0 ? worse : Math.min(worse, firstOutside);
    out = insert(out, at, rest);
  }
  if (strong.length) {
    const firstWeaker = out.findIndex((row) => (row.kind === "person" && (nameMatch(row.person.name, typed) > 0 || !row.person.member)) || row.kind === "agent" || row.kind === "more");
    out = insert(out, firstWeaker, strong);
  }
  return out;
}

/**
 * MSG-E (D1584): the "Agents" group after people. Typed: matching agents ranked by how well the name
 * matches (starts with the query, a word starts with it, contains it), then by name; nothing typed: the
 * first AGENTS_IDLE and a "Show all" row unless `all`. `taken`: the box already holds an agent, so every
 * agent row is shown disabled with the reason (one agent per message).
 */
export function agentRows(agents: readonly MentionableAgent[], query: string, options: { all?: boolean; taken?: boolean } = {}): MentionRow[] {
  const typed = query.trim().toLowerCase();
  const score = (name: string) => { const lower = name.toLowerCase(); return lower.startsWith(typed) ? 0 : lower.split(/\s+/).some((word) => word.startsWith(typed)) ? 1 : lower.includes(typed) ? 2 : 3; };
  const ranked = typed ? agents.filter((agent) => score(agent.name) < 3).sort((left, right) => score(left.name) - score(right.name) || byName(left.name, right.name)) : [...agents];
  const shown = typed || options.all ? ranked : ranked.slice(0, AGENTS_IDLE);
  const rows: MentionRow[] = shown.map((agent) => options.taken ? { kind: "agent", agent, disabled: ONE_AGENT } : { kind: "agent", agent });
  return shown.length < ranked.length ? [...rows, { kind: "more", count: ranked.length }] : rows;
}

/**
 * The rows for a query: people as the server ordered them (members first), and `@channel` when you may
 * use it here (or, with `blocked`, a disabled `@channel` row saying why): first when the query is a
 * start of "channel" (or "here", "everyone", as people type in Slack), after the best matches when
 * nothing is typed, absent otherwise.
 */
export function mentionRows(people: readonly MentionablePerson[], canMentionChannel: boolean, query: string, blocked: string | null = null): MentionRow[] {
  const rows: MentionRow[] = people.map((person) => ({ kind: "person", person }));
  if (!canMentionChannel && !blocked) return rows;
  const channel: MentionRow = canMentionChannel ? { kind: "channel" } : { kind: "channel", disabled: blocked! };
  const typed = query.trim().toLowerCase();
  if (!typed) return [...rows, channel];
  if (["channel", "here", "everyone"].some((word) => word.startsWith(typed))) return [channel, ...rows];
  return rows;
}

/** Where `@channel` goes in the list when nothing is typed: right after the best few matches, not after twenty people (review C B3). */
export const CHANNEL_ROW_AFTER = 3;

/** Names in a natural order: "Person 2" before "Person 10". */
const byName = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });

/**
 * Whether `@channel` may be used in a conversation and, when a poster may not because it is large,
 * why (review C B3). Never in a 1:1 DM (there is no one else to tell). `reach`: the other members.
 */
export type ChannelMentionRule = { allowed: boolean; blocked: string | null; reach: number };
export function channelMentionRule(view: { kind: ChannelKind; memberCount: number; you: { canPost: boolean; canMentionChannel?: boolean } }): ChannelMentionRule {
  const reach = Math.max(0, view.memberCount - 1);
  if (view.kind === "dm" || !view.you.canPost) return { allowed: false, blocked: null, reach };
  if (view.you.canMentionChannel) return { allowed: true, blocked: null, reach };
  return { allowed: false, blocked: view.memberCount > MESSAGE_LIMITS.channelMentionOpenMax ? `Only managers can use @channel in conversations over ${MESSAGE_LIMITS.channelMentionOpenMax} people` : null, reach };
}

/**
 * The line under the composer while its text holds `@channel` (outside code) (review C B3): why it will
 * not notify anyone, or, in a large conversation where you may use it, how many it will tell. A note,
 * never a blocking dialog; null when there is nothing to say.
 */
export function channelMentionNote(text: string, rule: ChannelMentionRule): string | null {
  if (!holdsChannelMention(text)) return null;
  if (rule.blocked) return `@channel won't notify anyone here: ${rule.blocked.charAt(0).toLowerCase()}${rule.blocked.slice(1)}.`;
  if (rule.allowed && rule.reach >= MESSAGE_LIMITS.channelMentionOpenMax) return `@channel will notify the ${rule.reach} other people here.`;
  return null;
}

/** The text holds an `@channel` that counts (outside code and link text, not inside a word; D1618). */
function holdsChannelMention(text: string): boolean {
  if (!text.includes("@channel")) return false;
  const blanked = mentionScanText(text);
  for (let at = blanked.indexOf("@channel"); at >= 0; at = blanked.indexOf("@channel", at + 1)) if (opensMention(text, at) && closesMention(text, at + "@channel".length)) return true;
  return false;
}

/**
 * MSG-F (D1597): sending this asks first ("Notify all 35 people in #big-room?"): an `@channel` you may use
 * in a conversation at or above the note's size (the note says the same number beforehand). An edit asks
 * only when it adds one (`before`: the text it opened with; an edit notifies only mentions it adds). A
 * courtesy, not a control: the server's member limit and manager rule are unchanged (T811).
 */
export function channelMentionAsks(text: string, rule: ChannelMentionRule, before: string | null = null): boolean {
  return rule.allowed && rule.reach >= MESSAGE_LIMITS.channelMentionOpenMax && holdsChannelMention(text) && !(before !== null && holdsChannelMention(before));
}

/**
 * The list's order (MSG-B review): `@channel` where `mentionRows` put it; members by their latest
 * activity in the conversation when it is known (`activity`: author id → newest seq seen), the rest
 * alphabetically; yourself after the other members; people not in the conversation last (as the server
 * sent them, alphabetically).
 */
export function orderMentionRows(rows: readonly MentionRow[], me: string, activity: ReadonlyMap<string, number> = new Map()): MentionRow[] {
  const rank = (row: Extract<MentionRow, { kind: "person" }>) => !row.person.member ? 3 : row.person.id === me ? 2 : 1;
  const people = rows.filter((row): row is Extract<MentionRow, { kind: "person" }> => row.kind === "person");
  const sorted = [...people].sort((left, right) => rank(left) - rank(right)
    || (activity.get(right.person.id) ?? -1) - (activity.get(left.person.id) ?? -1)
    || byName(left.person.name, right.person.name));
  const channelAt = rows.findIndex((row) => row.kind === "channel");
  if (channelAt < 0) return sorted;
  const channel = rows[channelAt]!;
  return channelAt === 0 ? [channel, ...sorted] : [...sorted.slice(0, CHANNEL_ROW_AFTER), channel, ...sorted.slice(CHANNEL_ROW_AFTER)];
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
 * `@channel`) and what it stands for. `at` is where its "@" stands NOW (MSG-E fixes A2: moved with
 * every edit by `rebaseTokens`; two people with the same name are told apart by place).
 */
export type MentionToken = { text: string; kind: MentionKind; id: string; at: number };

const displayName = (name: string) => name.replace(/[\n\r]+/g, " ").trim();
/** What a box shows for a row: "@Name" or "@channel". */
export const tokenText = (row: MentionRow) => row.kind === "channel" ? "@channel" : row.kind === "agent" ? `@${displayName(row.agent.name)}` : row.kind === "person" ? `@${displayName(row.person.name)}` : "";

/**
 * The text after a row is picked at the "@query": the person's `@Name` (or `@channel`) and a space (one
 * already there is not doubled), the caret after it, and the token the box keeps for the send. Never
 * the stored syntax: no id is ever shown in a text box (D1545).
 */
export function insertMentionRow(text: string, trigger: MentionTrigger, caret: number, row: MentionRow, channelId: string): { text: string; caret: number; token: MentionToken } {
  const shown = tokenText(row);
  const after = text.slice(caret);
  const insert = after.startsWith(" ") ? shown : `${shown} `;
  const token: MentionToken = row.kind === "channel" ? { text: shown, kind: "channel", id: channelId.toLowerCase(), at: trigger.start }
    : row.kind === "agent" ? { text: shown, kind: "agent", id: row.agent.id.toLowerCase(), at: trigger.start } : { text: shown, kind: "user", id: (row as { person: MentionablePerson }).person.id.toLowerCase(), at: trigger.start };
  return { text: `${text.slice(0, trigger.start)}${insert}${after}`, caret: trigger.start + insert.length + (after.startsWith(" ") ? 1 : 0), token };
}

/**
 * The box's tokens after a pick (MSG-E fixes A2): the ones already there moved past the inserted name
 * (the "@query" it replaced drops any token it covered), then the new one at its place.
 */
export function tokensAfterPick(tokens: readonly MentionToken[], before: string, caretBefore: number, picked: { text: string; token: MentionToken }): MentionToken[] {
  // Everything after the caret was kept as it was: the edit ends where that text starts again.
  const keptFrom = picked.text.length - (before.length - caretBefore);
  const moved = rebaseTokens(tokens, before, picked.text, keptFrom).filter((token) => token.at !== picked.token.at);
  return [...moved, picked.token].sort((left, right) => left.at - right.at);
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
/** Markdown emphasis markers (bold, italic, strikethrough) that may wrap a mention (review C B5). */
const EMPHASIS = /[*_~]/;

/** An "@" that starts a mention: at the start or after a space or "(", with only emphasis markers between ("**@Priya**"). */
function opensMention(text: string, index: number): boolean {
  let at = index - 1;
  while (at >= 0 && EMPHASIS.test(text[at]!)) at -= 1;
  return at < 0 || BEFORE_AT.test(text[at]!);
}

/** A name ends here: no letter, digit or "_" right after it, once closing emphasis markers are passed ("@Priya**", "@Priya_"). */
function closesMention(text: string, end: number): boolean {
  let at = end;
  while (at < text.length && EMPHASIS.test(text[at]!)) at += 1;
  return at === end ? !WORD_CHAR.test(text[end] ?? "") : !WORD_CHAR.test(text[at] ?? "");
}

/**
 * Where one edit of a box's text happened (MSG-E fixes A2): `start`, and its end in the old text
 * (`oldEnd`) and in the new (`newEnd`). With the caret after the edit (a keystroke, a paste, a cut, an
 * undo), everything after the caret is taken as unchanged, so deleting the first of two equal names
 * is told from deleting the second; without it (a programmatic write), the longest common start and
 * end. Null when nothing changed.
 */
export function textEdit(before: string, after: string, caret: number | null = null): { start: number; oldEnd: number; newEnd: number } | null {
  if (before === after) return null;
  let suffix = -1;
  if (caret !== null && caret >= 0 && caret <= after.length && before.endsWith(after.slice(caret)) && before.length - (after.length - caret) >= 0) suffix = after.length - caret;
  let prefix = 0;
  if (suffix >= 0) {
    const limit = Math.min(after.length - suffix, before.length - suffix);
    while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
  } else {
    const limit = Math.min(before.length, after.length);
    while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
    suffix = 0;
    while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  }
  return { start: prefix, oldEnd: before.length - suffix, newEnd: after.length - suffix };
}

/**
 * The box's tokens after its text changed from `before` to `after` (MSG-E fixes A2): each token is
 * bound to its position. A token before the edit stays; one after it moves with the text; one the edit
 * touched is dropped (its text is no longer the one picked), except when the edit only wrapped it or
 * unwrapped it (formatting: `**@Priya**`), which moves it. A token whose text no longer stands exactly
 * at its place is dropped.
 */
export function rebaseTokens(tokens: readonly MentionToken[], before: string, after: string, caret: number | null = null): MentionToken[] {
  const edit = textEdit(before, after, caret);
  if (!edit) return tokens.filter((token) => after.startsWith(token.text, token.at));
  const delta = edit.newEnd - edit.oldEnd;
  const oldPart = before.slice(edit.start, edit.oldEnd);
  const newPart = after.slice(edit.start, edit.newEnd);
  const wrapped = oldPart && newPart.includes(oldPart) ? newPart.indexOf(oldPart) : -1;
  const unwrapped = newPart && oldPart.includes(newPart) ? oldPart.indexOf(newPart) : -1;
  return tokens.flatMap((token): MentionToken[] => {
    const end = token.at + token.text.length;
    if (end <= edit.start) return [token];
    if (token.at >= edit.oldEnd) return [{ ...token, at: token.at + delta }];
    if (wrapped >= 0 && token.at >= edit.start && end <= edit.oldEnd) return [{ ...token, at: token.at + wrapped }];
    if (unwrapped >= 0 && token.at >= edit.start + unwrapped && end <= edit.start + unwrapped + newPart.length) return [{ ...token, at: token.at - unwrapped }];
    return [];
  }).filter((token) => after.startsWith(token.text, token.at));
}

/**
 * The tokens that stand whole where they were picked (MSG-E fixes A2), by position: the token's text
 * exactly at `at`, outside code, opening and closing as a mention does. Two at one place: the later pick.
 */
export function liveTokens(text: string, tokens: readonly MentionToken[]): Map<number, MentionToken> {
  const live = new Map<number, MentionToken>();
  if (!tokens.length) return live;
  const blanked = blankCode(text);
  for (const token of tokens) {
    if (!token.text.startsWith("@") || !text.startsWith(token.text, token.at) || blanked.slice(token.at, token.at + token.text.length) !== token.text) continue;
    if (!opensMention(text, token.at) || !closesMention(text, token.at + token.text.length)) continue;
    live.set(token.at, token);
  }
  return live;
}

/**
 * The box's text as it is stored and sent (D1545). A token picked in this box becomes its mention only
 * where it stands, whole (MSG-E fixes A2: bound to its position and kind, never matched by its text,
 * so a person picked where an agent of the same name was deleted is the person; "whole": an "@" at the
 * start or after a space or "(", and no letter, digit or "_" right after; Markdown emphasis around it
 * counts as nothing, review C B5). Typed text: `@channel` becomes `@[channel](channel:<id>)` while you
 * may use it (`canMentionChannel`); a typed `@Full Name` of a member converts only when the @ list
 * resolved that exact name, to one person, for this conversation (`known`), and never to an agent.
 * Code spans and blocks, and mentions already in the stored syntax, are left exactly as written; the
 * longest typed name wins ("@Dan" vs "@Dan Kim").
 */
export function storedMentions(text: string, tokens: readonly MentionToken[], options: { channelId: string; canMentionChannel?: boolean; known?: ReadonlyMap<string, string | null> } = { channelId: "" }): string {
  if (!text.includes("@")) return text;
  const live = liveTokens(text, tokens);
  const typed = new Map<string, { kind: MentionKind; id: string }>();
  if (options.canMentionChannel && options.channelId) typed.set("@channel", { kind: "channel", id: options.channelId.toLowerCase() });
  for (const [name, id] of options.known ?? []) {
    const shown = `@${name}`;
    if (id && shown !== "@channel") typed.set(shown, { kind: "user", id });
  }
  if (!live.size && !typed.size) return text;
  const candidates = [...typed.keys()].sort((left, right) => right.length - left.length);
  const blanked = blankCode(text);
  const stored = findMentions(text);
  let out = "";
  let last = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (blanked[index] !== "@" || !opensMention(text, index)) continue;
    if (stored.some((mention) => index >= mention.start && index < mention.end)) continue;
    const token = live.get(index);
    const shown = token?.text ?? candidates.find((candidate) => text.startsWith(candidate, index)
      && blanked.slice(index, index + candidate.length) === candidate
      && closesMention(text, index + candidate.length));
    if (!shown) continue;
    const target = token ?? typed.get(shown)!;
    out += text.slice(last, index) + (target.kind === "channel" ? channelMentionMarkdown(target.id) : target.kind === "agent" ? agentMentionMarkdown(shown.slice(1), target.id) : mentionMarkdown(shown.slice(1), target.id));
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
    const shown = mention.kind === "channel" ? "@channel" : `@${displayName(mentionName(mentions, mention.id, mention.label, mention.kind)) || displayName(mention.label)}`;
    tokens.push({ text: shown, kind: mention.kind, id: mention.id, at: out.length });
    out += shown;
    last = mention.end;
  }
  return { text: out + markdown.slice(last), tokens };
}

/** The next row in a direction, wrapping (every row can be picked). */
export const moveRow = (count: number, current: number, direction: 1 | -1) => count ? ((current < 0 ? (direction === 1 ? -1 : 0) : current) + direction + count) % count : -1;

/** MSG-E (D1585): whether the box's text holds an agent picked in it that still stands whole where it was picked (the other agent rows are then disabled). */
export const holdsAgent = (text: string, tokens: readonly MentionToken[]) => tokens.some((token) => token.kind === "agent") && [...liveTokens(text, tokens).values()].some((token) => token.kind === "agent");
