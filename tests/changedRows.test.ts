import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { Glob } from "bun";
import { join } from "node:path";
import { createUser, db, request, type Session } from "./support/harness";
import { addRow, call as collectionCall, fieldByName, newCollection } from "./support/collections";
import { call as vaultCall, newSecret, newVault, resetVaultLimits } from "./support/vault";

const { changedRows, now } = await import("../server/db");
const { resetTeamRateLimits } = await import("../server/team/routes");
const { setMailTransportForTests } = await import("../server/mail");

/**
 * D1723: bun:sqlite's `.run().changes` is the connection's change counter moved by the statement, so it
 * also counts rows written by triggers and reached by ON DELETE CASCADE / SET NULL. Every row count in
 * server/ goes through changedRows() (SQLite's changes(): the statement's own rows). Each family below
 * writes to a row that has children or trigger rows (the case `.changes === 1` got wrong or could get
 * wrong) and checks the negative answer is unchanged.
 */

const json = async (response: Response) => {
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as any };
};
const api = async (session: Session, method: string, path: string, body?: unknown) =>
  json(await request(path, { method, ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }, session));
const auditCount = (eventType: string, needle: string) =>
  (db.query("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = ? AND metadata_json LIKE ?").get(eventType, `%${needle}%`) as { count: number }).count;
const googleFlowFor = (sessionId: string, userId: string) => db.query(`INSERT INTO google_auth_flows (id, state_hash, nonce, code_verifier, intent, stage, return_to, client_hash, session_id, user_id, created_at, expires_at)
  VALUES (?, ?, 'n', 'v', 'link', 'authorize', '/', 'c', ?, ?, ?, ?)`).run(crypto.randomUUID(), crypto.randomUUID(), sessionId, userId, now(), new Date(Date.now() + 600_000).toISOString());
const sessionIdOf = (cookie: string) => {
  const token = decodeURIComponent(cookie.split("=")[1]!);
  const hash = new Bun.CryptoHasher("sha256").update(token).digest("hex");
  return (db.query("SELECT id FROM sessions WHERE token_hash = ?").get(hash) as { id: string } | null)?.id ?? null;
};
async function login(user: Session) {
  const response = await request("/auth/login", { method: "POST", body: JSON.stringify({ email: user.email, password: user.password }) });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";", 1)[0]!;
}

describe("bun:sqlite row counts (D1723 facts)", () => {
  test(".changes counts trigger and cascade rows; changes() counts the statement's own", () => {
    const memory = new Database(":memory:");
    memory.run("PRAGMA foreign_keys = ON");
    memory.run("CREATE TABLE parent (id INTEGER PRIMARY KEY, v TEXT)");
    memory.run("CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE)");
    memory.run("CREATE TABLE loose (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE SET NULL)");
    memory.run("CREATE TABLE log (id INTEGER PRIMARY KEY)");
    memory.run("CREATE TRIGGER parent_au AFTER UPDATE ON parent BEGIN INSERT INTO log (id) VALUES (NULL); END");
    memory.run("INSERT INTO parent (id, v) VALUES (1, 'a'), (2, 'a')");
    memory.run("INSERT INTO child (parent_id) VALUES (1), (1)");
    memory.run("INSERT INTO loose (parent_id) VALUES (2)");
    const own = () => (memory.query("SELECT changes() AS n").get() as { n: number }).n;
    expect(memory.query("UPDATE parent SET v = 'b' WHERE id = 1").run().changes).toBe(2);
    expect(own()).toBe(1);
    expect(memory.query("UPDATE parent SET v = 'b' WHERE id = 9").run().changes).toBe(0);
    expect(own()).toBe(0);
    expect(memory.query("DELETE FROM parent WHERE id = 1").run().changes).toBe(3);
    expect(own()).toBe(1);
    expect(memory.query("DELETE FROM parent WHERE id = 2").run().changes).toBe(2);
    expect(own()).toBe(1);
    expect(memory.query("DELETE FROM parent WHERE id = 2").run().changes).toBe(0);
    memory.close();
  });

  test("changedRows() returns the statement's own rows on the server's database", () => {
    db.run("CREATE TEMP TABLE changed_rows_parent (id INTEGER PRIMARY KEY, v TEXT)");
    db.run("CREATE TEMP TABLE changed_rows_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES changed_rows_parent(id) ON DELETE CASCADE)");
    db.run("CREATE TEMP TABLE changed_rows_log (id INTEGER PRIMARY KEY)");
    db.run("CREATE TEMP TRIGGER changed_rows_ai AFTER INSERT ON changed_rows_parent BEGIN INSERT INTO changed_rows_log (id) VALUES (NULL); INSERT INTO changed_rows_log (id) VALUES (NULL); END");
    try {
      expect(changedRows(db.query("INSERT INTO changed_rows_parent (id, v) VALUES (?, ?)"), 1, "a")).toBe(1);
      expect(changedRows(db.query("INSERT INTO changed_rows_parent (id, v) VALUES (?, ?) ON CONFLICT DO NOTHING"), 1, "a")).toBe(0);
      db.run("INSERT INTO changed_rows_child (parent_id) VALUES (1), (1), (1)");
      expect(changedRows(db.query("UPDATE changed_rows_parent SET v = ? WHERE id = ?"), "a", 1)).toBe(1);
      db.transaction(() => {
        expect(changedRows(db.query("DELETE FROM changed_rows_parent WHERE id = ?"), 1)).toBe(1);
      })();
      expect(changedRows(db.query("DELETE FROM changed_rows_parent WHERE id = ?"), 1)).toBe(0);
      expect((db.query("SELECT COUNT(*) AS n FROM changed_rows_child").get() as { n: number }).n).toBe(0);
      // A statement that writes nothing by kind would read the previous write's count: refused.
      db.run("INSERT INTO changed_rows_log (id) VALUES (NULL), (NULL)");
      expect(() => changedRows(db.query("SELECT id FROM changed_rows_log WHERE id = ?"), -1)).toThrow(/INSERT, UPDATE, DELETE/);
      expect(() => changedRows(db.query("SAVEPOINT changed_rows_probe"))).toThrow();
      expect(changedRows(db.query(`-- a comment first
        WITH gone AS (SELECT -1 AS id) DELETE FROM changed_rows_log WHERE id IN (SELECT id FROM gone)`))).toBe(0);
    } finally {
      db.run("DROP TABLE changed_rows_child");
      db.run("DROP TABLE changed_rows_parent");
      db.run("DROP TABLE changed_rows_log");
    }
  });
});

