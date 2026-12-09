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
      const kept = await newChannel(owner, { kind: "private" });
      const dropped = await newChannel(owner, { kind: "private" });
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

describe("review MSG-D M5: a fair pool, not lockstep batches", () => {
  test("10 slow webhooks of one creator do not hold back another creator's fast webhook; at most 2 of theirs are in flight", async () => {
    const slowOwner = await createUser("Slow owner");
    const fastOwner = await createUser("Fast owner");
    const slowChannel = await newChannel(slowOwner, { kind: "private" });
    for (let count = 0; count < 10; count += 1) await outgoing(slowOwner, slowChannel.id, { name: `Slow ${count}`, url: `${receiverUrl}/slow` });
    await post(slowOwner, slowChannel.id, "SLOW-ROW");
    const fastChannel = await newChannel(fastOwner, { kind: "private" });
    await outgoing(fastOwner, fastChannel.id, { name: "Fast", url: `${receiverUrl}/fast` });
    await post(fastOwner, fastChannel.id, "FAST-ROW");
    let slowInFlight = 0;
    let slowPeak = 0;
    let fastAt = 0;
    reply = async () => {
      const last = received.at(-1)!;
      if (last.path === "/fast") { fastAt = performance.now(); return new Response("ok"); }
      if (last.path !== "/slow") return new Response("ok");
      slowInFlight += 1;
      slowPeak = Math.max(slowPeak, slowInFlight);
      await Bun.sleep(400);
      slowInFlight -= 1;
      return new Response("ok");
    };
    const started = performance.now();
    await runWebhookDispatch({ nowMs: Date.now() + 1000 });
    expect(received.filter((item) => item.body.includes("SLOW-ROW")).length).toBe(10);
    expect(received.filter((item) => item.body.includes("FAST-ROW")).length).toBe(1);
    // The fast webhook went at once, not after the slow ones' rounds (lockstep would be 800 ms or more).
    expect(fastAt - started).toBeLessThan(300);
    expect(slowPeak).toBeLessThanOrEqual(2);
  });

  test("a webhook slower than the threshold waits a cool-down before its next send", async () => {
    const { DISPATCH_FAIRNESS } = await import("../server/messages/webhookDispatch");
    const before = { ...DISPATCH_FAIRNESS };
    Object.assign(DISPATCH_FAIRNESS, { slowMs: 50, slowCooldownMs: 10_000 });
    try {
      const owner = await createUser("Sluggish owner");
      const channel = await newChannel(owner, { kind: "private" });
      const hook = await outgoing(owner, channel.id, { name: "Sluggish" });
      await post(owner, channel.id, "first");
      await post(owner, channel.id, "second");
      reply = async () => { await Bun.sleep(120); return new Response("ok"); };
      const now = Date.now() + 1000;
      expect(await runWebhookDispatch({ nowMs: now })).toMatchObject({ sent: 1 });
      expect(deliveries(hook.id).map((row) => row.status)).toEqual(["sent", "queued"]);
      expect(await runWebhookDispatch({ nowMs: now + 5_000 })).toMatchObject({ sent: 0 });
      expect(await runWebhookDispatch({ nowMs: now + 11_000 })).toMatchObject({ sent: 1 });
    } finally {
      Object.assign(DISPATCH_FAIRNESS, before);
    }
  });
});

describe("review MSG-D L6: never this Nook, as the host resolves when sending", () => {
  test("a listed name resolving to a loopback address on Nook's port or an origin's port is refused; other private hosts are not", async () => {
    const { agentNet } = await import("../server/agents/egress");
    // The address rule itself (the check-then-connect helper is gone, MSG-E review finding 7: the egress
    // guard applies this rule to the very resolution it connects to).
    const { addressIsThisNook } = await import("../server/messages/webhooks");
    const { port } = await import("./support/harness");
    const resolve = agentNet.resolve;
    const addresses: Record<string, string[]> = { "selfie.test": ["127.0.0.1"], "inside.test": ["10.0.0.5"] };
    agentNet.resolve = async (host: string) => addresses[host] ?? [];
    try {
      expect(addressIsThisNook("127.0.0.1", port)).toBe(true);
      expect(addressIsThisNook("10.0.0.5", port)).toBe(true);
      // 443 is the port of one of this Nook's origins (https): loopback there is this Nook's proxy; another private host is not.
      expect(addressIsThisNook("127.0.0.1", 443)).toBe(true);
      expect(addressIsThisNook("10.0.0.5", 443)).toBe(false);
      expect(addressIsThisNook("127.0.0.1", receiver.port)).toBe(false);
      // At send time, whatever the allowlist says: failed as URL_REFUSED, nothing reaches Nook.
      config.messages.webhookAllowedHosts = ["127.0.0.1", "selfie.test"];
      const owner = await createUser("Selfie owner");
      const channel = await newChannel(owner, { kind: "private" });
      const hook = await outgoing(owner, channel.id, { url: "https://selfie.test/hook" });
      await post(owner, channel.id, "to myself");
      expect(await runWebhookDispatch({ nowMs: Date.now() + 1000 })).toMatchObject({ failed: 1 });
      expect(deliveries(hook.id)[0]).toMatchObject({ status: "failed", error_code: "URL_REFUSED" });
      // Saved as an address literal on an origin's port: refused when saved.
      const literal = await api(owner, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "Literal", url: "https://127.0.0.1/hook", password: owner.password });
      expect([literal.status, literal.body.code]).toEqual([400, "URL_REFUSED"]);
    } finally {
      agentNet.resolve = resolve;
      config.messages.webhookAllowedHosts = ["127.0.0.1"];
    }
  });
});

