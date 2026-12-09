import type { Migration } from "./types";
import { addColumn } from "./types";
import { inListWords, rebuildTable, tableSql, widenInList } from "./rebuild";

/**
 * Messages, wave MSG-E (docs/plan/MESSAGES.md §10, D1580–D1587): Nook's chat agents as participants
 * in conversations, behind an admin switch. 172–176 are released and frozen.
 *
 * - `messages` gains (ALTER, no rebuild), in the style of 176's webhook columns: an agent's reply is
 *   `author_kind = 'user'` with `author_user_id` NULL (as 172's CHECKs allow) and `agent_id` (the
 *   agent; SET NULL when the agent is purged), `agent_name`, `agent_icon`, `agent_color` (snapshots
 *   taken when the reply was started, so the row keeps its author after the agent goes),
 *   `run_by_user_id` (the person who mentioned it and whose budget paid), `agent_run_id` (the
 *   `agent_runs` row; no foreign key: the audit sweep owns that table), `agent_state` (`running`,
 *   `done`, `failed`, `cancelled`) and `agent_error` (a short code).
 * - `message_agent_mentions`: the one agent mention a message recorded (D1585: one per message),
 *   with the run it started and the reply it answers in. 173's `message_mentions` is keyed by a user
 *   id with a foreign key to `users` and a frozen `kind` CHECK (`user`, `channel`), so agent mentions
 *   get their own small table. It cascades with the message (a purge of a channel removes it) and with
 *   the agent; the reply id is SET NULL when the reply row goes.
 * - `agents.messages_knowledge` (D1583): the agent's owner lets it use its knowledge bases when it
 *   answers in Messages; off by default. The `agents` table belongs to the Chat module: this is one
 *   additive column with a default, nothing else of that table changes.
 * - `team_settings` takes the key `messages_agents` (D1581: "Agents in Messages", off by default). No
 *   row is written: a missing row reads as the default, as every workspace setting does.
 *
 * Needs 039 (agents), 085 and 176 (team_settings keys), 172–176. Transactional and filesystem-free;
 * re-running changes nothing.
 */

export const MESSAGES_AGENT_SETTING_KEYS = ["messages_agents"] as const;

export const messagesAgentsMigration: Migration = {
  id: 177,
  name: "messages_agents",
  up(db) {
    addColumn(db, "messages", "agent_id", "TEXT REFERENCES agents(id) ON DELETE SET NULL");
    addColumn(db, "messages", "agent_name", "TEXT CHECK (agent_name IS NULL OR length(agent_name) BETWEEN 1 AND 120)");
    addColumn(db, "messages", "agent_icon", "TEXT CHECK (agent_icon IS NULL OR length(agent_icon) BETWEEN 1 AND 16)");
    addColumn(db, "messages", "agent_color", "TEXT CHECK (agent_color IS NULL OR (length(agent_color) = 7 AND agent_color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'))");
    addColumn(db, "messages", "run_by_user_id", "TEXT REFERENCES users(id) ON DELETE SET NULL");
    addColumn(db, "messages", "agent_run_id", "TEXT CHECK (agent_run_id IS NULL OR length(agent_run_id) = 36)");
    addColumn(db, "messages", "agent_state", "TEXT CHECK (agent_state IS NULL OR agent_state IN ('running','done','failed','cancelled'))");
    addColumn(db, "messages", "agent_error", "TEXT CHECK (agent_error IS NULL OR (length(agent_error) BETWEEN 1 AND 40 AND agent_error NOT GLOB '*[^A-Z_]*'))");
    db.exec(`
      CREATE INDEX IF NOT EXISTS messages_agent_running ON messages(agent_state) WHERE agent_state = 'running';
      CREATE INDEX IF NOT EXISTS messages_agent_run ON messages(agent_run_id) WHERE agent_run_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS messages_run_by ON messages(run_by_user_id) WHERE run_by_user_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS message_agent_mentions (
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL CHECK (length(run_id) = 36),
        reply_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS message_agent_mentions_agent ON message_agent_mentions(agent_id);
      CREATE INDEX IF NOT EXISTS message_agent_mentions_reply ON message_agent_mentions(reply_id) WHERE reply_id IS NOT NULL;
    `);
    // D1583: the owner's per-agent switch (the Chat module's table; additive, default off).
    if (tableSql(db, "agents")) addColumn(db, "agents", "messages_knowledge", "INTEGER NOT NULL DEFAULT 0 CHECK (messages_knowledge IN (0,1))");
    const settings = tableSql(db, "team_settings");
    if (settings && MESSAGES_AGENT_SETTING_KEYS.some((key) => !inListWords(settings, "key").includes(key))) {
      rebuildTable(db, "team_settings", widenInList(settings, "key", MESSAGES_AGENT_SETTING_KEYS));
    }
  }
};
