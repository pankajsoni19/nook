import { slugSegment } from "./friendlyUrls";
import type { ReactionAggregate } from "./reactions";
import type { MessageBlock } from "./messageBlocks";
import { MENTION_PATTERN } from "./itemActivity";

/**
 * Messages (docs/plan/MESSAGES.md, decisions D1500–D1522): the vocabulary the server, the client, and
 * the tests share. Pure.
 */

export const CHANNEL_KINDS = ["public", "private", "dm", "group_dm"] as const;
export type ChannelKind = typeof CHANNEL_KINDS[number];
/** The kinds people create in MSG-A (DMs come in MSG-B; the database accepts all four, D1509). */
export const CREATABLE_CHANNEL_KINDS = ["public", "private"] as const;

export const MEMBER_ROLES = ["owner", "manager", "member"] as const;
export type MemberRole = typeof MEMBER_ROLES[number];

/** What one person may do in a channel (server/messages/access.ts `channelLevel`, D1508). */
export const CHANNEL_LEVELS = ["none", "read", "post", "manage", "owner"] as const;
export type ChannelLevel = typeof CHANNEL_LEVELS[number];
export const CHANNEL_LEVEL_RANK: Record<ChannelLevel, number> = { none: 0, read: 1, post: 2, manage: 3, owner: 4 };

export const MESSAGE_LIMITS = {
  /** Characters of Markdown (people) or text (keys). */
  body: 40_000,
  channelName: 80,
  topic: 250,
  clientId: 64,
  /** Timeline and thread pages. */
  pageDefault: 50,
  pageMax: 100,
  /** Channels a browse page lists. */
  browsePage: 50,
  /** People added in one request. */
  addAtOnce: 50,
  /** Distinct repliers a thread summary names. */
  replyUsers: 5,
  /** Posts a minute per person in the web app (T770). */
  postsPerMinute: 30,
  /** Open event streams per person and per instance (T770). */
  streamsPerUser: 8,
  streamsPerInstance: 500,
  /** Events a stream replays on resume before it sends `reset` instead (D1507). */
  replayMax: 1_000,
  /** How long the event log keeps a row (D1505). */
  eventRetentionDays: 7,
  /** Events list_message_events returns at most. */
  eventPageMax: 100,
  /** Other people in a DM or group DM (D1537: 1–9 people including yourself). */
  dmOthersMax: 8,
  /** Mentions read from one message (D1538). */
  mentionsMax: 50,
  /** `@channel` is open to every member up to this many members; above it, managers and owners only (D1538). */
  channelMentionOpenMax: 30,
  /** Distinct emoji on one message (D1542). */
  reactionsPerMessage: 20,
  /** Search hits a page (default and most), and the per-person search rate (D1541, T775). */
  searchPage: 20,
  searchMax: 50,
  searchPerWindow: 20,
  searchWindowMs: 10_000,
  /** Threads and Mentions views (D1540). */
  threadsPage: 20,
  mentionsPage: 30,
  latestReplies: 3,
  /** People and mention pickers (D1537, D1538). */
  pickerMax: 20,
  /** Files on one message (D1553). */
  filesPerMessage: 10,
  /** Pins per conversation (D1555). */
  pinsPerChannel: 100,
  /** Conversations one forward may target (D1554). */
  forwardTargets: 5,
  /** The optional comment on a forward. */
  forwardComment: 4_000,
  /** The largest image side the server records (larger claims get no dimensions, T784). */
  imageSideMax: 50_000,
  /** Operator value suggestions (`GET /search/suggest`, D1560). */
  suggestMax: 10,
  /** Card button clicks (D1570): per person per 10 s, and per message per minute. */
  actionClicksPerPerson: 10,
  actionClicksPersonWindowMs: 10_000,
  actionClicksPerMessage: 30,
  actionClicksMessageWindowMs: 60_000,
  /** The feed held open (D1572): `wait` seconds at most; open long-polls and streams per key and per instance. */
  feedWaitMaxSeconds: 25,
  feedSlotsPerKey: 2,
  feedSlotsPerInstance: 100,
  /** Webhooks per channel and direction (D1574, D1575). */
  webhooksPerChannel: 10,
  webhookName: 80,
  /** Posts a minute per incoming webhook (D1574). */
  incomingPerMinute: 60,
  /** Outgoing word filters (D1575). */
  outgoingWords: 10,
  outgoingWordLength: 50,
  /** MSG-E (D1585): agent runs a conversation may start, per hour and per minute (on top of the Chat module's slots and budgets). */
  agentRunsPerHour: 20,
  agentRunsPerMinute: 5,
  /**
   * MSG-E review finding 1: each person's own share of a conversation's runs (checked before the
   * conversation's cap; refusal `YOUR_LIMIT`). A run cancelled before its first output gives its charge
   * back to the conversation, never to the person's share.
   */
  agentRunsPerPersonPerMinute: 2,
  agentRunsPerPersonPerHour: 8,
  /** MSG-E review finding 2: a conversation run's output tokens in all (each request asks for at most what is left, and never more than the agent's own setting). */
  agentReplyMaxTokens: 2_500,
  /** MSG-E review finding 2: model calls of a conversation run with the knowledge tool, and its wall clock in seconds (then `TIMEOUT`). */
  agentRunSteps: 3,
  agentRunTimeoutS: 120,
  /** MSG-E (D1582): what an agent reads of "that thread": the latest 50 messages, 24,000 characters at most. */
  agentContextMessages: 50,
  agentContextChars: 24_000,
  /** MSG-E (D1581): an agent's reply in a conversation, in characters (longer replies are cut with a marker). */
  agentReplyChars: 8_000,
  /** MSG-E (D1587): Nook links per message that get a preview card. */
  previewsPerMessage: 3,
  /** MSG-E fixes (B6): the first internal link destinations considered per message; the first `previewsPerMessage` the reader can open get a card. */
  previewCandidates: 10
} as const;

