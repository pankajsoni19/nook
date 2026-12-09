import type { Migration } from "./types";

/**
 * Messages, review F (D1603, H1): indexes for the agents' runs made in Messages, so the Audit log keeps
 * its indexed plans. 172–179 are unreleased with this one; 172–177 are released and frozen.
 *
 * MSG-F (T808) lists the runs agents make in Messages (`via = 'chat'`, no chat, label `messages`) in the
 * Audit log next to API, MCP and report runs. 039/040's audit indexes are partial `WHERE via <> 'chat'`,
 * so a reader that also wants the Messages runs could not use them and scanned every Chat turn. The
 * readers (server/agents/audit.ts) now read the two kinds in separate branches; these three partial
 * indexes serve the Messages branch: newest first for everyone (an admin's list), by agent (the agent
 * filter, facets) and by runner (a member's list, export, facets, the nav's `auditVisibleTo`).
 *
 * The `agent_runs` table belongs to the Chat module: this only adds indexes, which hold no row unless
 * Messages agents ran, so an install without them pays nothing. Needs 039 and 040. Transactional and
 * filesystem-free; re-running changes nothing.
 */
const MESSAGES_RUN = "via = 'chat' AND chat_id IS NULL AND label = 'messages'";

export const messagesAuditIndexesMigration: Migration = {
  id: 180,
  name: "messages_audit_indexes",
  up(db) {
    // Always there in a real database; some migration tests run the list with 039 skipped (as 179 allows for 046).
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'").get() === null) return;
    db.exec(`
      CREATE INDEX IF NOT EXISTS agent_runs_messages_time ON agent_runs(queued_at DESC) WHERE ${MESSAGES_RUN};
      CREATE INDEX IF NOT EXISTS agent_runs_messages_agent ON agent_runs(agent_id, queued_at DESC) WHERE ${MESSAGES_RUN};
      CREATE INDEX IF NOT EXISTS agent_runs_messages_user ON agent_runs(user_id, queued_at DESC) WHERE ${MESSAGES_RUN};
    `);
  }
};
