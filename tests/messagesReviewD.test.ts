import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, origin, type Session } from "./support/harness";
import { api, newChannel, person, post, uniqueName, type Json } from "./support/messagesKit";

const { config } = await import("../server/config");
const { createApiKey, resolveKeyActor } = await import("../server/apiKeys");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetWebhookLimits } = await import("../server/messages/webhooks");
const { runWebhookDispatch, resetWebhookDispatchForTests } = await import("../server/messages/webhookDispatch");
const { handleMessagesFeedStream, openFeedSlots, setFeedTimingForTests } = await import("../server/messages/keyFeed");
const { setSseTimingForTests } = await import("../server/longRequests");

/**
 * The MSG-D security review's server findings (docs/plan/MESSAGES.md §9, T789, T792–T796): held
 * deliveries never block the dispatcher, the key stream gives its slot back however its client goes
 * and never streams outside a narrowed grant, and a deleted or edited message's old text never leaves
 * again. Receivers are local Bun.serve on 127.0.0.1, admitted through MESSAGES_WEBHOOK_ALLOWED_HOSTS.
 */

let received: Array<{ path: string; body: string }> = [];
let reply: () => Response | Promise<Response> = () => new Response("ok");
let receiver: ReturnType<typeof Bun.serve>;
let receiverUrl: string;
let restoreAllow: string[];

const setSwitch = (key: "messages_incoming_webhooks" | "messages_outgoing_webhooks", value: boolean) =>
  db.query(`INSERT INTO team_settings (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`).run(key, JSON.stringify(value), new Date().toISOString());
const deliveries = (webhookId: string) => db.query("SELECT * FROM message_webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, id").all(webhookId) as Json[];
async function outgoing(session: Session, channelId: string, extra: Json = {}) {
  const created = await api(session, "POST", `/messages/channels/${channelId}/webhooks`, { direction: "outgoing", name: "Relay", url: `${receiverUrl}/hook`, password: session.password, ...extra });
  expect(created.status).toBe(201);
  return created.body.webhook as Json;
}
const saw = (text: string) => received.some((item) => item.body.includes(text));

beforeAll(() => {
  receiver = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (request) => {
      received.push({ path: new URL(request.url).pathname, body: await request.text() });
      return reply();
    }
  });
  receiverUrl = `http://127.0.0.1:${receiver.port}`;
  restoreAllow = config.messages.webhookAllowedHosts;
  config.messages.webhookAllowedHosts = ["127.0.0.1"];
});
afterAll(() => {
  receiver.stop(true);
  config.messages.webhookAllowedHosts = restoreAllow;
  setSwitch("messages_outgoing_webhooks", false);
});
beforeEach(() => {
  received = [];
  reply = () => new Response("ok");
  setSwitch("messages_outgoing_webhooks", true);
  resetMessagePostLimit();
  resetWebhookLimits();
  resetWebhookDispatchForTests();
});

