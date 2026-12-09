/**
 * The person's badge count for a conversation (D1539; alias `c`, member row `cm`): unread messages that
 * mention them (directly or by @channel; a reply kept in its thread counts against their thread read
 * position, else the channel's) plus, in a DM or group DM, every unread timeline message from others.
 * Muted, or the level "Nothing" (D1557, Slack; review C B6): only direct @mentions count, in channels
 * and DMs alike: an `@channel` (and, in a DM, an ordinary message) neither notifies nor counts.
 *
 * MSG-F (cost): the mention part is one pass over the person's own mention rows (index
 * `message_mentions_user`), grouped by conversation in the CTE `mention_counts` and joined to each
 * conversation, instead of a correlated walk of every conversation's messages for each one listed.
 * A query using `MENTION_COUNT_SQL` starts `WITH ${MENTION_COUNTS_CTE}`, joins `MENTION_COUNTS_JOIN`
 * after `channels c` and `channel_members cm`, and binds `$userId` (the member row's person).
 */

/** Whether a mention row `mm` of message `mu` counts for member `cm` of conversation `c`. */
const MENTION_ROW_COUNTS = `mu.deleted_at IS NULL AND mu.author_user_id IS NOT cm.user_id
  AND ((cm.muted = 0 AND cm.notify <> 'none') OR mm.kind = 'user')
  AND (c.kind NOT IN ('dm','group_dm') OR cm.muted = 1 OR cm.notify = 'none' OR (mu.thread_root_id IS NOT NULL AND mu.broadcast = 0))
  AND mu.seq > CASE WHEN mu.thread_root_id IS NULL OR mu.broadcast = 1 THEN cm.last_read_seq
    ELSE COALESCE((SELECT tf.last_read_seq FROM thread_follows tf WHERE tf.root_id = mu.thread_root_id AND tf.user_id = cm.user_id), cm.last_read_seq) END`;

/** The person's counting mention rows per conversation they are a member of, in one pass (`mention_counts(channel_id, n)`). */
export const MENTION_COUNTS_CTE = `mention_counts AS MATERIALIZED (SELECT mu.channel_id AS channel_id, COUNT(*) AS n
  FROM message_mentions mm JOIN messages mu ON mu.id = mm.message_id
    JOIN channel_members cm ON cm.channel_id = mu.channel_id AND cm.user_id = mm.user_id JOIN channels c ON c.id = mu.channel_id
  WHERE mm.user_id = $userId AND ${MENTION_ROW_COUNTS} GROUP BY mu.channel_id)`;

/** Joins each listed conversation `c` to its mention count (`mc.n`, none when absent). */
export const MENTION_COUNTS_JOIN = "LEFT JOIN mention_counts mc ON mc.channel_id = c.id";

/** The badge count's expression (needs `MENTION_COUNTS_CTE` and `MENTION_COUNTS_JOIN` in the query). */
export const MENTION_COUNT_SQL = `((CASE WHEN c.kind IN ('dm','group_dm') AND cm.muted = 0 AND cm.notify <> 'none' THEN (SELECT COUNT(*) FROM messages dm WHERE dm.channel_id = c.id AND dm.seq > cm.last_read_seq
      AND (dm.thread_root_id IS NULL OR dm.broadcast = 1) AND dm.author_kind = 'user' AND dm.author_user_id IS NOT cm.user_id AND dm.deleted_at IS NULL) ELSE 0 END)
  + COALESCE(mc.n, 0))`;
