import { randomBytes } from "node:crypto";
import { audit, db, now } from "../db";
import { logger } from "../log";
import { toolResultEnd, toolResultMarker } from "../../shared/agents";
import { extractAgentMention, MESSAGE_LIMITS, type AgentFailureCode, type AgentRefusalCode, type ChannelLevel, type MentionableAgent } from "../../shared/messages";
import { AgentError } from "../agents/status";
import { chargeRateWindows } from "../agents/limits";
import {
  cancelConversationRun, chatUsable, conversationRunLive, insertConversationRun, launchConversationRun, prepareConversationRun, runnerMayChat, usableAgentsFor,
  type ConversationOutcome, type ConversationPlan
} from "../agents/conversation";
import { onWorkspaceSettingsChanged } from "../workspaceSettings";
import { levelAtLeast, type ChannelRow } from "./access";
import { agentAvailability, agentsSwitchOn, conversationAllowsAgents, isAgentReply } from "./agentState";
import type { EventInput } from "./events";
import { filesOf } from "./files";
import { notifyMessage } from "./notifications";
import { indexMessage } from "./search";
import { fallbackText, followUnlessUnfollowed, hasLink, messageRow, messageView, MessagesError, nextSeq, notFound, requireMessage, write, type MessageRow } from "./service";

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
 *   `AGENT_UNAVAILABLE`), the Chat module's slots and budgets, then the conversation's own cap (5 a
 *   minute, 20 an hour, charged only for a run that starts). When accepted, in the same transaction:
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

/** Charges one run to the conversation's minute and hour windows; the seconds to wait when either is full (nothing charged then). */
function chargeConversation(channelId: string): number {
  return chargeRateWindows([
    { bucket: `msg_agents_min:${channelId}`, limit: MESSAGE_LIMITS.agentRunsPerMinute, windowMs: 60_000 },
    { bucket: `msg_agents_hour:${channelId}`, limit: MESSAGE_LIMITS.agentRunsPerHour, windowMs: 3_600_000 }
  ], agentCapClock.now());
}

// ---------------------------------------------------------------- the thread the agent reads (D1582)

