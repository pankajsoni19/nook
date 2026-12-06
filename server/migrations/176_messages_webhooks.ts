import type { Database } from "bun:sqlite";
import type { Migration } from "./types";
import { addColumn } from "./types";
import { inListWords, rebuildTable, tableSql, widenInList } from "./rebuild";

/**
 * Messages, wave MSG-D (docs/plan/MESSAGES.md §9, D1569–D1576): interactive cards, webhook authorship,
 * incoming and outgoing webhooks, and their two admin switches. 172–175 are released and frozen.
 *
 * - `message_events` is rebuilt (7-day log, small) to take the `block_action` type (a card button
 *   click, D1570), addressed like `read.updated` (its `target_user_id`, the card's author, is required),
 *   and a bounded `detail_json` (the button's `actionId` and stored `value`). Event ids are cursors, so
 *   the AUTOINCREMENT counter is carried over: ids never go backwards and are never reused, even when
 *   the newest rows were already swept.
 * - `messages` gains (ALTER, no rebuild): `webhook_id` + `webhook_name` + `webhook_emoji` for a message
 *   an incoming webhook posted (`author_kind = 'user'` with `author_user_id` NULL, as 172's CHECKs
 *   allow), `dropped_parts` (Slack parts that could not be shown) and `updated_at` (a key replaced its
 *   text or card: no "(edited)" mark, D1571).
 * - `message_webhooks`: one row per incoming or outgoing webhook of a channel (D1574, D1575): the
 *   incoming token as SHA-256 hex and a short prefix only; the outgoing URL and its signing secret
 *   sealed (AES-GCM); events and word filters; pause state; revoked rows kept until the channel goes.
 * - `message_webhook_deliveries`: the outgoing outbox (payload ≤ 128 KiB, kept 7 days for Send again),
 *   with the dispatcher's due index, and `url_hash` (the destination it was made for; Send again
 *   refuses once the webhook's URL changed).
 * - `team_settings` takes the keys `messages_incoming_webhooks` and `messages_outgoing_webhooks`
 *   (D1576). No row is written: a missing row reads as the default (incoming on, outgoing off), as
 *   every workspace setting does.
 *
 * Every new table hangs off `channels` by a cascading foreign key, so purging a channel removes its
 * webhooks and their deliveries. Needs 025, 085, 160, 172. Transactional and filesystem-free;
 * re-running changes nothing.
 */

export const MESSAGES_WEBHOOK_SETTING_KEYS = ["messages_incoming_webhooks", "messages_outgoing_webhooks"] as const;

/** 172's `message_events` with `block_action` and `detail_json` (every other column, CHECK, and FK as released). */
const EVENTS_SQL = `CREATE TABLE message_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('message.created','message.updated','message.deleted','thread.updated','reaction.changed','channel.created','channel.updated','member.changed','read.updated','block_action')),
        message_id TEXT CHECK (message_id IS NULL OR length(message_id) = 36),
        actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        target_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        detail_json TEXT CHECK (detail_json IS NULL OR (json_valid(detail_json) AND json_type(detail_json) = 'object' AND length(CAST(detail_json AS BLOB)) <= 4096)),
        CHECK (type NOT IN ('member.changed','read.updated','block_action') OR target_user_id IS NOT NULL),
        CHECK (type <> 'block_action' OR (message_id IS NOT NULL AND detail_json IS NOT NULL))
      ) STRICT`;

function rebuildEvents(db: Database) {
  const current = tableSql(db, "message_events");
  if (!current || current.includes("'block_action'")) return;
  const sequence = () => (db.query("SELECT seq FROM sqlite_sequence WHERE name = 'message_events'").get() as { seq: number } | null)?.seq ?? 0;
  const before = sequence();
  rebuildTable(db, "message_events", EVENTS_SQL);
  // The counter is the feed's cursor space (D1505): never lower than before the rebuild.
  db.query("DELETE FROM sqlite_sequence WHERE name = 'message_events_rebuild'").run();
  const after = sequence();
  const next = Math.max(before, after, (db.query("SELECT COALESCE(MAX(id), 0) AS id FROM message_events").get() as { id: number }).id);
  if (db.query("UPDATE sqlite_sequence SET seq = ? WHERE name = 'message_events'").run(next).changes === 0 && next > 0) {
    db.query("INSERT INTO sqlite_sequence (name, seq) VALUES ('message_events', ?)").run(next);
  }
}