/** Lower-case letters, digits, `-` and `_`, 1–80 (Slack's rule, without the 21-character limit). */
export const CHANNEL_NAME = /^[a-z0-9_-]{1,80}$/;

/** A typed name as a channel name: lower case, spaces and dots to dashes, anything else dropped. */
export function normalizeChannelName(value: string): string {
  return value.trim().toLowerCase().replace(/^#+/, "").replace(/[\s.]+/g, "-").replace(/[^a-z0-9_-]/g, "").slice(0, MESSAGE_LIMITS.channelName);
}

/** Why a name cannot be a channel's, or null when it can. */
export function channelNameProblem(value: string): string | null {
  if (!value) return "Enter a name";
  if (value.length > MESSAGE_LIMITS.channelName) return `Names are at most ${MESSAGE_LIMITS.channelName} characters`;
  if (!CHANNEL_NAME.test(value)) return "Use lower-case letters, numbers, - and _ only";
  return null;
}

/**
 * The friendly paths (D1515): the short id is authoritative, the name only cosmetic. A DM or group DM
 * (no name, D1537) is `/messages/dm-<shortId>`; the server's ref parser reads the short id after the
 * last dash either way.
 */
export const messagesPath = (name: string | null, shortId: string) => name === null ? `/messages/dm-${shortId}` : `/messages/${slugSegment(name, shortId)}`;
export const isDmKind = (kind: ChannelKind) => kind === "dm" || kind === "group_dm";

/**
 * Where a message hit was written, after its author's name (⌘K, the search page; MSG-B review): a DM
 * from the other person is "· Direct message" (not "Priya Patel in Priya Patel"); your own message in a
 * DM is "in Priya Patel"; a group "in <its people>"; a channel "in #name".
 */
export function hitPlace(authorName: string, channel: { kind: ChannelKind; name: string; title: string }): { joiner: "in" | "·"; place: string } {
  if (channel.kind === "dm" && channel.title === authorName) return { joiner: "·", place: "Direct message" };
  return { joiner: "in", place: isDmKind(channel.kind) ? channel.title : `#${channel.name}` };
}
export const threadPath = (name: string | null, shortId: string, messageId: string) => `${messagesPath(name, shortId)}/t/${messageId}`;
export const messagePath = (name: string | null, shortId: string, messageId: string) => `${messagesPath(name, shortId)}/m/${messageId}`;

// ---------------------------------------------------------------- mentions (D1538)

/** `@channel` as stored: `@[channel](channel:<this conversation's id>)`. */
export const CHANNEL_MENTION_PATTERN = /@\[([^\[\]\n]{1,120})\]\(channel:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;
export const channelMentionMarkdown = (channelId: string) => `@[channel](channel:${channelId})`;
/**
 * MSG-J review (D1621): the cheap pre-check before the full reading; case-insensitive, as
 * `CHANNEL_MENTION_PATTERN` is (`@[channel](Channel:<ID>)` is the same mention). Here, not in the
 * client's composerModel, so the forward dialog's import keeps composerModel out of the Messages
 * chunk (D1623).
 */
export const mayHoldStoredChannelMention = (text: string) => /\(channel:/i.test(text);

/**
 * The Markdown with fenced code blocks and inline code spans blanked out (same length, spaces), so
 * nothing written as code counts as a mention. Linear on any input: fences are found line by line, and
 * each backtick run is matched to the next run of the same length with a pointer that only moves on.
 */
export function blankCode(markdown: string): string {
  const chars = markdown.split("");
  const blank = (from: number, to: number) => { for (let index = from; index < to; index += 1) if (chars[index] !== "\n") chars[index] = " "; };
  // Fenced blocks (``` or ~~~, up to three spaces of indent); an unclosed fence runs to the end.
  let offset = 0;
  let fence: { marker: string; start: number } | null = null;
  for (const line of markdown.split("\n")) {
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (match && match[1]![0] === fence.marker[0] && match[1]!.length >= fence.marker.length && line.trim() === match[1]) {
        blank(fence.start, offset + line.length);
        fence = null;
      }
    } else if (match) {
      fence = { marker: match[1]!, start: offset };
    }
    offset += line.length + 1;
  }
  if (fence) blank(fence.start, markdown.length);
  // Inline code: runs of backticks outside the blanked blocks.
  const text = chars.join("");
  const runs: Array<{ at: number; length: number }> = [];
  for (let index = 0; index < text.length;) {
    if (text[index] !== "`") { index += 1; continue; }
    let end = index;
    while (end < text.length && text[end] === "`") end += 1;
    runs.push({ at: index, length: end - index });
    index = end;
  }
  const byLength = new Map<number, number[]>();
  runs.forEach((run, index) => { const list = byLength.get(run.length) ?? []; list.push(index); byLength.set(run.length, list); });
  const pointer = new Map<number, number>();
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index]!;
    const list = byLength.get(run.length)!;
    let next = pointer.get(run.length) ?? 0;
    while (next < list.length && list[next]! <= index) next += 1;
    pointer.set(run.length, next);
    if (next >= list.length) continue;
    const closer = runs[list[next]!]!;
    blank(run.at, closer.at + closer.length);
    pointer.set(run.length, next + 1);
    index = list[next]!;
  }
  return chars.join("");
}

