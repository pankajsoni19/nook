import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, post, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { readValueWithin } = await import("../server/messages/reach");
const { agentReplyState } = await import("../server/messages/agentState");
const agentRunsModule = await import("../server/messages/agentRuns");
const { aboutMinutes } = await import("../shared/messages");

/**
 * MSG-G (review L2, T813): a thread read may carry the highest activity mark the reader's screen drew
 * (`activity`); the server stores at most that, so an answer that finished inside the client's
 * one-second read timer stays unread. Clamped to [seq, the rule without it]; without it, as before.
 */

retireUsersAfterFile();
let asha: Session;
let bo: Session;
let cy: Session;
let channel: Json;

beforeAll(async () => {
  await person("Msg Admin", "admin");
  asha = await person("Msg Asha");
  bo = await person("Msg Bo");
  cy = await person("Msg Cy");
  channel = await newChannel(asha, { kind: "private" });
  expect((await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId] })).status).toBe(200);
});

const lastSeq = () => (db.query("SELECT MAX(seq) AS seq FROM messages").get() as { seq: number }).seq;
/** A reply's late activity (as an agent's answer finishing writes it), above every place so far. */
const finishLate = (replyId: string) => { const mark = lastSeq() + 5; db.query("UPDATE messages SET activity_seq = ? WHERE id = ?").run(mark, replyId); return mark; };
const readRow = (rootId: string, session: Session) => db.query("SELECT last_read_seq FROM thread_follows WHERE root_id = ? AND user_id = ?").get(rootId, session.userId) as { last_read_seq: number } | null;
const read = (session: Session, rootId: string, body: Json) => api(session, "POST", `/messages/messages/${rootId}/thread/read`, body);

/** Asha's thread with one reply; Bo follows it. */
async function thread() {
  const root = (await post(asha, channel.id, "a question")).message as Json;
  const reply = (await post(asha, channel.id, "an answer on its way", { threadRootId: root.id })).message as Json;
  expect((await api(bo, "PUT", `/messages/messages/${root.id}/follow`, {})).status).toBe(200);
  return { rootId: root.id as string, rootSeq: root.seq as number, replyId: reply.id as string, replySeq: reply.seq as number };
}

describe("readValueWithin: the clamp", () => {
  test("without a mark: the old rule's value; with one: at most it, never below the seq read, never above the old value", () => {
    expect(readValueWithin(90, 10)).toBe(90);
    expect(readValueWithin(90, 10, 10)).toBe(10);
    expect(readValueWithin(90, 10, 50)).toBe(50);
    expect(readValueWithin(90, 10, 1_000_000)).toBe(90);
    expect(readValueWithin(90, 10, 0)).toBe(10);
    expect(readValueWithin(10, 10, 5)).toBe(10);
  });
});

