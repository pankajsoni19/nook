import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, origin, type Session } from "./support/harness";
import { api, newChannel, person, post, uniqueName, type Json } from "./support/messagesKit";

const { config } = await import("../server/config");
const { createApiKey, resolveKeyActor } = await import("../server/apiKeys");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetWebhookLimits, WEBHOOK_REAUTH_LIMIT } = await import("../server/messages/webhooks");
const { runWebhookDispatch, resetWebhookDispatchForTests, setBeforeWebhookRequestForTests, DISPATCH_FAIRNESS } = await import("../server/messages/webhookDispatch");
const { handleMessagesFeedStream, openFeedSlots, setFeedTimingForTests } = await import("../server/messages/keyFeed");
const { setSseTimingForTests } = await import("../server/longRequests");
const { mapSlackPayload } = await import("../server/messages/slackPayload");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { OUTGOING_BREAKER_FAILURES } = await import("../shared/messageWebhooks");

/**
 * The MSG-D fix round (docs/plan/MESSAGES.md §9, D1577): a retrying delivery no longer blocks its
 * webhook's later ones, the short breaker, Retry now; Send again's reasons; the URL refusal reasons;
 * the re-auth limiter; webhook names; plain-text card fields; a delete racing a send; the key
 * stream's progress rule; `> quote` lines; strict tool arguments. Receivers are local Bun.serve on
 * 127.0.0.1, admitted through MESSAGES_WEBHOOK_ALLOWED_HOSTS; nothing calls the internet.
 */

let received: Array<{ path: string; body: string; at: number }> = [];
let reply: (path: string) => Response | Promise<Response> = () => new Response("ok");
let receiver: ReturnType<typeof Bun.serve>;
let receiverUrl: string;
let restoreAllow: string[];

const setSwitch = (key: "messages_incoming_webhooks" | "messages_outgoing_webhooks", value: boolean) =>
  db.query(`INSERT INTO team_settings (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`).run(key, JSON.stringify(value), new Date().toISOString());
const deliveries = (webhookId: string) => db.query("SELECT * FROM message_webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, id").all(webhookId) as Json[];
async function outgoing(session: Session, channelId: string, extra: Json = {}) {
  const created = await api(session, "POST", `/messages/channels/${channelId}/webhooks`, { direction: "outgoing", name: uniqueName("Relay"), url: `${receiverUrl}/hook`, password: session.password, ...extra });
  expect(created.status).toBe(201);
  return created.body.webhook as Json;
}
const saw = (text: string) => received.some((item) => item.body.includes(text));
const tick = (offsetMs = 0) => runWebhookDispatch({ nowMs: Date.now() + offsetMs });

