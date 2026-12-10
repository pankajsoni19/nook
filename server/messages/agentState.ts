import { db } from "../db";
import { readWorkspaceSettings } from "../workspaceSettings";
import type { AgentFailureCode, AgentReplyState, AgentReplyStateName, AgentsUnavailableReason, ChannelLevel, MessageAuthor } from "../../shared/messages";
import { chatUsable, runnerMayChat } from "../agents/conversation";
import { shareLevel } from "../agents/sharing";
import { levelAtLeast, type ChannelRow } from "./access";

/**
 * The small, dependency-free part of agents in Messages (docs/plan/MESSAGES.md §10.1, D1581–D1586)
 * that the service needs while it builds views: the admin switch, the author of an agent's reply (from
 * its own columns, never input, T802), its state for a reader, and the agent mentions a message
 * recorded (D1548 extended: only those render as chips). The rest is in agentRuns.ts.
 */

/** The admin switch "Agents in Messages" (D1581): off by default. Read on every use. */
export const agentsSwitchOn = () => readWorkspaceSettings().messagesAgents;

type AgentRowBits = {
  id: string; author_user_id: string | null; agent_id?: string | null; agent_name?: string | null; agent_icon?: string | null; agent_color?: string | null;
  run_by_user_id?: string | null; agent_state?: string | null; agent_error?: string | null;
  /** MSG-G (L2): the reply's place and its activity mark (set when its answer finished or failed). */
  seq?: number; activity_seq?: number | null;
};

/** Whether a row is an agent's reply (its name snapshot is set; the agent itself may have been purged since). */
export const isAgentReply = (row: AgentRowBits) => row.author_user_id === null && typeof row.agent_name === "string" && row.agent_name.length > 0;