/** Code with comments blanked out (newlines kept); string contents are kept, since SQL is not searched. */
function withoutComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

// Reasons are required: a file listed here reads `.changes` on purpose.
const CHANGES_ALLOWLIST: Record<string, string> = {
  // A migration runs on the Database it is given, not server/db.ts's; its `=== 0` check cannot misreport
  // (D1723: `.changes` is 0 exactly when the statement wrote no row). Lane MESSAGES owns the file.
  "migrations/176_messages_webhooks.ts": "migration on its own Database; zero test only"
};

/**
 * A read of a run result's `changes`: `.changes`, `["changes"]`, and destructuring (`const { changes } =`,
 * `({ changes: n } = …)`).
 */
const READS_CHANGES = [/\.changes\b/, /\[\s*(["'`])changes\1\s*\]/, /\{[^{}]*\bchanges\b[^{}]*\}\s*=(?![=>])/];
const readsChanges = (line: string) => READS_CHANGES.some((pattern) => pattern.test(line));

/**
 * changedRows()'s statement must be built on server/db.ts's `db` (its changes() is that connection's).
 * Allowed first arguments: `db.query(` / `db.prepare(` inline, or a name assigned from one in the same
 * file (`const end = db.query(...)`). Reasons are required for anything listed here.
 */
const CHANGED_ROWS_ARG_ALLOWLIST: Record<string, string> = {};

describe("row-count guard (D1723)", () => {
  const root = join(import.meta.dir, "..", "server");
  test("no `changes` read in server/ outside changedRows() (server/messages excluded)", async () => {
    const offenders: string[] = [];
    for await (const path of new Glob("**/*.ts").scan({ cwd: root })) {
      if (path.startsWith("messages/") || path in CHANGES_ALLOWLIST) continue;
      const code = withoutComments(await Bun.file(join(root, path)).text());
      code.split("\n").forEach((line, index) => {
        if (readsChanges(line)) offenders.push(`server/${path}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  test("the pattern catches every way of reading `changes`, and nothing else", () => {
    for (const line of ["const n = stmt.run().changes;", "const n = result[\"changes\"];", "result['changes']", "const { changes } = stmt.run(x);", "({ changes } = stmt.run());", "let { changes: count, lastInsertRowid } = s.run()"]) expect(readsChanges(line)).toBe(true);
    for (const line of ["const changes = 3;", "applyChanges(changes)", "return { changes };", "({ changes }) => changes", "if ({ changes }.changes2 === x) {}", "pendingChanges.length"]) expect(readsChanges(line)).toBe(false);
  });

  test("the allowlist names files that still read `changes`", async () => {
    for (const path of Object.keys(CHANGES_ALLOWLIST)) {
      expect(readsChanges(withoutComments(await Bun.file(join(root, path)).text()))).toBe(true);
    }
  });

  test("every changedRows() call runs a statement built on the shared `db`", async () => {
    const offenders: string[] = [];
    let calls = 0;
    for await (const path of new Glob("**/*.ts").scan({ cwd: root })) {
      if (path === "db.ts") continue;
      const code = withoutComments(await Bun.file(join(root, path)).text());
      if (!code.includes("changedRows(")) continue;
      // `db` is the shared one: imported from server/db.ts.
      const sharedDb = /import\s*\{[^}]*\bdb\b[^}]*\}\s*from\s*["'](?:\.\.?\/)+db["']/.test(code);
      for (const match of code.matchAll(/\bchangedRows\(\s*([\s\S]{0,60})/g)) {
        calls += 1;
        const argument = match[1]!;
        const line = code.slice(0, match.index).split("\n").length;
        const name = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(argument)?.[1];
        const built = /^db\.(?:query|prepare)\b/.test(argument)
          || (name !== undefined && new RegExp(`\\b(?:const|let)\\s+${name}(?:\\s*:[^=]+)?\\s*=\\s*db\\.(?:query|prepare)\\b`).test(code));
        if (!built || !sharedDb) {
          if (!(`${path}:${name ?? "?"}` in CHANGED_ROWS_ARG_ALLOWLIST)) offenders.push(`server/${path}:${line} ${argument.split("\n")[0]}`);
        }
      }
    }
    expect(calls).toBeGreaterThan(80);
    expect(offenders).toEqual([]);
  });
});

describe("calendar", () => {
  test("deleting a reminder that already left a notification answers 200 and audits it (was 404)", async () => {
    const owner = await createUser("Reminder owner");
    const fireAt = `${new Date().getUTCFullYear() + 5}-03-10T09:00`;
    const created = await api(owner, "POST", "/reminders", { tz: "UTC", title: "Call the bank", fireAt });
    expect(created.status).toBe(201);
    const reminderId = created.body.reminder.id as string;
    db.query("INSERT INTO notifications (id, user_id, reminder_id, created_at) VALUES (?, ?, ?, ?)").run(crypto.randomUUID(), owner.userId, reminderId, now());
    const removed = await api(owner, "DELETE", `/reminders/${reminderId}`);
    expect(removed).toEqual({ status: 200, body: { ok: true } });
    expect(db.query("SELECT 1 FROM reminders WHERE id = ?").get(reminderId)).toBeNull();
    expect((db.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND reminder_id IS NULL").get(owner.userId) as { n: number }).n).toBe(1);
    expect(auditCount("reminder.delete", reminderId)).toBe(1);
    expect((await api(owner, "DELETE", `/reminders/${reminderId}`)).status).toBe(404);
  });

  test("an event with a reminder saves at its revision; a stale revision is still 409", async () => {
    const owner = await createUser("Event owner");
    const calendar = await api(owner, "POST", "/calendars", { name: "Family" });
    const created = await api(owner, "POST", `/calendars/${calendar.body.calendar.id}/events`, { title: "Dentist", allDay: false, startLocal: `${new Date().getUTCFullYear() + 5}-05-04T09:00`, tz: "UTC", durationMinutes: 60 });
    expect(created.status).toBe(201);
    const event = created.body.event as { id: string; revision: number };
    expect((await api(owner, "POST", "/reminders", { tz: "UTC", eventId: event.id, offsetMinutes: 15 })).status).toBe(201);
    const saved = await api(owner, "PATCH", `/events/${event.id}`, { title: "Moved", revision: event.revision });
    expect(saved.status).toBe(200);
    expect(saved.body.event.revision).toBe(event.revision + 1);
    const stale = await api(owner, "PATCH", `/events/${event.id}`, { title: "Again", revision: event.revision });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("EVENT_CHANGED");
  });
});

describe("sessions", () => {
  test("a password change counts the other sessions it ended, not their Google flows (was one more per flow)", async () => {
    const user = await createUser("Password changer");
    db.query("UPDATE users SET email_verified_at = ? WHERE id = ?").run(now(), user.userId);
    const other = await login(user);
    const otherId = sessionIdOf(other)!;
    googleFlowFor(otherId, user.userId);
    const changed = await api(user, "POST", "/auth/password/change", { currentPassword: user.password, newPassword: "a much longer brand new passphrase" });
    expect(changed).toEqual({ status: 200, body: { ok: true, signedOut: 1 } });
    expect(db.query("SELECT 1 FROM sessions WHERE id = ?").get(otherId)).toBeNull();
    expect(db.query("SELECT 1 FROM google_auth_flows WHERE session_id = ?").get(otherId)).toBeNull();
    const again = await api(user, "POST", "/auth/password/change", { currentPassword: "a much longer brand new passphrase", newPassword: "yet another fresh long passphrase" });
    expect(again).toEqual({ status: 200, body: { ok: true, signedOut: 0 } });
  });
});

describe("team", () => {
  beforeEach(() => resetTeamRateLimits());

  test("blocking counts sessions, not their Google flows; a second block is still 409", async () => {
    const admin = await createUser("Team admin");
    db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId);
    const target = await createUser("Team target");
    const second = await login(target);
    googleFlowFor(sessionIdOf(second)!, target.userId);
    const blocked = await api(admin, "POST", `/team/${target.userId}/block`, { reason: "Left" });
    expect(blocked.status).toBe(200);
    expect(blocked.body.sessionsRevoked).toBe(2);
    expect((db.query("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(target.userId) as { n: number }).n).toBe(0);
    expect((await api(admin, "POST", `/team/${target.userId}/block`, {})).body.code).toBe("ALREADY_BLOCKED");
  });

  test("revoking sessions with a Google flow counts one session; nothing left counts zero", async () => {
    const admin = await createUser("Revoke admin");
    db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId);
    const target = await createUser("Revoke target");
    googleFlowFor(sessionIdOf(target.cookie)!, target.userId);
    expect((await api(admin, "POST", `/team/${target.userId}/sessions/revoke`, {})).body.sessionsRevoked).toBe(1);
    expect((await api(admin, "POST", `/team/${target.userId}/sessions/revoke`, {})).body.sessionsRevoked).toBe(0);
  });
});

describe("notes", () => {
  test("a draft of a note with comments and versions saves; a stale revision is still 409", async () => {
    const owner = await createUser("Note owner");
    const created = await api(owner, "POST", "/notes", { folderId: null });
    expect(created.status).toBe(201);
    const noteId = created.body.note.id as string;
    expect((await api(owner, "PUT", `/notes/${noteId}/draft`, { markdown: "# One\n\nbody", revision: 1 })).status).toBe(200);
    expect((await api(owner, "POST", `/notes/${noteId}/publish`, {})).status).toBeLessThan(300);
    const revision = (db.query("SELECT draft_revision FROM notes WHERE id = ?").get(noteId) as { draft_revision: number | null }).draft_revision;
    const saved = await api(owner, "PUT", `/notes/${noteId}/draft`, { markdown: "# One\n\nchanged", revision });
    expect(saved.status).toBe(200);
    const stale = await api(owner, "PUT", `/notes/${noteId}/draft`, { markdown: "# One\n\nlost", revision });
    expect(stale.status).toBe(409);
    expect(stale.body.currentRevision).toBe(saved.body.revision);
  });
});

describe("tasks", () => {
  test("a card with a comment saves at its revision; a stale one is still 409", async () => {
    const owner = await createUser("Card owner");
    const board = await api(owner, "POST", "/tasks/boards", { name: "Board" });
    const columnId = board.body.columns[0].id as string;
    const card = (await api(owner, "POST", `/tasks/boards/${board.body.board.id}/cards`, { columnId, title: "Plan" })).body.card as { id: string };
    expect((await api(owner, "POST", `/tasks/cards/${card.id}/comments`, { body: "First" })).status).toBe(201);
    const revision = (db.query("SELECT revision FROM cards WHERE id = ?").get(card.id) as { revision: number }).revision;
    const saved = await api(owner, "PATCH", `/tasks/cards/${card.id}`, { title: "Plan it", revision });
    expect(saved.status).toBe(200);
    expect(saved.body.card.revision).toBe(revision + 1);
    const stale = await api(owner, "PATCH", `/tasks/cards/${card.id}`, { title: "Lost", revision });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("CARD_CHANGED");
  });
});

describe("collections", () => {
  test("a row saves and undoes at its revision; stale answers are still 409", async () => {
    const owner = await createUser("Collection owner");
    const collection = await newCollection(owner, { name: "Pantry", fields: [{ name: "Item", type: "text", required: true }, { name: "Qty", type: "number" }] });
    const qty = fieldByName(collection, "Qty").id;
    const row = await addRow(owner, collection.id, { [fieldByName(collection, "Item").id]: "Rice", [qty]: 2 });
    const saved = await collectionCall(owner, "PATCH", `/rows/${row.id}`, { values: { [qty]: 5 }, revision: row.revision });
    expect(saved.status).toBe(200);
    expect((await collectionCall(owner, "PATCH", `/rows/${row.id}`, { values: { [qty]: 6 }, revision: row.revision })).body.code).toBe("ROW_CHANGED");
    const undone = await collectionCall(owner, "POST", `/rows/${row.id}/undo`, { revision: saved.body.row.revision });
    expect(undone.status).toBe(200);
    expect((await collectionCall(owner, "POST", `/rows/${row.id}/undo`, { revision: undone.body.row.revision })).body.code).toBe("NOTHING_TO_UNDO");
  });
});

describe("vault", () => {
  beforeEach(() => resetVaultLimits());

  test("a secret's comment (a size trigger fires) saves; a stale revision is still 409", async () => {
    const owner = await createUser("Vault owner");
    const vault = await newVault(owner);
    const secret = await newSecret(owner, vault, "WITH_COMMENT", {}, { comment: "rotate monthly" });
    const saved = await vaultCall(owner, "PATCH", `/vaults/${vault.id}/secrets/${secret.id}`, { comment: "rotate weekly", expectedRevision: secret.revision });
    expect(saved.status).toBe(200);
    expect(saved.body.secret.comment).toBe("rotate weekly");
    const stale = await vaultCall(owner, "PATCH", `/vaults/${vault.id}/secrets/${secret.id}`, { comment: "lost", expectedRevision: secret.revision });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("REVISION_CHANGED");
  });
});

describe("bookings", () => {
  beforeAll(() => setMailTransportForTests(async () => ({ id: crypto.randomUUID() })));
  afterAll(() => setMailTransportForTests(null));

  test("a booking (search triggers, an event) is cancelled once; a second cancel is still 409", async () => {
    const host = await createUser("Booking host");
    expect((await api(host, "GET", "/bookings/profile")).status).toBe(200);
    expect((await api(host, "PUT", "/bookings/profile", { handle: `h-${host.userId.slice(0, 8)}`, tz: "UTC" })).status).toBe(200);
    const schedules = await api(host, "GET", "/bookings/schedules");
    const day = [{ from: "00:00", to: "24:00" }];
    await api(host, "PUT", `/bookings/schedules/${schedules.body.schedules[0].id}`, { weekly: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }, tz: "UTC" });
    const type = await api(host, "POST", "/bookings/types", { title: "Consult", minNotice: 0 });
    const start = new Date(Date.now() + 8 * 86_400_000);
    start.setUTCHours(10, 0, 0, 0);
    const booked = await api(host, "POST", "/bookings", { type: type.body.type.id, start: start.toISOString(), booker: { name: "Pat", email: "pat@example.org", tz: "UTC" } });
    expect(booked.status).toBeLessThan(300);
    const cancelled = await api(host, "POST", `/bookings/b/${booked.body.booking.id}/cancel`, { message: "Sorry" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.booking.status).toBe("cancelled");
    expect((db.query("SELECT status FROM bookings WHERE id = ?").get(booked.body.booking.id) as { status: string }).status).toBe("cancelled");
    const again = await api(host, "POST", `/bookings/b/${booked.body.booking.id}/cancel`, {});
    expect(again.status).toBe(409);
  });
});

describe("bin restores and purges", () => {
  test("a report with owners and children restores once, then reads already restored", async () => {
    const owner = await createUser("Report owner");
    const id = crypto.randomUUID();
    db.query("INSERT INTO reports (id, owner_id, title, created_at, updated_at) VALUES (?, ?, 'R', ?, ?)").run(id, owner.userId, now(), now());
    expect((await api(owner, "DELETE", `/reports/${id}`)).status).toBe(200);
    expect((await api(owner, "POST", `/bin/report/${id}/restore`)).body).toMatchObject({ ok: true, folderId: id });
    expect((await api(owner, "POST", `/bin/report/${id}/restore`)).body).toMatchObject({ ok: true, alreadyRestored: true });
    expect((await api(await createUser("Report stranger"), "POST", `/bin/report/${id}/restore`)).status).toBe(404);
  });

  test("a shared file restores once, then reads already restored", async () => {
    const owner = await createUser("File owner");
    const recipient = await createUser("File recipient");
    const form = new FormData();
    form.append("file", new Blob(["body"]), "a.txt");
    const uploaded = await json(await request("/files", { method: "POST", body: form }, owner));
    expect(uploaded.status).toBe(201);
    const id = uploaded.body.document.id as string;
    db.query("INSERT INTO document_shares (document_id, user_id, created_at) VALUES (?, ?, ?)").run(id, recipient.userId, now());
    expect((await api(owner, "DELETE", `/files/${id}`)).status).toBe(200);
    expect((await api(owner, "POST", `/bin/document/${id}/restore`)).body).toMatchObject({ ok: true });
    expect(db.query("SELECT deleted_at FROM documents WHERE id = ?").get(id)).toEqual({ deleted_at: null });
    expect((await api(owner, "POST", `/bin/document/${id}/restore`)).body).toMatchObject({ ok: true, alreadyRestored: true });
  });

  test("a chat restores once, then reads already restored; a stranger gets 404", async () => {
    const owner = await createUser("Chat owner");
    const id = crypto.randomUUID();
    db.query("INSERT INTO chats (id, owner_id, agent_id, title, visibility, created_at, updated_at) VALUES (?, ?, NULL, 'Chat', 'private', ?, ?)").run(id, owner.userId, now(), now());
    expect((await api(owner, "DELETE", `/chats/${id}`)).status).toBe(200);
    expect((await api(owner, "POST", `/bin/chat/${id}/restore`)).body).toMatchObject({ ok: true, folderId: id });
    expect((await api(owner, "POST", `/bin/chat/${id}/restore`)).body).toMatchObject({ ok: true, alreadyRestored: true });
    expect((await api(await createUser("Chat stranger"), "POST", `/bin/chat/${id}/restore`)).status).toBe(404);
  });

  test("a check-in with participants (cascading rows) purges once; again is 404", async () => {
    const owner = await createUser("Checkin owner");
    const created = await api(owner, "POST", "/checkins", { template: "standup", name: "S", participants: { people: [owner.userId], groups: [] } });
    expect(created.status).toBe(201);
    const id = created.body.checkin.id as string;
    expect((await api(owner, "DELETE", `/checkins/${id}`)).status).toBe(200);
    expect((await api(owner, "DELETE", `/bin/checkin/${id}`)).body).toMatchObject({ ok: true });
    expect(db.query("SELECT 1 FROM checkins WHERE id = ?").get(id)).toBeNull();
    expect((await api(owner, "DELETE", `/bin/checkin/${id}`)).status).toBe(404);
  });
});

describe("inbox and forms", () => {
  test("a pending proposal is rejected once; again is still 409", async () => {
    const owner = await createUser("Inbox owner");
    const id = crypto.randomUUID();
    db.query(`INSERT INTO proposals (id, owner_id, key_name, kind, target_type, target_id, title, payload, created_at, expires_at)
      VALUES (?, ?, 'agent', 'card_create', 'board', 'b', 'Card', '{}', ?, ?)`).run(id, owner.userId, now(), new Date(Date.now() + 86_400_000).toISOString());
    expect((await api(owner, "POST", `/inbox/proposals/${id}/reject`, {})).body).toMatchObject({ id, status: "rejected" });
    const again = await api(owner, "POST", `/inbox/proposals/${id}/reject`, {});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("NOT_PENDING");
  });

  test("a form action is deleted once; again is 404", async () => {
    const owner = await createUser("Form owner");
    const form = await api(owner, "POST", "/forms", { kind: "form", title: "F", questions: { version: 1, sections: [], endings: [], logic: [], questions: [{ id: "name", type: "short_text", title: "Name" }] }, publish: true });
    expect(form.status).toBe(201);
    const action = await api(owner, "POST", `/forms/${form.body.form.id}/actions`, { kind: "notify", config: { userIds: [owner.userId] } });
    expect(action.status).toBe(201);
    expect((await api(owner, "DELETE", `/forms/${form.body.form.id}/actions/${action.body.action.id}`)).status).toBe(204);
    expect(db.query("SELECT 1 FROM form_actions WHERE id = ?").get(action.body.action.id)).toBeNull();
    expect((await api(owner, "DELETE", `/forms/${form.body.form.id}/actions/${action.body.action.id}`)).status).toBe(404);
  });
});
