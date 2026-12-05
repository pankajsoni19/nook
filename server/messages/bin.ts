import { SWEEP_BATCH_SIZE, SWEEP_RESUME_BATCH_SIZE, type BinItem, type BinProvider, type BinSweepCounts, type PurgeOutcome, type PurgeReason, type RestoreOutcome } from "../bin";
import { audit, db, now } from "../db";
import { withResourceLock } from "../storage";
import { logger } from "../log";
import { messagesPath } from "../../shared/messages";
import { appendEvent, wakeStreams } from "./events";

const slog = logger("messages");

/**
 * Channels in the Bin (docs/plan/MESSAGES.md §8.4, D1556, T782): listed, restored and purged only by
 * the channel's OWNERS (live accounts with the channel role owner); retention purges after 30 days.
 * While binned the channel is NOT_FOUND everywhere (access.ts: a binned channel reads as `none`), so its
 * name is never shown to anyone else. Purging deletes the channel: members, messages, events and pins
 * go by cascade; 172's, 173's and 175's triggers remove reactions, links, key grants, index rows,
 * attachment links and their Undo records with each message. Its bell rows are removed here. A restore
 * whose name another live channel took meanwhile answers NAME_TAKEN (409), as the Vault's do.
 */

const defaults = { folder_id: null, folder_name: "Messages", size_bytes: null, board_id: null, board_name: null, attachment: false, attachment_of: null, attachment_kind: null } as const;
type Binned = { id: string; short_id: string; name: string | null; kind: string; deleted_at: string | null; purge_after: string | null; purge_started_at: string | null };
const select = "SELECT id, short_id, name, kind, deleted_at, purge_after, purge_started_at FROM channels";
const lock = (id: string) => `channel:${id}`;

/** Whether the person is a live owner of the channel (binned or not). */
const isOwner = (channelId: string, userId: string) => db.query(`SELECT 1 FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
  WHERE m.channel_id = ? AND m.user_id = ? AND m.role = 'owner'`).get(channelId, userId) !== null;

function purgeNow(id: string, options: { reason: PurgeReason; actorId: string | null; dueBy?: string }): PurgeOutcome {
  return db.transaction((): PurgeOutcome => {
    const retention = options.dueBy === undefined ? "" : " AND (purge_started_at IS NOT NULL OR purge_after <= $dueBy)";
    const marked = db.query(`UPDATE channels SET purge_started_at = COALESCE(purge_started_at, $startedAt) WHERE id = $id AND deleted_at IS NOT NULL${retention}`)
      .run({ startedAt: now(), id, ...(options.dueBy === undefined ? {} : { dueBy: options.dueBy }) });
    if (marked.changes === 0) return "not_found";
    db.query(`DELETE FROM notifications WHERE module = 'messages' AND (dedupe_key = ? OR dedupe_key IN (
      SELECT 'messages:t:' || m.id FROM messages m WHERE m.channel_id = ? AND m.thread_root_id IS NULL))`).run(`messages:c:${id}`, id);
    db.query("DELETE FROM channels WHERE id = ?").run(id);
    audit(options.actorId, null, "messages.channel_purged", { channelId: id, reason: options.reason });
    return "purged";
  })();
}

async function sweep(cutoff: string): Promise<BinSweepCounts> {
  const resumed = db.query("SELECT id FROM channels WHERE purge_started_at IS NOT NULL LIMIT ?").all(SWEEP_RESUME_BATCH_SIZE) as Array<{ id: string }>;
  const due = db.query("SELECT id FROM channels WHERE deleted_at IS NOT NULL AND purge_started_at IS NULL AND purge_after <= ? ORDER BY purge_after LIMIT ?").all(cutoff, SWEEP_BATCH_SIZE) as Array<{ id: string }>;
  const counts: BinSweepCounts = { purged: 0, pending: 0 };
  for (const [items, reason] of [[resumed, "resumed"], [due, "retention"]] as const) {
    for (const { id } of items) {
      try {
        if (await withResourceLock(lock(id), async () => purgeNow(id, { reason, actorId: null, dueBy: cutoff })) === "purged") counts.purged += 1;
      } catch (error) {
        counts.pending += 1;
        slog.error("Bin sweep could not purge a channel", error);
      }
    }
  }
  return counts;
}

const ownedBinned = (userId: string) => db.query(`SELECT c.id, c.short_id, c.name, c.kind, c.deleted_at, c.purge_after, c.purge_started_at FROM channels c
  JOIN channel_members m ON m.channel_id = c.id AND m.user_id = ? AND m.role = 'owner' JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
  WHERE c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC, c.id LIMIT 500`).all(userId) as Binned[];

export const channelBinProvider: BinProvider = {
  list(userId) {
    return ownedBinned(userId).map((row): BinItem => ({
      type: "channel", id: row.id, title: `#${row.name ?? ""}`, deleted_at: row.deleted_at!, purge_after: row.purge_after!, purging: row.purge_started_at !== null,
      ...defaults, can_purge: true, href: messagesPath(row.name, row.short_id)
    }));
  },
  restore(id, userId) {
    return withResourceLock(lock(id), async (): Promise<RestoreOutcome> => {
      const row = db.query(`${select} WHERE id = ?`).get(id) as Binned | null;
      if (!row || !isOwner(id, userId)) return { status: "not_found" };
      if (row.purge_started_at !== null) return { status: "purging" };
      if (row.deleted_at === null) return { status: "already_restored", folderId: null, folderName: "Messages" };
      if (row.name !== null && db.query("SELECT 1 FROM channels WHERE name = ? AND deleted_at IS NULL AND id <> ?").get(row.name, id)) {
        return { status: "name_taken", message: `Another channel is called #${row.name} now. Rename it, then restore this one.` };
      }
      const members = (db.query("SELECT user_id FROM channel_members WHERE channel_id = ?").all(id) as Array<{ user_id: string }>).map((member) => member.user_id);
      db.transaction(() => {
        const at = now();
        db.query("UPDATE channels SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?").run(at, id);
        // Each member's list gains it back (their own summary, server/messages/stream.ts).
        for (const member of members) appendEvent({ channelId: id, type: "member.changed", actorId: userId, targetUserId: member }, at);
        audit(userId, null, "messages.channel_restored", { channelId: id });
      })();
      wakeStreams();
      return { status: "restored", folderId: null, folderName: "Messages", visibility: row.kind === "public" ? "all_users" : "selected" };
    });
  },
  purge(id, userId) {
    return withResourceLock(lock(id), async () => {
      const row = db.query(`${select} WHERE id = ?`).get(id) as Binned | null;
      if (!row || !isOwner(id, userId)) return "not_found";
      if (row.deleted_at === null) return "live";
      return purgeNow(id, { reason: "user", actorId: userId });
    });
  },
  sweep,
  async empty(userId) {
    const counts: BinSweepCounts = { purged: 0, pending: 0 };
    for (const { id } of ownedBinned(userId)) if (await withResourceLock(lock(id), async () => purgeNow(id, { reason: "user", actorId: userId })) === "purged") counts.purged += 1;
    return counts;
  }
};
