import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";
import { contactBook, KINDS, pool, searchCrm, searchDocumentsForKey, searchNotes, searchPublishedNotes, searchWhiteboards, type Json } from "./support/searchKinds";
import { seedFile, seedInteraction, seedNote, seedWhiteboard } from "./support/searchRows";

/**
 * T860, amendment 2026-12-10 to D1726: every search moved to the executors answers byte for byte as
 * it does inline (SEARCH_WORKERS=0), on the same data: the same items in the same order (ties
 * included: equal texts rank equal, and SQLite breaks the tie the same way on the same file), the
 * same previews and `truncated`, the same access (another person's private items, their shared ones,
 * binned items, an API key's chosen items, one folder, Files' offset pages), through the functions,
 * the REST search (⌘K's scope=all too) and the MCP tools.
 */
const { searchDocuments } = await import("../server/documentSearch");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetSearchRateLimit } = await import("../server/searchRoutes");

const before = pool.searchPoolSettingsForTests();
afterAll(() => pool.configureSearchPoolForTests(before));

/** `work` inline, then through one executor: both answers, as JSON. */
async function bothWays(work: () => Promise<unknown>) {
  pool.configureSearchPoolForTests({ workers: 0 });
  const inline = JSON.stringify(await work());
  pool.configureSearchPoolForTests({ workers: 1, deadlineMs: 10_000 });
  await pool.searchPoolReadyForTests();
  const started = pool.searchPoolStateForTests().started.length;
  const executed = JSON.stringify(await work());
  // It did run in an executor (a search with nothing to run never reaches one: those have no rows).
  return { inline, executed, ranInExecutor: pool.searchPoolStateForTests().pids.length === 1 && pool.searchPoolStateForTests().started.length === started };
}

