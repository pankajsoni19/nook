import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { config } from "./config";
import { runMigrations } from "./migrations";
import { logAudit } from "./auditLog";
import { elapsed, logger } from "./log";

process.umask(0o077);
mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
chmodSync(config.dataDir, 0o700);

export const db = new Database(config.databasePath, { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA busy_timeout = 5000");
// V-O7 (vault plan, accepted for every module): deleted rows are overwritten with zeros, so a purged
// secret or note does not linger in free pages of the database file (T196).
db.exec("PRAGMA secure_delete = ON");

const migrationStart = performance.now();
const migrationsApplied = runMigrations(db);
logger("db").info("Database ready", { migrationsApplied, ms: elapsed(migrationStart) });

db.exec("PRAGMA optimize");

for (const path of [config.databasePath, `${config.databasePath}-wal`, `${config.databasePath}-shm`]) {
  if (existsSync(path)) chmodSync(path, 0o600);
}

export type UserRow = {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  created_at: string;
  /** The block timestamp (D74): set only by blocking, shown as `blockedAt` and "Blocked". */
  disabled_at: string | null;
  totp_secret: string | null;
  totp_enabled_at: string | null;
  totp_last_counter: number | null;
  totp_recovery_codes: string | null;
  /** Platform role (migration 017, D71). */
  role: "admin" | "member" | "viewer" | "guest";
  /** The admin who blocked this account; NULL when active, or blocked before Team (017). */
  blocked_by: string | null;
  block_reason: string | null;
  /** 'service' for an integration (D287, migration 025): it never signs in; only its keys act. */
  kind?: "person" | "service";
};

/** A row of `team_invites` (migration 018, D161–D169). The token itself is never stored. */
export type TeamInviteRow = {
  id: string;
  token_hash: string;
  token_prefix: string;
  email: string | null;
  role: "member" | "viewer" | "guest";
  note: string | null;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  /** 025; applied on acceptance from Wave 33 (D286). */
  template_id?: string | null;
  /** 032: the template's group ids, name, and revision when the invite was created (D286). */
  template_group_ids?: string | null;
  template_name?: string | null;
  template_revision?: number | null;
};

export type NoteRow = {
  id: string;
  /** Friendly URLs (D777). */
  short_id?: string | null;
  owner_id: string;
  folder_id: string | null;
  title: string;
  visibility: "private" | "selected" | "all_users";
  sharing_override: number;
  /** The `all_users` audience level (migration 165, D1435): `view` or `comment`. */
  share_role?: "view" | "comment";
  current_version: number;
  draft_revision: number | null;
  draft_checksum: string | null;
  /** The MCP key that wrote the current draft (migration 010); cleared on publish, discard, and restore. */
  draft_mcp_key_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
  purge_after: string | null;
  purge_started_at: string | null;
};

export type DocumentRow = {
  id: string;
  owner_id: string;
  folder_id: string | null;
  name: string;
  mime_type: string;
  preview_kind: "image" | "pdf" | "text" | "audio" | "video" | "none";
  size_bytes: number;
  sha256: string;
  visibility: "private" | "selected" | "all_users";
  sharing_override: number;
  upload_key: string | null;
  purpose: "file" | "task_attachment" | "collection_attachment";
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
  purge_after: string | null;
  purge_started_at: string | null;
};

export const now = () => new Date().toISOString();

const lastChanges = db.query<{ count: number }, []>("SELECT changes() AS count");
/** Statements changedRows() has already checked are writes (the check runs once per statement). */
const checkedWrites = new WeakSet<object>();
const WRITE_SQL = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i;

/**
 * Runs an INSERT, UPDATE or DELETE on `db` and returns the rows that statement itself wrote (D1723).
 * bun:sqlite's `.run().changes` also counts the rows its triggers write and the rows an ON DELETE
 * CASCADE or SET NULL reaches, so `changes === 1` failed for a row with children or a search
 * trigger. SQLite's changes() counts the statement's own rows only. Every row count in server/
 * goes through here (tests/changedRows.test.ts).
 *
 * The statement MUST be built on this module's `db` (`db.query(...)` / `db.prepare(...)`, inline or a
 * constant assigned from one) and MUST be a write: changes() is per connection and is not reset by a
 * statement that writes nothing by kind, so a statement of another Database, or a SELECT, DDL or
 * SAVEPOINT, would return the PREVIOUS write's count (a not-found would read as success). The guard
 * test checks the first rule at every call site; the second is checked here, once per statement (its
 * SQL must start with INSERT, UPDATE, DELETE, REPLACE or WITH).
 */
export function changedRows<Params extends SQLQueryBindings[]>(statement: Statement<unknown, Params>, ...params: Params): number {
  if (!checkedWrites.has(statement)) {
    if (!WRITE_SQL.test(statement.toString())) throw new Error("changedRows() needs an INSERT, UPDATE, DELETE, REPLACE or WITH statement");
    checkedWrites.add(statement);
  }
  statement.run(...params);
  return lastChanges.get()!.count;
}

export function ensureDefaultFolder(userId: string) {
  const current = db.query("SELECT id FROM folders WHERE owner_id = ? AND is_default = 1").get(userId) as { id: string } | null;
  if (current) return current.id;
  const namedDefault = db.query("SELECT id FROM folders WHERE owner_id = ? AND name = ? COLLATE NOCASE ORDER BY created_at LIMIT 1").get(userId, "Default") as { id: string } | null;
  if (namedDefault) {
    db.query("UPDATE folders SET is_default = 1, parent_id = NULL, updated_at = ? WHERE id = ?").run(now(), namedDefault.id);
    return namedDefault.id;
  }
  const id = crypto.randomUUID();
  const timestamp = now();
  db.query("INSERT INTO folders (id, owner_id, parent_id, name, is_default, created_at, updated_at) VALUES (?, ?, NULL, 'Default', 1, ?, ?)")
    .run(id, userId, timestamp, timestamp);
  return id;
}

const usersMissingDefault = db.query("SELECT u.id FROM users u WHERE NOT EXISTS (SELECT 1 FROM folders f WHERE f.owner_id = u.id AND f.is_default = 1)").all() as Array<{ id: string }>;
for (const user of usersMissingDefault) ensureDefaultFolder(user.id);

/**
 * Extra audit metadata for everything a call does, such as `{via: "mcp", keyId}`
 * when an MCP tool runs a module's service. Services keep writing their usual
 * events; the context is merged into each one.
 */
const auditContext = new AsyncLocalStorage<Record<string, unknown>>();

export function withAuditContext<T>(extra: Record<string, unknown>, operation: () => T): T {
  // Nested contexts merge (Wave 41 review L8): an outer context's keys win, so an agent run's
  // `{via: "agent", runId, agentId}` survives a module wrapper's `{via: "mcp", keyId}` inside it,
  // and the row carries the key id as well.
  const outer = auditContext.getStore();
  return auditContext.run(outer ? { ...extra, ...outer } : extra, operation);
}

/**
 * The provenance of an approved proposal (agent inbox D146): `{via: "proposal", proposalId, keyId}`.
 * Kept apart from the audit context above and merged last, so a module's MCP wrapper (which sets
 * `{via: "mcp"}`) cannot hide that a person approved the change.
 */
const proposalAuditContext = new AsyncLocalStorage<Record<string, unknown>>();

export function withProposalAuditContext<T>(extra: Record<string, unknown>, operation: () => T): T {
  return proposalAuditContext.run(extra, operation);
}

/**
 * The key surface a tool call came through (Wave 34): `{via: "rest"}` for `/api/v1/tools/:name`.
 * Tools share one handler for MCP and REST, and module wrappers set `{via: "mcp"}`; this is
 * merged after them (and before a proposal's provenance), so the audit row names the real surface.
 */
const surfaceAuditContext = new AsyncLocalStorage<Record<string, unknown>>();

export function withSurfaceAuditContext<T>(extra: Record<string, unknown> | null, operation: () => T): T {
  return extra ? surfaceAuditContext.run(extra, operation) : operation();
}

/**
 * The `via` the current call's audit rows carry (mcp, rest, agent, proposal), or null for the web app:
 * the same merge as `audit` below, so a card's history names the same surface as the audit log.
 */
export function auditVia(): string | null {
  const via = { ...auditContext.getStore(), ...surfaceAuditContext.getStore(), ...proposalAuditContext.getStore() }.via;
  return typeof via === "string" ? via : null;
}

export function audit(actorId: string | null, noteId: string | null, eventType: string, metadata?: unknown) {
  const extra = auditContext.getStore();
  const surface = surfaceAuditContext.getStore();
  const proposal = proposalAuditContext.getStore();
  const merged = extra || surface || proposal ? { ...(metadata as Record<string, unknown> | undefined), ...extra, ...surface, ...proposal } : metadata;
  db.query(
    "INSERT INTO audit_log (id, actor_id, note_id, event_type, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto.randomUUID(), actorId, noteId, eventType, merged ? JSON.stringify(merged) : null, now());
  logAudit(actorId, noteId, eventType, merged);
}