beforeAll(() => {
  receiver = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      received.push({ path, body: await request.text(), at: performance.now() });
      return reply(path);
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

describe("B1 (D1577): a retrying delivery steps aside", () => {
  test("one 500, then 30 messages: the 30 go at once; the failing one still retries on schedule", async () => {
    const manager = await createUser("Order manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    reply = () => new Response("down", { status: 500 });
    await post(manager, channel.id, "FIRST-FAILS");
    expect(await tick(1000)).toMatchObject({ retried: 1 });
    reply = () => new Response("ok");
    received = [];
    for (let index = 0; index < 30; index += 1) {
      resetMessagePostLimit();
      await post(manager, channel.id, `LATER-${index}`);
    }
    const counts = await tick(1000);
    expect(counts).toMatchObject({ sent: 30 });
    expect(received.length).toBe(30);
    // First attempts in order.
    expect(received.map((item) => /LATER-(\d+)/.exec(item.body)?.[1])).toEqual(Array.from({ length: 30 }, (_, index) => String(index)));
    expect(saw("FIRST-FAILS")).toBe(false);
    const first = deliveries(hook.id)[0]!;
    expect(first).toMatchObject({ status: "queued", attempts: 1, last_status: 500 });
    // At its retry time (30 s) it goes.
    received = [];
    expect(await tick(40_000)).toMatchObject({ sent: 1 });
    expect(saw("FIRST-FAILS")).toBe(true);
  });

  test(`after ${OUTGOING_BREAKER_FAILURES} failed attempts in a row new sends wait behind the oldest failing one; Retry now makes them due`, async () => {
    const manager = await createUser("Breaker manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    reply = () => new Response("down", { status: 503 });
    for (let index = 0; index < OUTGOING_BREAKER_FAILURES; index += 1) {
      resetMessagePostLimit();
      await post(manager, channel.id, `FAIL-${index}`);
      expect(await tick(1000)).toMatchObject({ retried: 1 });
    }
    expect((db.query("SELECT failure_streak FROM message_webhooks WHERE id = ?").get(hook.id) as { failure_streak: number }).failure_streak).toBe(OUTGOING_BREAKER_FAILURES);
    received = [];
    reply = () => new Response("ok");
    await post(manager, channel.id, "HELD-BY-BREAKER");
    expect(await tick(1000)).toMatchObject({ sent: 0 });
    expect(received).toEqual([]);
    // The webhook's view says why (the client words it "Waiting for an earlier delivery").
    const listed = await api(manager, "GET", `/messages/channels/${channel.id}/webhooks`);
    expect(listed.body.webhooks[0].failureStreak).toBe(OUTGOING_BREAKER_FAILURES);
    // Retry now: managers only, the waiting rows are due now; the oldest goes first, then the rest.
    const outsider = await createUser("Breaker outsider");
    expect((await api(outsider, "POST", `/messages/webhooks/${hook.id}/retry`, {})).status).toBe(404);
    const retried = await api(manager, "POST", `/messages/webhooks/${hook.id}/retry`, {});
    expect(retried.status).toBe(200);
    expect(retried.body.due).toBe(OUTGOING_BREAKER_FAILURES);
    expect(await tick(1000)).toMatchObject({ sent: OUTGOING_BREAKER_FAILURES + 1 });
    expect(received.map((item) => /(FAIL-\d|HELD-BY-BREAKER)/.exec(item.body)?.[1])).toEqual(["FAIL-0", "FAIL-1", "FAIL-2", "HELD-BY-BREAKER"]);
    expect((db.query("SELECT failure_streak FROM message_webhooks WHERE id = ?").get(hook.id) as { failure_streak: number }).failure_streak).toBe(0);
  });

  test("Retry now is rate-limited; a new address and Resume make waiting deliveries due at once", async () => {
    const manager = await createUser("Due manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    reply = () => new Response("down", { status: 500 });
    await post(manager, channel.id, "WAITS-FOR-NEW-URL");
    await tick(1000);
    const nextAt = () => Date.parse(String(deliveries(hook.id)[0]!.next_at));
    expect(nextAt()).toBeGreaterThan(Date.now() + 10_000);
    reply = () => new Response("ok");
    expect((await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { url: `${receiverUrl}/fixed`, password: manager.password })).status).toBe(200);
    expect(nextAt()).toBeLessThanOrEqual(Date.now());
    received = [];
    await tick(1000);
    expect(received.map((item) => item.path)).toEqual(["/fixed"]);
    // Resume.
    reply = () => new Response("down", { status: 500 });
    resetMessagePostLimit();
    await post(manager, channel.id, "WAITS-FOR-RESUME");
    await tick(1000);
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: true });
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { paused: false });
    expect(Date.parse(String(deliveries(hook.id).at(-1)!.next_at))).toBeLessThanOrEqual(Date.now());
    // The limit: Send again's 10 a minute.
    let limited: { status: number; headers?: unknown; body: Json } | null = null;
    for (let index = 0; index < 12 && !limited; index += 1) {
      const result = await api(manager, "POST", `/messages/webhooks/${hook.id}/retry`, {});
      if (result.status === 429) limited = result;
    }
    expect(limited?.body.code).toBe("RATE_LIMITED");
  });

  test("the heads query pages past a creator at its cap: another creator's head beyond the first page goes at once", async () => {
    const busy = await createUser("Paging busy");
    const other = await createUser("Paging other");
    const busyChannel = await newChannel(busy, { kind: "private" });
    for (let index = 0; index < 5; index += 1) await outgoing(busy, busyChannel.id, { url: `${receiverUrl}/busy` });
    await post(busy, busyChannel.id, "BUSY-ROW");
    const otherChannel = await newChannel(other, { kind: "private" });
    await outgoing(other, otherChannel.id, { url: `${receiverUrl}/other` });
    await post(other, otherChannel.id, "OTHER-ROW");
    reply = async (path) => { if (path === "/busy") await Bun.sleep(300); return new Response("ok"); };
    const before = { ...DISPATCH_FAIRNESS };
    Object.assign(DISPATCH_FAIRNESS, { scan: 2 });
    try {
      const started = performance.now();
      await tick(1000);
      const otherAt = received.find((item) => item.path === "/other")!.at;
      // Not after the busy creator's first sends finished (300 ms): asked again without them.
      expect(otherAt - started).toBeLessThan(250);
      expect(received.filter((item) => item.path === "/busy").length).toBe(5);
    } finally {
      Object.assign(DISPATCH_FAIRNESS, before);
    }
  });
});

describe("B2: Send again says why not, and the log says whether it can", () => {
  test("DELIVERY_EXPIRED carries a reason; each row carries canResend", async () => {
    const manager = await createUser("Reason manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    const deleted = await post(manager, channel.id, "WILL-BE-DELETED");
    resetMessagePostLimit();
    const edited = await post(manager, channel.id, "WILL-BE-EDITED");
    resetMessagePostLimit();
    await post(manager, channel.id, "STAYS");
    await tick(1000);
    const rows = deliveries(hook.id);
    const idOf = (text: string) => rows.find((row) => String(row.payload).includes(text))!.id as string;
    const ids = { deleted: idOf("WILL-BE-DELETED"), edited: idOf("WILL-BE-EDITED"), stays: idOf("STAYS") };
    await api(manager, "DELETE", `/messages/messages/${deleted.message.id}`);
    await api(manager, "PATCH", `/messages/messages/${edited.message.id}`, { markdown: "WILL-BE-EDITED, now edited" });
    const log = async () => new Map(((await api(manager, "GET", `/messages/webhooks/${hook.id}/deliveries`)).body.deliveries as Json[]).map((row) => [row.id as string, row]));
    let shown = await log();
    expect(shown.get(ids.deleted)!.canResend).toBe(false);
    expect(shown.get(ids.edited)!.canResend).toBe(false);
    expect(shown.get(ids.stays)!.canResend).toBe(true);
    const resend = (id: string) => api(manager, "POST", `/messages/webhook-deliveries/${id}/resend`, {});
    expect((await resend(ids.deleted)).body).toMatchObject({ code: "DELIVERY_EXPIRED", reason: "message_deleted" });
    expect((await resend(ids.edited)).body).toMatchObject({ code: "DELIVERY_EXPIRED", reason: "message_edited" });
    // A new address: the old deliveries can't be sent again.
    await api(manager, "PATCH", `/messages/webhooks/${hook.id}`, { url: `${receiverUrl}/moved`, password: manager.password });
    shown = await log();
    expect(shown.get(ids.stays)!.canResend).toBe(false);
    expect((await resend(ids.stays)).body).toMatchObject({ code: "DELIVERY_EXPIRED", reason: "url_changed" });
    // Older than the 7 days.
    db.query("UPDATE message_webhook_deliveries SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString(), ids.stays);
    expect((await resend(ids.stays)).body).toMatchObject({ code: "DELIVERY_EXPIRED", reason: "too_old" });
  });

  test("a message edited while queued drops its row as superseded: the reason is message_edited", async () => {
    const manager = await createUser("Superseded manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id, { words: ["deploy"] });
    const posted = await post(manager, channel.id, "deploy now");
    await api(manager, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: "nothing to see" });
    const row = deliveries(hook.id)[0]!;
    expect(row).toMatchObject({ status: "failed", error_code: "superseded" });
    expect((await api(manager, "POST", `/messages/webhook-deliveries/${row.id}/resend`, {})).body).toMatchObject({ code: "DELIVERY_EXPIRED", reason: "message_edited" });
  });
});

describe("B3: URL_REFUSED carries a reason and words without configuration names", () => {
  test("each refusal", async () => {
    const manager = await createUser("Refusal manager");
    const channel = await newChannel(manager, { kind: "private" });
    const cases: Array<[string, string]> = [
      ["http://hooks.example.com/x", "not_https"],
      ["https://10.0.0.5/x", "private_address"],
      ["https://intranet.localhost/x", "private_address"],
      ["https://user:pw@hooks.example.com/x", "credentials"],
      ["not a url", "invalid"],
      [`${config.appOrigin}/api/x`, "this_instance"]
    ];
    for (const [url, reason] of cases) {
      const result = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "outgoing", name: uniqueName("Refused"), url, password: manager.password });
      expect([url, result.status, result.body.code, result.body.reason]).toEqual([url, 400, "URL_REFUSED", reason]);
      expect(String(result.body.error)).not.toMatch(/MESSAGES_|ALLOWED_HOSTS|AGENT_/);
    }
  });
});

describe("B10: re-authentication attempts at the webhook routes are limited", () => {
  test(`${WEBHOOK_REAUTH_LIMIT.limit} wrong passwords, then 429 with Retry-After; failures are audited; tries without proof cost nothing`, async () => {
    const manager = await createUser("Limiter manager");
    const channel = await newChannel(manager, { kind: "private" });
    const create = (body: Json) => api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: uniqueName("Hook"), ...body });
    for (let index = 0; index < 15; index += 1) expect((await create({})).status).toBe(401);
    for (let index = 0; index < WEBHOOK_REAUTH_LIMIT.limit; index += 1) expect((await create({ password: "wrong password" })).body.code).toBe("REAUTH_FAILED");
    // Even the right password waits now.
    const response = await create({ password: manager.password });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(response.body.code).toBe("RATE_LIMITED");
    const audited = db.query("SELECT COUNT(*) AS n FROM audit_log WHERE actor_id = ? AND event_type = 'messages.webhook_reauth_failed'").get(manager.userId) as { n: number };
    expect(audited.n).toBe(WEBHOOK_REAUTH_LIMIT.limit);
  });
});

