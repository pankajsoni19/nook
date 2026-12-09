import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Resend } from "resend";
import { createUser, db, origin, port, type Session } from "./support/harness";
import { api, bellRows, newChannel, person, post, uniqueName, type Json } from "./support/messagesKit";

const { config } = await import("../server/config");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { agentNet } = await import("../server/agents/egress");
const { captureLogs } = await import("../server/log");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetWebhookLimits } = await import("../server/messages/webhooks");
const { runWebhookDispatch, resetWebhookDispatchForTests, signWebhook, sweepWebhookDeliveries } = await import("../server/messages/webhookDispatch");
const { channelBinProvider } = await import("../server/messages/bin");
const { matchesWords } = await import("../server/messages/outgoing");
const { OUTGOING_RETRY_MS } = await import("../shared/messageWebhooks");

/**
 * Outgoing webhooks (docs/plan/MESSAGES.md §9.4, §9.5, D1575, D1576, T792–T797): a durable outbox
 * written in the message's transaction, a dispatcher that sends through the egress guard with the
 * Standard Webhooks signature, retries on a schedule, pauses on 410 or 20 failures, a content-free
 * delivery log, the banner's hosts, and the two admin switches on every path. The receiver is a local
 * Bun.serve on 127.0.0.1, admitted through MESSAGES_WEBHOOK_ALLOWED_HOSTS; nothing calls the internet.
 */

type Received = { headers: Record<string, string>; body: string };
let received: Received[] = [];
let reply: () => Response = () => new Response("ok");
let receiver: ReturnType<typeof Bun.serve>;
let receiverUrl: string;
let manager: Session;
let member: Session;
let admin: Session;
let restoreAllow: string[];

const setSwitch = (key: "messages_incoming_webhooks" | "messages_outgoing_webhooks", value: boolean) =>
  db.query(`INSERT INTO team_settings (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`).run(key, JSON.stringify(value), new Date().toISOString());
const deliveries = (webhookId: string) => db.query("SELECT * FROM message_webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, id").all(webhookId) as Json[];

async function channelWithMember(kind: "public" | "private" = "private") {
  const channel = await newChannel(manager, { kind });
  await api(manager, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
  return channel;
}
async function createOutgoing(channelId: string, extra: Json = {}) {
  const created = await api(manager, "POST", `/messages/channels/${channelId}/webhooks`, { direction: "outgoing", name: "Relay", url: `${receiverUrl}/hook`, password: manager.password, ...extra });
  expect(created.status).toBe(201);
  return created.body as { webhook: Json; secret: string };
}
/** One dispatcher tick at `nowMs`, and a moment for the receiver to have answered. */
const tick = async (nowMs = Date.now()) => { const counts = await runWebhookDispatch({ nowMs }); return counts; };

beforeAll(async () => {
  receiver = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (request) => {
      received.push({ headers: Object.fromEntries(request.headers), body: await request.text() });
      return reply();
    }
  });
  receiverUrl = `http://127.0.0.1:${receiver.port}`;
  restoreAllow = config.messages.webhookAllowedHosts;
  config.messages.webhookAllowedHosts = ["127.0.0.1"];
  manager = await createUser("Out manager");
  member = await person("Out member");
  admin = await person("Out admin", "admin");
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
  setSwitch("messages_incoming_webhooks", true);
  resetMessagePostLimit();
  resetWebhookLimits();
  resetWebhookDispatchForTests();
  resetMcpLimits();
  // Other files' queued deliveries never reach this receiver: start each test from an empty outbox.
  db.exec("UPDATE message_webhook_deliveries SET status = 'failed' WHERE status IN ('queued','sending')");
});
afterEach(() => { setSwitch("messages_outgoing_webhooks", false); });