describe("review MSG-D H1: held deliveries never take the dispatcher's turns", () => {
  test("20 paused webhooks with queued rows do not hold back another member's webhook; the held rows go when resumed", async () => {
    const attacker = await createUser("Held attacker");
    const victim = await createUser("Held victim");
    const hooks: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const channel = await newChannel(attacker, { kind: "private" });
      for (let count = 0; count < 10; count += 1) hooks.push((await outgoing(attacker, channel.id, { name: `Held ${count}` })).id);
      resetMessagePostLimit();
      await post(attacker, channel.id, "HELD-ROW");
    }
    for (const id of hooks) expect((await api(attacker, "PATCH", `/messages/webhooks/${id}`, { paused: true })).status).toBe(200);
    const mine = await newChannel(victim, { kind: "private" });
    const victimHook = await outgoing(victim, mine.id, { name: "Victim" });
    await post(victim, mine.id, "VICTIM-MESSAGE");
    const counts = await runWebhookDispatch({ nowMs: Date.now() + 1000 });
    expect(saw("VICTIM-MESSAGE")).toBe(true);
    expect(saw("HELD-ROW")).toBe(false);
    // Held rows cost nothing: not counted, not moved, still queued.
    expect(counts).toMatchObject({ sent: 1, held: 0 });
    expect(deliveries(victimHook.id).map((row) => row.status)).toEqual(["sent"]);
    expect(new Set(hooks.flatMap((id) => deliveries(id).map((row) => row.status)))).toEqual(new Set(["queued"]));
    // Resumed: the held row goes.
    expect((await api(attacker, "PATCH", `/messages/webhooks/${hooks[0]}`, { paused: false })).status).toBe(200);
    received = [];
    expect(await runWebhookDispatch({ nowMs: Date.now() + 2000 })).toMatchObject({ sent: 1 });
    expect(saw("HELD-ROW")).toBe(true);
  });

  test("the natural case: auto-paused webhooks and an archived channel's hold nothing back either", async () => {
    const owner = await createUser("Held owner");
    const other = await createUser("Held other");
    const flaky = await newChannel(owner, { kind: "private" });
    const archived = await newChannel(owner, { kind: "private" });
    const paused: string[] = [];
    const parked: string[] = [];
    for (let count = 0; count < 10; count += 1) paused.push((await outgoing(owner, flaky.id, { name: `Flaky ${count}` })).id);
    for (let count = 0; count < 10; count += 1) parked.push((await outgoing(owner, archived.id, { name: `Parked ${count}` })).id);
    await post(owner, flaky.id, "FLAKY-ROW");
    resetMessagePostLimit();
    await post(owner, archived.id, "PARKED-ROW");
    // As the dispatcher leaves them after 20 failures, and an archive.
    db.query("UPDATE message_webhooks SET paused_at = ?, pause_reason = 'failures', failure_streak = 20 WHERE id IN (SELECT value FROM json_each(?))").run(new Date().toISOString(), JSON.stringify(paused));
    db.query("UPDATE channels SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), archived.id);
    const mine = await newChannel(other, { kind: "private" });
    await outgoing(other, mine.id, { name: "Fine" });
    await post(other, mine.id, "FINE-MESSAGE");
    for (let round = 1; round <= 2; round += 1) await runWebhookDispatch({ nowMs: Date.now() + round * 60_000 });
    expect(saw("FINE-MESSAGE")).toBe(true);
    expect(saw("FLAKY-ROW") || saw("PARKED-ROW")).toBe(false);
    expect(new Set([...paused, ...parked].flatMap((id) => deliveries(id).map((row) => row.status)))).toEqual(new Set(["queued"]));
  });
});