describe("B11: a webhook's own name", () => {
  test("a person's or an integration's name (folded), a reserved name or a badge is refused with words; others are kept", async () => {
    const manager = await createUser("Name manager");
    await createUser("Priya Raman");
    const channel = await newChannel(manager, { kind: "private" });
    const create = (name: string) => api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name, password: manager.password });
    for (const [name, message] of [
      ["Priya Raman", "That name is taken by a person on the team."], ["PRІYA  rаman", "That name is taken by a person on the team."], ["Pri​ya Raman", "That name is taken by a person on the team."],
      ["Admin", "That name is reserved. Choose another."], ["N‮ook", "That name is reserved. Choose another."], ["Alerts ✅", "That name can't be used: leave out badge symbols."], ["​", "Give it a name of 1 to 80 characters."]
    ] as const) {
      const result = await create(name);
      expect([name, result.status, result.body.code, result.body.error]).toEqual([name, 400, "INVALID_NAME", message]);
    }
    const kept = await create("Grafana​ alerts");
    expect(kept.status).toBe(201);
    expect(kept.body.webhook.name).toBe("Grafana alerts");
    // Rename too.
    const renamed = await api(manager, "PATCH", `/messages/webhooks/${kept.body.webhook.id}`, { name: "priya raman" });
    expect([renamed.status, renamed.body.code]).toEqual([400, "INVALID_NAME"]);
  });
});

