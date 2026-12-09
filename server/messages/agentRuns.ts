import { randomBytes } from "node:crypto";
import { audit, changedRows, db, now } from "../db";
import { logger } from "../log";
import { toolResultEnd, toolResultMarker } from "../../shared/agents";
import { extractAgentMention, MESSAGE_LIMITS, type AgentFailureCode, type AgentLimitWindow, type AgentRefusalCode, type ChannelLevel, type MentionableAgent } from "../../shared/messages";
import { AgentError } from "../agents/status";
import { chargeRateWindows, type RateWindow } from "../agents/limits";
import {
  cancelConversationRun, chatUsable, conversationRunLive, insertConversationRun, launchConversationRun, prepareConversationRun, runnerMayChat, usableAgentsFor,
  type ConversationOutcome, type ConversationPlan
} from "../agents/conversation";
import { liveRunner } from "../agents/tools";
import { onWorkspaceSettingsChanged } from "../workspaceSettings";
import { channelLevel, levelAtLeast, type ChannelRow } from "./access";
import { agentAvailability, agentsSwitchOn, conversationAllowsAgents, isAgentReply } from "./agentState";
import type { EventInput } from "./events";
import { filesOf } from "./files";
import { notifyMessage } from "./notifications";
import { indexMessage } from "./search";
import { fallbackText, followUnlessUnfollowed, hasLink, messageRow, MessagesError, nextSeq, notFound, removeAgentPlaceholder, requireMessage, write, type MessageRow } from "./service";

const log = logger("messages");

/**
 * Agents in conversations (docs/plan/MESSAGES.md §10.1, D1581–D1586, T798–T803).
 *
 * - **Who and where** (`agentAvailability`): the admin switch on, the Chat module usable (on, with a
 *   provider), a person whose role may chat (never guests, keys, bots or webhooks), in a public or
 *   private channel they can post in or their own notes-to-self DM (never DMs or group DMs with other
 *   people), not archived.
 * - **Starting** (`decideAgentRun`, inside the posting transaction of a message a person typed in the
 *   app): the FIRST `@[Name](agent:<id>)` outside code; the checks in order, each refusal a code told to
 *   the poster only (the message still posts; the mention stays text): the switch, Chat usable, the
 *   role, the conversation, the agent usable by the poster (missing and not shared are the same
 *   `AGENT_UNAVAILABLE`), the Chat module's slots and budgets, then the person's own share of the
 *   conversation (2 a minute, 8 an hour: `YOUR_LIMIT`), then the conversation's own cap (5 a minute,
 *   20 an hour: `CONVERSATION_LIMIT`), each charged only for a run that starts; a run cancelled or
 *   removed before its first output gives its charge back to the conversation, never to the person's
 *   share (MSG-E review finding 1). When accepted, in the same transaction:
 *   the `agent_runs` row, the agent's "Thinking…" reply in the thread (thread root = the mentioning
 *   message when it is top-level), the recorded agent mention, the events. After the commit the run
 *   starts through the Chat module (server/agents/conversation.ts).
 * - **What the agent reads** (`threadContext`): that thread only (D1582), inside the untrusted-content
 *   markers. **What it writes** (`finishReply`): one reply, ≤ 8,000 characters, no blocks or buttons,
 *   no mention recorded (its tokens read as text and notify nobody, and it never starts a run).
 * - **Stopping**: Cancel (the runner, managers and owners), deleting the mentioning message (cancels
 *   and removes the "Thinking…" row), the restart sweep (a reply left running fails `INTERRUPTED`).
 */

// ---------------------------------------------------------------- who and where

/** The `@` list's agents (D1584): only where the caller may mention them, only agents the caller may use. */
export function mentionableAgents(channel: ChannelRow, userId: string, level: ChannelLevel, q: string): MentionableAgent[] {
  if (agentAvailability(channel, userId, level) !== null) return [];
  return usableAgentsFor(userId, q, MESSAGE_LIMITS.pickerMax).map((agent) => ({ id: agent.id, name: agent.name, icon: agent.icon, color: agent.color, description: agent.description }));
}

// ---------------------------------------------------------------- the per-conversation cap (D1585)

/** The clock of the cap (tests move it). */
export const agentCapClock = { now: () => Date.now() };