describe("L2: an answer that lands inside the read timer stays unread", () => {
  test("the race: drawn before the answer finished, read after: still unread; reading the drawn answer then reads it", async () => {
    const { rootId, replySeq, replyId } = await thread();
    // Bo's screen drew the thread with the reply at its place (mark = its seq); the answer finishes; the timer fires.
    const mark = finishLate(replyId);
    const first = await read(bo, rootId, { seq: replySeq, activity: replySeq });
    expect(first.status).toBe(200);
    expect(first.body.threadUnread).toBe(1);
    expect(first.body.lastReadSeq).toBe(replySeq);
    // The answer reaches Bo's screen (its mark), and the next read takes it.
    const second = await read(bo, rootId, { seq: replySeq, activity: mark });
    expect(second.body.threadUnread).toBe(0);
    expect(second.body.lastReadSeq).toBe(mark);
  });

  test("a normal read (the latest mark drawn) reads everything", async () => {
    const { rootId, replySeq, replyId } = await thread();
    const mark = finishLate(replyId);
    const result = await read(bo, rootId, { seq: replySeq, activity: mark });
    expect(result.body.threadUnread).toBe(0);
    expect(result.body.lastReadSeq).toBe(mark);
  });

  test("an older client (no mark) behaves as before: reading to the last reply reads its late activity", async () => {
    const { rootId, replySeq, replyId } = await thread();
    const mark = finishLate(replyId);
    const result = await read(bo, rootId, { seq: replySeq });
    expect(result.body.threadUnread).toBe(0);
    expect(result.body.lastReadSeq).toBe(mark);
  });

  test("bogus marks are clamped: a huge one gives no more than the thread's real latest activity; a low one no less than the seq read", async () => {
    const { rootId, rootSeq, replySeq, replyId } = await thread();
    const mark = finishLate(replyId);
    const huge = await read(bo, rootId, { seq: replySeq, activity: Number.MAX_SAFE_INTEGER });
    expect(huge.body.lastReadSeq).toBe(mark);
    const other = await thread();
    finishLate(other.replyId);
    const low = await read(bo, other.rootId, { seq: other.replySeq, activity: 0 });
    expect(low.body.lastReadSeq).toBe(other.replySeq);
    expect(low.body.threadUnread).toBe(1);
    // Forward only: a later read with a lower mark never moves the place back.
    expect((await read(bo, rootId, { seq: rootSeq, activity: rootSeq })).body.lastReadSeq).toBe(mark);
  });

  test("not a number, negative, fractional, or an unknown field: 400", async () => {
    const { rootId, replySeq } = await thread();
    for (const activity of ["12", -1, 1.5, null]) expect((await read(bo, rootId, { seq: replySeq, activity })).status).toBe(400);
    expect((await read(bo, rootId, { seq: replySeq, activity: replySeq, other: 1 })).status).toBe(400);
  });

  test("only the reader's own state moves; a thread the caller cannot read is 404 as before (with or without a mark)", async () => {
    const { rootId, replySeq, replyId } = await thread();
    const before = readRow(rootId, asha)?.last_read_seq ?? null;
    finishLate(replyId);
    expect((await read(bo, rootId, { seq: replySeq, activity: replySeq })).status).toBe(200);
    expect(readRow(rootId, asha)?.last_read_seq ?? null).toBe(before);
    const withMark = await read(cy, rootId, { seq: replySeq, activity: replySeq });
    const without = await read(cy, rootId, { seq: replySeq });
    const madeUp = await read(cy, "00000000-0000-4000-8000-000000000000", { seq: 1, activity: 1 });
    expect([withMark.status, without.status, madeUp.status]).toEqual([404, 404, 404]);
    expect(withMark.body).toEqual(madeUp.body);
    expect(readRow(rootId, cy)).toBeNull();
  });
});

describe("the limit note's wait in words (MSG-G, D1608)", () => {
  test("about a minute up to 90 s (the whole range after a second ask: 30–90 s), then minutes to the nearest, an hour from 59.5 minutes", () => {
    for (const seconds of [1, 30, 45, 60, 61, 89, 90]) expect(aboutMinutes(seconds)).toBe("about a minute");
    expect(aboutMinutes(91)).toBe("about 2 minutes");
    expect(aboutMinutes(149)).toBe("about 2 minutes");
    expect(aboutMinutes(150)).toBe("about 3 minutes");
    expect(aboutMinutes(1_500)).toBe("about 25 minutes");
    expect(aboutMinutes(3_569)).toBe("about 59 minutes");
    expect(aboutMinutes(3_570)).toBe("about an hour");
    expect(aboutMinutes(10_000)).toBe("about an hour");
  });

  test("the waits a second ask can give, early to late in the clock's minute, all read the same", () => {
    const { slidingWaitMs } = agentRunsModule;
    const start = Date.UTC(2032, 0, 1, 10, 0, 0);
    const words = new Set<string>();
    for (let at = 0; at < 60_000; at += 1_000) words.add(aboutMinutes(Math.ceil(slidingWaitMs(2, 60_000, start, 2, 0, start + at) / 1000)));
    expect([...words]).toEqual(["about a minute"]);
  });
});

describe("the activity mark in the view", () => {
  test("agentReplyState: activitySeq is the reply's seq while it runs, its activity mark once finished or failed", () => {
    const base = { id: "r", author_user_id: null, agent_name: "Helper", agent_id: null, run_by_user_id: "u1", seq: 40 };
    expect(agentReplyState({ ...base, agent_state: "running", activity_seq: null }, "u2", false)?.activitySeq).toBe(40);
    expect(agentReplyState({ ...base, agent_state: "done", activity_seq: 57 }, "u2", false)?.activitySeq).toBe(57);
    expect(agentReplyState({ ...base, agent_state: "failed", agent_error: "TIMEOUT", activity_seq: 61 }, "u2", false)?.activitySeq).toBe(61);
  });

  test("a person's reply has no agent state (its own seq is its mark)", async () => {
    const { rootId, replyId } = await thread();
    const replies = (await api(bo, "GET", `/messages/messages/${rootId}/thread`)).body.replies as Json[];
    expect(replies.find((item) => item.id === replyId)!.agent ?? null).toBeNull();
  });
});
