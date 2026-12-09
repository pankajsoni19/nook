import { afterAll, describe, expect, test } from "bun:test";
import { createUser, db } from "./support/harness";
import { planForms, planFormsScope } from "../server/forms/registry";
import { planGoalsScope } from "../server/goals/index";
import { planStandupsScope } from "../server/checkins/registrations";
import type { SearchTask } from "../server/searchTask";

/**
 * Amendment 2026-12-10 to D1726 (search executors, rank order): forms, goals and standup answers rank
 * their matches by rank then rowid (a total order, the same on every connection) without sorting the
 * joined rows: only rank and rowid are sorted, and a match's item and access predicate are read in
 * that order until the page is full. A tie corpus (identical text and timestamps, readable and
 * unreadable items interleaved) comes back in rowid order, in an executor as inline.
 */
const pool = await import("../server/searchPool");
const before = pool.searchPoolSettingsForTests();
afterAll(() => pool.configureSearchPoolForTests(before));

const me = await createUser("rank-order-me");
const other = await createUser("rank-order-other");
const at = "2026-12-01T00:00:00.000Z";
const COUNT = 60;
/** FTS rowids of the items `me` can read, in insertion (rowid) order. */
const readable = { forms: [] as string[], goals: [] as string[], answers: [] as string[] };

db.transaction(() => {
  const form = db.prepare("INSERT INTO forms (id, owner_id, kind, title, status, visibility, created_at, updated_at) VALUES (?, ?, 'form', 'Quokka survey', 'draft', 'private', ?, ?)");
  const formFts = db.prepare("INSERT INTO forms_fts (form_id, title, body) VALUES (?, 'Quokka survey', 'quokka question')");
  const goal = db.prepare("INSERT INTO goals (id, owner_id, title, visibility, created_at, updated_at) VALUES (?, ?, 'Quokka goal', 'private', ?, ?)");
  const goalFts = db.prepare("INSERT INTO goals_fts (goal_id, title, body) VALUES (?, 'Quokka goal', 'quokka body')");
  const checkin = db.prepare("INSERT INTO checkins (id, owner_id, name, template, schedule_json, visibility, created_at, updated_at) VALUES (?, ?, ?, 'standup', '{}', 'private', ?, ?)");
  const round = db.prepare("INSERT INTO checkin_rounds (id, checkin_id, round_date, opens_at, closes_at, created_at) VALUES (?, ?, '2026-12-01', ?, ?, ?)");
  const response = db.prepare("INSERT INTO responses (id, host_kind, host_id, set_version, subject_kind, subject_id, respondent_kind, respondent_user_id, submitted_at, updated_at) VALUES (?, 'checkin', ?, 1, 'checkin_round', ?, 'user', ?, ?, ?)");
  const answerFts = db.prepare("INSERT INTO checkins_fts (response_id, body) VALUES (?, 'quokka answer')");
  const standups = [me, other].map((owner, index) => {
    const id = crypto.randomUUID();
    checkin.run(id, owner.userId, `Rank order ${index}`, at, at);
    const roundId = crypto.randomUUID();
    round.run(roundId, id, at, at, at);
    return { id, roundId };
  });
  for (let i = 0; i < COUNT; i++) {
    const mine = i % 3 !== 1;
    const owner = mine ? me : other;
    const formId = crypto.randomUUID();
    form.run(formId, owner.userId, at, at);
    formFts.run(formId);
    const goalId = crypto.randomUUID();
    goal.run(goalId, owner.userId, at, at);
    goalFts.run(goalId);
    const standup = standups[mine ? 0 : 1]!;
    const responseId = crypto.randomUUID();
    response.run(responseId, standup.id, standup.roundId, me.userId, at, at);
    answerFts.run(responseId);
    if (mine) { readable.forms.push(formId); readable.goals.push(goalId); readable.answers.push(responseId); }
  }
})();

const LIMIT = 20;
const cases: Array<{ name: string; task: SearchTask; ids: (rows: Array<Record<string, unknown>>) => string[]; expected: string[] }> = [
  { name: "search_forms", task: planForms(me.userId, "quokka", LIMIT)!, ids: (rows) => rows.map((row) => row.id as string), expected: readable.forms.slice(0, LIMIT) },
  { name: "forms scope", task: planFormsScope(me.userId, "quokka", LIMIT)!, ids: (rows) => rows.map((row) => row.id as string), expected: readable.forms.slice(0, LIMIT + 1) },
  { name: "goals scope", task: planGoalsScope(me.userId, "quokka", LIMIT)!, ids: (rows) => rows.map((row) => row.id as string), expected: readable.goals.slice(0, LIMIT + 1) },
  { name: "standups scope", task: planStandupsScope(me.userId, "quokka", LIMIT)!.task, ids: (rows) => rows.map((row) => row.id as string), expected: readable.answers.slice(0, LIMIT + 1) }
];

describe("rank order with a tie key, without sorting the joined rows", () => {
  for (const each of cases) {
    test(`${each.name}: rank and rowid are sorted before the item and its predicate are read; no sort after the join`, () => {
      const plan = (db.query(`EXPLAIN QUERY PLAN ${each.task.sql}`).all(each.task.params as never) as Array<{ detail: string }>).map((row) => row.detail);
      expect(plan).toContain("CO-ROUTINE m");
      expect(plan.at(-1)).not.toBe("USE TEMP B-TREE FOR ORDER BY");
      expect(plan.filter((line) => line === "USE TEMP B-TREE FOR ORDER BY")).toHaveLength(1);
      expect(each.task.sql).toMatch(/ORDER BY m\.fts_rank, m\.fts_rowid LIMIT \$limit\s*$/);
    });

    test(`${each.name}: exact ties come back in rowid order, the same in an executor as inline, previews included`, async () => {
      pool.configureSearchPoolForTests({ workers: 0 });
      const inline = await pool.runSearch(each.task, me.userId);
      pool.configureSearchPoolForTests({ workers: 2 });
      await pool.searchPoolReadyForTests();
      const executed = await pool.runSearch(each.task, me.userId);
      expect(each.ids(inline.rows)).toEqual(each.expected);
      expect(JSON.stringify(executed)).toBe(JSON.stringify(inline));
      const rowids = inline.rows.map((row) => row.fts_rowid).filter((value) => value !== undefined) as number[];
      expect(rowids).toEqual([...rowids].sort((left, right) => left - right));
    }, 20_000);
  }
});