/** The conversation's minute and hour windows (D1585). */
const conversationWindows = (channelId: string): RateWindow[] => [
  { bucket: `msg_agents_min:${channelId}`, limit: MESSAGE_LIMITS.agentRunsPerMinute, windowMs: 60_000 },
  { bucket: `msg_agents_hour:${channelId}`, limit: MESSAGE_LIMITS.agentRunsPerHour, windowMs: 3_600_000 }
];

/** One person's own share of the conversation's runs (MSG-E review finding 1): checked before the conversation's cap. */
const personWindows = (channelId: string, userId: string): RateWindow[] => [
  { bucket: `msg_agents_person_min:${channelId}:${userId}`, limit: MESSAGE_LIMITS.agentRunsPerPersonPerMinute, windowMs: 60_000 },
  { bucket: `msg_agents_person_hour:${channelId}:${userId}`, limit: MESSAGE_LIMITS.agentRunsPerPersonPerHour, windowMs: 3_600_000 }
];

/**
 * Gives back one run charged at `chargedAtMs` to these windows (the charge is in `count` while its
 * window is current, in `previous_count` once the next window started; older charges no longer count).
 */
function refundWindows(windows: readonly RateWindow[], chargedAtMs: number) {
  for (const { bucket, windowMs } of windows) {
    const start = Math.floor(chargedAtMs / windowMs) * windowMs;
    db.query("UPDATE agent_rate_limits SET count = max(0, count - 1) WHERE bucket = ? AND window_start = ?").run(bucket, start);
    db.query("UPDATE agent_rate_limits SET previous_count = max(0, previous_count - 1) WHERE bucket = ? AND window_start = ?").run(bucket, start + windowMs);
  }
}

/**
 * Charges one run (D1585, MSG-E review finding 1): the person's own share first (`YOUR_LIMIT`), then the
 * conversation's cap (`CONVERSATION_LIMIT`; the person's charge is given back then). Null when admitted.
 */
function chargeRun(channelId: string, userId: string, atMs: number): { refused: "YOUR_LIMIT" | "CONVERSATION_LIMIT"; window: AgentLimitWindow; retryAfterS: number } | null {
  if (chargeRateWindows(personWindows(channelId, userId), atMs)) return { refused: "YOUR_LIMIT", ...windowHit(personWindows(channelId, userId), atMs) };
  if (chargeRateWindows(conversationWindows(channelId), atMs)) {
    refundWindows(personWindows(channelId, userId), atMs);
    return { refused: "CONVERSATION_LIMIT", ...windowHit(conversationWindows(channelId), atMs) };
  }
  return null;
}

/**
 * How long until one more run fits in a sliding window (`chargeRateWindows`' estimate: the previous
 * window's count, weighted by how much of it still overlaps, plus this window's), with nothing else
 * charged meanwhile. 0 when it fits now.
 */
export function slidingWaitMs(limit: number, windowMs: number, windowStart: number, count: number, previous: number, atMs: number): number {
  if (previous * (1 - (atMs - windowStart) / windowMs) + count + 1 <= limit) return 0;
  // Still in this window, once enough of the previous one has slid out.
  if (count + 1 <= limit && previous > 0) return Math.max(0, windowStart + (1 - (limit - 1 - count) / previous) * windowMs - atMs);
  // In the next window, where this window's count becomes the previous one.
  const share = count > 0 ? Math.max(0, 1 - (limit - 1) / count) : 0;
  return windowStart + windowMs + share * windowMs - atMs;
}

/**
 * Which of a refused charge's windows is full (MSG-E fixes B7: the refusal is worded for it), the
 * minute window when both are, and how long until every window admits a run again (MSG-F: the
 * refusal says "about a minute" or "about 2 minutes" from this). Read only.
 */
function windowHit(windows: readonly RateWindow[], atMs: number): { window: AgentLimitWindow; retryAfterS: number } {
  let window: AgentLimitWindow | null = null;
  let waitMs = 0;
  for (const { bucket, limit, windowMs } of windows) {
    const windowStart = Math.floor(atMs / windowMs) * windowMs;
    const row = db.query("SELECT window_start, count, previous_count FROM agent_rate_limits WHERE bucket = ?").get(bucket) as { window_start: number; count: number; previous_count: number } | null;
    const count = row && row.window_start === windowStart ? row.count : 0;
    const previous = row && row.window_start === windowStart ? row.previous_count : row && row.window_start === windowStart - windowMs ? row.count : 0;
    const wait = slidingWaitMs(limit, windowMs, windowStart, count, previous, atMs);
    if (wait > 0 && window === null) window = windowMs <= 60_000 ? "minute" : "hour";
    waitMs = Math.max(waitMs, wait);
  }
  return { window: window ?? "hour", retryAfterS: Math.max(1, Math.ceil(waitMs / 1000)) };
}

