import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createUser, db, origin, type Session } from "./support/harness";
import { api, bellRows, newChannel, person, uniqueName, type Json } from "./support/messagesKit";
import { cpuMs } from "./support/cpuTime";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetWebhookLimits } = await import("../server/messages/webhooks");
const { resetPublicLimits } = await import("../server/public/limits");
const { mapSlackPayload, mrkdwnToMarkdown, jsonTooDeep } = await import("../server/messages/slackPayload");
const { parseMessageBlocks } = await import("../shared/messageBlocks");
const { PUBLIC_NOT_FOUND } = await import("../shared/publicPages");
const { publicRoutePaths } = await import("../server/public/routes");

/**
 * Incoming webhooks (docs/plan/MESSAGES.md §9.3, D1574, T790, T791): created by channel managers with
 * re-authentication, the token shown once and stored as a hash, one uniform 404, size, depth and rate
 * limits, Slack payloads mapped to `nook.blocks/v1`, a BOT author that cannot take a member's name,
 * and nobody notified unless @channel is allowed.
 */

let manager: Session;
let member: Session;
let viewer: Session;
let admin: Session;

const setSwitch = (key: "messages_incoming_webhooks" | "messages_outgoing_webhooks", value: boolean) =>
  db.query(`INSERT INTO team_settings (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`).run(key, JSON.stringify(value), new Date().toISOString());

async function channelWithMembers(kind: "public" | "private" = "public") {
  const channel = await newChannel(manager, { kind });
  await api(manager, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, viewer.userId] });
  return channel;
}
async function createIncoming(channelId: string, extra: Json = {}) {
  const created = await api(manager, "POST", `/messages/channels/${channelId}/webhooks`, { direction: "incoming", name: "Grafana", password: manager.password, ...extra });
  expect(created.status).toBe(201);
  return created.body as { webhook: Json; url: string };
}
const hook = (url: string, body: unknown, contentType = "application/json") =>
  fetch(url.replace(/^https?:\/\/[^/]+/, origin), { method: "POST", headers: { "Content-Type": contentType }, body: typeof body === "string" ? body : JSON.stringify(body) });
const answer = async (response: Response) => ({ status: response.status, text: await response.text(), type: response.headers.get("content-type") ?? "" });
const timeline = async (session: Session, channelId: string) => (await api(session, "GET", `/messages/channels/${channelId}/messages`)).body.messages as Json[];

beforeAll(async () => {
  manager = await createUser("Hook manager");
  member = await person("Hook member");
  viewer = await person("Hook viewer", "viewer");
  admin = await person("Hook admin", "admin");
});
beforeEach(() => { resetMessagePostLimit(); resetWebhookLimits(); resetPublicLimits(); });
afterEach(() => { setSwitch("messages_incoming_webhooks", true); resetPublicLimits(); });

