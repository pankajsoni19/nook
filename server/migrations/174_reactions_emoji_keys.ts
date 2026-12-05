import type { Migration } from "./types";
import { rebuildTable, tableSql } from "./rebuild";

/**
 * Any emoji as a message reaction (docs/plan/MESSAGES.md §7.7, D1542): the `reactions.emoji` CHECK
 * from 022 allows `[a-z_]` up to 24 characters, but catalog shortcodes hold digits, `+` and `-`
 * (`100`, `+1`, `e-mail`) and run longer. The table is rebuilt with the CHECK widened to `[a-z0-9_+-]`,
 * 1–64, through the documented 12-step helper: every row, column, the primary key, WITHOUT ROWID, and
 * `idx_reactions_user` stay exactly as they were. Cleanup triggers live on other tables (card_comments,
 * messages, responses, …) and name `reactions` only in their bodies, so they keep working unchanged
 * (the rename runs in legacy mode). Which keys a target accepts is still decided in code per target
 * (`server/reactions/targets.ts`, `emojiSet`); only `message` takes the full catalog.
 *
 * Needs 022. Transactional and filesystem-free; re-running changes nothing (the widened CHECK is
 * detected in the stored SQL).
 */
const OLD_CHECK = "CHECK (length(emoji) BETWEEN 1 AND 24 AND emoji NOT GLOB '*[^a-z_]*')";
const NEW_CHECK = "CHECK (length(emoji) BETWEEN 1 AND 64 AND emoji NOT GLOB '*[^a-z0-9_+-]*')";

export const reactionsEmojiKeysMigration: Migration = {
  id: 174,
  name: "reactions_emoji_keys",
  up(db) {
    const sql = tableSql(db, "reactions");
    if (!sql) throw new Error("reactions is missing (needs migration 022)");
    if (sql.includes(NEW_CHECK)) return;
    if (!sql.includes(OLD_CHECK)) throw new Error("reactions.emoji has an unexpected CHECK; refusing to rebuild");
    rebuildTable(db, "reactions", sql.replace(OLD_CHECK, NEW_CHECK));
  }
};