/**
 * A run cancelled or removed before its first output gives its charge back to the CONVERSATION only
 * (MSG-E review finding 1): posting a mention and deleting it at once costs the person their own share,
 * never the room's.
 */
function refundConversation(channelId: string, chargedAtMs: number) {
  try {
    refundWindows(conversationWindows(channelId), chargedAtMs);
  } catch (error) {
    log.error("An agent run's charge could not be given back", { err: error instanceof Error ? error.name : "unknown" });
  }
}

/**
 * Whether the run may still answer where it was asked (MSG-E review finding 6), re-checked with the
 * runner's right to the agent before every step and while it streams: the switch still on, the
 * conversation live and not archived and still one that allows agents, and the runner still a live
 * member who may post there. Throws `NO_LONGER_ALLOWED` otherwise (the reply then fails with that code).
 */
function stillHere(channelId: string, userId: string) {
  return () => {
    const channel = db.query("SELECT * FROM channels WHERE id = ?").get(channelId) as ChannelRow | null;
    const allowed = agentsSwitchOn() && channel !== null && channel.deleted_at === null && channel.archived_at === null
      && conversationAllowsAgents(channel, userId) && levelAtLeast(channelLevel(channel, userId), "post");
    if (!allowed) throw new AgentError(403, "NO_LONGER_ALLOWED", "The run may no longer answer in this conversation");
  };
}

// ---------------------------------------------------------------- the thread the agent reads (D1582)

type AuthorKind = "person" | "bot" | "webhook" | "agent";
/** `(person)`, `( Bot )`…: the author kinds of the old line format, never part of a name in the context. */
const KIND_LOOKALIKE = /\(\s*(?:person|bot|webhook|agent)\s*\)/gi;
/** Control, line-separator, zero-width and bidi characters: never part of a name in the context. */
const isNameNoise = (code: number) => code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) || (code >= 0x2028 && code <= 0x202e) || code === 0x2060 || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff;

/**
 * A display, webhook or agent name as the context shows it (MSG-E review finding 3, T798): one line,
 * no control or invisible characters, no `(person|bot|webhook|agent)` look-alike, at most 80 characters.
 */
export function contextName(value: string | null | undefined, fallback = "Someone"): string {
  let name = [...(value ?? "")].map((char) => isNameNoise(char.codePointAt(0)!) ? " " : char).join("");
  for (let previous = ""; previous !== name;) {
    previous = name;
    name = name.replace(KIND_LOOKALIKE, " ");
  }
  name = name.replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return name || fallback;
}