describe("T790: creating and the token", () => {
  test("managers create with re-authentication; the URL (and token) is shown once; only its hash and prefix are stored; audited with ids", async () => {
    const channel = await channelWithMembers();
    const noProof = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "Grafana" });
    expect([noProof.status, noProof.body.code]).toEqual([401, "REAUTH_FAILED"]);
    const wrong = await api(manager, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "Grafana", password: "nope" });
    expect(wrong.status).toBe(401);
    const created = await createIncoming(channel.id);
    expect(created.url).toMatch(/\/api\/public\/messages\/hooks\/[A-Za-z0-9_-]{43}$/);
    const token = created.url.split("/").at(-1)!;
    const row = db.query("SELECT token_hash, token_prefix FROM message_webhooks WHERE id = ?").get(created.webhook.id) as { token_hash: string; token_prefix: string };
    expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(row.token_prefix).toBe(token.slice(0, 8));
    expect(JSON.stringify(db.query("SELECT * FROM message_webhooks WHERE id = ?").get(created.webhook.id))).not.toContain(token);
    const listed = await api(manager, "GET", `/messages/channels/${channel.id}/webhooks`);
    expect(listed.body.canManage).toBe(true);
    expect(listed.body.webhooks[0]).toMatchObject({ id: created.webhook.id, direction: "incoming", name: "Grafana", tokenPrefix: token.slice(0, 8), active: true, url: null, createdBy: { id: manager.userId } });
    expect(JSON.stringify(listed.body)).not.toContain(token);
    const audit = db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'messages.webhook_created' ORDER BY rowid DESC LIMIT 1").get() as { metadata_json: string };
    expect(JSON.parse(audit.metadata_json)).toMatchObject({ webhookId: created.webhook.id, channelId: channel.id, direction: "incoming" });
    expect(audit.metadata_json).not.toContain("Grafana");
  });

  test("members who are not managers, viewers, guests and DMs are refused; members see no webhooks; ten per channel", async () => {
    const channel = await channelWithMembers();
    const asMember = await api(member, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "X" });
    expect([asMember.status, asMember.body.code]).toEqual([403, "NOT_MANAGER"]);
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "X" })).status).toBe(403);
    const guest = await person("Hook guest", "guest");
    expect((await api(guest, "POST", `/messages/channels/${channel.id}/webhooks`, { direction: "incoming", name: "X" })).status).toBe(403);
    expect((await api(member, "GET", `/messages/channels/${channel.id}/webhooks`)).body).toMatchObject({ webhooks: [], canManage: false });
    const outsider = await person("Hook outsider");
    const privateChannel = await channelWithMembers("private");
    expect((await api(outsider, "GET", `/messages/channels/${privateChannel.id}/webhooks`)).status).toBe(404);
    const dm = (await api(manager, "POST", "/messages/dms", { userIds: [member.userId] })).body.channel as Json;
    const inDm = await api(manager, "POST", `/messages/channels/${dm.id}/webhooks`, { direction: "incoming", name: "X", password: manager.password });
    expect([inDm.status, inDm.body.code]).toEqual([403, "WEBHOOKS_CHANNELS_ONLY"]);
    const full = await newChannel(manager);
    for (let index = 0; index < 10; index += 1) await createIncoming(full.id, { name: `Hook ${index}` });
    const eleventh = await api(manager, "POST", `/messages/channels/${full.id}/webhooks`, { direction: "incoming", name: "Eleven", password: manager.password });
    expect([eleventh.status, eleventh.body.code]).toEqual([409, "TOO_MANY_WEBHOOKS"]);
  });

  test("one 404 for unknown, malformed, revoked, rotated-away, paused, switched off, archived, binned, and a blocked creator", async () => {
    const expectHidden = async (response: Response) => {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(PUBLIC_NOT_FOUND);
    };
    await expectHidden(await hook(`${origin}/api/public/messages/hooks/${"A".repeat(43)}`, { text: "x" }));
    await expectHidden(await hook(`${origin}/api/public/messages/hooks/short`, { text: "x" }));
    const channel = await channelWithMembers();
    const revoked = await createIncoming(channel.id, { name: "Revoked" });
    const noReauth = await api(manager, "DELETE", `/messages/webhooks/${revoked.webhook.id}`);
    expect(noReauth.status).toBe(401);
    expect((await api(manager, "DELETE", `/messages/webhooks/${revoked.webhook.id}`, { password: manager.password })).status).toBe(200);
    await expectHidden(await hook(revoked.url, { text: "x" }));
    const rotated = await createIncoming(channel.id, { name: "Rotated" });
    expect((await api(manager, "POST", `/messages/webhooks/${rotated.webhook.id}/rotate`)).status).toBe(401);
    const next = await api(manager, "POST", `/messages/webhooks/${rotated.webhook.id}/rotate`, { password: manager.password });
    expect(next.body.url).not.toBe(rotated.url);
    await expectHidden(await hook(rotated.url, { text: "x" }));
    expect((await answer(await hook(next.body.url, { text: "rotated works" }))).text).toBe("ok");
    const paused = await createIncoming(channel.id, { name: "Paused" });
    await api(manager, "PATCH", `/messages/webhooks/${paused.webhook.id}`, { paused: true });
    await expectHidden(await hook(paused.url, { text: "x" }));
    const live = await createIncoming(channel.id, { name: "Live" });
    setSwitch("messages_incoming_webhooks", false);
    await expectHidden(await hook(live.url, { text: "x" }));
    setSwitch("messages_incoming_webhooks", true);
    expect((await answer(await hook(live.url, { text: "back on" }))).text).toBe("ok");
    // Creator blocked.
    const other = await createUser("Hook other manager");
    const own = await newChannel(other);
    const theirs = (await api(other, "POST", `/messages/channels/${own.id}/webhooks`, { direction: "incoming", name: "Theirs", password: other.password })).body as { url: string };
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), other.userId);
    await expectHidden(await hook(theirs.url, { text: "x" }));
    // Archived, then binned.
    const archived = await channelWithMembers();
    const archivedHook = await createIncoming(archived.id);
    await api(manager, "POST", `/messages/channels/${archived.id}/archive`);
    await expectHidden(await hook(archivedHook.url, { text: "x" }));
    const binned = await channelWithMembers();
    const binnedHook = await createIncoming(binned.id);
    expect((await api(manager, "DELETE", `/messages/channels/${binned.id}`)).status).toBe(200);
    await expectHidden(await hook(binnedHook.url, { text: "x" }));
  });

  test("the route is a module public route; unknown tokens charge the per-address limit", async () => {
    expect(publicRoutePaths).toContainEqual({ owner: "messages", method: "POST", path: "/api/public/messages/hooks/:token" });
    let limited: Response | null = null;
    for (let index = 0; index < 130 && !limited; index += 1) {
      const response = await hook(`${origin}/api/public/messages/hooks/${"B".repeat(43)}`, { text: "x" });
      if (response.status === 429) limited = response;
      else await response.body?.cancel();
    }
    expect(limited).not.toBeNull();
    expect(await limited!.text()).toBe("rate_limited");
    expect(limited!.headers.get("Retry-After")).toBeTruthy();
  });
});

