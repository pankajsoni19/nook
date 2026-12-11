import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { MENTION_COUNT_SQL, MENTION_COUNTS_CTE, MENTION_COUNTS_JOIN } = await import("../server/messages/mentionCount");

/**
 * MSG-F (docs/plan/MESSAGES.md §11.3): the badge count's mention part is one pass over the person's own
 * mention rows. The MSG-E expression (a correlated walk per conversation) is kept here as the oracle:
 * on a random fixture (channels, DMs and group DMs; threads, broadcasts, deletes; @channel and direct
 * mentions; mutes, every level; thread read positions with and without follows) both give the same
 * count for every person and conversation.
 */

const ORACLE = `((CASE WHEN c.kind IN ('dm','group_dm') AND cm.muted = 0 AND cm.notify <> 'none' THEN (SELECT COUNT(*) FROM messages dm WHERE dm.channel_id = c.id AND dm.seq > cm.last_read_seq
      AND (dm.thread_root_id IS NULL OR dm.broadcast = 1) AND dm.author_kind = 'user' AND dm.author_user_id IS NOT cm.user_id AND dm.deleted_at IS NULL) ELSE 0 END)
  + (SELECT COUNT(*) FROM message_mentions mm JOIN messages mu ON mu.id = mm.message_id
      WHERE mm.user_id = cm.user_id AND mu.channel_id = c.id AND mu.deleted_at IS NULL AND mu.author_user_id IS NOT cm.user_id
        AND ((cm.muted = 0 AND cm.notify <> 'none') OR mm.kind = 'user')
        AND (c.kind NOT IN ('dm','group_dm') OR cm.muted = 1 OR cm.notify = 'none' OR (mu.thread_root_id IS NOT NULL AND mu.broadcast = 0))
        AND mu.seq > CASE WHEN mu.thread_root_id IS NULL OR mu.broadcast = 1 THEN cm.last_read_seq
          ELSE COALESCE((SELECT tf.last_read_seq FROM thread_follows tf WHERE tf.root_id = mu.thread_root_id AND tf.user_id = cm.user_id), cm.last_read_seq) END))`;

const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const USERS = 6;

// Running every migration costs about a second per database; migrate once and give each fixture a copy.
const migrated = (() => {
  const db = new Database(":memory:", { strict: true });
  for (const migration of registeredMigrations) db.transaction(() => migration.up(db))();
  const image = db.serialize();
  db.close();
  return image;
})();

function fixture(channels: number, perChannel: number, mentionChance: number, seedValue: number) {
  const db = Database.deserialize(migrated, { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  let seed = seedValue;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const at = "2026-12-09T00:00:00.000Z";
  for (let u = 1; u <= USERS; u += 1) db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, ?, 'x', ?, 'member', ?)").run(uuid(u), `u${u}@example.test`, `U${u}`, at);
  let seq = 0;
  let next = 100_000;
  db.transaction(() => {
    for (let channel = 0; channel < channels; channel += 1) {
      const id = uuid(1_000 + channel);
      const kind = ["dm", "group_dm", "private", "public", "public"][channel % 5]!;
      db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, kind, kind.endsWith("dm") ? null : `c${channel}`, uuid(1), at, at);
      const roots: string[] = [];
      const seqs: number[] = [];
      for (let m = 0; m < perChannel; m += 1) {
        seq += 1;
        const messageId = uuid(next++);
        const author = 1 + Math.floor(random() * USERS);
        const root = roots.length && random() < 0.35 ? roots[Math.floor(random() * roots.length)]! : null;
        const deleted = random() < 0.05;
        db.query(`INSERT INTO messages (id, seq, channel_id, thread_root_id, broadcast, author_kind, author_user_id, body_md, text_fallback, created_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, ?)`).run(messageId, seq, id, root, root && random() < 0.2 ? 1 : 0, uuid(author), deleted ? "" : "x", deleted ? "" : "x", at, deleted ? at : null);
        if (!root) roots.push(messageId);
        seqs.push(seq);
        for (let u = 1; u <= USERS; u += 1) {
          if (u !== author && random() < mentionChance) db.query("INSERT INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, ?)").run(messageId, uuid(u), random() < 0.6 ? "user" : "channel");
        }
      }
      for (let u = 1; u <= USERS; u += 1) {
        if (random() < 0.1) continue;
        db.query("INSERT INTO channel_members (channel_id, user_id, role, last_read_seq, joined_at, notify, muted) VALUES (?, ?, 'member', ?, ?, ?, ?)")
          .run(id, uuid(u), random() < 0.2 ? 0 : seqs[Math.floor(random() * seqs.length)]!, at, ["default", "all", "mentions", "none"][Math.floor(random() * 4)]!, random() < 0.2 ? 1 : 0);
        for (const root of roots) {
          if (random() < 0.3) db.query("INSERT INTO thread_follows (root_id, user_id, following, last_read_seq) VALUES (?, ?, ?, ?)").run(root, uuid(u), random() < 0.8 ? 1 : 0, random() < 0.2 ? 0 : seqs[Math.floor(random() * seqs.length)]!);
        }
      }
    }
  })();
  return db;
}

const oracleSql = `SELECT c.id, ${ORACLE} AS n FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId ORDER BY c.id`;
const newSql = `WITH ${MENTION_COUNTS_CTE} SELECT c.id, ${MENTION_COUNT_SQL} AS n FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $userId ${MENTION_COUNTS_JOIN} ORDER BY c.id`;

describe("mention count in one pass (MSG-F)", () => {
  test("the same counts as the per-conversation walk, for every person and conversation, over random fixtures", () => {
    for (const seed of [3, 17, 101]) {
      const db = fixture(40, 50, 0.3, seed);
      let nonZero = 0;
      for (let u = 1; u <= USERS; u += 1) {
        const expected = db.query(oracleSql).all({ userId: uuid(u) }) as Array<{ id: string; n: number }>;
        const actual = db.query(newSql).all({ userId: uuid(u) }) as Array<{ id: string; n: number }>;
        expect(actual).toEqual(expected);
        nonZero += expected.filter((row) => row.n > 0).length;
      }
      expect(nonZero).toBeGreaterThan(50);
      db.close();
    }
  });

  test("the plan reads the person's mention rows by index once, not each conversation's messages", () => {
    const db = fixture(20, 20, 0.2, 5);
    const plan = (db.query(`EXPLAIN QUERY PLAN ${newSql}`).all({ userId: uuid(1) } as never) as Array<{ detail: string }>).map((row) => row.detail).join(" | ");
    expect(plan).toContain("MATERIALIZE mention_counts");
    expect(plan).toContain("message_mentions_user");
    expect(plan).not.toContain("messages_channel_seq");
    db.close();
  });
});
