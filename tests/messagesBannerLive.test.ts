import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { api, newChannel, type Json } from "./support/messagesKit";

const { config } = await import("../server/config");
const { resetWebhookLimits } = await import("../server/messages/webhooks");
const { runWebhookDispatch, resetWebhookDispatchForTests } = await import("../server/messages/webhookDispatch");

/**
 * MSG-D client support (D1575): the private channel's banner follows live. Adding an outgoing webhook,
 * giving it a new address, pausing or resuming it, removing it, and the dispatcher stopping it (410)
 * each write a `channel.updated` event for the channel, so members' open views fetch it again. Incoming
 * webhooks and edits that leave the hosts alone write none. The receiver is a local Bun.serve.
 */

let receiver: ReturnType<typeof Bun.serve>;
let receiverUrl: string;
let status = 200;
let manager: Session;
let restoreAllow: string[];
const setSwitch = (key: string, value: boolean) => db.query(`INSERT INTO team_settings (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)
  ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`).run(key, JSON.stringify(value), new Date().toISOString());
const updatesFor = (channelId: string) => (db.query("SELECT COUNT(*) AS count FROM message_events WHERE channel_id = ? AND type = 'channel.updated'").get(channelId) as { count: number }).count;

beforeAll(async () => {
  receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x", { status }) });
  receiverUrl = `http://127.0.0.1:${receiver.port}`;
  restoreAllow = config.messages.webhookAllowedHosts;
  config.messages.webhookAllowedHosts = ["127.0.0.1"];
  manager = await createUser("Banner manager");
});
afterAll(() => {
  receiver.stop(true);
  config.messages.webhookAllowedHosts = restoreAllow;
  setSwitch("messages_outgoing_webhooks", false);
});
beforeEach(() => {
  status = 200;
  setSwitch("messages_outgoing_webhooks", true);
  resetWebhookLimits();
  resetWebhookDispatchForTests();
  db.exec("UPDATE message_webhook_deliveries SET status = 'failed' WHERE status IN ('queued','sending')");
});

describe("outgoing webhook changes reach open views (channel.updated)", () => {
  test("add, new address, pause, resume, remove: one event each; a rename or an incoming webhook: none", async () => {
    const channel = await newChannel(manager, { kind: "private" });
    const base = updatesFor(channel.id);
    const incoming = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "In", password: manager.password });
    expect(incoming.status).toBe(201);
    expect(updatesFor(channel.id)).toBe(base);
    const created = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "Relay", url: `${receiverUrl}/a`, password: manager.password });
    expect(created.status).toBe(201);
    expect(updatesFor(channel.id)).toBe(base + 1);
    const id = (created.body as { webhook: Json }).webhook.id as string;
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { name: "Relay 2" })).status).toBe(200);
    expect(updatesFor(channel.id)).toBe(base + 1);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { url: `${receiverUrl}/b`, password: manager.password })).status).toBe(200);
    expect(updatesFor(channel.id)).toBe(base + 2);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { paused: true })).status).toBe(200);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { paused: false })).status).toBe(200);
    expect(updatesFor(channel.id)).toBe(base + 4);
    expect((await api(manager, "DELETE", `/messages/webhooks/${id}`, { password: manager.password })).status).toBe(200);
    expect(updatesFor(channel.id)).toBe(base + 5);
  });

  test("the dispatcher stopping a webhook (410 Gone) tells open views too", async () => {
    const channel = await newChannel(manager, { kind: "private" });
    const created = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "Gone", url: `${receiverUrl}/gone`, password: manager.password });
    expect(created.status).toBe(201);
    const before = updatesFor(channel.id);
    status = 410;
    expect((await api(manager, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "to the relay", clientId: `banner-${Date.now()}` })).status).toBe(201);
    await runWebhookDispatch({ nowMs: Date.now() + 1000 });
    expect(updatesFor(channel.id)).toBe(before + 1);
    const view = await api(manager, "GET", `/messages/channels/${channel.id}`);
    expect((view.body as { channel: { outgoing: { hosts: string[] } } }).channel.outgoing.hosts).toEqual([]);
    // Review MSG-D B4: its bell row opens the channel's details at Integrations, this webhook highlighted.
    const bell = db.query("SELECT href FROM notifications WHERE user_id = ? AND dedupe_key = ?").get(manager.userId, `messages:w:${(created.body as { webhook: Json }).webhook.id as string}`) as { href: string } | null;
    expect(bell?.href).toMatch(new RegExp(`^/messages/[^/]+-[0-9a-z]+/integrations/${(created.body as { webhook: Json }).webhook.id as string}$`));
  });
});