export const messagesWebhooksMigration: Migration = {
  id: 176,
  name: "messages_webhooks",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS message_webhooks (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK (direction IN ('incoming','outgoing')),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        token_hash TEXT UNIQUE CHECK (token_hash IS NULL OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')),
        token_prefix TEXT CHECK (token_prefix IS NULL OR length(token_prefix) BETWEEN 1 AND 16),
        url TEXT CHECK (url IS NULL OR length(url) BETWEEN 1 AND 2048),
        secret_ct TEXT CHECK (secret_ct IS NULL OR length(secret_ct) <= 512),
        events_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(events_json) AND json_type(events_json) = 'array' AND length(events_json) <= 512),
        words_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(words_json) AND json_type(words_json) = 'array' AND length(CAST(words_json AS BLOB)) <= 2048),
        allow_channel_mention INTEGER NOT NULL DEFAULT 0 CHECK (allow_channel_mention IN (0,1)),
        failure_streak INTEGER NOT NULL DEFAULT 0 CHECK (failure_streak >= 0),
        paused_at TEXT CHECK (paused_at IS NULL OR length(paused_at) <= 40),
        pause_reason TEXT CHECK (pause_reason IS NULL OR pause_reason IN ('manual','gone','failures')),
        last_used_at TEXT CHECK (last_used_at IS NULL OR length(last_used_at) <= 40),
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        updated_at TEXT NOT NULL CHECK (length(updated_at) <= 40),
        revoked_at TEXT CHECK (revoked_at IS NULL OR length(revoked_at) <= 40),
        CHECK ((paused_at IS NULL) = (pause_reason IS NULL)),
        CHECK (direction = 'outgoing' OR (token_hash IS NOT NULL AND token_prefix IS NOT NULL AND url IS NULL AND secret_ct IS NULL)),
        CHECK (direction = 'incoming' OR (token_hash IS NULL AND url IS NOT NULL AND secret_ct IS NOT NULL AND allow_channel_mention = 0))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS message_webhooks_channel ON message_webhooks(channel_id, direction) WHERE revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS message_webhooks_creator ON message_webhooks(created_by) WHERE created_by IS NOT NULL;

      CREATE TABLE IF NOT EXISTS message_webhook_deliveries (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        webhook_id TEXT NOT NULL REFERENCES message_webhooks(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL CHECK (event_type IN ('message.created','message.updated','message.deleted','ping')),
        message_id TEXT CHECK (message_id IS NULL OR length(message_id) = 36),
        payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 131072),
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','dead')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_at TEXT NOT NULL CHECK (length(next_at) <= 40),
        claimed_at TEXT CHECK (claimed_at IS NULL OR length(claimed_at) <= 40),
        last_status INTEGER CHECK (last_status IS NULL OR last_status BETWEEN 100 AND 599),
        error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 40),
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        sent_at TEXT CHECK (sent_at IS NULL OR length(sent_at) <= 40)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS message_webhook_deliveries_due ON message_webhook_deliveries(status, next_at) WHERE status IN ('queued','sending');
      CREATE INDEX IF NOT EXISTS message_webhook_deliveries_webhook ON message_webhook_deliveries(webhook_id, created_at);
      CREATE INDEX IF NOT EXISTS message_webhook_deliveries_created ON message_webhook_deliveries(created_at);
    `);
    // The destination a delivery was made for (a SHA-256 prefix of the URL): Send again is refused once the URL changed (review MSG-D M4).
    addColumn(db, "message_webhook_deliveries", "url_hash", "TEXT CHECK (url_hash IS NULL OR length(url_hash) <= 64)");
    // A message's deliveries (its delete wipes their payloads, its edit refreshes the queued ones).
    db.exec("CREATE INDEX IF NOT EXISTS message_webhook_deliveries_message ON message_webhook_deliveries(message_id) WHERE message_id IS NOT NULL");
    addColumn(db, "messages", "webhook_id", "TEXT REFERENCES message_webhooks(id) ON DELETE SET NULL");
    addColumn(db, "messages", "webhook_name", "TEXT CHECK (webhook_name IS NULL OR length(webhook_name) BETWEEN 1 AND 80)");
    addColumn(db, "messages", "webhook_emoji", "TEXT CHECK (webhook_emoji IS NULL OR (length(webhook_emoji) BETWEEN 1 AND 64 AND webhook_emoji NOT GLOB '*[^a-z0-9_+-]*'))");
    addColumn(db, "messages", "dropped_parts", "INTEGER NOT NULL DEFAULT 0 CHECK (dropped_parts BETWEEN 0 AND 100000)");
    addColumn(db, "messages", "updated_at", "TEXT CHECK (updated_at IS NULL OR length(updated_at) <= 40)");
    db.exec("CREATE INDEX IF NOT EXISTS messages_webhook ON messages(webhook_id) WHERE webhook_id IS NOT NULL");
    rebuildEvents(db);
    const settings = tableSql(db, "team_settings");
    if (settings && MESSAGES_WEBHOOK_SETTING_KEYS.some((key) => !inListWords(settings, "key").includes(key))) {
      rebuildTable(db, "team_settings", widenInList(settings, "key", MESSAGES_WEBHOOK_SETTING_KEYS));
    }
  }
};