describe("T792: the destination", () => {
  test("refused when saved: private, loopback, link-local, metadata, IPv6 and mapped forms, numeric hosts, trailing dot, localhost, this Nook, credentials, http, fragments", async () => {
    config.messages.webhookAllowedHosts = [];
    try {
      const channel = await channelWithMember();
      const urls = [
        "https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.0.10/x", "https://172.16.5.4/x", "https://169.254.169.254/latest/meta-data", "https://[::1]/x",
        "https://[::ffff:127.0.0.1]/x", "https://[fd00::1]/x", "https://2130706433/x", "https://0x7f000001/x", "https://127.1/x", "https://127.0.0.1./x", "https://0.0.0.0/x",
        "https://localhost/x", "https://localhost./x", "https://api.localhost/x", origin, `${origin}/api/health`, "https://user:pw@hooks.example.test/x",
        "http://hooks.example.test/x", "https://hooks.example.test/x#frag", "ftp://hooks.example.test/x", "not a url"
      ];
      for (const url of urls) {
        const refused = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "X", url, password: manager.password });
        expect([url, refused.status, refused.body.code]).toEqual([url, 400, "URL_REFUSED"]);
      }
      expect((await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "X", url: "https://hooks.example.test/x", password: manager.password })).status).toBe(201);
    } finally {
      config.messages.webhookAllowedHosts = ["127.0.0.1"];
    }
    // The allowlist admits a private test host (and plain http for it), but never this Nook's own port.
    const channel = await channelWithMember();
    expect((await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "Local", url: `${receiverUrl}/hook`, password: manager.password })).status).toBe(201);
    const self = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "Self", url: `http://127.0.0.1:${port}/api/health`, password: manager.password });
    expect([self.status, self.body.code]).toEqual([400, "URL_REFUSED"]);
  });

  test("a host that resolves public when saved and private when sent is refused at send (rebinding); a redirect is a failure, never followed", async () => {
    const channel = await channelWithMember();
    config.messages.webhookAllowedHosts = [];
    const resolve = agentNet.resolve;
    try {
      const { webhook } = await createOutgoing(channel.id, { url: "https://rebind.example.test/hook" });
      agentNet.resolve = async () => ["10.0.0.7"];
      await post(manager, channel.id, "to a rebinding host");
      expect(await tick()).toMatchObject({ failed: 1 });
      expect(deliveries(webhook.id)[0]).toMatchObject({ status: "failed", error_code: "PRIVATE_ADDRESS", attempts: 1 });
    } finally {
      agentNet.resolve = resolve;
      config.messages.webhookAllowedHosts = ["127.0.0.1"];
    }
    const redirected = await channelWithMember();
    const { webhook } = await createOutgoing(redirected.id);
    reply = () => new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } });
    await post(manager, redirected.id, "redirect me");
    expect(await tick()).toMatchObject({ failed: 1 });
    expect(deliveries(webhook.id)[0]).toMatchObject({ status: "failed", error_code: "REDIRECT_REFUSED" });
    expect(received.length).toBe(1);
  });
});

describe("MSG-F (D1598): a public channel's notice", () => {
  test("every reader of a public channel gets its hosts: a member who does not manage it and a team member who never joined", async () => {
    const channel = await channelWithMember("public");
    await createOutgoing(channel.id);
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel).toMatchObject({ kind: "public", you: { canManage: false }, outgoing: { hosts: ["127.0.0.1"] } });
    const reader = (await api(admin, "GET", `/messages/channels/${channel.id}`)).body.channel;
    expect(reader.you.role).toBeNull();
    expect(reader.outgoing).toEqual({ hosts: ["127.0.0.1"] });
  });
});