/** What follows a mention's own `]`: `(user:`, `(channel:` or `(agent:` (MSG-I review, D1618). */
const MENTION_TARGET = /^\((?:user|channel|agent):/i;
/**
 * MSG-I (D1617): the text of every Markdown link (`[text](destination)`, images' alt text too) blanked
 * out (same length, spaces), so a mention written inside a link's text (`[see @[Priya](user:…)](https://…)`)
 * is not a mention. A mention's own brackets (`@[…](user:…)`, `channel:`, `agent:`) are not a
 * link's; an `@` in front of a link to anything else is (D1618). Linear: brackets and parentheses are paired in one pass with stacks (a backslash escapes the next character), and only the
 * outermost link of a nest is blanked. Run it on text whose code is already blanked (`blankCode`).
 */
export function blankLinkText(text: string): string {
  if (!text.includes("](")) return text;
  const closeOf = new Map<number, number>();
  const parenClosed = new Set<number>();
  const brackets: number[] = [];
  const parens: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") { index += 1; continue; }
    if (char === "[") brackets.push(index);
    else if (char === "]") { const open = brackets.pop(); if (open !== undefined) closeOf.set(open, index); }
    else if (char === "(") parens.push(index);
    else if (char === ")") { const open = parens.pop(); if (open !== undefined) parenClosed.add(open); }
  }
  const chars = text.split("");
  let blankedTo = -1;
  for (const open of [...closeOf.keys()].sort((left, right) => left - right)) {
    const close = closeOf.get(open)!;
    if (open <= blankedTo || (text[open - 1] === "@" && MENTION_TARGET.test(text.slice(close + 1, close + 10))) || text[close + 1] !== "(" || !parenClosed.has(close + 1)) continue;
    for (let index = open + 1; index < close; index += 1) if (chars[index] !== "\n") chars[index] = " ";
    blankedTo = close;
  }
  return chars.join("");
}

/** MSG-I (D1617): the text mentions are read from, on the server and in the timeline alike: code and link text blanked. */
export const mentionScanText = (markdown: string) => blankLinkText(blankCode(markdown));

/**
 * The people and `@channel` targets a message's Markdown mentions outside code and outside a link's
 * text (D1538, D1617): user ids in order, at most 50, lower case; `channelIds` the conversations named
 * by `@[channel](channel:<id>)`.
 */
export function extractMentions(markdown: string): { userIds: string[]; channelIds: string[] } {
  const text = mentionScanText(markdown);
  const userIds = [...new Set([...text.matchAll(MENTION_PATTERN)].map((match) => match[2]!.toLowerCase()))].slice(0, MESSAGE_LIMITS.mentionsMax);
  const channelIds = [...new Set([...text.matchAll(CHANNEL_MENTION_PATTERN)].map((match) => match[2]!.toLowerCase()))];
  return { userIds, channelIds };
}

/**
 * MSG-E (D1585): the agent a message's Markdown mentions: the FIRST `@[Name](agent:<id>)` outside code and link text
 * only (one agent per message; any later one is plain text), its id lower case; null when there is none.
 */
export function extractAgentMention(markdown: string): string | null {
  if (!markdown.includes("(agent:")) return null;
  const agent = new RegExp(AGENT_MENTION_PATTERN.source, "i").exec(mentionScanText(markdown));
  return agent ? agent[2]!.toLowerCase() : null;
}