/** Who wrote a message, for the context: the name (cleaned) and its kind (a person, an integration "bot", a webhook, or an agent). */
function authorsOf(rows: readonly MessageRow[]) {
  const ids = [...new Set(rows.flatMap((row) => row.author_user_id ? [row.author_user_id] : []))];
  const users = ids.length
    ? new Map((db.query("SELECT id, display_name, kind FROM users WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as Array<{ id: string; display_name: string; kind: string }>).map((row) => [row.id, row]))
    : new Map<string, { id: string; display_name: string; kind: string }>();
  return (row: MessageRow): { from: string; kind: AuthorKind } => {
    if (row.author_user_id) {
      const user = users.get(row.author_user_id);
      return { from: contextName(user?.display_name), kind: user?.kind === "service" ? "bot" : "person" };
    }
    if (isAgentReply(row)) return { from: contextName(row.agent_name, "An agent"), kind: "agent" };
    if (row.webhook_name) return { from: contextName(row.webhook_name, "A webhook"), kind: "webhook" };
    return { from: "Someone", kind: "person" };
  };
}

/**
 * The user turn of a conversation run (D1582, T798, MSG-E review finding 3): the conversation's name,
 * then the thread slice, ONE LINE OF JSON PER MESSAGE: `{"n":<place in the thread>,"from":"<name>",
 * "kind":"person|bot|webhook|agent","at":"<time>","text":"<text>"}` (the text: the stored plain-text
 * fallback, cards as their text, mentions as `@Name`, links as their labels; files by name only).
 * JSON's escaping keeps every message's text inside its own line, so no text can start a new entry or
 * name another author; names are cleaned (`contextName`). All of it inside the Chat module's
 * untrusted-content markers with a fresh nonce, then one line saying which message mentioned the
 * agent. For a mention in a reply: the root and the replies up to and including the mentioning one;
 * for a top-level mention: that message alone. At most the latest 50 messages and 24,000 characters
 * (oldest replies go first; the root's start and the mentioning message are kept). Deleted messages,
 * agents' replies that did not finish, and everything else in the conversation are left out; nothing
 * else (members, topic, other threads) is sent.
 */
export function threadContext(channel: Pick<ChannelRow, "kind" | "name">, mention: MessageRow, agentName: string): string {
  const rootId = mention.thread_root_id;
  let rows: MessageRow[];
  if (rootId) {
    const root = messageRow(rootId);
    const replies = db.query(`SELECT * FROM messages WHERE thread_root_id = ? AND seq <= ? AND deleted_at IS NULL AND author_kind = 'user'
      AND (agent_state IS NULL OR agent_state = 'done') ORDER BY seq DESC LIMIT ?`).all(rootId, mention.seq, MESSAGE_LIMITS.agentContextMessages) as MessageRow[];
    replies.reverse();
    const kept = root && root.deleted_at === null && root.author_kind === "user" ? [root] : [];
    // The latest 50 in all: the root, then the newest replies (the mentioning one is the newest).
    rows = [...kept, ...replies.slice(Math.max(0, replies.length - (MESSAGE_LIMITS.agentContextMessages - kept.length)))];
  } else {
    rows = [mention];
  }
  const authorOf = authorsOf(rows);
  const files = filesOf(rows.map((row) => row.id));
  const place = new Map(rows.map((row, index) => [row.id, index + 1]));
  /** One message as one JSON line, its text cut so the line stays within `max` characters (with a "…"). */
  const render = (row: MessageRow, max = Number.POSITIVE_INFINITY) => {
    const names = (files.get(row.id) ?? []).filter((file) => !file.removed && file.name).map((file) => contextName(file.name, "file"));
    const full = [row.text_fallback, names.length ? `[files: ${names.join(", ")}]` : ""].filter(Boolean).join("\n");
    const line = (text: string) => JSON.stringify({ n: place.get(row.id) ?? 0, ...authorOf(row), at: row.created_at, text });
    let text = full;
    let result = line(text);
    while (result.length > max && text.length > 0) {
      text = text.slice(0, Math.max(0, text.length - Math.max(1, result.length - max) - 1));
      result = line(`${text}…`);
    }
    return result;
  };
  const budget = MESSAGE_LIMITS.agentContextChars;
  const mentionLine = render(mention, Math.floor(budget * 0.75));
  const first = rows[0]!;
  const rootLine = first.id === mention.id ? null : render(first, Math.max(200, budget - mentionLine.length));
  let used = mentionLine.length + (rootLine?.length ?? 0);
  const middle = rows.filter((row) => row.id !== mention.id && row.id !== first.id);
  const keptMiddle: string[] = [];
  for (let index = middle.length - 1; index >= 0; index -= 1) {
    const line = render(middle[index]!);
    if (used + line.length + 1 > budget) break;
    used += line.length + 1;
    keptMiddle.unshift(line);
  }
  const omitted = middle.length - keptMiddle.length;
  const where = channel.kind === "dm" ? "the person's own notes-to-self conversation" : `#${channel.name ?? ""}`;
  const nonce = randomBytes(6).toString("hex");
  const lines = [
    toolResultMarker("messages", "thread", nonce),
    `Conversation: ${where}`,
    ...(rootLine ? [rootLine] : []),
    ...(omitted > 0 ? [`[${omitted} earlier ${omitted === 1 ? "reply is" : "replies are"} left out]`] : []),
    ...keptMiddle,
    mentionLine,
    toolResultEnd(nonce),
    `The last message above mentions you (${agentName}). Write your one reply to it.`
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------- starting (inside the post's transaction)

export type AgentDecision = { started: true; messageId: string; launch: () => void } | { refused: AgentRefusalCode; window?: AgentLimitWindow; retryAfterS?: number };

const refusalOf = (error: unknown): AgentRefusalCode | "INSIDE_RUN" => {
  if (!(error instanceof AgentError)) throw error;
  if (error.code === "AGENT_RECURSION") return "INSIDE_RUN";
  if (error.code === "NOT_FOUND") return "AGENT_UNAVAILABLE";
  if (error.code === "AGENT_BUSY") return "BUSY";
  if (error.code === "BUDGET_EXCEEDED") return "BUDGET_USED_UP";
  if (error.code === "NO_PROVIDER") return "NOT_SET_UP";
  throw error;
};

/**
 * Decides on the agent mention of a message a person just typed and posted in the app (call inside
 * its write, after the message row exists; D1585). Null when it mentions no agent (or the post comes
 * from inside an agent run). The caller calls `launch()` after the commit.
 */
export function decideAgentRun(input: { channel: ChannelRow; level: ChannelLevel; userId: string; message: MessageRow; events: EventInput[] }): AgentDecision | null {
  const agentId = extractAgentMention(input.message.body_md);
  if (!agentId) return null;
  const { channel, userId } = input;
  if (!agentsSwitchOn()) return { refused: "AGENTS_OFF" };
  if (!chatUsable()) return { refused: "NOT_SET_UP" };
  if (!runnerMayChat(userId)) return { refused: "ROLE_REFUSED" };
  if (channel.archived_at !== null || !conversationAllowsAgents(channel, userId) || !levelAtLeast(input.level, "post")) return { refused: "NOT_HERE" };
  let plan: ConversationPlan;
  try {
    plan = prepareConversationRun(userId, agentId);
  } catch (error) {
    const code = refusalOf(error);
    return code === "INSIDE_RUN" ? null : { refused: code };
  }
  const chargedAt = agentCapClock.now();
  const capped = chargeRun(channel.id, userId, chargedAt);
  if (capped) return capped;
  const runId = insertConversationRun(plan);
  const rootId = input.message.thread_root_id ?? input.message.id;
  const replyId = Bun.randomUUIDv7();
  const seq = nextSeq();
  const at = now();
  db.query(`INSERT INTO messages (id, seq, channel_id, thread_root_id, broadcast, author_kind, author_user_id, body_md, text_fallback, created_at, has_link,
      agent_id, agent_name, agent_icon, agent_color, run_by_user_id, agent_run_id, agent_state)
    VALUES (?, ?, ?, ?, 0, 'user', NULL, '', '', ?, 0, ?, ?, ?, ?, ?, ?, 'running')`)
    .run(replyId, seq, channel.id, rootId, at, plan.agent.id, plan.agent.name.slice(0, 120), plan.agent.icon && plan.agent.icon.length <= 16 ? plan.agent.icon : null,
      plan.agent.color && /^#[0-9a-fA-F]{6}$/.test(plan.agent.color) ? plan.agent.color : null, userId, runId);
  db.query("UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ? WHERE id = ?").run(at, rootId);
  db.query("INSERT INTO message_agent_mentions (message_id, agent_id, run_id, reply_id, created_at) VALUES (?, ?, ?, ?, ?)").run(input.message.id, plan.agent.id, runId, replyId, at);
  // The person who asked follows the thread the answer arrives in (D1540), as does the root's author.
  followUnlessUnfollowed(rootId, userId);
  const root = rootId === input.message.id ? input.message : messageRow(rootId);
  if (root?.author_user_id) followUnlessUnfollowed(rootId, root.author_user_id);
  input.events.push({ channelId: channel.id, type: "message.created", messageId: replyId, actorId: userId });
  input.events.push({ channelId: channel.id, type: "thread.updated", messageId: rootId, actorId: userId });
  audit(userId, null, "messages.agent_run_started", { channelId: channel.id, messageId: input.message.id, replyId, agentId: plan.agent.id, runId, runBy: userId });
  const userTurn = threadContext(channel, input.message, plan.agent.name);
  return {
    started: true, messageId: replyId,
    launch: () => {
      try {
        launchConversationRun(plan, runId, {
          userTurn, replyId, maxChars: MESSAGE_LIMITS.agentReplyChars,
          bounds: { outputTokens: MESSAGE_LIMITS.agentReplyMaxTokens, steps: MESSAGE_LIMITS.agentRunSteps, timeoutS: MESSAGE_LIMITS.agentRunTimeoutS },
          stillHere: stillHere(channel.id, userId),
          onDone: (outcome) => {
            if (outcome.status === "cancelled" && !outcome.firstOutput) refundConversation(channel.id, chargedAt);
            finishReply(replyId, outcome);
          }
        });
      } catch (error) {
        log.error("An agent run could not start", { err: error instanceof Error ? error.name : "unknown" });
        finishReply(replyId, { status: "error", text: "", errorCode: "INTERNAL", truncated: false });
      }
    }
  };
}

// ---------------------------------------------------------------- finishing

const TRUNCATED_NOTE = `\n\n*[The answer was cut at ${MESSAGE_LIMITS.agentReplyChars.toLocaleString("en-US")} characters.]*`;

/** A run's end as a reply's state and code (D1586): one plain sentence each in the view. */
function failureOf(outcome: ConversationOutcome): { state: "failed" | "cancelled"; code: AgentFailureCode | null } | null {
  if (outcome.status === "ok" || outcome.status === "step_limit") return null;
  if (outcome.status === "cancelled") return { state: "cancelled", code: null };
  if (outcome.status === "timeout") return { state: "failed", code: "TIMEOUT" };
  if (outcome.status === "budget") return { state: "failed", code: "BUDGET_USED_UP" };
  if (outcome.errorCode === "MODEL_TIMEOUT") return { state: "failed", code: "TIMEOUT" };
  // MSG-E fixes (B7): the model answered with an error, or no answer reached Nook at all.
  if (outcome.errorCode === "PROVIDER_ERROR" && outcome.modelAnswered) return { state: "failed", code: "MODEL_ERROR" };
  if (outcome.errorCode === "PROVIDER_ERROR" || outcome.errorCode === "EGRESS_REFUSED" || outcome.errorCode === "TOO_LARGE") return { state: "failed", code: "MODEL_UNAVAILABLE" };
  if (outcome.errorCode === "ACCESS_REVOKED") return { state: "failed", code: "REFUSED" };
  if (outcome.errorCode === "NO_LONGER_ALLOWED") return { state: "failed", code: "NO_LONGER_ALLOWED" };
  return { state: "failed", code: "INTERNAL" };
}

/**
 * Whether the message that asked for this reply still stands (MSG-E fixes A1): its recorded mention
 * still names this reply and the message is not deleted.
 */
function mentionStands(replyId: string): boolean {
  const row = db.query(`SELECT m.deleted_at FROM message_agent_mentions mam JOIN messages m ON m.id = mam.message_id WHERE mam.reply_id = ?`).get(replyId) as { deleted_at: string | null } | null;
  return row !== null && row.deleted_at === null;
}

/** The end a run gets written, as `finishReply` decided it (tests read it). */
export type FinishResult = "done" | "failed" | "removed" | "skipped";

/**
 * Writes a run's end into its reply, everything re-checked INSIDE the write (MSG-E fixes A1): the
 * reply must still exist and be running, the message that asked must still stand, and the run must
 * still be allowed where it was asked (`stillHere`). A reply whose question was deleted, or that was
 * cancelled, is removed (no row, nobody notified, the thread's counters as before; B5); one no longer
 * allowed fails `NO_LONGER_ALLOWED` without its text; a reply already gone is left alone. The answer:
 * the text as the body, indexed for search, no mention recorded, no blocks; the thread's followers (the
 * person who asked among them) are notified as for any thread reply. An empty answer is a failure
 * (`EMPTY_ANSWER`, B7), never a "done" row with no text.
 */
export function finishReply(replyId: string, outcome: ConversationOutcome): FinishResult {
  try {
    return write((events): FinishResult => {
      const row = messageRow(replyId);
      if (!row || row.agent_state !== "running") return "skipped";
      const channel = db.query("SELECT * FROM channels WHERE id = ?").get(row.channel_id) as ChannelRow | null;
      if (!channel) return "skipped";
      const ids = { channelId: row.channel_id, messageId: replyId, agentId: row.agent_id ?? null, runId: row.agent_run_id, runBy: row.run_by_user_id };
      // The question was deleted (whatever the run's own outcome), or the run was cancelled: no row at all.
      if (outcome.status === "cancelled" || !mentionStands(replyId)) {
        removeAgentPlaceholder(row, null, events);
        audit(row.run_by_user_id ?? null, null, "messages.agent_run_cancelled", { ...ids, removed: true });
        return "removed";
      }
      let failure = failureOf(outcome);
      if (!failure) {
        try {
          if (row.run_by_user_id) stillHere(row.channel_id, row.run_by_user_id)();
          else throw new AgentError(403, "NO_LONGER_ALLOWED", "The person who asked is gone");
        } catch (error) {
          if (!(error instanceof AgentError)) throw error;
          failure = { state: "failed", code: "NO_LONGER_ALLOWED" };
        }
      }
      // The runner's own right to the agent, re-read in the same write (MSG-E closing): the agent not
      // deleted, still shared with them, their account and role still allowed to chat.
      if (!failure && (!row.agent_id || !row.run_by_user_id || !liveRunner(row.agent_id, row.run_by_user_id))) failure = { state: "failed", code: "REFUSED" };
      if (!failure && !outcome.text.trim()) failure = { state: "failed", code: "EMPTY_ANSWER" };
      if (failure) {
        // The failure sentence is news for the people waiting (D1595): it gets the thread's activity mark too.
        db.query("UPDATE messages SET agent_state = ?, agent_error = ?, activity_seq = ? WHERE id = ? AND agent_state = 'running'").run(failure.state, failure.code, nextSeq(), replyId);
        events.push({ channelId: row.channel_id, type: "message.updated", messageId: replyId, actorId: null });
        if (row.thread_root_id) {
          db.query("UPDATE messages SET last_reply_at = ? WHERE id = ?").run(now(), row.thread_root_id);
          events.push({ channelId: row.channel_id, type: "thread.updated", messageId: row.thread_root_id, actorId: null });
        }
        audit(row.run_by_user_id ?? null, null, "messages.agent_run_failed", { ...ids, ...(failure.code ? { code: failure.code } : {}) });
        return "failed";
      }
      const text = outcome.text.trim();
      const body = `${text}${outcome.truncated ? TRUNCATED_NOTE : ""}`;
      const fallback = fallbackText(body, null);
      // The answer keeps its place (`seq`); its activity mark makes it unread for followers who read the thread meanwhile (D1595).
      db.query("UPDATE messages SET body_md = ?, text_fallback = ?, has_link = ?, agent_state = 'done', agent_error = NULL, activity_seq = ? WHERE id = ? AND agent_state = 'running'")
        .run(body, fallback, hasLink(body, fallback) ? 1 : 0, nextSeq(), replyId);
      indexMessage(row.seq, fallback);
      events.push({ channelId: row.channel_id, type: "message.updated", messageId: replyId, actorId: null });
      if (row.thread_root_id) {
        db.query("UPDATE messages SET last_reply_at = ? WHERE id = ?").run(now(), row.thread_root_id);
        events.push({ channelId: row.channel_id, type: "thread.updated", messageId: row.thread_root_id, actorId: null });
      }
      // The answer arrived (D1586): the thread's followers hear of it like any reply; the person who asked follows it.
      notifyMessage({ channel, row: { id: row.id, seq: row.seq, channel_id: row.channel_id, thread_root_id: row.thread_root_id, broadcast: 0 }, authorId: null, authorName: row.agent_name ?? "An agent", mentions: [], fresh: true });
      audit(row.run_by_user_id ?? null, null, "messages.agent_run_finished", ids);
      return "done";
    });
  } catch (error) {
    log.error("An agent's reply could not be written", { err: error instanceof Error ? error.name : "unknown" });
    return "skipped";
  }
}

// ---------------------------------------------------------------- cancelling, deleting, the restart sweep

/**
 * `POST /messages/:id/agent/cancel` (D1586): the person who ran it, or the conversation's managers and
 * owners. MSG-E fixes (B5): a cancelled run leaves NO row: the "Thinking…" reply is removed for
 * everyone in the same write (the thread's counters as before the mention), then the run is stopped.
 * Answers `{ cancelled: true, messageId, threadRootId }`.
 */
export function cancelAgentReply(messageId: string, userId: string) {
  const { message, level } = requireMessage(messageId, userId);
  if (!isAgentReply(message)) throw notFound();
  if (message.run_by_user_id !== userId && !levelAtLeast(level, "manage")) throw new MessagesError(403, "NOT_ALLOWED", "Only the person who asked, or the conversation's managers, can stop this answer");
  if (message.agent_state !== "running") throw new MessagesError(409, "NOT_RUNNING", "This answer is not running");
  const removed = write((events) => {
    if (!removeAgentPlaceholder(message, userId, events)) return false;
    audit(userId, null, "messages.agent_run_cancelled", { channelId: message.channel_id, messageId: message.id, agentId: message.agent_id ?? null, runId: message.agent_run_id, runBy: message.run_by_user_id, removed: true });
    return true;
  });
  if (!removed) throw new MessagesError(409, "NOT_RUNNING", "This answer is not running");
  if (message.agent_run_id) cancelConversationRun(message.agent_run_id);
  return { cancelled: true as const, messageId: message.id, threadRootId: message.thread_root_id };
}

/**
 * Replies left "Thinking…" by a run this process does not have (a restart, a crash): failed with
 * `INTERRUPTED`, so nothing waits forever. Runs when the module loads and every few minutes.
 */
export function sweepOrphanedAgentReplies(): number {
  const rows = db.query("SELECT id, channel_id, thread_root_id, agent_run_id FROM messages WHERE agent_state = 'running'").all() as Array<{ id: string; channel_id: string; thread_root_id: string | null; agent_run_id: string | null }>;
  const orphans = rows.filter((row) => !row.agent_run_id || !conversationRunLive(row.agent_run_id));
  if (!orphans.length) return 0;
  write((events) => {
    for (const row of orphans) {
      // The failure sentence counts as unread like any failure (D1595).
      if (!changedRows(db.query("UPDATE messages SET agent_state = 'failed', agent_error = 'INTERRUPTED', activity_seq = ? WHERE id = ? AND agent_state = 'running'"), nextSeq(), row.id)) continue;
      if (row.agent_run_id) db.query("UPDATE agent_runs SET status = 'interrupted', finished_at = ? WHERE id = ? AND status IN ('queued','running','awaiting_confirmation')").run(now(), row.agent_run_id);
      events.push({ channelId: row.channel_id, type: "message.updated", messageId: row.id, actorId: null });
      if (row.thread_root_id) events.push({ channelId: row.channel_id, type: "thread.updated", messageId: row.thread_root_id, actorId: null });
    }
  });
  return orphans.length;
}

let sweeper: ReturnType<typeof setInterval> | null = null;
export function startAgentReplySweeper() {
  if (sweeper) return;
  const run = () => {
    try {
      const failed = sweepOrphanedAgentReplies();
      if (failed) log.info("Agent replies left running were marked failed", { failed });
    } catch (error) {
      log.error("Agent reply sweep failed", { err: error instanceof Error ? error.name : "unknown" });
    }
  };
  run();
  sweeper = setInterval(run, 300_000);
  (sweeper as { unref?: () => void }).unref?.();
}

// ---------------------------------------------------------------- the switch

/**
 * The admin turned "Agents in Messages" off or on (D1581): a `channel.updated` for every live channel
 * and notes-to-self conversation, so open views fetch the channel again and the composer's
 * `canMentionAgents` follows at once. Runs under way finish; new mentions are refused from now on.
 */
export function agentSwitchChanged(changed: readonly string[], actorId: string | null) {
  if (!changed.includes("messagesAgents")) return;
  const rows = db.query(`SELECT c.id FROM channels c WHERE c.deleted_at IS NULL AND c.archived_at IS NULL
    AND (c.kind IN ('public','private') OR (c.kind = 'dm' AND (SELECT COUNT(*) FROM channel_members m WHERE m.channel_id = c.id) = 1))`).all() as Array<{ id: string }>;
  if (rows.length) write((events) => { for (const row of rows) events.push({ channelId: row.id, type: "channel.updated", actorId }); });
}
onWorkspaceSettingsChanged((changed, actorId) => {
  try { agentSwitchChanged(changed, actorId); } catch (error) {
    log.error("Agents switch change not sent to open views", { err: error instanceof Error ? error.name : "unknown" });
  }
});