describe("T793: who adds one, and who can tell", () => {
  test("managers only, with re-authentication; never DMs; members see the destination host in the banner", async () => {
    const channel = await channelWithMember();
    expect((await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "X", url: `${receiverUrl}/hook` })).status).toBe(401);
    expect((await api(member, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "X", url: `${receiverUrl}/hook` })).body.code).toBe("NOT_MANAGER");
    const group = (await api(manager, "POST", "/messages/dms", { userIds: [member.userId, admin.userId] })).body.channel as Json;
    expect((await api(manager, "POST", `/messages/channels/${group.id}/webhooks`, { direction: "outgoing", name: "X", url: `${receiverUrl}/hook`, password: manager.password })).body.code).toBe("WEBHOOKS_CHANNELS_ONLY");
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.outgoing).toEqual({ hosts: [] });
    await createOutgoing(channel.id);
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.outgoing).toEqual({ hosts: ["127.0.0.1"] });
    expect((await api(member, "GET", `/messages/channels/${channel.id}/webhooks`)).body).toMatchObject({ webhooks: [], canManage: false, outgoing: { hosts: ["127.0.0.1"] } });
    const managed = await api(manager, "GET", `/messages/channels/${channel.id}/webhooks`);
    expect(managed.body.webhooks[0]).toMatchObject({ direction: "outgoing", url: `${receiverUrl}/hook`, host: "127.0.0.1", events: ["message.created"], words: [], active: true });
    expect(JSON.stringify(managed.body)).not.toContain("whsec_");
    // Changing the URL is as sensitive as creating: it asks for re-authentication too.
    const id = managed.body.webhooks[0].id as string;
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { url: `${receiverUrl}/other` })).status).toBe(401);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { url: `${receiverUrl}/other`, password: manager.password })).status).toBe(200);
    expect((await api(manager, "PATCH", `/messages/webhooks/${id}`, { name: "Renamed" })).body.webhook.name).toBe("Renamed");
    // The switch off: no banner (nothing leaves).
    setSwitch("messages_outgoing_webhooks", false);
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.outgoing).toEqual({ hosts: [] });
  });

  test("the admin overview: counts, and names for public channels only", async () => {
    const open = await channelWithMember("public");
    const hidden = await channelWithMember("private");
    await createOutgoing(open.id, { name: uniqueName("Public relay") });
    const secretName = uniqueName("Private relay");
    await createOutgoing(hidden.id, { name: secretName });
    const overview = await api(admin, "GET", "/messages/admin/webhooks");
    expect(overview.status).toBe(200);
    expect(overview.body.counts.outgoing).toBeGreaterThanOrEqual(2);
    expect(overview.body.public.some((row: Json) => row.channelId === open.id && row.host === "127.0.0.1" && row.direction === "outgoing")).toBe(true);
    expect(JSON.stringify(overview.body)).not.toContain(secretName);
    expect(JSON.stringify(overview.body)).not.toContain(hidden.id);
    expect((await api(member, "GET", "/messages/admin/webhooks")).status).toBe(403);
  });
});

describe("T794: the signature and the secret", () => {
  test("the Standard Webhooks verifier accepts the signature made with the returned secret; id and timestamp are signed; the secret is sealed and rotates", async () => {
    const channel = await channelWithMember();
    const { webhook, secret } = await createOutgoing(channel.id);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    const stored = db.query("SELECT secret_ct FROM message_webhooks WHERE id = ?").get(webhook.id) as { secret_ct: string };
    expect(stored.secret_ct.startsWith("v1:")).toBe(true);
    expect(stored.secret_ct).not.toContain(secret.slice(6, 20));
    const sent = await post(manager, channel.id, "signed hello");
    await tick();
    expect(received.length).toBe(1);
    const { headers, body } = received[0]!;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["user-agent"]).toMatch(/^Nook\//);
    const delivery = deliveries(webhook.id)[0]!;
    expect(headers["webhook-id"]).toBe(delivery.id);
    const verifier = new Resend("re_verify_only").webhooks;
    const verified = verifier.verify({ payload: body, headers: { id: headers["webhook-id"]!, timestamp: headers["webhook-timestamp"]!, signature: headers["webhook-signature"]! }, webhookSecret: secret }) as unknown as Json;
    expect(verified).toMatchObject({ type: "message.created", data: { channel: { id: channel.id, kind: "private" }, message: { id: sent.message.id, text: "signed hello", via: null, author: { id: manager.userId, kind: "person" } } } });
    expect(verified.data.message.url).toBe(`${config.appOrigin}${sent.message.href}`);
    // A changed id or timestamp no longer verifies.
    expect(() => verifier.verify({ payload: body, headers: { id: "other", timestamp: headers["webhook-timestamp"]!, signature: headers["webhook-signature"]! }, webhookSecret: secret })).toThrow();
    expect(signWebhook(secret, "a", 1, "b")).not.toBe(signWebhook(secret, "a", 2, "b"));
    // Rotate: a new secret once; the next delivery is signed with it.
    expect((await api(manager, "POST", `/messages/webhooks/${webhook.id}/rotate`)).status).toBe(401);
    const rotated = await api(manager, "POST", `/messages/webhooks/${webhook.id}/rotate`, { password: manager.password });
    expect(rotated.body.secret).not.toBe(secret);
    await post(manager, channel.id, "after rotation");
    await tick();
    const next = received.at(-1)!;
    expect(() => verifier.verify({ payload: next.body, headers: { id: next.headers["webhook-id"]!, timestamp: next.headers["webhook-timestamp"]!, signature: next.headers["webhook-signature"]! }, webhookSecret: rotated.body.secret })).not.toThrow();
    expect(() => verifier.verify({ payload: next.body, headers: { id: next.headers["webhook-id"]!, timestamp: next.headers["webhook-timestamp"]!, signature: next.headers["webhook-signature"]! }, webhookSecret: secret })).toThrow();
  });

  test("URLs, headers, bodies and secrets are never logged", async () => {
    const channel = await channelWithMember();
    const { secret } = await createOutgoing(channel.id, { url: `${receiverUrl}/hook?token=sekrit-value-123` });
    const logs = captureLogs({ level: "debug" });
    try {
      reply = () => new Response("receiver says no", { status: 500 });
      await post(manager, channel.id, "a private sentence");
      await tick();
      reply = () => new Response("ok");
      await tick(Date.now() + 31_000);
    } finally {
      logs.restore();
    }
    const text = logs.text();
    for (const leak of ["sekrit-value-123", "/hook", secret, secret.slice(6, 26), "a private sentence", "receiver says no", "webhook-signature"]) expect(text).not.toContain(leak);
  });
});