/** MSG-E (D1581): an agent mention as stored: `@[Agent name](agent:<agent id>)`. */
export const AGENT_MENTION_PATTERN = /@\[([^\[\]\n]{1,120})\]\(agent:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;
export const agentMentionMarkdown = (name: string, agentId: string) => `@[${name.replace(/[[\]\n]/g, " ").slice(0, 120)}](agent:${agentId})`;

export type AuthorKind = "person" | "integration" | "webhook" | "agent";
/**
 * Who wrote a message. `webhook` (MSG-D, D1574): a message an incoming webhook posted: `id` is the
 * webhook's id (null once it was deleted with its channel's purge), `name` the name it posted under
 * (its own, or a `username` override that is never a team member's name), `addedBy` the person who
 * created it, `emoji` a catalog shortcode shown as its picture (`icon_emoji`). Always shown with a BOT badge.
 */
export type MessageAuthor = {
  id: string; name: string; avatarUrl: string | null; kind: AuthorKind; addedBy?: { id: string; name: string } | null; emoji?: string | null;
  /**
   * MSG-E (D1586): an agent's reply (`kind: "agent"`): `id` is the agent's id ("" once the agent was
   * purged), `name`, `icon` and `color` as they were when the reply was started (server-derived, never
   * input, T802), `runBy` the person who mentioned it and whose budget paid (null once their account is
   * gone). Always shown with an AI badge and "run by <name>".
   */
  icon?: string | null; color?: string | null; runBy?: { id: string; name: string } | null;
};

/** MSG-E (D1586): where an agent's reply stands. `running`: "Thinking…" (an empty placeholder); `done`: the answer is the message's text. */
export const AGENT_REPLY_STATES = ["running", "done", "failed", "cancelled"] as const;
export type AgentReplyStateName = typeof AGENT_REPLY_STATES[number];
/** Why an agent's reply failed, each with one plain sentence (`agentErrorText`). */
export const AGENT_FAILURE_CODES = ["BUDGET_USED_UP", "MODEL_UNAVAILABLE", "MODEL_ERROR", "EMPTY_ANSWER", "TIMEOUT", "REFUSED", "NO_LONGER_ALLOWED", "INTERRUPTED", "INTERNAL"] as const;
export type AgentFailureCode = typeof AGENT_FAILURE_CODES[number];
/**
 * The words after "Couldn't answer: " for a failed reply (`runBy`: the name of the person who ran it;
 * `owner`: the agent's owner's name, only when the reader may open the agent, MSG-E fixes B7).
 * `MODEL_UNAVAILABLE`: no answer reached Nook (unreachable, refused); `MODEL_ERROR`: the model answered
 * with an error; `EMPTY_ANSWER`: it answered with no text.
 */
export function agentErrorText(code: string | null | undefined, runBy: string | null | undefined, owner?: string | null): string {
  switch (code) {
    case "BUDGET_USED_UP": return runBy ? `${runBy}'s AI budget for today is used up.` : "the AI budget for today is used up.";
    case "MODEL_UNAVAILABLE": return "the AI model did not respond. Ask again in a moment.";
    case "MODEL_ERROR": return `the AI model returned an error. Ask again; if it keeps failing, tell ${owner ? `the agent's owner (${owner})` : "the agent's owner"}.`;
    case "EMPTY_ANSWER": return "the AI model sent back an empty answer. Ask again, perhaps in other words.";
    case "TIMEOUT": return "the answer took too long.";
    case "REFUSED": return "the agent can no longer be used here.";
    case "NO_LONGER_ALLOWED": return "this is no longer allowed here.";
    case "INTERRUPTED": return "the server restarted during the answer.";
    default: return "something went wrong.";
  }
}
/**
 * `MessageView.agent`: an agent reply's state for this reader; `canCancel` for the person who ran it and
 * the conversation's managers while it runs; `owner` (on `MODEL_ERROR` only): the agent's owner's name
 * when the reader may open the agent, else null.
 */
/**
 * `activitySeq` (MSG-G, review L2): the reply's activity mark (its `seq` until its answer finished or
 * failed, then the mark of that); a thread read sends the highest one the reader has drawn (T813).
 */
export type AgentReplyState = { state: AgentReplyStateName; error?: AgentFailureCode | null; owner?: string | null; canCancel: boolean; activitySeq?: number };

/**
 * MSG-E (D1584, D1585): why a mention of an agent did not start a run, told to the person who posted
 * only (`PostResult.agent.refused`); the message itself is posted and the mention reads as text.
 */
/** "once", "twice", "3 times": a count of runs in a refusal, from the setting. */
const timesWord = (count: number) => count === 1 ? "once" : count === 2 ? "twice" : `${count} times`;
export const AGENT_REFUSAL_CODES = ["AGENTS_OFF", "NOT_SET_UP", "ROLE_REFUSED", "NOT_HERE", "AGENT_UNAVAILABLE", "YOUR_LIMIT", "CONVERSATION_LIMIT", "BUSY", "BUDGET_USED_UP"] as const;
export type AgentRefusalCode = typeof AGENT_REFUSAL_CODES[number];
/** The sentence the composer shows under the poster's message for each refusal. */
export const AGENT_REFUSAL_TEXT: Record<AgentRefusalCode, string> = {
  AGENTS_OFF: "Agents are off in Messages for this workspace.",
  NOT_SET_UP: "AI isn't set up on this workspace yet.",
  ROLE_REFUSED: "Your role can't use agents.",
  NOT_HERE: "Agents can't be asked in this conversation.",
  AGENT_UNAVAILABLE: "That agent isn't available to you.",
  YOUR_LIMIT: `You've asked agents here ${timesWord(MESSAGE_LIMITS.agentRunsPerPersonPerHour)} in the last hour. Try again later.`,
  CONVERSATION_LIMIT: "Agents have answered a lot here in the last hour. Try again later.",
  BUSY: "You already have agent answers running; try again when one finishes.",
  BUDGET_USED_UP: "Your AI budget for today is used up."
};
/** MSG-E fixes (B7): which window of a limit refused a run (`PostResult.agent.window`, on `YOUR_LIMIT` and `CONVERSATION_LIMIT`). */
export type AgentLimitWindow = "minute" | "hour";
/**
 * A wait in plain words: "about a minute" up to 90 s, then whole minutes to the nearest ("about 2
 * minutes", "about 25 minutes"), "about an hour" from 59.5 minutes on. MSG-G (D1608): a one-minute
 * sliding window's wait after the person's second ask runs from 30 s to 90 s depending only on where
 * in the clock's minute the asks fell; rounding up to whole minutes made the same situation read
 * "about a minute" once and "about 2 minutes" seconds later. Up to 90 s it is one phrase now.
 */
export function aboutMinutes(seconds: number): string {
  if (seconds <= 90) return "about a minute";
  const minutes = Math.max(2, Math.round(seconds / 60));
  return minutes >= 60 ? "about an hour" : `about ${minutes} minutes`;
}
/**
 * The longest a one-minute sliding window can make someone wait with nothing known of its state: the
 * rest of its minute and a 1/limit share of the next (the previous minute's runs slide out). The
 * refusal's words when the server did not say (`retryAfterS` absent).
 */
const minuteWorstS = (limit: number) => Math.ceil(60 * (1 + 1 / Math.max(1, limit)));
/**
 * The refusal's sentence, worded for the window that refused it; the wait is the server's
 * (`PostResult.agent.retryAfterS`, from the limiter's own state), else the minute window's longest.
 * The counts come from MESSAGE_LIMITS.
 */
export function agentRefusalText(code: AgentRefusalCode, window?: AgentLimitWindow | null, retryAfterS?: number | null): string {
  const wait = retryAfterS && retryAfterS > 0 ? retryAfterS : null;
  if (code === "YOUR_LIMIT" && window === "minute") {
    return `You've just asked agents here ${timesWord(MESSAGE_LIMITS.agentRunsPerPersonPerMinute)}. Try again in ${aboutMinutes(wait ?? minuteWorstS(MESSAGE_LIMITS.agentRunsPerPersonPerMinute))}.`;
  }
  if (code === "CONVERSATION_LIMIT" && window === "minute") {
    return `Agents have answered a lot here in the last minute. Try again in ${aboutMinutes(wait ?? minuteWorstS(MESSAGE_LIMITS.agentRunsPerMinute))}.`;
  }
  if (wait && (code === "YOUR_LIMIT" || code === "CONVERSATION_LIMIT")) return `${AGENT_REFUSAL_TEXT[code].replace(/ Try again later\.$/, "")} Try again in ${aboutMinutes(wait)}.`;
  return AGENT_REFUSAL_TEXT[code];
}
/** `ChannelYou.agentsReason`: why the composer offers no agents here (nothing a member could not know). */
export type AgentsUnavailableReason = "off" | "not_set_up" | "role" | "dm" | "archived";

/**
 * MSG-E (D1587): a compact card for a link to something inside Nook, resolved for the reader when the
 * message is read (never stored, never cached across people). `href`: the item's in-app path (always
 * relative); `kind`: a work kind (`note`, `card`, `document`…) or `channel` / `message`; `icon`: a
 * lucide name.
 */
export type MessagePreview = { href: string; kind: string; title: string; subtitle?: string; icon?: string };

/** `owner`: the actor took ownership of a channel left without a live owner (D1543; review C). */
export type SystemEventType = "joined" | "left" | "added" | "removed" | "renamed" | "pinned" | "archived" | "unarchived" | "converted" | "owner";
/** A system message as readers see it: names resolved when read. */
export type SystemMessage = {
  type: SystemEventType;
  actor: MessageAuthor | null;
  users: MessageAuthor[];
  from?: string;
  to?: string;
  /** `pinned`: the message that was pinned. */
  messageId?: string;
};

/**
 * A file on a message (D1553): a document in its uploader's Files linked through the `message`
 * attachment host. `removed`: the uploader deleted it (it is in their Bin): only the id is sent.
 * `width`/`height`: read from the stored bytes when it was attached (PNG, JPEG, GIF, WebP), else null.
 * `url` opens it inline (the app's viewer); `downloadUrl` downloads it.
 */
export type MessageFile = {
  id: string;
  removed: boolean;
  name: string | null;
  mime: string | null;
  size: number | null;
  previewKind: "image" | "pdf" | "text" | "audio" | "video" | "none" | null;
  width: number | null;
  height: number | null;
  url: string | null;
  downloadUrl: string | null;
};

/** Who pinned a message and when (D1555). */
export type MessagePin = { by: MessageAuthor | null; at: string };

/** Where a forwarded message came from (D1554): the name only for a public channel; `href` only when you can read it now. */
export type ForwardSource = { kind: "public" | "private" | "dm" | "group_dm"; name?: string; href?: string };

/**
 * A forwarded message's snapshot (D1554), taken when it was forwarded and never changed. `sourceMessageId`
 * and `source.href` are present only for readers who can read the source now. `files`: the source's
 * files the forwarder did not upload (`notShared`); files they uploaded travel as this message's own `files`.
 */
export type ForwardView = {
  sourceMessageId?: string;
  /** `runBy` (MSG-E): an agent's answer keeps the name of the person who ran it. */
  author: { name: string; kind: AuthorKind; runBy?: string };
  createdAt: string;
  text: string;
  markdown: string;
  blocks: MessageBlock[] | null;
  source: ForwardSource;
  files: Array<{ name: string; notShared: true }>;
  /**
   * Who the snapshot may draw as mention chips (review C A2, D1548): only the people the source's mention
   * rows recorded when it was forwarded; `channel` and `me` are always false (a forward never mentions
   * anyone). Every other `@[label](user:…)` or `@[channel](channel:…)` token renders as plain text.
   */
  mentions: MessageMentions;
};

export type MessageView = {
  id: string;
  seq: number;
  channelId: string;
  threadRootId: string | null;
  broadcast: boolean;
  kind: "user" | "system";
  author: MessageAuthor | null;
  /** The key's name when it was posted through a person's key (server-derived, T765); null otherwise. */
  via: string | null;
  markdown: string;
  blocks: MessageBlock[] | null;
  /** Plain text: the Markdown's words and the blocks' projection. */
  text: string;
  system: SystemMessage | null;
  /** Your own message's client id (the optimistic row's key, D1522); null on everyone else's. */
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  /** A deleted message that still has replies: an empty tombstone (D1511). */
  deleted: boolean;
  replyCount: number;
  lastReplyAt: string | null;
  replyUsers: MessageAuthor[];
  /**
   * Reactions: `emoji` is the stored key, a curated key (`thumbs_up`, shared/reactions.ts) or, for
   * messages only (D1542), a catalog shortcode (its canonical name: `+1`, `sparkles`); the client
   * resolves the glyph from the curated table first, then the emoji catalog.
   */
  reactions: ReactionAggregate<string>[];
  href: string;
  /**
   * Who the message mentions (D1538), re-read when it is read: `users` maps each mentioned person's id
   * to their current name (people who no longer exist are left out, so the stored label shows);
   * `channel`: an allowed `@channel`; `me`: it mentions the reader, directly or by `@channel`.
   */
  mentions: MessageMentions;
  /** The reader's own thread state on a top-level message (D1540, T768); null on replies and system rows. */
  following: boolean | null;
  /** Replies by others after the reader's thread read position (0 when not following); null on replies and system rows. */
  threadUnread: number | null;
  /** Files (D1553), in the order they were attached. */
  files: MessageFile[];
  /** Pinned in its conversation (D1555), or null. */
  pinned: MessagePin | null;
  /** A forwarded message's snapshot (D1554), or null. */
  forward: ForwardView | null;
  /**
   * MSG-D (D1571): when a key last replaced this message's text or card with `update_message` (no
   * "(edited)" mark: `editedAt` is only for text a person edited), else null.
   */
  updatedAt: string | null;
  /** MSG-D (D1574): parts of an incoming webhook's message that could not be shown ("2 parts of this message could not be shown"); 0 otherwise. */
  droppedParts: number;
  /** MSG-E (D1586): an agent's reply (`author.kind === "agent"`): its state for this reader; null on every other message. Always sent by the server. */
  agent?: AgentReplyState | null;
  /**
   * MSG-E fixes (B4): on a thread root, the agent still answering in its thread (its name, as its
   * reply shows it to everyone there), so a reloaded summary says "… is thinking…"; null otherwise.
   */
  agentRunning?: { name: string } | null;
  /**
   * MSG-E (D1587): up to 3 previews of Nook links in the text, resolved for THIS reader when the view
   * is built (page loads, the thread, pins, Threads and Mentions, `GET /messages/:id`, post and edit
   * answers, and each stream frame, which is built for its recipient). [] when none; always sent by
   * the server (never in forwards' snapshots, search hits, notifications, webhooks or key tools).
   */
  previews?: MessagePreview[];
};

export type MessageMentions = {
  users: Record<string, string>; channel: boolean; me: boolean;
  /** MSG-E (D1548 extended): the agent this message mentioned AND whose mention was recorded (it started a run), id → current name. Any other `@[..](agent:..)` is plain text. */
  agents?: Record<string, string>;
};

/** A message as a search hit carries it (no body: the snippet is the text shown, T775). */
export type MessageBrief = {
  id: string; seq: number; channelId: string; threadRootId: string | null; author: MessageAuthor | null; via: string | null;
  createdAt: string; editedAt: string | null; href: string;
};

/**
 * A conversation as lists outside the channel list name it (Threads, Mentions, search hits): for a DM
 * or group DM, `name` is "" and `title` the other people's names; for a channel `title` is its name.
 */
export type ChannelBrief = { id: string; shortId: string; kind: ChannelKind; name: string; title: string; href: string; people: MessageAuthor[] };

export type ChannelYou = {
  level: ChannelLevel;
  role: MemberRole | null;
  canPost: boolean;
  canManage: boolean;
  canChangeRoles: boolean;
  canAddPeople: boolean;
  canJoin: boolean;
  canLeave: boolean;
  /**
   * The channel has no live owner and you are the one person who may take ownership (D1524, D1543):
   * the longest-standing live manager, else member, with the team role admin or member.
   */
  canClaimOwnership: boolean;
  /** Your own read position (null when you are not a member). Nobody else's is ever sent (T768). */
  lastReadSeq: number | null;
  /** A DM or group DM you are in: "Close conversation" hides it until the next message (D1537). */
  canHide: boolean;
  /** You may use `@channel` here (D1538: up to 30 members anyone, above that managers and owners). */
  canMentionChannel: boolean;
  /** Your own notification level (D1557): effective, and whether it is the default (channels: mentions; DMs: all). Null when not a member. */
  notify: NotifyLevel | null;
  notifyIsDefault: boolean;
  /** Your own mute and star (D1557, D1558); false when not a member. */
  muted: boolean;
  starred: boolean;
  /** You may attach files (D1553): a member whose team role may upload, while it is not archived. */
  canAttach: boolean;
  /** You may pin and unpin (D1555): anyone who can post, while it is not archived. */
  canPin: boolean;
  /** Archive or unarchive (D1556): managers and owners who can write content; never DMs. */
  canArchive: boolean;
  /** Move to the Bin (D1556): owners who can write content; never DMs. */
  canDelete: boolean;
  /** Conversions you may make (D1559): `private` for a group DM (any member who can write content); the other kind for a channel (owners). */
  canConvertTo: Array<"public" | "private">;
  /**
   * MSG-E (D1584): the `@` list offers agents here and a typed agent mention would start a run (the
   * switch on, AI set up, your role may chat, a channel you can post in or your own notes-to-self, not
   * archived). Always sent by the server.
   */
  canMentionAgents?: boolean;
  /** Why not, when `canMentionAgents` is false (null when it is true). */
  agentsReason?: AgentsUnavailableReason | null;
};

export type ChannelView = {
  id: string;
  shortId: string;
  kind: ChannelKind;
  name: string;
  /** What to show as the conversation's name: the channel name, or a DM's people ("Asha, Bo"). */
  title: string;
  /** A DM's or group DM's other members (yourself only in a DM with yourself); [] for channels. */
  people: MessageAuthor[];
  topic: string;
  href: string;
  revision: number;
  memberCount: number;
  /** How many messages are pinned here (D1555), so the header's count is drawn with the channel (no shift when the pins load; review C). */
  pinCount?: number;
  createdAt: string;
  updatedAt: string;
  /** When it was archived (D1556): read-only, out of members' lists, still readable by URL. */
  archivedAt: string | null;
  you: ChannelYou;
  /**
   * MSG-D (D1575): the destination hosts of this channel's active outgoing webhooks (sorted, unique),
   * shown to every reader as "Messages here are sent to <host>" (the banner); [] when none or when the
   * admin switch is off. Channel managers see the details in channel details → Integrations.
   */
  outgoing: { hosts: string[] };
};

/** Notification levels per conversation (D1557). */
export const NOTIFY_LEVELS = ["all", "mentions", "none"] as const;
export type NotifyLevel = typeof NOTIFY_LEVELS[number];
/** The default level: DMs and group DMs notify on every message, channels on mentions (D1557). */
export const defaultNotifyLevel = (kind: ChannelKind): NotifyLevel => isDmKind(kind) ? "all" : "mentions";
/** A stored level (`default` or one of the three) as the effective one. */
export const effectiveNotifyLevel = (kind: ChannelKind, stored: string): NotifyLevel =>
  (NOTIFY_LEVELS as readonly string[]).includes(stored) ? stored as NotifyLevel : defaultNotifyLevel(kind);

/** One of your channels in the bootstrap list. */
export type ChannelSummary = {
  id: string;
  shortId: string;
  kind: ChannelKind;
  name: string;
  topic: string;
  href: string;
  role: MemberRole;
  unread: boolean;
  /**
   * Unread messages that mention you (directly or by `@channel`; thread replies counted against your
   * thread read position) plus, in a DM or group DM, every unread message from someone else (D1539).
   */
  mentionCount: number;
  lastReadSeq: number;
  revision: number;
  /** As in ChannelView. */
  title: string;
  people: MessageAuthor[];
  /** The conversation's newest timeline sequence (to sort DMs by recent activity). */
  lastSeq: number;
  /**
   * What to sort DMs by (D1562): the newest of `lastSeq` and the moment you opened (or re-opened) it,
   * as a sequence value, so a just-opened empty DM keeps its place after a reload.
   */
  activitySeq: number;
  /** Your own level, mute and star (D1557, D1558). Muted: `unread` is false and `mentionCount` counts direct @mentions only. */
  notify: NotifyLevel;
  notifyIsDefault: boolean;
  muted: boolean;
  starred: boolean;
  /** Archived (D1556): left out of the bootstrap list; stream frames and `GET /channels?archived=1` still say so. */
  archivedAt: string | null;
};

/** `PATCH /channels/:ref/membership` (D1557, D1558): your own settings; `notify: "default"` resets the level. */
export type MembershipPatch = { notify?: NotifyLevel | "default"; muted?: boolean; starred?: boolean };
export type MembershipState = { notify: NotifyLevel; notifyIsDefault: boolean; muted: boolean; starred: boolean };

/** `GET /channels/:ref/pins` (D1555): newest pin first. */
export type PinsPage = { pins: Array<{ message: MessageView; pinnedBy: MessageAuthor | null; pinnedAt: string }> };

/** `POST /messages/:id/forward` (D1554): one new message per target, in target order. */
export type ForwardResult = { messages: MessageView[] };

/**
 * `POST /channels/:ref/convert` (D1559). `keyReachWidened`: a group DM became a channel, so its members'
 * API keys granted "every channel" now reach it (D1549 keeps DMs out of those grants).
 */
export type ConvertResult = { channel: ChannelView; keyReachWidened: boolean };

/** `GET /search/suggest?q=` (D1560): values for `in:` and `from:` the caller may use. */
export type SearchSuggestion = { kind: "channel" | "person"; operator: string; label: string; id: string; private?: boolean };

/** A public channel in Browse. */
export type BrowseChannel = {
  id: string; shortId: string; name: string; topic: string; href: string; memberCount: number; joined: boolean;
  /** `GET /channels?archived=1` (D1556): archived public channels and archived ones you are in. */
  kind?: ChannelKind; archivedAt?: string | null;
};

export type ChannelMemberView = { user: MessageAuthor; role: MemberRole; joinedAt: string };

/** Someone a manager may add (GET …/addable). */
export type AddableUser = MessageAuthor & { role: "admin" | "member" | "viewer" | "guest" };

/** `uploadLimitBytes`: the largest file an upload may be (the server's MAX_UPLOAD_BYTES), so the composer refuses a larger one before sending it. */
/**
 * `threadsUnread` (MSG-F): followed threads with unread replies across every conversation you can
 * read, as `GET /threads` lists them (the Threads row's count, exact beyond the first page).
 */
export type BootstrapResponse = { channels: ChannelSummary[]; lastEventId: number; uploadLimitBytes?: number; threadsUnread?: number };
/**
 * `GET /api/messages/unread` (D1536): the caller's own counts only, for the sidebar badge outside the
 * Messages screen. `unreadChannels`: your channels with unread messages; `mentions`: the sum of your
 * channels' `mentionCount` (0 until mentions ship).
 */
export type UnreadCounts = { unreadChannels: number; mentions: number };
export type TimelinePage = { messages: MessageView[]; hasMoreBefore: boolean; hasMoreAfter: boolean };

/** `POST …/messages` and `PATCH /messages/:id` (D1538): what the author should know about the mentions. */
export type PostWarning = { code: "CHANNEL_MENTION_NOT_ALLOWED"; message: string };
export type PostResult = {
  message: MessageView;
  /** People the message mentions who are not in the conversation (only people the author may see); nobody was notified. */
  notInChannel: MessageAuthor[];
  warnings: PostWarning[];
  /**
   * MSG-E (D1585): present only when the message (typed in the app) mentioned an agent: `started` with
   * the agent's "Thinking…" reply (`messageId`, in the thread), or `refused` with a code for the poster
   * only (the message was posted; the mention reads as text).
   */
  agent?: { started: true; messageId: string } | { refused: AgentRefusalCode; window?: AgentLimitWindow; retryAfterS?: number };
};

/** `GET /channels/:ref/mentionable` (D1538): members first, then (public channels, non-guests) people who could read it. */
export type MentionablePerson = MessageAuthor & { member: boolean };
/** MSG-E (D1584): an agent the caller may mention here (their own, or shared with them). */
export type MentionableAgent = { id: string; name: string; icon: string | null; color: string | null; description: string };
/** `agents` (MSG-E): [] unless the caller may mention agents in this conversation (`ChannelYou.canMentionAgents`). Always sent by the server. */
export type MentionableResponse = { people: MentionablePerson[]; canMentionChannel: boolean; agents?: MentionableAgent[] };

/** `GET /threads` (D1540). */
export type FollowedThread = { root: MessageView; latestReplies: MessageView[]; unread: number; channel: ChannelBrief };
export type ThreadsPage = { threads: FollowedThread[]; nextCursor: string | null };
/** `GET /mentions` (D1540). */
export type MentionHit = { message: MessageView; channel: ChannelBrief };
export type MentionsPage = { mentions: MentionHit[]; nextCursor: string | null };
/** `GET /search` (D1541). */
/** A hit's files (review C B4): the first three live files' names and kinds, and how many it has in all. */
export type HitFiles = { items: Array<{ name: string; previewKind: MessageFile["previewKind"] }>; count: number };
export type SearchHit = { message: MessageBrief; snippet: string; channel: ChannelBrief; files?: HitFiles };

/** A hit's files as one short line: "report.pdf", "report.pdf +2 more". */
export const hitFilesLine = (files: HitFiles | null | undefined) => !files?.items.length ? "" : files.count > 1 ? `${files.items[0]!.name} +${files.count - 1} more` : files.items[0]!.name;
export type SearchPage = { hits: SearchHit[]; nextCursor: string | null };
export type ThreadPage = { root: MessageView; replies: MessageView[]; hasMore: boolean };

export const MESSAGE_EVENT_TYPES = [
  "message.created", "message.updated", "message.deleted", "thread.updated", "reaction.changed",
  "channel.created", "channel.updated", "member.changed", "read.updated",
  // MSG-D (D1570): a card button click, for the card's author's keys only (never the web app's stream).
  "block_action"
] as const;
export type MessageEventType = typeof MESSAGE_EVENT_TYPES[number];

/**
 * The `data` of each stream frame (`GET /api/messages/events`), built when the frame is sent for the
 * person it is sent to (D1507). `message` is absent when the row is gone.
 */
export type MessageEventData =
  | { type: "message.created" | "message.updated"; channelId: string; messageId: string; message?: MessageView }
  | { type: "message.deleted"; channelId: string; messageId: string; message?: MessageView }
  | { type: "thread.updated"; channelId: string; messageId: string; message?: MessageView }
  | { type: "reaction.changed"; channelId: string; messageId: string; reactions?: ReactionAggregate<string>[] }
  | { type: "channel.created" | "channel.updated"; channelId: string; channel?: ChannelSummary }
  | { type: "member.changed"; channelId: string; userId: string; member?: ChannelMemberView | null; removed?: true; memberCount?: number; channel?: ChannelSummary }
  | ReadUpdatedData;

/**
 * Your own state in one conversation changed (own devices only, T768): you read it, someone mentioned
 * you or wrote in your DM (badges move live, D1539), it was hidden or un-hidden, or (with
 * `threadRootId`) your read position or follow in one of its threads changed. `channel` is your
 * summary of it, absent while it is hidden.
 */
export type ReadUpdatedData = {
  type: "read.updated"; channelId: string; lastReadSeq: number; unread: boolean; mentionCount: number; hidden: boolean;
  channel?: ChannelSummary;
  threadRootId?: string; following?: boolean; threadUnread?: number;
};