/** The authors of agents' replies: the agent (snapshot name, icon, colour) and the person who ran it, by their current name. */
export function agentAuthors(rows: readonly AgentRowBits[]): Map<string, MessageAuthor> {
  const result = new Map<string, MessageAuthor>();
  const replies = rows.filter(isAgentReply);
  if (!replies.length) return result;
  const runners = [...new Set(replies.flatMap((row) => row.run_by_user_id ? [row.run_by_user_id] : []))];
  const names = runners.length
    ? new Map((db.query("SELECT id, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(runners)) as Array<{ id: string; display_name: string }>).map((row) => [row.id, row.display_name]))
    : new Map<string, string>();
  for (const row of replies) {
    const runBy = row.run_by_user_id && names.has(row.run_by_user_id) ? { id: row.run_by_user_id, name: names.get(row.run_by_user_id)! } : null;
    result.set(row.id, { id: row.agent_id ?? "", name: row.agent_name!, kind: "agent", avatarUrl: null, icon: row.agent_icon ?? null, color: row.agent_color ?? null, runBy });
  }
  return result;
}

/**
 * An agent reply's state as `viewerId` sees it: `canCancel` while it runs, for the person who ran it
 * and for the conversation's managers and owners (`manager`: the viewer's level is manage or above).
 */
export function agentReplyState(row: AgentRowBits, viewerId: string, manager: boolean): AgentReplyState | null {
  if (!isAgentReply(row) || !row.agent_state) return null;
  const state = row.agent_state as AgentReplyStateName;
  const error = state === "failed" ? (row.agent_error ?? "INTERNAL") as AgentFailureCode : null;
  return {
    state,
    ...(error ? { error } : {}),
    // MSG-E fixes (B7): "tell the agent's owner (Name)" names them only for a reader who may open the agent (its settings show the owner).
    ...(error === "MODEL_ERROR" ? { owner: agentOwnerFor(row.agent_id ?? null, viewerId) } : {}),
    canCancel: state === "running" && (row.run_by_user_id === viewerId || manager),
    // MSG-G (L2): the reply's activity mark as this view shows it (a thread read sends the highest one drawn).
    ...(typeof row.seq === "number" ? { activitySeq: row.activity_seq ?? row.seq } : {})
  };
}

/** The agent's owner's name when `viewerId` may open the agent (they already see it there), else null. */
function agentOwnerFor(agentId: string | null, viewerId: string): string | null {
  if (!agentId) return null;
  const agent = db.query("SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL").get(agentId) as Parameters<typeof shareLevel>[1] & { owner_id: string } | null;
  if (!agent || shareLevel("agent", agent, viewerId) === "none") return null;
  return (db.query("SELECT display_name FROM users WHERE id = ?").get(agent.owner_id) as { display_name: string } | null)?.display_name ?? null;
}

/**
 * MSG-E fixes (B4): per thread root, the agents among its replies (newest first, one entry per agent,
 * running and finished alike so a tile never shifts when the answer lands) and the name of an agent
 * still thinking there (null when none). One query for the page's roots.
 */
export function threadAgents(rootIds: readonly string[]): Map<string, { agents: MessageAuthor[]; running: { name: string } | null }> {
  const result = new Map<string, { agents: MessageAuthor[]; running: { name: string } | null }>();
  if (!rootIds.length) return result;
  const rows = db.query(`SELECT thread_root_id, agent_id, agent_name, agent_icon, agent_color, agent_state FROM messages
    WHERE thread_root_id IN (SELECT value FROM json_each(?)) AND author_user_id IS NULL AND agent_name IS NOT NULL AND deleted_at IS NULL ORDER BY seq DESC`)
    .all(JSON.stringify(rootIds)) as Array<{ thread_root_id: string; agent_id: string | null; agent_name: string; agent_icon: string | null; agent_color: string | null; agent_state: string | null }>;
  for (const row of rows) {
    const entry = result.get(row.thread_root_id) ?? { agents: [], running: null };
    const id = row.agent_id ?? "";
    if (!entry.agents.some((agent) => agent.id === id && agent.name === row.agent_name)) {
      entry.agents.push({ id, name: row.agent_name, kind: "agent", avatarUrl: null, icon: row.agent_icon, color: row.agent_color });
    }
    if (row.agent_state === "running" && !entry.running) entry.running = { name: row.agent_name };
    result.set(row.thread_root_id, entry);
  }
  return result;
}

/**
 * The agent mentions these messages recorded (they started a run, D1548 extended): message id →
 * { agent id → the agent's current name }. A purged agent's mention row goes with it (the token then
 * reads as text); an agent in the Bin is no live chip either (MSG-E review finding 6): its token reads
 * as text with the name it was typed with.
 */
export function recordedAgentMentions(messageIds: readonly string[]): Map<string, Record<string, string>> {
  if (!messageIds.length) return new Map();
  const rows = db.query(`SELECT mam.message_id, mam.agent_id, a.name FROM message_agent_mentions mam JOIN agents a ON a.id = mam.agent_id AND a.deleted_at IS NULL
    WHERE mam.message_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(messageIds)) as Array<{ message_id: string; agent_id: string; name: string }>;
  return new Map(rows.map((row) => [row.message_id, { [row.agent_id]: row.name }]));
}

/** Whether agents may be mentioned in this conversation at all (D1584): channels, and a DM with oneself. */
export function conversationAllowsAgents(channel: Pick<ChannelRow, "id" | "kind">, userId: string): boolean {
  if (channel.kind === "public" || channel.kind === "private") return true;
  if (channel.kind !== "dm") return false;
  const members = db.query("SELECT user_id FROM channel_members WHERE channel_id = ?").all(channel.id) as Array<{ user_id: string }>;
  return members.length === 1 && members[0]!.user_id === userId;
}

/** Why `userId` may not mention agents here, or null when they may (`ChannelYou.canMentionAgents`). Never names anything they could not know. */
export function agentAvailability(channel: ChannelRow, userId: string, level: ChannelLevel): AgentsUnavailableReason | null {
  if (!agentsSwitchOn()) return "off";
  if (!chatUsable()) return "not_set_up";
  if (!runnerMayChat(userId)) return "role";
  if (channel.archived_at !== null) return "archived";
  if (!conversationAllowsAgents(channel, userId)) return "dm";
  // Someone who cannot post here has no composer: the same answer as a role that may not.
  if (!levelAtLeast(level, "post")) return "role";
  return null;
}