describe("T795, T796: retries, pauses, loops, caps, the log", () => {
  test("retries after 30 s, 2 min, 10 min, 1 h, 6 h, then dead; the same webhook-id each time; Retry-After honoured", async () => {
    const channel = await channelWithMember();
    const { webhook } = await createOutgoing(channel.id);
    reply = () => new Response("down", { status: 503 });
    await post(manager, channel.id, "retry me");
    let now = Date.now();
    const gaps: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const counts = await tick(now);
      const row = deliveries(webhook.id)[0]!;
      if (attempt < 5) {
        expect(counts).toMatchObject({ retried: 1 });
        const next = Date.parse(row.next_at as string);
        gaps.push(next - now);
        expect(await tick(next - 1000)).toMatchObject({ retried: 0, sent: 0 });
        now = next;
      } else {
        expect(counts).toMatchObject({ dead: 1 });
        expect(row).toMatchObject({ status: "dead", attempts: 6, last_status: 503 });
      }
    }
    expect(gaps).toEqual([...OUTGOING_RETRY_MS]);
    const ids = new Set(received.map((item) => item.headers["webhook-id"]));
    expect([received.length, ids.size]).toEqual([6, 1]);
    // 429 with Retry-After: that wait, not the schedule.
    reply = () => new Response("slow", { status: 429, headers: { "Retry-After": "120" } });
    await post(manager, channel.id, "rate limited");
    const start = Date.now();
    await tick(start);
    const limited = deliveries(webhook.id).at(-1)!;
    expect(Date.parse(limited.next_at as string) - start).toBe(120_000);
    // Another 4xx fails at once.
    db.exec(`UPDATE message_webhook_deliveries SET status = 'failed' WHERE webhook_id = '${webhook.id}'`);
    reply = () => new Response("bad", { status: 400 });
    await post(manager, channel.id, "refused");
    expect(await tick()).toMatchObject({ failed: 1, retried: 0 });
  });

  test("410 turns the webhook off; 20 failed attempts in a row pause it; the creator hears it in the bell, without content", async () => {
    const channel = await channelWithMember();
    const gone = (await createOutgoing(channel.id, { name: "Gone" })).webhook;
    reply = () => new Response("gone", { status: 410 });
    await post(manager, channel.id, "secret words here");
    expect(await tick()).toMatchObject({ dead: 1 });
    expect(db.query("SELECT pause_reason FROM message_webhooks WHERE id = ?").get(gone.id)).toEqual({ pause_reason: "gone" });
    const bell = bellRows(manager.userId).find((row) => row.dedupe_key === `messages:w:${gone.id}`);
    expect(bell?.title).toContain("410");
    expect(JSON.stringify(bellRows(manager.userId))).not.toContain("secret words");
    // Back on (manager): resets the streak.
    expect((await api(manager, "PATCH", `/messages/webhooks/${gone.id}`, { paused: false })).body.webhook).toMatchObject({ paused: false, failureStreak: 0 });
    await api(manager, "PATCH", `/messages/webhooks/${gone.id}`, { paused: true });
    const flaky = (await createOutgoing(channel.id, { name: "Flaky" })).webhook;
    db.query("UPDATE message_webhooks SET failure_streak = 19 WHERE id = ?").run(flaky.id);
    reply = () => new Response("bad", { status: 500 });
    await post(manager, channel.id, "the twentieth");
    await tick();
    expect(db.query("SELECT pause_reason, failure_streak FROM message_webhooks WHERE id = ?").get(flaky.id)).toEqual({ pause_reason: "failures", failure_streak: 20 });
    expect(bellRows(manager.userId).find((row) => row.dedupe_key === `messages:w:${flaky.id}`)?.title).toContain("paused after 20 failed deliveries");
    // Paused: queued deliveries are held, not sent.
    reply = () => new Response("ok");
    expect(await tick(Date.now() + 60_000)).toMatchObject({ sent: 0 });
  });

  test("loop guard and scope: incoming-webhook messages and system rows never go out; replies and key posts do (with via); words filter; deletes only for what was sent", async () => {
    const channel = await channelWithMember();
    const { webhook } = await createOutgoing(channel.id, { events: ["message.created", "message.updated", "message.deleted"] });
    const incoming = (await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "Loop", password: manager.password })).body.url as string;
    expect((await fetch(incoming.replace(/^https?:\/\/[^/]+/, origin), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "from outside" }) })).status).toBe(200);
    await api(manager, "POST", `/messages/channels/${channel.id}/members`, { userIds: [admin.userId] });
    expect(deliveries(webhook.id)).toEqual([]);
    const root = await post(manager, channel.id, "root");
    await post(member, channel.id, "a reply", { threadRootId: root.message.id });
    const key = createApiKey(manager.userId, { name: "Relay key", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    await invokeMcpToolForTests("post_message", { channelId: channel.id, text: "by key" }, key.id);
    // Sent first: a delete goes only to a webhook that may have received the message (review MSG-D M4).
    await tick();
    await api(manager, "PATCH", `/messages/messages/${root.message.id}`, { markdown: "root edited" });
    await api(manager, "DELETE", `/messages/messages/${root.message.id}`);
    const loopMessage = (await api(manager, "GET", `/messages/channels/${channel.id}/messages`)).body.messages.find((item: Json) => item.author?.kind === "webhook") as Json;
    await api(manager, "DELETE", `/messages/messages/${loopMessage.id}`);
    const rows = deliveries(webhook.id);
    expect(rows.map((row) => row.event_type)).toEqual(["message.created", "message.created", "message.created", "message.updated", "message.deleted"]);
    const payloads = rows.map((row) => JSON.parse(row.payload as string) as Json);
    expect(payloads[1]!.data.message).toMatchObject({ text: "a reply", threadRootId: root.message.id });
    expect(payloads[2]!.data.message).toMatchObject({ via: "Relay key", text: "by key" });
    expect(payloads[4]!.data).toEqual({ channel: { id: channel.id, name: channel.name, kind: "private" }, message: { id: root.message.id, threadRootId: null } });
    // Words: whole words, any case.
    expect(matchesWords("We DEPLOY now", ["deploy"])).toBe(true);
    expect(matchesWords("deployment done", ["deploy"])).toBe(false);
    const filtered = await channelWithMember();
    const words = (await createOutgoing(filtered.id, { words: ["Deploy", "release"] })).webhook;
    await post(manager, filtered.id, "nothing to see");
    await post(manager, filtered.id, "Release 1.2 is out");
    const skipped = await post(manager, filtered.id, "deployment");
    await api(manager, "DELETE", `/messages/messages/${skipped.message.id}`);
    expect(deliveries(words.id).map((row) => JSON.parse(row.payload as string).data.message.text ?? row.event_type)).toEqual(["Release 1.2 is out"]);
  });

  test("one in flight per webhook, in order; 60 a minute per webhook (the rest wait, none dropped)", async () => {
    const channel = await channelWithMember();
    const { webhook } = await createOutgoing(channel.id);
    // The service directly: the web app's 30 posts a minute is not what is tested here.
    const { postMessage } = await import("../server/messages/service");
    for (let index = 0; index < 61; index += 1) postMessage({ userId: manager.userId }, channel.id, { markdown: `n${index}` });
    const now = Date.now();
    for (let index = 0; index < 61; index += 1) await tick(now);
    expect(received.length).toBe(60);
    expect(received.map((item) => JSON.parse(item.body).data.message.text)).toEqual(Array.from({ length: 60 }, (_, index) => `n${index}`));
    const waiting = deliveries(webhook.id).filter((row) => row.status === "queued");
    expect(waiting.length).toBe(1);
    expect(Date.parse(waiting[0]!.next_at as string)).toBeGreaterThan(now);
    await tick(now + 61_000);
    expect(received.length).toBe(61);
  });

  test("the delivery log has no content; Send again makes a new delivery id and is limited; Test sends a ping; managers only", async () => {
    const channel = await channelWithMember();
    const { webhook } = await createOutgoing(channel.id);
    await post(manager, channel.id, "confidential plan");
    await tick();
    const log = await api(manager, "GET", `/messages/webhooks/${webhook.id}/deliveries`);
    expect(log.body.deliveries[0]).toMatchObject({ type: "message.created", status: "sent", attempts: 1, lastStatus: 200, errorCode: null, nextAt: null });
    expect(Object.keys(log.body.deliveries[0]).sort()).toEqual(["attempts", "canResend", "createdAt", "errorCode", "id", "lastStatus", "nextAt", "sentAt", "status", "type"]);
    expect(JSON.stringify(log.body)).not.toContain("confidential");
    expect((await api(member, "GET", `/messages/webhooks/${webhook.id}/deliveries`)).status).toBe(404);
    const first = log.body.deliveries[0].id as string;
    const again = await api(manager, "POST", `/messages/webhook-deliveries/${first}/resend`);
    expect(again.status).toBe(200);
    expect(again.body.delivery.id).not.toBe(first);
    await tick();
    expect(received.map((item) => item.headers["webhook-id"])).toEqual([first, again.body.delivery.id]);
    expect(received[0]!.body).toBe(received[1]!.body);
    expect((await api(member, "POST", `/messages/webhook-deliveries/${first}/resend`)).status).toBe(404);
    const ping = await api(manager, "POST", `/messages/webhooks/${webhook.id}/test`);
    expect(ping.body.delivery.type).toBe("ping");
    await tick();
    expect(JSON.parse(received.at(-1)!.body)).toMatchObject({ type: "ping", data: { webhook: { id: webhook.id } } });
    let limited = 0;
    for (let index = 0; index < 12; index += 1) if ((await api(manager, "POST", `/messages/webhook-deliveries/${first}/resend`)).status === 429) limited += 1;
    expect(limited).toBeGreaterThan(0);
    // Older than the log: gone, so it cannot be sent again.
    db.query("UPDATE message_webhook_deliveries SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(first);
    expect(sweepWebhookDeliveries()).toBeGreaterThan(0);
    resetWebhookLimits();
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${first}/resend`)).status).toBe(404);
  });

  test("revoking drops queued deliveries; purging the channel leaves no webhook, delivery or message behind", async () => {
    const channel = await channelWithMember();
    const { webhook } = await createOutgoing(channel.id);
    const incoming = (await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "In", password: manager.password })).body as { webhook: Json };
    await post(manager, channel.id, "queued");
    expect((await api(manager, "DELETE", `/messages/webhooks/${webhook.id}`, { password: manager.password })).status).toBe(200);
    expect(deliveries(webhook.id).map((row) => [row.status, row.error_code, row.payload])).toEqual([["failed", "revoked", "{}"]]);
    expect((await api(manager, "GET", `/messages/channels/${channel.id}/webhooks`)).body.webhooks.map((item: Json) => item.id)).toEqual([incoming.webhook.id]);
    expect((await api(manager, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    expect(await channelBinProvider.purge(channel.id, manager.userId)).toBe("purged");
    for (const sql of ["SELECT COUNT(*) AS n FROM message_webhooks WHERE channel_id = ?", "SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?"]) expect((db.query(sql).get(channel.id) as { n: number }).n).toBe(0);
    expect((db.query("SELECT COUNT(*) AS n FROM message_webhook_deliveries WHERE webhook_id IN (?, ?)").get(webhook.id, incoming.webhook.id) as { n: number }).n).toBe(0);
  });
});

describe("T797: the admin switches on every path", () => {
  test("incoming off and outgoing off are enforced wherever they apply (table)", async () => {
    const channel = await channelWithMember();
    const out = (await createOutgoing(channel.id)).webhook;
    const inc = (await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "In", password: manager.password })).body as { webhook: Json; url: string };
    await post(manager, channel.id, "before the switch");
    const sentId = deliveries(out.id)[0]!.id as string;
    await tick();
    await api(manager, "PATCH", `/messages/webhooks/${out.id}`, { paused: true });
    await api(manager, "PATCH", `/messages/webhooks/${inc.webhook.id}`, { paused: true });
    setSwitch("messages_outgoing_webhooks", false);
    setSwitch("messages_incoming_webhooks", false);
    const forbidden = (response: { status: number; body: Json }) => [response.status, response.body.code];
    const cases: Array<[string, () => Promise<unknown>, unknown]> = [
      ["create incoming", async () => forbidden(await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "X", password: manager.password })), [403, "WEBHOOKS_OFF"]],
      ["create outgoing", async () => forbidden(await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: "X", url: `${receiverUrl}/hook`, password: manager.password })), [403, "WEBHOOKS_OFF"]],
      ["rotate incoming", async () => forbidden(await api(manager, "POST", `/messages/webhooks/${inc.webhook.id}/rotate`, { password: manager.password })), [403, "WEBHOOKS_OFF"]],
      ["rotate outgoing", async () => forbidden(await api(manager, "POST", `/messages/webhooks/${out.id}/rotate`, { password: manager.password })), [403, "WEBHOOKS_OFF"]],
      ["enable incoming", async () => forbidden(await api(manager, "PATCH", `/messages/webhooks/${inc.webhook.id}`, { paused: false })), [403, "WEBHOOKS_OFF"]],
      ["enable outgoing", async () => forbidden(await api(manager, "PATCH", `/messages/webhooks/${out.id}`, { paused: false })), [403, "WEBHOOKS_OFF"]],
      ["test", async () => forbidden(await api(manager, "POST", `/messages/webhooks/${out.id}/test`)), [403, "WEBHOOKS_OFF"]],
      ["send again", async () => forbidden(await api(manager, "POST", `/messages/webhook-deliveries/${sentId}/resend`)), [403, "WEBHOOKS_OFF"]],
      ["public URL", async () => (await fetch(inc.url.replace(/^https?:\/\/[^/]+/, origin), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"text\":\"x\"}" })).status, 404]
    ];
    for (const [name, run, expected] of cases) expect([name, await run()]).toEqual([name, expected]);
    // Unpaused with the switch off (re-enabled by an admin later): nothing is queued, nothing is sent.
    db.query("UPDATE message_webhooks SET paused_at = NULL, pause_reason = NULL WHERE id IN (?, ?)").run(out.id, inc.webhook.id);
    await post(manager, channel.id, "while off");
    expect(deliveries(out.id).length).toBe(1);
    db.query("INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, payload, next_at, created_at) VALUES (?, ?, 'ping', '{}', ?, ?)").run(crypto.randomUUID(), out.id, new Date().toISOString(), new Date().toISOString());
    received = [];
    expect(await tick()).toEqual({ sent: 0, failed: 0, retried: 0, dead: 0, held: 0 });
    expect(received).toEqual([]);
    // The settings are the workspace settings: admins only, audited.
    const settings = await api(admin, "GET", "/workspace/settings");
    expect(settings.body.settings).toMatchObject({ messagesIncomingWebhooks: false, messagesOutgoingWebhooks: false });
    expect(settings.body.defaults).toMatchObject({ messagesIncomingWebhooks: true, messagesOutgoingWebhooks: false });
    expect((await api(member, "PUT", "/workspace/settings", { settings: { messagesOutgoingWebhooks: true }, revision: settings.body.revision })).status).toBe(403);
    const on = await api(admin, "PUT", "/workspace/settings", { settings: { messagesOutgoingWebhooks: true, messagesIncomingWebhooks: true }, revision: settings.body.revision });
    expect(on.status).toBe(200);
    // Back on: the held ping goes.
    expect(await tick()).toMatchObject({ sent: 1 });
  });
});
