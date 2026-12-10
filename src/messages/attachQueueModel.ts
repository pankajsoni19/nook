import { FILES_MAX, noAttachText, type QueuedFile } from "./attachModel";

/**
 * The composer's upload queue and line (docs/plan/MESSAGES.md §8.2, D1553; review C A1). Pure, except
 * the tab's one line (`messageUploads`). MSG-G (D1608, the chunk budget): moved out of attachModel so
 * it loads with the upload work (attachEngine), outside the Messages chunk.
 */

/** Why nothing more can be attached, or null. `canAttach`: the conversation's `you.canAttach`; `role`: the team role. */
export function attachRefusal(canAttach: boolean, count: number, role?: string | null): string | null {
  if (!canAttach) return `${noAttachText(role)} You can still send text.`;
  if (count >= FILES_MAX) return `That's the most: a message can have ${FILES_MAX} files.`;
  return null;
}

/**
 * Adds files to the queue up to the limit; `refused` says why some (or all) were left out. The caller
 * makes the queued entries (`make`) so keys and previews stay outside this pure function.
 */
export function addToQueue<T>(queue: readonly QueuedFile[], incoming: readonly T[], make: (item: T) => QueuedFile, canAttach: boolean, role?: string | null): { queue: QueuedFile[]; refused: string | null; added: QueuedFile[] } {
  if (!incoming.length) return { queue: [...queue], refused: null, added: [] };
  const first = attachRefusal(canAttach, queue.length, role);
  if (first) return { queue: [...queue], refused: first, added: [] };
  const room = FILES_MAX - queue.length;
  const added = incoming.slice(0, room).map(make);
  const refused = incoming.length > room ? `Only ${FILES_MAX} files fit in one message: ${incoming.length - room === 1 ? "1 file was" : `${incoming.length - room} files were`} left out.` : null;
  return { queue: [...queue, ...added], refused, added };
}

export const removeFromQueue = (queue: readonly QueuedFile[], key: string) => queue.filter((item) => item.key !== key);

export function patchQueued(queue: readonly QueuedFile[], key: string, change: Partial<QueuedFile>): QueuedFile[] {
  return queue.map((item) => item.key === key ? { ...item, ...change } : item);
}

/** An upload starting again (Retry): back in line at 0 % (it starts when one of the tab's upload slots is free). */
export const retryQueued = (queue: readonly QueuedFile[], key: string) => patchQueued(queue, key, { status: "waiting", progress: 0, error: null });

// ---------------------------------------------------------------- the upload line (review C A1)

/**
 * Uploads at once per person (server/documents.ts allows 3 in progress per person; a 4th is refused
 * with 429). Every composer on the tab (channel, thread, kept panes) shares one line, so ten dropped
 * files go three at a time instead of seven failing.
 */
export const UPLOADS_IN_FLIGHT = 3;
/** A busy answer (429 TOO_MANY_UPLOADS, 503 STORAGE_BUSY) is tried again after these waits, then fails. */
export const UPLOAD_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000] as const;

/** Whether an upload failure is the server being busy (worth an automatic retry), not the file. */
export function busyUpload(reason: unknown): boolean {
  const failure = reason as { status?: unknown; code?: unknown } | null;
  if (!failure || typeof failure !== "object") return false;
  return failure.status === 429 || failure.code === "TOO_MANY_UPLOADS" || failure.code === "STORAGE_BUSY";
}

/** The wait before automatic retry `attempt` (0-based), or null when the retries are used up. */
export const uploadRetryDelay = (attempt: number): number | null => UPLOAD_RETRY_DELAYS_MS[attempt] ?? null;

export type UploadLimiter = {
  /** Queues `start` under `key`; it runs when fewer than the limit are running, in the order queued. Its promise settling frees the slot. */
  run(key: string, start: () => Promise<unknown> | unknown): void;
  /** Takes a waiting upload out of the line (a running one is stopped by aborting it: its promise settles). */
  cancel(key: string): void;
  running(): string[];
  waiting(): string[];
};

/** A first-in, first-out line with at most `max` running. */
export function createUploadLimiter(max: number = UPLOADS_IN_FLIGHT): UploadLimiter {
  const line: Array<{ key: string; start: () => Promise<unknown> | unknown }> = [];
  const active = new Set<string>();
  const pump = () => {
    while (active.size < max && line.length) {
      const next = line.shift()!;
      active.add(next.key);
      let settled = false;
      const done = () => { if (settled) return; settled = true; active.delete(next.key); pump(); };
      let promise: Promise<unknown>;
      try { promise = Promise.resolve(next.start()); } catch { promise = Promise.resolve(); }
      promise.then(done, done);
    }
  };
  return {
    run(key, start) {
      if (active.has(key) || line.some((item) => item.key === key)) return;
      line.push({ key, start });
      pump();
    },
    cancel(key) {
      const at = line.findIndex((item) => item.key === key);
      if (at >= 0) line.splice(at, 1);
    },
    running: () => [...active],
    waiting: () => line.map((item) => item.key)
  };
}

/** The tab's one line for Messages' uploads (every composer). */
export const messageUploads = createUploadLimiter(UPLOADS_IN_FLIGHT);

/** Why a file is refused before it is sent (over the limit), or null. */
export function oversizeText(size: number, limit: number | null, format: (bytes: number) => string): string | null {
  return limit !== null && size > limit ? `Larger than the ${format(limit)} limit` : null;
}