describe("B12: plain-text card fields keep their characters; a delete racing a send; the key stream's progress", () => {
  test("only Markdown fields are neutralised", () => {
    const mapped = mapSlackPayload({ attachments: [{ title: "ssh root@[2001:db8::1]", text: "run ssh root@[2001:db8::1]", fields: [{ title: "Host", value: "root@[2001:db8::1]" }], footer: "via root@[::1]" }] }, { allowChannelMention: false, channelId: "c" })!;
    const header = mapped.blocks.find((block) => block.type === "header");
    expect(header).toEqual({ type: "header", text: "ssh root@[2001:db8::1]" });
    expect(mapped.blocks.find((block) => block.type === "section" && block.fields)).toEqual({ type: "section", fields: [{ label: "Host", value: "root@[2001:db8::1]" }] });
    expect(mapped.blocks.find((block) => block.type === "context")).toEqual({ type: "context", elements: ["via root@[::1]"] });
    // The Markdown section is still neutralised.
    expect(mapped.blocks.find((block) => block.type === "section" && block.text)).toEqual({ type: "section", text: "run ssh root@\\[2001:db8::1]" });
  });

  test("a message deleted while its send resolves the host is not sent", async () => {
    const manager = await createUser("Race manager");
    const channel = await newChannel(manager, { kind: "private" });
    const hook = await outgoing(manager, channel.id);
    const posted = await post(manager, channel.id, "RACE-SECRET");
    setBeforeWebhookRequestForTests(async () => { await api(manager, "DELETE", `/messages/messages/${posted.message.id}`); });
    try {
      expect(await tick(1000)).toMatchObject({ failed: 1, sent: 0 });
    } finally {
      setBeforeWebhookRequestForTests(null);
    }
    expect(saw("RACE-SECRET")).toBe(false);
    expect(deliveries(hook.id).find((row) => row.event_type === "message.created")).toMatchObject({ status: "failed", error_code: "message_deleted", payload: "{}" });
  });

  test("a slow consumer that keeps reading is not cut; one that stops is", async () => {
    const restoreSse = setSseTimingForTests({ pingMs: 10, accessCheckMs: 10 });
    const restoreFeed = setFeedTimingForTests({ stallMs: 150 });
    try {
      const owner = await person("Slow reader");
      const key = createApiKey(owner.userId, { name: uniqueName("slow key"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
      const actor = resolveKeyActor(key.id, "rest");
      if (!("keyId" in actor)) throw new Error("the key should resolve");
      const request = new Request(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` } });
      const response = handleMessagesFeedStream(request, new URL(request.url), { id: key.id, actor });
      const reader = response.body!.getReader();
      // Reads one chunk every 60 ms while pings come every 10 ms: the buffer never empties, but it drains.
      const until = Date.now() + 700;
      while (Date.now() < until) {
        await reader.read();
        await Bun.sleep(60);
      }
      expect(openFeedSlots(key.id)).toBe(1);
      const end = Date.now() + 3000;
      while (openFeedSlots(key.id) && Date.now() < end) await Bun.sleep(20);
      expect(openFeedSlots(key.id)).toBe(0);
      await reader.cancel().catch(() => undefined);
    } finally {
      restoreFeed();
      restoreSse();
    }
  });
});

describe("C: the searchable text of a card", () => {
  test("leaves button labels out and does not repeat a header that is the text's first line", async () => {
    const { fallbackText } = await import("../server/messages/service");
    const blocks = [
      { type: "header", text: "Deploy api to production?" },
      { type: "section", text: "Build 1234 passed." },
      { type: "actions", elements: [{ type: "button", actionId: "approve", text: "Approve", value: "a" }, { type: "button", actionId: "reject", text: "Reject", value: "r" }] }
    ] as never;
    const text = fallbackText("Deploy api to production?", blocks);
    expect(text).toBe("Deploy api to production?\n\nBuild 1234 passed.");
    expect(fallbackText("Heads up", blocks)).toBe("Heads up\n\nDeploy api to production?\n\nBuild 1234 passed.");
  });
});

describe("C: Slack quotes and strict tool arguments", () => {
  test("`> quote` and `&gt; quote` lines become Markdown quotes; other `>` stay text", () => {
    const options = { allowChannelMention: false, channelId: "c" };
    expect(mapSlackPayload({ text: "Deploy\n&gt; all green\n> second\na > b" }, options)!.markdown).toBe("Deploy\n> all green\n> second\na \\> b");
    expect(mapSlackPayload({ text: "> only a quote" }, options)!.markdown).toBe("> only a quote");
  });

  test("post_message refuses an unknown argument and points at reply_in_thread; other Messages tools are strict too", async () => {
    resetMcpLimits();
    const owner = await person("Strict owner");
    const channel = await newChannel(owner, { kind: "private" });
    const key = createApiKey(owner.userId, { name: uniqueName("strict key"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const result = await invokeMcpToolForTests("post_message", { channelId: channel.id, text: "hi", threadId: "x" }, key.id) as Json;
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("Unknown argument: threadId. To reply in a thread, use reply_in_thread");
    expect(((await api(owner, "GET", `/messages/channels/${channel.id}/messages`)).body.messages as Json[]).length).toBe(0);
    const read = await invokeMcpToolForTests("get_channel", { channelId: channel.id, extra: 1 }, key.id) as Json;
    expect(JSON.stringify(read)).toContain("Unknown argument: extra.");
  });
});