describe("review MSG-D L7: webhook usernames", () => {
  test("look-alike letters, NFKC forms, zero-width and bidi characters, reserved names and the channel's other webhooks are refused", async () => {
    const { vetUsername } = await import("../server/messages/webhooks");
    const member = await person(uniqueName("Pankaj"));
    const name = (db.query("SELECT display_name FROM users WHERE id = ?").get(member.userId) as { display_name: string }).display_name;
    const owner = await createUser("Names owner");
    const channel = await newChannel(owner, { kind: "private" });
    const sibling = await outgoing(owner, channel.id, { name: "Deploy Relay" });
    const cyrillic = name.replace("a", "а");
    expect(cyrillic).not.toBe(name);
    for (const attempt of [cyrillic, name.replace("P", "Ｐ"), `${name.slice(0, 2)}​${name.slice(2)}`, `‮${name}`, "System", "Ѕуѕtеm", "ADMIN", "N00k", "deploy relay", "Deploy Relay"]) {
      expect([attempt, vetUsername(attempt, { channelId: channel.id })]).toEqual([attempt, null]);
    }
    // Its own name, and ordinary names, are fine.
    expect(vetUsername("Deploy Relay", { channelId: channel.id, webhookId: sibling.id })).toBe("Deploy Relay");
    expect(vetUsername("Grafana alerts", { channelId: channel.id })).toBe("Grafana alerts");
  });
});

describe("review MSG-D L8: mention syntax never comes out of the Slack mapping", () => {
  test("segment joins, entities and invisible characters cannot rebuild @[..](user:..) or @[..](channel:..); the mapper's own @channel stays", async () => {
    const { mapSlackPayload } = await import("../server/messages/slackPayload");
    const { MENTION_PATTERN } = await import("../shared/itemActivity");
    const { CHANNEL_MENTION_PATTERN } = await import("../shared/messages");
    const id = "0190a0a0-0000-7000-8000-000000000001";
    const channelId = "0190a0a0-0000-7000-8000-000000000002";
    const texts = [
      "@<https://x.test|y>", `&#64;[a](user:${id})`, `&#x40;[a](user:${id})`, `&commat;[a](channel:${channelId})`, `@​[a](user:${id})`, `@‮[a](user:${id})`,
      `＠[a](user:${id})`, `@[a](user:${id})`, `@*[a](user:${id})*`, `<mailto:x@y.test|@>[a](user:${id})`, `[a](User:${id})`, `@[a](<user:${id}>)`, `@[a]​(user:${id})`
    ];
    for (const text of texts) {
      for (const payload of [{ text }, { blocks: [{ type: "section", text: { type: "mrkdwn", text } }] }, { attachments: [{ text, title: text, fields: [{ title: text, value: text }] }] }]) {
        const mapped = mapSlackPayload(payload, { allowChannelMention: true, channelId })!;
        // What is rendered as Markdown (the text and sections' text; plain-text fields are drawn as text, review MSG-D B12).
        const all = `${mapped.markdown}\n${mapped.blocks.map((block) => block.type === "section" ? block.text ?? "" : "").join("\n")}`;
        expect([text, all.match(MENTION_PATTERN)]).toEqual([text, null]);
        expect([text, all.match(CHANNEL_MENTION_PATTERN)]).toEqual([text, null]);
        expect([text, /\]\((?:\s*<)?\s*(?:user|channel):/i.test(all)]).toEqual([text, false]);
      }
    }
    // The one token the mapper writes itself, when the webhook may use @channel.
    const allowed = mapSlackPayload({ text: `<!channel> deploy &#64;[a](user:${id})` }, { allowChannelMention: true, channelId })!;
    expect(allowed.markdown.match(CHANNEL_MENTION_PATTERN)).toEqual([`@[channel](channel:${channelId})`]);
    expect(allowed.markdown.match(MENTION_PATTERN)).toBeNull();
    expect(allowed.channelMention).toBe(true);
  });

  test("a legacy attachment's colour pill only when it has no title; a title shows once, as its header (review MSG-D C)", async () => {
    const { mapSlackPayload } = await import("../server/messages/slackPayload");
    const mapped = mapSlackPayload({ attachments: [{ color: "danger", pretext: "Heads up", title: "Build failed", text: "main is red" }] }, { allowChannelMention: false, channelId: "c" })!;
    expect(mapped.blocks).toEqual([
      { type: "section", text: "Heads up" },
      { type: "header", text: "Build failed" },
      { type: "section", text: "main is red" }
    ]);
    // No title: the pill says its colour's word.
    expect(mapSlackPayload({ attachments: [{ color: "good", text: "ok" }] }, { allowChannelMention: false, channelId: "c" })!.blocks[0]).toEqual({ type: "status", tone: "success", label: "Good" });
  });
});