describe("review MSG-D M2: the key stream's slot", () => {
  const readKey = (userId: string) => createApiKey(userId, { name: uniqueName("stream key"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });

  test("HEAD is 405 with Allow: GET and takes no slot", async () => {
    const owner = await person("Head owner");
    const key = readKey(owner.userId);
    for (let index = 0; index < 3; index += 1) {
      const head = await fetch(`${origin}/api/v1/messages/events`, { method: "HEAD", headers: { Authorization: `Bearer ${key.token}` } });
      expect(head.status).toBe(405);
      expect(head.headers.get("Allow")).toBe("GET");
    }
    expect(openFeedSlots(key.id)).toBe(0);
    // GET still opens (and its slot goes back when the client leaves).
    const controller = new AbortController();
    const get = await fetch(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` }, signal: controller.signal });
    expect(get.status).toBe(200);
    expect(openFeedSlots(key.id)).toBe(1);
    controller.abort();
    const end = Date.now() + 3000;
    while (openFeedSlots(key.id) && Date.now() < end) await Bun.sleep(20);
    expect(openFeedSlots(key.id)).toBe(0);
  });

  test("a client that aborts mid-stream frees the slot at once (the request's signal, without cancel)", async () => {
    const owner = await person("Abort owner");
    const key = readKey(owner.userId);
    const actor = resolveKeyActor(key.id, "rest");
    if (!("keyId" in actor)) throw new Error("the key should resolve");
    const controller = new AbortController();
    const request = new Request(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` }, signal: controller.signal });
    const response = handleMessagesFeedStream(request, new URL(request.url), { id: key.id, actor });
    expect(response.status).toBe(200);
    expect(openFeedSlots(key.id)).toBe(1);
    controller.abort();
    expect(openFeedSlots(key.id)).toBe(0);
  });

  test("the safety net: a stream nobody reads is closed and its slot given back", async () => {
    const restoreSse = setSseTimingForTests({ pingMs: 20, accessCheckMs: 20 });
    const restoreFeed = setFeedTimingForTests({ stallMs: 150 });
    try {
      const owner = await person("Stall owner");
      const key = readKey(owner.userId);
      const actor = resolveKeyActor(key.id, "rest");
      if (!("keyId" in actor)) throw new Error("the key should resolve");
      const request = new Request(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` } });
      const response = handleMessagesFeedStream(request, new URL(request.url), { id: key.id, actor });
      expect(openFeedSlots(key.id)).toBe(1);
      const end = Date.now() + 3000;
      while (openFeedSlots(key.id) && Date.now() < end) await Bun.sleep(20);
      expect(openFeedSlots(key.id)).toBe(0);
      await response.body?.cancel().catch(() => undefined);
    } finally {
      restoreFeed();
      restoreSse();
    }
  });
});

describe("review MSG-D M3: a grant narrowed mid-stream", () => {
  test("the next batch is chosen with the live key: nothing from a conversation just taken out of the grant", async () => {
    // The timer re-check far away: only the re-checks around each batch and frame run.
    const restoreSse = setSseTimingForTests({ pingMs: 50, accessCheckMs: 60_000 });
    try {
      const owner = await person("Narrow owner");
      const kept = await newChannel(owner);
      const dropped = await newChannel(owner);
      const key = createApiKey(owner.userId, { name: uniqueName("narrow"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
      const controller = new AbortController();
      const response = await fetch(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` }, signal: controller.signal });
      const reader = response.body!.getReader();
      let text = "";
      const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
      await Bun.sleep(150);
      db.query("UPDATE api_key_grants SET resource_kind = 'channel', resource_id = ? WHERE key_id = ?").run(kept.id, key.id);
      await post(owner, dropped.id, "SECRET-AFTER-NARROWING");
      await post(owner, kept.id, "STILL-IN-GRANT");
      const end = Date.now() + 3000;
      while (!text.includes("STILL-IN-GRANT") && Date.now() < end) await Bun.sleep(20);
      controller.abort();
      await pump;
      expect(text).toContain("STILL-IN-GRANT");
      expect(text).not.toContain("SECRET-AFTER-NARROWING");
    } finally {
      restoreSse();
    }
  });
});