/** How a message's author is named in the context: a person, an integration ("bot"), a webhook, or an agent. */
function authorLines(rows: readonly MessageRow[]) {
  const ids = [...new Set(rows.flatMap((row) => row.author_user_id ? [row.author_user_id] : []))];
  const users = ids.length
    ? new Map((db.query("SELECT id, display_name, kind FROM users WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as Array<{ id: string; display_name: string; kind: string }>).map((row) => [row.id, row]))
    : new Map<string, { id: string; display_name: string; kind: string }>();
  return (row: MessageRow) => {
    if (row.author_user_id) {
      const user = users.get(row.author_user_id);
      return `${user?.display_name ?? "Someone"} (${user?.kind === "service" ? "bot" : "person"})`;
    }
    if (isAgentReply(row)) return `${row.agent_name} (agent)`;
    if (row.webhook_name) return `${row.webhook_name} (webhook)`;
    return "Someone (person)";
  };
}

const clip = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;

/**
 * The user turn of a conversation run (D1582, T798): the conversation's name, then the thread slice,
 * one message per entry as `Name (person|bot|webhook|agent), <time>: <text>` (the stored plain-text
 * fallback: cards as their text, mentions as `@Name`, links as their labels; files by name only), all
 * inside the Chat module's untrusted-content markers with a fresh nonce, then one line saying which
 * message mentioned the agent. For a mention in a reply: the root and the replies up to and including
 * the mentioning one; for a top-level mention: that message alone. At most the latest 50 messages and
 * 24,000 characters (oldest replies go first; the root's start and the mentioning message are kept).
 * Deleted messages, agents' replies that did not finish, and everything else in the conversation are
 * left out; nothing else (members, topic, other threads) is sent.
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
  const nameOf = authorLines(rows);
  const files = filesOf(rows.map((row) => row.id));
  const render = (row: MessageRow) => {
    const names = (files.get(row.id) ?? []).filter((file) => !file.removed && file.name).map((file) => file.name!);
    const text = [row.text_fallback, names.length ? `[files: ${names.join(", ")}]` : ""].filter(Boolean).join("\n");
    return `${nameOf(row)}, ${row.created_at}: ${text}`;
  };
  const budget = MESSAGE_LIMITS.agentContextChars;
  const mentionLine = clip(render(mention), Math.floor(budget * 0.75));
  const first = rows[0]!;
  const rootLine = first.id === mention.id ? null : clip(render(first), Math.max(200, budget - mentionLine.length));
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

export type AgentDecision = { started: true; messageId: string; launch: () => void } | { refused: AgentRefusalCode };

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
  if (chargeConversation(channel.id)) return { refused: "CONVERSATION_LIMIT" };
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
        launchConversationRun(plan, runId, { userTurn, replyId, maxChars: MESSAGE_LIMITS.agentReplyChars, onDone: (outcome) => finishReply(replyId, outcome) });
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
  if (outcome.errorCode === "PROVIDER_ERROR" || outcome.errorCode === "EGRESS_REFUSED" || outcome.errorCode === "TOO_LARGE") return { state: "failed", code: "MODEL_UNAVAILABLE" };
  if (outcome.errorCode === "ACCESS_REVOKED") return { state: "failed", code: "REFUSED" };
  return { state: "failed", code: "INTERNAL" };
}

/**
 * Writes a run's end into its reply (the reply still running; a reply already cancelled or removed is
 * left as it is). The answer: the text as the body, indexed for search, no mention recorded, no blocks;
 * the thread's followers (the person who asked among them) are notified as for any thread reply.
 */
export function finishReply(replyId: string, outcome: ConversationOutcome) {
  try {
    write((events) => {
      const row = messageRow(replyId);
      if (!row || row.agent_state !== "running") return;
      const channel = db.query("SELECT * FROM channels WHERE id = ?").get(row.channel_id) as ChannelRow | null;
      if (!channel) return;
      const failure = failureOf(outcome);
      const ids = { channelId: row.channel_id, messageId: replyId, agentId: row.agent_id ?? null, runId: row.agent_run_id, runBy: row.run_by_user_id };
      if (failure) {
        db.query("UPDATE messages SET agent_state = ?, agent_error = ? WHERE id = ? AND agent_state = 'running'").run(failure.state, failure.code, replyId);
        events.push({ channelId: row.channel_id, type: "message.updated", messageId: replyId, actorId: null });
        audit(row.run_by_user_id ?? null, null, failure.state === "cancelled" ? "messages.agent_run_cancelled" : "messages.agent_run_failed", { ...ids, ...(failure.code ? { code: failure.code } : {}) });
        return;
      }
      const text = outcome.text.trim();
      const body = text ? `${text}${outcome.truncated ? TRUNCATED_NOTE : ""}` : "*(The agent gave no answer.)*";
      const fallback = fallbackText(body, null);
      db.query("UPDATE messages SET body_md = ?, text_fallback = ?, has_link = ?, agent_state = 'done', agent_error = NULL WHERE id = ? AND agent_state = 'running'")
        .run(body, fallback, hasLink(body, fallback) ? 1 : 0, replyId);
      indexMessage(row.seq, fallback);
      events.push({ channelId: row.channel_id, type: "message.updated", messageId: replyId, actorId: null });
      if (row.thread_root_id) {
        db.query("UPDATE messages SET last_reply_at = ? WHERE id = ?").run(now(), row.thread_root_id);
        events.push({ channelId: row.channel_id, type: "thread.updated", messageId: row.thread_root_id, actorId: null });
      }
      // The answer arrived (D1586): the thread's followers hear of it like any reply; the person who asked follows it.
      notifyMessage({ channel, row: { id: row.id, seq: row.seq, channel_id: row.channel_id, thread_root_id: row.thread_root_id, broadcast: 0 }, authorId: null, authorName: row.agent_name ?? "An agent", mentions: [], fresh: true });
      audit(row.run_by_user_id ?? null, null, "messages.agent_run_finished", ids);
    });
  } catch (error) {
    log.error("An agent's reply could not be written", { err: error instanceof Error ? error.name : "unknown" });
  }
}

// ---------------------------------------------------------------- cancelling, deleting, the restart sweep

/** `POST /messages/:id/agent/cancel` (D1586): the person who ran it, or the conversation's managers and owners. */
export function cancelAgentReply(messageId: string, userId: string) {
  const { message, level } = requireMessage(messageId, userId);
  if (!isAgentReply(message)) throw notFound();
  if (message.run_by_user_id !== userId && !levelAtLeast(level, "manage")) throw new MessagesError(403, "NOT_ALLOWED", "Only the person who asked, or the conversation's managers, can stop this answer");
  if (message.agent_state !== "running") throw new MessagesError(409, "NOT_RUNNING", "This answer is not running");
  write((events) => {
    if (db.query("UPDATE messages SET agent_state = 'cancelled', agent_error = NULL WHERE id = ? AND agent_state = 'running'").run(message.id).changes) {
      events.push({ channelId: message.channel_id, type: "message.updated", messageId: message.id, actorId: userId });
      audit(userId, null, "messages.agent_run_cancelled", { channelId: message.channel_id, messageId: message.id, agentId: message.agent_id ?? null, runId: message.agent_run_id, runBy: message.run_by_user_id });
    }
  });
  if (message.agent_run_id) cancelConversationRun(message.agent_run_id);
  return { message: messageView(messageRow(message.id)!, userId) };
}

/**
 * Replies left "Thinking…" by a run this process does not have (a restart, a crash): failed with
 * `INTERRUPTED`, so nothing waits forever. Runs when the module loads and every few minutes.
 */
export function sweepOrphanedAgentReplies(): number {
  const rows = db.query("SELECT id, channel_id, agent_run_id FROM messages WHERE agent_state = 'running'").all() as Array<{ id: string; channel_id: string; agent_run_id: string | null }>;
  const orphans = rows.filter((row) => !row.agent_run_id || !conversationRunLive(row.agent_run_id));
  if (!orphans.length) return 0;
  write((events) => {
    for (const row of orphans) {
      if (!db.query("UPDATE messages SET agent_state = 'failed', agent_error = 'INTERRUPTED' WHERE id = ? AND agent_state = 'running'").run(row.id).changes) continue;
      if (row.agent_run_id) db.query("UPDATE agent_runs SET status = 'interrupted', finished_at = ? WHERE id = ? AND status IN ('queued','running','awaiting_confirmation')").run(now(), row.agent_run_id);
      events.push({ channelId: row.channel_id, type: "message.updated", messageId: row.id, actorId: null });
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