describe("review MSG-D L9: who may DM a bot is checked first", () => {
  test("a guest or viewer cannot tell an integration's id from an unknown one", async () => {
    const { createIntegration } = await import("../server/team/serviceAccounts");
    const admin = await person("Probe admin", "admin");
    const member = await person("Probe member");
    const viewer = await person("Probe viewer", "viewer");
    const guest = await person("Probe guest", "guest");
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: uniqueName("Probe bot"), role: "member" });
    const unknown = crypto.randomUUID();
    for (const caller of [viewer, guest]) {
      const asGroup = await api(caller, "POST", "/messages/dms", { userIds: [bot.id, member.userId] });
      const asUnknown = await api(caller, "POST", "/messages/dms", { userIds: [unknown, member.userId] });
      expect([asGroup.status, asGroup.body.code]).toEqual([asUnknown.status, asUnknown.body.code]);
      expect(asGroup.body.code).toBe("UNKNOWN_USER");
    }
    // A member may DM bots: the one-to-one rule still says so.
    expect((await api(member, "POST", "/messages/dms", { userIds: [bot.id, admin.userId] })).body.code).toBe("BOT_DM_ONE_TO_ONE");
  });
});

describe("review MSG-D L10: allowing @channel asks for re-authentication", () => {
  test("turning it on needs the re-auth fields; turning it off, renaming and pausing do not", async () => {
    const manager = await createUser("Mention manager");
    const channel = await newChannel(manager, { kind: "private" });
    const created = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "Quiet", password: manager.password });
    const id = created.body.webhook.id;
    const bare = await api(manager, "PATCH", `/messages/webhooks/${id}`, { allowChannelMention: true });
    expect([bare.status, bare.body.code]).toEqual([401, "REAUTH_FAILED"]);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { allowChannelMention: true, password: manager.password })).body.webhook.allowChannelMention).toBe(true);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { name: "Loud" })).status).toBe(200);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { paused: true })).status).toBe(200);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { allowChannelMention: false })).body.webhook.allowChannelMention).toBe(false);
  });
});

describe("a workspace webhook switch reaches open banners", () => {
  test("turning outgoing off and on writes channel.updated for channels with outgoing webhooks", async () => {
    const admin = await person("Switch admin", "admin");
    const manager = await createUser("Switch manager");
    const withHook = await newChannel(manager, { kind: "private" });
    const without = await newChannel(manager, { kind: "private" });
    await outgoing(manager, withHook.id);
    const updates = (channelId: string, after: number) => (db.query("SELECT COUNT(*) AS n FROM message_events WHERE channel_id = ? AND type = 'channel.updated' AND id > ?").get(channelId, after) as { n: number }).n;
    for (const value of [false, true]) {
      const after = (db.query("SELECT COALESCE(MAX(id), 0) AS id FROM message_events").get() as { id: number }).id;
      const current = await api(admin, "GET", "/workspace/settings");
      expect((await api(admin, "PUT", "/workspace/settings", { settings: { messagesOutgoingWebhooks: value }, revision: current.body.revision })).status).toBe(200);
      expect(updates(withHook.id, after)).toBe(1);
      expect(updates(without.id, after)).toBe(0);
    }
  });
});