describe("review MSG-D M4 (T796): a deleted or edited message's old text never leaves again", () => {
  test("a retry after the delete is dropped, the payloads are wiped, the delete still goes, and Send again is refused", async () => {
    const manager = await createUser("Wipe manager");
    const member = await person("Wipe member");
    const channel = await newChannel(manager, { kind: "private" });
    await api(manager, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const hook = await outgoing(manager, channel.id, { events: ["message.created", "message.updated", "message.deleted"] });
    reply = () => new Response("down", { status: 503 });
    const posted = await post(member, channel.id, "OOPS-hunter2");
    expect(await runWebhookDispatch({ nowMs: Date.now() })).toMatchObject({ retried: 1 });
    expect((await api(member, "DELETE", `/messages/messages/${posted.message.id}`)).status).toBeLessThan(300);
    reply = () => new Response("ok");
    received = [];
    await runWebhookDispatch({ nowMs: Date.now() + 60_000 });
    await runWebhookDispatch({ nowMs: Date.now() + 120_000 });
    expect(saw("hunter2")).toBe(false);
    const rows = deliveries(hook.id);
    const created = rows.find((row) => row.event_type === "message.created")!;
    expect(created).toMatchObject({ status: "failed", error_code: "message_deleted", payload: "{}", attempts: 1 });
    // The receiver may have had the first attempt: the delete (ids only) still goes to it.
    expect(rows.find((row) => row.event_type === "message.deleted")).toMatchObject({ status: "sent" });
    expect(received.some((item) => item.body.includes("\"message.deleted\""))).toBe(true);
    // The log keeps the row (time, type, status); Send again is refused.
    const log = await api(manager, "GET", `/messages/webhooks/${hook.id}/deliveries`);
    expect(log.body.deliveries.find((row: Json) => row.id === created.id)).toMatchObject({ type: "message.created", status: "failed", errorCode: "message_deleted" });
    const resent = await api(manager, "POST", `/messages/webhook-deliveries/${created.id}/resend`, {});
    expect([resent.status, resent.body.code]).toEqual([409, "DELIVERY_EXPIRED"]);
  });

  test("a delivered message deleted later: Send again of its delivery is refused (its payload is gone)", async () => {
    const manager = await createUser("Sent manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    const posted = await post(manager, channel.id, "SENT-THEN-DELETED");
    await runWebhookDispatch({ nowMs: Date.now() });
    const sent = deliveries(hook.id)[0]!;
    expect(sent.status).toBe("sent");
    await api(manager, "DELETE", `/messages/messages/${posted.message.id}`);
    expect(deliveries(hook.id)[0]).toMatchObject({ status: "sent", payload: "{}" });
    const resent = await api(manager, "POST", `/messages/webhook-deliveries/${sent.id}/resend`, {});
    expect([resent.status, resent.body.code]).toEqual([409, "DELIVERY_EXPIRED"]);
  });

  test("held while paused: a delete drops the queued row (no delete goes to a receiver that never had it); an edit sends the new text only", async () => {
    const manager = await createUser("Paused manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id, { events: ["message.created", "message.updated", "message.deleted"] });
    // Queued, then the webhook paused (so they wait), then the delete and the edit.
    const gone = await post(manager, channel.id, "PAUSED-THEN-DELETED");
    const edited = await post(manager, channel.id, "OLD-TEXT");
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: true });
    await api(manager, "DELETE", `/messages/messages/${gone.message.id}`);
    expect((await api(manager, "PATCH", `/messages/messages/${edited.message.id}`, { markdown: "NEW-TEXT" })).status).toBe(200);
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: false });
    await runWebhookDispatch({ nowMs: Date.now() + 1000 });
    for (let round = 2; round <= 4; round += 1) await runWebhookDispatch({ nowMs: Date.now() + round * 1000 });
    expect(saw("PAUSED-THEN-DELETED")).toBe(false);
    expect(saw("OLD-TEXT")).toBe(false);
    expect(saw("NEW-TEXT")).toBe(true);
    const rows = deliveries(hook.id);
    expect(rows.filter((row) => row.message_id === gone.message.id).map((row) => [row.event_type, row.status, row.error_code])).toEqual([["message.created", "failed", "message_deleted"]]);
    // Send again: the created row (made before the edit) is refused; an update made after it is fine.
    const createdRow = rows.find((row) => row.message_id === edited.message.id && row.event_type === "message.created")!;
    expect(createdRow.status).toBe("sent");
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${createdRow.id}/resend`, {})).body.code).toBe("DELIVERY_EXPIRED");
    await api(manager, "PATCH", `/messages/messages/${edited.message.id}`, { markdown: "NEWER-TEXT" });
    const updatedRow = deliveries(hook.id).find((row) => row.message_id === edited.message.id && row.event_type === "message.updated")!;
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${updatedRow.id}/resend`, {})).status).toBe(200);
  });

  test("an edit that drops the webhook's word drops its queued row", async () => {
    const manager = await createUser("Words manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id, { words: ["deploy"] });
    const posted = await post(manager, channel.id, "deploy SECRET-PLAN");
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: true });
    await api(manager, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: "never mind" });
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: false });
    await runWebhookDispatch({ nowMs: Date.now() + 1000 });
    expect(saw("SECRET-PLAN")).toBe(false);
    expect(deliveries(hook.id).map((row) => [row.status, row.error_code])).toEqual([["failed", "superseded"]]);
  });

  test("Send again after the webhook's URL changed is refused", async () => {
    const manager = await createUser("Moved manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    await post(manager, channel.id, "BEFORE-THE-MOVE");
    await runWebhookDispatch({ nowMs: Date.now() });
    const sent = deliveries(hook.id)[0]!;
    // Same URL: fine.
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${sent.id}/resend`, {})).status).toBe(200);
    expect((await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { url: `${receiverUrl}/elsewhere`, password: manager.password })).status).toBe(200);
    const resent = await api(manager, "POST", `/messages/webhook-deliveries/${sent.id}/resend`, {});
    expect([resent.status, resent.body.code]).toEqual([409, "DELIVERY_EXPIRED"]);
    // A Test ping made for the new URL can be sent again.
    const ping = await api(manager, "POST", `/messages/webhooks/${hook.id}/test`);
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${ping.body.delivery.id}/resend`, {})).status).toBe(200);
  });
});
