import { SWEEP_BATCH_SIZE, SWEEP_RESUME_BATCH_SIZE, type BinItem, type BinProvider, type BinSweepCounts, type PurgeOutcome, type PurgeReason, type RestoreOutcome } from "../bin";
import { audit, changedRows, db, now } from "../db";
import { withResourceLock } from "../storage";
import { logger } from "../log";
import { messagesPath } from "../../shared/messages";
import { appendEvent, wakeStreams } from "./events";
import { isUniqueViolation } from "./service";

const slog = logger("messages");

/**
 * Channels in the Bin (docs/plan/MESSAGES.md §8.4, D1556, T782): listed, restored and purged only by
 * the channel's OWNERS (live accounts with the channel role owner); retention purges after 30 days.
 * While binned the channel is NOT_FOUND everywhere (access.ts: a binned channel reads as `none`), so its
 * name is never shown to anyone else. Purging deletes the channel in bounded batches (`purgeNow`):
 * messages and events first, then the row (members and pins by cascade); 172's, 173's and 175's triggers remove reactions, links, key grants, index rows,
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

/** Messages (and event rows) removed per write transaction while a channel is purged (review C finding 6). */
export const CHANNEL_PURGE_BATCH = 500;

/** Lets other work (requests, other writers) run between two purge batches. */
const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Purges a binned channel in bounded steps, so SQLite's write lock is never held for a whole large
 * channel (each message fires several triggers): (1) one transaction marks it (`purge_started_at`, which
 * makes restore answer "purging" and the sweep's resumed pass pick it up after a crash) and removes its
 * bell rows; (2) its messages go newest first, `CHANNEL_PURGE_BATCH` per transaction (replies before
 * their roots, so no cascade makes a batch larger), yielding between batches; then its event rows the
 * same way; (3) one transaction removes the channel row (members, pins and the rest by cascade). A
 * pass that stops anywhere is finished by the next one (the sweep's resumed pass, or purge now).
 */
async function purgeNow(id: string, options: { reason: PurgeReason; actorId: string | null; dueBy?: string }): Promise<PurgeOutcome> {
  const marked = db.transaction(() => {
    const retention = options.dueBy === undefined ? "" : " AND (purge_started_at IS NOT NULL OR purge_after <= $dueBy)";
    const changed = changedRows(db.query(`UPDATE channels SET purge_started_at = COALESCE(purge_started_at, $startedAt) WHERE id = $id AND deleted_at IS NOT NULL${retention}`), { startedAt: now(), id, ...(options.dueBy === undefined ? {} : { dueBy: options.dueBy }) });
    if (changed === 0) return false;
    // Thread bell rows name their root message: removed while the roots are still there.
    db.query(`DELETE FROM notifications WHERE module = 'messages' AND (dedupe_key = ? OR dedupe_key IN (
      SELECT 'messages:t:' || m.id FROM messages m WHERE m.channel_id = ? AND m.thread_root_id IS NULL))`).run(`messages:c:${id}`, id);
    return true;
  })();
  if (!marked) return "not_found";
  const messageBatch = db.query("DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE channel_id = ? ORDER BY seq DESC LIMIT ?)");
  const eventBatch = db.query("DELETE FROM message_events WHERE id IN (SELECT id FROM message_events WHERE channel_id = ? ORDER BY id LIMIT ?)");
  while (db.transaction(() => changedRows(messageBatch, id, CHANNEL_PURGE_BATCH))() > 0) await yieldTurn();
  while (db.transaction(() => changedRows(eventBatch, id, CHANNEL_PURGE_BATCH))() > 0) await yieldTurn();
  const purged = db.transaction(() => {
    if (changedRows(db.query("DELETE FROM channels WHERE id = ? AND purge_started_at IS NOT NULL"), id) === 0) return false;
    db.query("DELETE FROM notifications WHERE module = 'messages' AND dedupe_key = ?").run(`messages:c:${id}`);
    audit(options.actorId, null, "messages.channel_purged", { channelId: id, reason: options.reason });
    return true;
  })();
  return purged ? "purged" : "not_found";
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
      const nameTaken: RestoreOutcome = { status: "name_taken", message: `Another channel is called #${row.name} now. Rename it, then restore this one.` };
      // The name is checked inside the write, and the live-name index's refusal is the same answer
      // (review C finding 5: a channel that takes the name between a check and the write is never a 500).
      try {
        const restored = db.transaction(() => {
          if (row.name !== null && db.query("SELECT 1 FROM channels WHERE name = ? AND deleted_at IS NULL AND id <> ?").get(row.name, id)) return false;
          const members = (db.query("SELECT user_id FROM channel_members WHERE channel_id = ?").all(id) as Array<{ user_id: string }>).map((member) => member.user_id);
          const at = now();
          db.query("UPDATE channels SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?").run(at, id);
          // Each member's list gains it back (their own summary, server/messages/stream.ts).
          for (const member of members) appendEvent({ channelId: id, type: "member.changed", actorId: userId, targetUserId: member }, at);
          audit(userId, null, "messages.channel_restored", { channelId: id });
          return true;
        })();
        if (!restored) return nameTaken;
      } catch (error) {
        if (isUniqueViolation(error)) return nameTaken;
        throw error;
      }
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
