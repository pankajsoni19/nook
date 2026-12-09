import type { Migration } from "./types";
import { addColumn } from "./types";

/**
 * Messages, wave MSG-F (docs/plan/MESSAGES.md §11.2, D1595): a late agent answer counts as unread.
 * 172–177 are released and frozen.
 *
 * `messages.activity_seq` (ALTER, no rebuild, NULL for every existing row): the value of the global
 * message counter taken when the row last became news after it was written. Today only an agent's
 * reply sets it, when its answer (or its failure sentence) is written: the reply keeps its `seq` (its
 * place in the thread and its search key) and thread unread counts compare `COALESCE(activity_seq,
 * seq)` with a reader's thread read position, so a follower who read the thread while the agent was
 * "Thinking…" sees the finished answer as new. NULL means the row's own `seq`.
 *
 * Needs 172 and 177. Transactional and filesystem-free; re-running changes nothing.
 */
export const messagesActivitySeqMigration: Migration = {
  id: 178,
  name: "messages_activity_seq",
  up(db) {
    addColumn(db, "messages", "activity_seq", "INTEGER CHECK (activity_seq IS NULL OR activity_seq > 0)");
  }
};