const word = (prefix: string) => `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
let me: Session;
let them: Session;
beforeAll(async () => {
  me = await createUser("Pool equal me");
  them = await createUser("Pool equal them");
});

describe("inline and executor answers are identical", () => {
  for (const kind of KINDS) {
    test(`${kind.name}: order (ties too), previews, truncated; others' private and binned items stay out`, async () => {
      const term = word("eq");
      // Six equal texts (a tie), then texts with the word 1-4 times, long and short, another person's, binned ones.
      for (let at = 0; at < 6; at += 1) kind.seed(me.userId, `Tie ${at}`, `${term} and the same words in every one`);
      for (let count = 1; count <= 4; count += 1) kind.seed(me.userId, `Count ${count}`, `${`${term} `.repeat(count)}${"filler words here. ".repeat(200)}`);
      kind.seed(them.userId, "Theirs", `${term} private to them`);
      kind.seed(me.userId, "Binned", `${term} in the bin`, { binned: true });
      for (const limit of [3, 6, 50]) {
        const { inline, executed, ranInExecutor } = await bothWays(() => Promise.resolve(kind.search(me.userId, term, limit)));
        expect(ranInExecutor).toBe(true);
        expect(executed).toBe(inline);
        expect((JSON.parse(executed) as Json).ids.length).toBe(Math.min(limit, 10));
      }
      // Another person's view: nothing of mine.
      const theirs = await bothWays(() => Promise.resolve(kind.search(them.userId, term, 50)));
      expect(theirs.executed).toBe(theirs.inline);
      expect((JSON.parse(theirs.executed) as Json).ids).toHaveLength(1);
    }, 30_000);
  }

  test("every ranked query the pool runs orders by a unique key last, so exact ties come back in one order on every connection", async () => {
    // A connection's plan depends on the statistics (sqlite_stat1) it loaded when it opened: an
    // executor that opened after an ANALYZE elsewhere (a PRAGMA optimize at another process's start)
    // can read the rows in another order than the server's connection, and ties then differ.
    pool.configureSearchPoolForTests({ workers: 0 });
    const term = word("ok");
    for (const kind of KINDS) kind.seed(me.userId, `Ordered ${kind.name}`, `${term} ordered`);
    const seen = new Map<string, string>();
    const sqls: string[] = [];
    pool.observeSearchTasksForTests((task) => {
      sqls.push(task.sql);
      const tail = task.sql.slice(task.sql.lastIndexOf("ORDER BY") + "ORDER BY".length).replace(/\s+LIMIT[\s\S]*$/, "").trim();
      seen.set(task.sql.replace(/\s+/g, " ").slice(0, 60), tail);
    });
    try {
      for (const kind of KINDS) await kind.search(me.userId, term, 5);
      for (const scope of ["notes", "files", "whiteboards", "collections", "forms", "goals", "standups", "contacts", "time", "bookings"]) {
        resetSearchRateLimit();
        expect((await request(`/search?${new URLSearchParams({ q: term, scope })}`, {}, me)).status).toBe(200);
      }
      await searchWhiteboards(me.userId, term, 2, { offset: 2 });
      const key = createApiKey(me.userId, { name: "Ordered", surfaces: "both", grants: ["crm", "forms"].map((module) => ({ module, permission: "read", resourceKind: null, resourceId: null })), expiresInDays: 30 } as Parameters<typeof createApiKey>[1]);
      for (const [name, args] of [["search_crm", { q: term }], ["search_forms", { q: term }]] as Array<[string, Json]>) {
        resetMcpLimits();
        await invokeMcpToolForTests(name, args, key.id);
      }
      const { keywordTop } = await import("../server/knowledge/search");
      await keywordTop([crypto.randomUUID()], term, 5, me.userId);
    } finally {
      pool.observeSearchTasksForTests(null);
    }
    expect(seen.size).toBeGreaterThanOrEqual(14);
    // And each is one SELECT the executors accept (they refuse anything else).
    const { refusedSearchSql } = await import("../server/searchTask");
    expect(sqls.filter((sql) => refusedSearchSql(sql) !== null)).toEqual([]);
    const notTotal = [...seen].filter(([, tail]) => !/(\browid|\.id|\.fts_rowid)( (ASC|DESC))?$/.test(tail)).map(([sql, tail]) => `${sql} … ORDER BY ${tail}`);
    expect(notTotal).toEqual([]);
  });

  test("chats (⌘K All, GET /api/chats?q, list_chats): the full-text step runs in the pool, owner-scoped, each word once; the same chat ids either way", async () => {
    const { planChatSearch } = await import("../server/agents/chats");
    expect(planChatSearch(me.userId, "plan plan  Plan budget plan")!.params.terms).toBe('"plan"* "Plan"* "budget"*');
    expect(planChatSearch(me.userId, '"" ""')).toBeNull();
    const term = word("ch");
    const insert = db.query("INSERT INTO chat_fts (chat_id, owner_id, title, body) VALUES (?, ?, ?, ?)");
    // The step reads live chats in the list's order (pinned, newest, id), so each indexed chat is a real one.
    const chat = db.query("INSERT INTO chats (id, owner_id, title, created_at, updated_at) VALUES (?, ?, 'Chat', ?, ?)");
    const mine = Array.from({ length: 12 }, () => crypto.randomUUID());
    db.transaction(() => {
      for (const [at, id] of mine.entries()) {
        const time = new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString();
        chat.run(id, me.userId, time, time);
        insert.run(id, me.userId, at % 2 ? `${term} title` : "", `${term} body ${at}`);
      }
      for (let at = 0; at < 5; at += 1) { const id = crypto.randomUUID(); chat.run(id, them.userId, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"); insert.run(id, them.userId, "", `${term} theirs`); }
    })();
    for (const q of [term, `${term} ${term}`, `${term.slice(0, 5)} body`]) {
      const task = planChatSearch(me.userId, q)!;
      const { inline, executed, ranInExecutor } = await bothWays(() => pool.runSearch(task, me.userId));
      expect(ranInExecutor).toBe(true);
      expect(executed).toBe(inline);
      // Newest first (the list's order): every one of mine, none of theirs.
      expect((JSON.parse(executed) as { rows: Array<{ chat_id: string }> }).rows.map((row) => row.chat_id)).toEqual([...mine].reverse());
    }
  });

  test("the standup feed filtered by words (GET /api/checkins/feed?q=) runs in the pool: the same page either way", async () => {
    const term = word("sf");
    const standups = KINDS.find((kind) => kind.name === "standups")!;
    for (let at = 0; at < 4; at += 1) standups.seed(me.userId, `Feed ${at}`, `${term} answer ${at}`);
    let pooled = 0;
    pool.observeSearchTasksForTests((task) => { if (task.sql.includes("FROM responses r") && task.params.q === `"${term}"*`) pooled += 1; });
    const { inline, executed, ranInExecutor } = await bothWays(async () => {
      const response = await request(`/checkins/feed?${new URLSearchParams({ q: `${term} ${term}` })}`, {}, me);
      return { status: response.status, body: await response.json() };
    }).finally(() => pool.observeSearchTasksForTests(null));
    expect(pooled).toBe(2);
    expect(ranInExecutor).toBe(true);
    expect(executed).toBe(inline);
    expect(JSON.parse(executed).status).toBe(200);
    expect(JSON.parse(executed).body.items.length).toBe(4);
  });

  test("the standup feed skips an answer deleted between the search and the page (200, the others; no 500)", async () => {
    const term = word("sd");
    const standups = KINDS.find((kind) => kind.name === "standups")!;
    for (let at = 0; at < 3; at += 1) standups.seed(me.userId, `Gone ${at}`, `${term} answer ${at}`);
    const ids = (db.query("SELECT response_id AS id FROM checkins_fts WHERE checkins_fts MATCH ?").all(`"${term}"*`) as Array<{ id: string }>).map((row) => row.id);
    expect(ids).toHaveLength(3);
    // Inline, the search answers at once; the delete runs after it read its rows and before the page is built.
    pool.configureSearchPoolForTests({ workers: 0 });
    pool.observeSearchTasksForTests((task) => {
      if (task.params.q === `"${term}"*`) queueMicrotask(() => { db.query("DELETE FROM responses WHERE id = ?").run(ids[1]!); });
    });
    try {
      const response = await request(`/checkins/feed?${new URLSearchParams({ q: term })}`, {}, me);
      expect(response.status).toBe(200);
      const items = ((await response.json()) as { items: Array<{ id?: string; responseId?: string }> }).items;
      expect(items).toHaveLength(2);
    } finally {
      pool.observeSearchTasksForTests(null);
    }
  });

  test("notes: one folder, shared notes, another person's notes shared with everyone, an API key's chosen notes", async () => {
    const term = word("nf");
    const folder = (db.query("SELECT id FROM folders WHERE owner_id = ? LIMIT 1").get(me.userId) as { id: string } | null)?.id ?? null;
    const notes = Array.from({ length: 5 }, (_, at) => seedNote(me.userId, `Folder note ${at}`, `${term} note ${at}`));
    if (folder) db.query("UPDATE notes SET folder_id = ? WHERE id IN (?, ?)").run(folder, notes[0]!.id, notes[1]!.id);
    const shared = seedNote(them.userId, "Shared with all", `${term} shared`);
    db.query("UPDATE notes SET visibility = 'all_users' WHERE id = ?").run(shared.id);
    for (const options of [{ folder: "all", limit: 20 }, { folder: "shared", limit: 20 }, { folder: folder ?? "all", limit: 20 }, { folder: "all", limit: 2 }]) {
      const { inline, executed } = await bothWays(() => searchNotes(me.userId, term, options));
      expect(executed).toBe(inline);
    }
    const keyScope = { sql: "n.id IN ($a, $b)", params: { a: notes[2]!.id, b: shared.id } };
    for (const folderId of [null, folder]) {
      const { inline, executed } = await bothWays(() => searchPublishedNotes(me.userId, term, { folderId, limit: 10, keyScope }));
      expect(executed).toBe(inline);
    }
  });

  test("Files: offset pages, an API key's chosen files, another person's file shared with everyone", async () => {
    const term = word("fo");
    const files = Array.from({ length: 9 }, (_, at) => seedFile(me.userId, `Page ${at}`, `${term} ${"page words ".repeat(at + 1)}`));
    const sharedFile = seedFile(them.userId, "Theirs for all", `${term} shared file`);
    db.query("UPDATE documents SET visibility = 'all_users' WHERE id = ?").run(sharedFile.id);
    for (const offset of [0, 3, 6, 9, 12]) {
      const { inline, executed } = await bothWays(() => searchDocuments(me.userId, term, 3, offset));
      expect(executed).toBe(inline);
    }
    const keyScope = { sql: "d.id IN ($a, $b)", params: { a: files[4]!.id, b: files[7]!.id } };
    const { inline, executed } = await bothWays(() => searchDocumentsForKey(me.userId, term, { folderId: null, limit: 1, keyScope }));
    expect(executed).toBe(inline);
    expect(JSON.parse(executed).truncated).toBe(true);
  });

  test("whiteboards (chosen boards, offset) and contacts (a key's books)", async () => {
    const term = word("wb");
    const boards = Array.from({ length: 4 }, (_, at) => seedWhiteboard(me.userId, `Board ${at}`, `${term} board ${at}`));
    for (const options of [{}, { offset: 2 }, { ids: [boards[1]!.id, boards[3]!.id] }]) {
      const { inline, executed } = await bothWays(() => searchWhiteboards(me.userId, term, 2, options));
      expect(executed).toBe(inline);
    }
    const crmTerm = word("cr");
    const seeded = seedInteraction(me.userId, "Call", `${crmTerm} call notes`);
    expect(contactBook(me.userId)).toBe(seeded.book);
    for (const books of [null, [seeded.book], [crypto.randomUUID()]]) {
      const { inline, executed } = await bothWays(() => searchCrm(me.userId, crmTerm, null, 20, books));
      expect(executed).toBe(inline);
    }
  });

  test("Reports' schema search (D1765): the function, the Schema browser route and the report tools answer the same either way; ties come back in rowid order", async () => {
    const { startFakeClickhouse, generatedTables } = await import("./support/fakeClickhouse");
    const { syncSchema, searchSchema } = await import("../server/reports/schemaCatalog");
    const { datasourceRow } = await import("../server/reports/datasources");
    const { searchSchemaTool } = await import("../server/reports/schemaTools");
    const fake = startFakeClickhouse(0);
    try {
      const admin = await createUser("Pool equal schema admin");
      db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId);
      const created = await request("/reports/admin/datasources", { method: "POST", body: JSON.stringify({ name: `Pool ${crypto.randomUUID().slice(0, 8)}`, url: fake.url, username: "nook_ro", database: "analytics", allowlist: ["analytics", "staging.orders_*"] }) }, admin);
      const id = ((await created.json()) as { datasource: { id: string } }).datasource.id;
      await syncSchema(id).catch(() => undefined); // the sync started when it was saved
      // 300 tables: 30 per topic with comments of equal length ("Table N about orders"), so many exact ties.
      fake.state.tables = generatedTables(300);
      await syncSchema(id);
      const row = datasourceRow(id);
      const sqls: string[] = [];
      pool.observeSearchTasksForTests((task, owner) => { if (task.sql.includes("report_schema_fts")) { sqls.push(task.sql); expect(owner).toBe(admin.userId); } });
      try {
        for (const [query, limit] of [["orders", 20], ["orders", 5], ["payments amount", 20], ["staging.orders_0001", 20], ["about", 20]] as Array<[string, number]>) {
          const { inline, executed, ranInExecutor } = await bothWays(() => searchSchema(row, query, limit, admin.userId));
          expect(ranInExecutor).toBe(true);
          expect({ query, executed }).toEqual({ query, executed: inline });
          expect((JSON.parse(executed) as unknown[]).length).toBeGreaterThan(0);
        }
        const tool = await bothWays(() => searchSchemaTool(row, admin.userId, { query: "events", limit: 20 }));
        expect(tool.executed).toBe(tool.inline);
        const report = await request("/reports", { method: "POST", body: JSON.stringify({ title: "Pool schema", datasourceId: id }) }, admin);
        const reportId = ((await report.json()) as { report: { id: string } }).report.id;
        const rest = await bothWays(async () => {
          const response = await request(`/reports/${reportId}/schema/search?q=sessions`, {}, admin);
          return { status: response.status, body: await response.json() };
        });
        expect(rest.executed).toBe(rest.inline);
        expect(JSON.parse(rest.executed).status).toBe(200);
      } finally {
        pool.observeSearchTasksForTests(null);
      }
      // Its ORDER BY ends with the FTS rowid, a unique key; and it is one SELECT the executors accept.
      const { refusedSearchSql } = await import("../server/searchTask");
      expect(sqls.length).toBeGreaterThan(0);
      for (const sql of sqls) {
        expect(refusedSearchSql(sql)).toBeNull();
        expect(sql.slice(sql.lastIndexOf("ORDER BY") + "ORDER BY".length).replace(/\s+LIMIT[\s\S]*$/, "").trim()).toMatch(/(\browid|\.id|\.fts_rowid)( (ASC|DESC))?$/);
      }
    } finally {
      fake.stop();
    }
  }, 30_000);

  test("REST: every scope and ⌘K's scope=all; MCP: search_notes, search_documents, search_workspace, search_crm, search_forms, list_whiteboards", async () => {
    const term = word("rs");
    for (const kind of KINDS) kind.seed(me.userId, `Rest ${kind.name}`, `${term} through rest`);
    const scopes = ["all", "notes", "files", "whiteboards", "collections", "forms", "goals", "standups", "contacts", "time", "bookings"];
    for (const scope of scopes) {
      const { inline, executed } = await bothWays(async () => {
        resetSearchRateLimit();
        const response = await request(`/search?${new URLSearchParams({ q: term, scope })}`, {}, me);
        return { status: response.status, body: await response.json() };
      });
      expect({ scope, executed }).toEqual({ scope, executed: inline });
      expect(JSON.parse(executed).status).toBe(200);
    }
    const key = createApiKey(me.userId, { name: "Equal", surfaces: "both", grants: ["notes", "files", "whiteboards", "crm", "forms"].map((module) => ({ module, permission: "read", resourceKind: null, resourceId: null })), expiresInDays: 30 } as Parameters<typeof createApiKey>[1]);
    const tools: Array<[string, Json]> = [
      ["search_notes", { query: term }], ["search_documents", { query: term }], ["search_workspace", { query: term }],
      ["search_crm", { q: term }], ["search_forms", { q: term }], ["list_whiteboards", { query: term }]
    ];
    for (const [name, args] of tools) {
      const { inline, executed } = await bothWays(async () => {
        resetMcpLimits();
        const result = await invokeMcpToolForTests(name, args, key.id);
        return result.content[0]!.text;
      });
      expect({ name, executed }).toEqual({ name, executed: inline });
      expect({ name, error: (JSON.parse(JSON.parse(executed)) as Json).error }).toEqual({ name, error: undefined });
    }
  }, 30_000);
});