describe("T791: payloads", () => {
  test("JSON and form bodies post as the webhook (BOT, added by, no via); the answer is the word ok and nothing else", async () => {
    const channel = await channelWithMembers();
    const { url, webhook } = await createIncoming(channel.id);
    const json = await answer(await hook(url, { text: "Deploy *finished*" }));
    expect(json).toEqual({ status: 200, text: "ok", type: expect.stringContaining("text/plain") });
    const form = await answer(await hook(url, `payload=${encodeURIComponent(JSON.stringify({ text: "From a form" }))}`, "application/x-www-form-urlencoded"));
    expect(form.text).toBe("ok");
    const messages = await timeline(member, channel.id);
    const [first, second] = messages.slice(-2);
    expect(first).toMatchObject({ markdown: "Deploy **finished**", via: null, author: { id: webhook.id, name: "Grafana", kind: "webhook", addedBy: { id: manager.userId } } });
    expect(second!.markdown).toBe("From a form");
    // Search finds it; a thread and a reaction work on it.
    const found = await api(member, "GET", "/messages/search?q=finished");
    expect(found.body.hits.some((hit: Json) => hit.message.id === first!.id && hit.message.author.kind === "webhook")).toBe(true);
    expect((await api(member, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "nice", threadRootId: first!.id })).status).toBe(201);
    expect((await api(member, "PUT", `/reactions/message/${first!.id}/thumbs_up`)).status).toBeLessThan(300);
    // Nobody edits it; a manager may delete it, a member may not.
    expect((await api(manager, "PATCH", `/messages/messages/${second!.id}`, { markdown: "edited" })).status).toBe(403);
    expect((await api(member, "DELETE", `/messages/messages/${second!.id}`)).status).toBe(403);
    expect((await api(manager, "DELETE", `/messages/messages/${second!.id}`)).status).toBe(200);
  });

  test("bad bodies get short words: invalid_payload, no_text, too_large; a depth bomb is refused before parsing", async () => {
    const channel = await channelWithMembers();
    const { url } = await createIncoming(channel.id);
    expect(await answer(await hook(url, "not json"))).toMatchObject({ status: 400, text: "invalid_payload" });
    expect(await answer(await hook(url, "[1,2]"))).toMatchObject({ status: 400, text: "invalid_payload" });
    expect(await answer(await hook(url, { text: "x" }, "text/plain"))).toMatchObject({ status: 400, text: "invalid_payload" });
    expect(await answer(await hook(url, "payload=", "application/x-www-form-urlencoded"))).toMatchObject({ status: 400, text: "invalid_payload" });
    expect(await answer(await hook(url, { text: "   " }))).toMatchObject({ status: 400, text: "no_text" });
    expect(await answer(await hook(url, { blocks: [{ type: "image", image_url: "https://x.test/a.png" }] }))).toMatchObject({ status: 400, text: "no_text" });
    expect(await answer(await hook(url, `{"text":"x","a":${"[".repeat(5000)}${"]".repeat(5000)}}`))).toMatchObject({ status: 400, text: "invalid_payload" });
    expect(jsonTooDeep(`{"a":"[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[["}`)).toBe(false);
    const big = await hook(url, { text: "x".repeat(70 * 1024) });
    expect(big.status).toBe(413);
  });

  test("60 posts a minute per webhook, then rate_limited with Retry-After", async () => {
    const channel = await channelWithMembers();
    const { url } = await createIncoming(channel.id);
    for (let index = 0; index < 60; index += 1) expect((await hook(url, { text: `n${index}` })).status).toBe(200);
    const limited = await hook(url, { text: "one too many" });
    expect(await answer(limited)).toMatchObject({ status: 429, text: "rate_limited" });
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  test("username cannot take a member's or integration's name (case and diacritics folded) or look like a badge; icon_emoji from the catalog", async () => {
    const channel = await channelWithMembers();
    const { url } = await createIncoming(channel.id);
    const named = await person("Zoë Kowalski");
    const display = (db.query("SELECT display_name FROM users WHERE id = ?").get(named.userId) as { display_name: string }).display_name;
    const invisible = String.fromCharCode(0x202e, 0x200b);
    for (const username of [display.toUpperCase(), display.replace("ë", "e"), "Deploy BOT", "Release [bot]", "Ci ✅", invisible, "x".repeat(81)]) {
      await hook(url, { text: "x", username });
      expect((await timeline(member, channel.id)).at(-1)!.author.name).toBe("Grafana");
    }
    // Invisible and direction characters are taken out of a name that is otherwise fine.
    await hook(url, { text: "x", username: `${invisible}Nightly` });
    expect((await timeline(member, channel.id)).at(-1)!.author.name).toBe("Nightly");
    await hook(url, { text: "x", username: "  Release train  ", icon_emoji: ":rocket:", icon_url: "https://evil.test/a.png", channel: "#other", thread_ts: "1.2" });
    const last = (await timeline(member, channel.id)).at(-1)!;
    expect(last.author).toMatchObject({ name: "Release train", kind: "webhook", emoji: "rocket" });
    expect(last.threadRootId).toBeNull();
    await hook(url, { text: "x", icon_emoji: ":not_an_emoji_at_all:" });
    expect((await timeline(member, channel.id)).at(-1)!.author.emoji).toBeNull();
  });

  test("nobody is notified or mentioned; @channel only when the webhook may use it, then with each member's level", async () => {
    const channel = await channelWithMembers();
    const muted = await person("Hook muted");
    await api(manager, "POST", `/messages/channels/${channel.id}/members`, { userIds: [muted.userId] });
    await api(muted, "PATCH", `/messages/channels/${channel.id}/membership`, { muted: true });
    const quiet = await createIncoming(channel.id, { name: "Quiet" });
    const before = bellRows(member.userId).length;
    await hook(quiet.url, { text: `<!channel> deploy @[Hook member](user:${member.userId}) <@U123>` });
    const quietMessage = (await timeline(member, channel.id)).at(-1)!;
    expect(quietMessage.markdown).toContain("@channel");
    expect(quietMessage.markdown).not.toContain("(channel:");
    expect(quietMessage.mentions).toEqual({ users: {}, channel: false, me: false });
    expect(bellRows(member.userId).length).toBe(before);
    const loud = await createIncoming(channel.id, { name: "Loud", allowChannelMention: true });
    expect(loud.webhook.allowChannelMention).toBe(true);
    await hook(loud.url, { text: "<!here> the build broke" });
    const loudMessage = (await timeline(member, channel.id)).at(-1)!;
    expect(loudMessage.mentions).toMatchObject({ channel: true, me: true });
    expect(bellRows(member.userId).at(-1)!.title).toContain("Loud mentioned @channel");
    expect(bellRows(muted.userId).length).toBe(0);
    // Only managers set it (members cannot PATCH at all).
    expect((await api(member, "PATCH", `/messages/webhooks/${quiet.webhook.id}`, { allowChannelMention: true })).status).toBe(404);
  });
});

describe("the Slack mapping (pure)", () => {
  const options = { allowChannelMention: false, channelId: "0190c3d2-7b1e-7000-8000-000000000001" };
  // mrkdwnToMarkdown alone writes the sentinel where the allowed @channel goes (mapSlackPayload puts the token in after neutralising).
  const context = () => ({ ...options, dropped: 0, truncated: 0, mentioned: false, sentinel: `@[channel](channel:${options.channelId})` });
  const md = (text: string, allow = false) => mrkdwnToMarkdown(text, { ...context(), allowChannelMention: allow });

  test("mrkdwn", () => {
    expect(md("*bold* _it_ ~gone~")).toBe("**bold** _it_ ~~gone~~");
    expect(md("`*code*` and ```\n*fence*\n```")).toBe("`*code*` and ```\n*fence*\n```");
    expect(md("<https://a.test/x?y=1&amp;z=2|the label> <https://b.test>")).toBe("[the label](https://a.test/x?y=1&z=2) [https://b.test](https://b.test)");
    expect(md("<mailto:a@b.test|mail>")).toBe("[mail](mailto:a@b.test)");
    expect(md("<javascript:alert(1)|click me> <data:text/html,x>")).toBe("click me data:text/html,x");
    expect(md("<!channel> <!here> <!everyone>")).toBe("@channel @here @everyone");
    expect(md("<!channel> hi", true)).toBe(`@[channel](channel:${options.channelId}) hi`);
    expect(md("<@U123|asha> <@U999> <#C42|general> <!subteam^S1|@devs> <!date^1|Jan 1>")).toBe("@asha @U999 \\#general @devs Jan 1");
    expect(md("a &lt;b&gt; &amp; c")).toBe("a \\<b\\> & c");
    // A tag is an angle token that is not a link: its words, as text.
    expect(md("<script>alert(1)</script>")).toBe("scriptalert(1)/script");
    expect(md("&lt;img src=x onerror=alert(1)&gt;")).toBe("\\<img src=x onerror=alert(1)\\>");
    expect(md(`@[Asha](user:${options.channelId})`)).toBe(`@\\[Asha](user:${options.channelId})`);
  });

  test("each Block Kit type, and what is dropped", () => {
    const mapped = mapSlackPayload({
      text: "fallback only",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Deploy" } },
        { type: "section", text: { type: "mrkdwn", text: "*Done* in <https://ci.test|CI>" }, fields: [{ type: "mrkdwn", text: "*Env*\nprod" }, { type: "plain_text", text: "Region" }], accessory: { type: "button", text: { type: "plain_text", text: "Open" }, url: "https://ci.test/1" } },
        { type: "section", text: { type: "plain_text", text: "*literal*" }, accessory: { type: "image", image_url: "https://x.test/i.png", alt_text: "i" } },
        { type: "divider" },
        { type: "context", elements: [{ type: "mrkdwn", text: "by *ci*" }, { type: "image", image_url: "https://x.test/i.png", alt_text: "i" }] },
        { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Docs" }, url: "https://docs.test" }, { type: "button", text: { type: "plain_text", text: "Ack" }, action_id: "ack" }, { type: "static_select" }] },
        { type: "rich_text", elements: [
          { type: "rich_text_section", elements: [{ type: "text", text: "Hi " }, { type: "text", text: "there", style: { bold: true } }, { type: "link", url: "https://l.test", text: "link" }, { type: "broadcast", range: "here" }] },
          { type: "rich_text_list", style: "bullet", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "one" }] }, { type: "rich_text_section", elements: [{ type: "text", text: "two" }] }] },
          { type: "rich_text_quote", elements: [{ type: "text", text: "quoted" }] },
          { type: "rich_text_preformatted", elements: [{ type: "text", text: "code()" }] }
        ] },
        { type: "image", image_url: "https://x.test/i.png", alt_text: "i" },
        { type: "input", element: {} },
        "nonsense"
      ]
    }, options)!;
    expect(mapped.markdown).toBe("");
    expect(parseMessageBlocks(mapped.blocks).ok).toBe(true);
    expect(mapped.blocks).toEqual([
      { type: "header", text: "Deploy" },
      { type: "section", text: "**Done** in [CI](https://ci.test)", fields: [{ label: "Env", value: "prod" }, { label: "Region", value: "" }] },
      { type: "actions", elements: [{ type: "link", text: "Open", url: "https://ci.test/1" }] },
      { type: "section", text: "\\*literal\\*" },
      { type: "divider" },
      { type: "context", elements: ["by ci"] },
      { type: "actions", elements: [{ type: "link", text: "Docs", url: "https://docs.test" }] },
      { type: "section", text: "Hi **there**[link](https://l.test)@here\n\n- one\n- two\n\n> quoted\n\n```\ncode()\n```" }
    ]);
    // Dropped: the image accessory, the context image, the Ack button, the select, the image block, the input block, "nonsense".
    expect(mapped.droppedParts).toBe(7);
    expect(mapped.channelMention).toBe(false);
  });

  test("legacy attachments: colour to a status tone, title with link, text, fields, footer; images dropped; text shown above", () => {
    const mapped = mapSlackPayload({ text: "Alert", attachments: [
      { color: "danger", title: "CPU high", title_link: "https://g.test/d", pretext: "From Grafana", text: "load is *9*", fields: [{ title: "Host", value: "db1", short: true }, { title: "Value", value: "<https://g.test|97%>" }], footer: "Grafana v10", image_url: "https://g.test/p.png" },
      { color: "#36a64f", title: "No tone for a hex colour", text: "ok" },
      { color: "good", fallback: "fine" }
    ] }, options)!;
    expect(mapped.markdown).toBe("Alert");
    expect(mapped.blocks).toEqual([
      { type: "section", text: "From Grafana" },
      { type: "status", tone: "danger", label: "Danger" },
      { type: "section", text: "**[CPU high](https://g.test/d)**" },
      { type: "section", text: "load is **9**" },
      { type: "section", fields: [{ label: "Host", value: "db1" }, { label: "Value", value: "97%" }] },
      { type: "context", elements: ["Grafana v10"] },
      { type: "header", text: "No tone for a hex colour" },
      { type: "section", text: "ok" },
      { type: "status", tone: "success", label: "Good" }
    ]);
    expect(mapped.droppedParts).toBe(1);
  });

  test("caps: blocks over 50 and links over 25 are dropped and counted; long strings are cut and counted; the result always validates", () => {
    const many = mapSlackPayload({ blocks: Array.from({ length: 80 }, () => ({ type: "actions", elements: Array.from({ length: 7 }, (_, index) => ({ type: "button", text: { type: "plain_text", text: `L${index}` }, url: "https://x.test" })) })) }, options)!;
    expect(parseMessageBlocks(many.blocks).ok).toBe(true);
    expect(many.blocks.length).toBeLessThanOrEqual(50);
    expect(many.blocks.flatMap((block) => block.type === "actions" ? block.elements : []).length).toBe(25);
    expect(many.droppedParts).toBe(80 * 7 - 25);
    const long = mapSlackPayload({ blocks: [{ type: "header", text: { type: "plain_text", text: "h".repeat(500) } }, { type: "section", text: { type: "mrkdwn", text: "s".repeat(5000) } }] }, options)!;
    expect(long.truncated).toBe(2);
    expect(parseMessageBlocks(long.blocks).ok).toBe(true);
    expect(mapSlackPayload("text", options)).toBeNull();
    expect(mapSlackPayload({ text: 42, blocks: "x", attachments: { a: 1 } }, options)).toMatchObject({ markdown: "", blocks: [] });
  });

  test("hostile inputs stay linear: 40,000-character pathological strings within a CPU budget", () => {
    const inputs = [
      "*a".repeat(20_000), "~b ".repeat(13_000), "<".repeat(40_000), `<${"x".repeat(39_998)}`, "`".repeat(40_000), "```".repeat(13_000),
      "&lt;".repeat(10_000), `${"_".repeat(20_000)}${"*".repeat(20_000)}`, "<!channel|".repeat(4_000)
    ];
    const used = cpuMs(() => { for (const text of inputs) mapSlackPayload({ text, attachments: [{ text, title: text.slice(0, 400), fields: [{ title: "t", value: text }] }] }, { ...options, allowChannelMention: true }); });
    expect(used).toBeLessThan(1500);
  });
});
