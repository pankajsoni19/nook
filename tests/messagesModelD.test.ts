import { describe, expect, test } from "bun:test";
import { cardBlockedReason, cardVersion, linkTarget, shownElements } from "../src/messages/cardActionsModel";
import { CardClicks, CARD_ANSWER_MS, clickErrorText, clickNote, isWaiting } from "../src/messages/cardClicksModel";
import { hostList, outgoingBannerText, showsOutgoingBanner } from "../src/messages/bannerModel";
import {
  addWords, checkDestination, curlExample, deliveryStatusLabel, deliveryWaits, incomingPrefixLabel, isReauthCode, managersSummary, membersSummary, privateWebhooksLine, switchOffText, untilLabel,
  webhookCountsLine, webhookErrorText, webhookStateLabel, WORDS_MAX
} from "../src/messages/webhookModel";
import { chooseWithBots, composerPlaceholder, dmBot, dmIntroText, pickerHint } from "../src/messages/dmModel";
import { droppedText, hasKnownBlock, KNOWN_BLOCK_TYPES, timelineItems } from "../src/messages/timelineModel";
import type { ActionElement } from "../shared/messageBlocks";
import type { MessageAuthor } from "../shared/messages";
import { BOT, ME, message, PRIYA } from "./support/messagesFixtures";

/**
 * Messages MSG-D models (docs/plan/MESSAGES.md §9): card buttons (where they show, why they are off,
 * the click's states), the outgoing banner's words, the Integrations words and checks, the delivery log's
 * statuses, bots in the New message picker and bot DMs, the dropped-parts line, and webhook grouping.
 */

const button = (actionId: string, extra: Partial<Extract<ActionElement, { type: "button" }>> = {}): ActionElement => ({ type: "button", text: actionId, actionId, ...extra });
const link = (url: string): ActionElement => ({ type: "link", text: "Open", url });

describe("card buttons: surfaces, reasons, links (D1570)", () => {
  test("why the buttons are off: archived, then not joined, then read-only; null when they work", () => {
    expect(cardBlockedReason({ archived: true, member: true, canPost: false })).toMatch(/archived/);
    expect(cardBlockedReason({ archived: false, member: false, canPost: false })).toBe("Join the channel to use its buttons.");
    expect(cardBlockedReason({ archived: false, member: true, canPost: false })).toMatch(/read this conversation/);
    expect(cardBlockedReason({ archived: false, member: true, canPost: true })).toBeNull();
  });

  test("a copy (forward card, preview) keeps links only; a live surface keeps everything", () => {
    const elements = [button("approve"), link("https://ci.example.com/1"), button("reject")];
    expect(shownElements(elements, "live")).toHaveLength(3);
    expect(shownElements(elements, "copy")).toEqual([link("https://ci.example.com/1")]);
  });

  test("link targets: https without credentials only; anything else is plain text", () => {
    expect(linkTarget("https://ci.example.com/run/42")).toBe("https://ci.example.com/run/42");
    for (const bad of ["http://ci.example.com", "javascript:alert(1)", "data:text/html,x", "https://user:pw@ci.example.com", "not a url", "//ci.example.com"]) expect(linkTarget(bad)).toBeNull();
  });

  test("a card's version changes with updatedAt or its blocks, not with reactions", () => {
    const base = message(1, { blocks: [{ type: "actions", elements: [button("a")] }] as never, updatedAt: null });
    expect(cardVersion(base)).toBe(cardVersion({ ...base, reactions: [{ emoji: "thumbs_up", count: 1, reacted: true, names: [], more: 0 }] }));
    expect(cardVersion(base)).not.toBe(cardVersion({ ...base, updatedAt: "2026-12-06T10:00:00.000Z" }));
    expect(cardVersion(base)).not.toBe(cardVersion({ ...base, blocks: [{ type: "header", text: "Done" }] as never }));
  });

  test("the actions block is a known block (a card of buttons only still draws as a card)", () => {
    expect(KNOWN_BLOCK_TYPES.has("actions")).toBe(true);
    expect(hasKnownBlock([{ type: "actions" }])).toBe(true);
  });
});

describe("card clicks: sending → sent → the bot's update or 10 s (D1570)", () => {
  test("the wait lasts 10 s", () => expect(CARD_ANSWER_MS).toBe(10_000));

  test("start, sent, then a new card version ends the wait", () => {
    const clicks = new CardClicks(50);
    let renders = 0;
    clicks.subscribe(() => { renders += 1; });
    clicks.start("m1", "approve", "v1");
    expect(clickNote(clicks.get("m1"))).toEqual({ text: "Sending…", tone: "wait" });
    expect(isWaiting(clicks.get("m1"))).toBe(true);
    clicks.sent("m1", "Deploy Bot");
    expect(clickNote(clicks.get("m1"))).toEqual({ text: "Sent to Deploy Bot…", tone: "wait" });
    expect(clicks.seen("m1", "v1")).toBe(false);
    expect(clicks.seen("m1", "v2")).toBe(true);
    expect(clicks.get("m1")).toBeNull();
    expect(renders).toBe(3);
    clicks.reset();
  });

  test("no answer: after the wait the buttons work again with “No answer yet. Try again?”", async () => {
    const clicks = new CardClicks(30);
    clicks.start("m1", "approve", "v1");
    clicks.sent("m1", "Deploy Bot");
    await Bun.sleep(60);
    expect(clicks.get("m1")).toEqual({ phase: "timeout", baseline: "v1" });
    expect(isWaiting(clicks.get("m1"))).toBe(false);
    expect(clickNote(clicks.get("m1"))?.text).toBe("No answer yet. Try again?");
  });

  test("the bot answering before the click's own answer: the late “sent” changes nothing", () => {
    const clicks = new CardClicks(30);
    clicks.start("m1", "approve", "v1");
    expect(clicks.seen("m1", "v2")).toBe(true);
    clicks.sent("m1", "Deploy Bot");
    expect(clicks.get("m1")).toBeNull();
  });

  test("a refusal is said and the buttons work again; a later card version clears it (review MSG-D B6)", () => {
    const clicks = new CardClicks(30);
    clicks.start("m1", "approve", "v1");
    clicks.failed("m1", "This button no longer works.");
    expect(isWaiting(clicks.get("m1"))).toBe(false);
    expect(clickNote(clicks.get("m1"))).toEqual({ text: "This button no longer works.", tone: "error" });
    expect(clicks.seen("m1", "v1")).toBe(false);
    expect(clicks.seen("m1", "v2")).toBe(true);
    expect(clicks.get("m1")).toBeNull();
  });

  test("refusals in words", () => {
    expect(clickErrorText(404, "NOT_FOUND", null)).toBe("This button no longer works.");
    expect(clickErrorText(403, "CHANNEL_ARCHIVED", null)).toMatch(/archived/);
    expect(clickErrorText(429, "RATE_LIMITED", 7)).toBe("Too many clicks. Try again in 7 seconds.");
    expect(clickErrorText(429, "RATE_LIMITED", 1)).toBe("Too many clicks. Try again in 1 second.");
    expect(clickErrorText(429, "RATE_LIMITED", null)).toBe("Too many clicks. Try again in a moment.");
    expect(clickErrorText(null, null, null, true)).toBe("You appear to be offline.");
    expect(clickErrorText(null, null, null, false)).toMatch(/Couldn't reach Nook/);
    expect(clickErrorText(502, null, null)).toMatch(/did not answer/);
  });
});

describe("the outgoing banner (D1575)", () => {
  test("one host, two hosts, more", () => {
    expect(outgoingBannerText([])).toBeNull();
    expect(outgoingBannerText(["hooks.example.com"])).toBe("Messages here are sent to hooks.example.com.");
    expect(outgoingBannerText(["a.example", "b.example"])).toBe("Messages here are sent to a.example and b.example.");
    expect(outgoingBannerText(["a.example", "b.example", "c.example"])).toBe("Messages here are sent to 3 services.");
    expect(hostList(["a", "b", "c"])).toBe("a, b and c");
  });

  test("under the header in private and (MSG-F, D1598) public channels; DMs never", () => {
    expect(showsOutgoingBanner({ kind: "private", outgoing: { hosts: ["a.example"] } })).toBe(true);
    expect(showsOutgoingBanner({ kind: "public", outgoing: { hosts: ["a.example"] } })).toBe(true);
    expect(showsOutgoingBanner({ kind: "group_dm", outgoing: { hosts: ["a.example"] } })).toBe(false);
    expect(showsOutgoingBanner({ kind: "dm", outgoing: { hosts: ["a.example"] } })).toBe(false);
    expect(showsOutgoingBanner({ kind: "private", outgoing: { hosts: [] } })).toBe(false);
    expect(showsOutgoingBanner({ kind: "private" })).toBe(false);
  });
});

describe("Integrations words and checks (D1574, D1575)", () => {
  const hook = (extra: Record<string, unknown> = {}) => ({ direction: "outgoing" as const, active: true, paused: false, pauseReason: null, failureStreak: 0, ...extra });
  const on = { incoming: true, outgoing: true };
  test("state labels from WebhookView", () => {
    expect(webhookStateLabel(hook(), on)).toEqual({ text: "Active", tone: "ok" });
    expect(webhookStateLabel(hook({ paused: true, pauseReason: "manual" }), on).text).toBe("Paused by you");
    expect(webhookStateLabel(hook({ direction: "incoming", paused: true, pauseReason: "manual" }), on).text).toBe("Paused");
    expect(webhookStateLabel(hook({ paused: true, pauseReason: "failures", failureStreak: 20 }), on).text).toBe("Paused after failures (20)");
    expect(webhookStateLabel(hook({ paused: true, pauseReason: "gone" }), on).text).toMatch(/410/);
    expect(webhookStateLabel(hook({ active: false }), on).text).toMatch(/creator's account is blocked/);
    expect(webhookStateLabel(hook({ paused: true, pauseReason: "manual" }), { incoming: true, outgoing: false }).text).toBe("Off for this workspace");
  });

  test("summaries: members see what leaves; managers see counts", () => {
    expect(membersSummary([])).toBe("Nothing sends this channel's messages to other services.");
    expect(membersSummary(["hooks.example.com"])).toBe("Messages here are sent to hooks.example.com.");
    expect(managersSummary([], [])).toBe("No webhooks yet.");
    expect(managersSummary([{ direction: "incoming" }, { direction: "outgoing" }], ["hooks.example.com"])).toBe("1 incoming webhook · sends to hooks.example.com");
    expect(managersSummary([{ direction: "outgoing" }], ["hooks.example.com"])).toBe("Sends to hooks.example.com");
    expect(managersSummary([{ direction: "outgoing" }, { direction: "outgoing" }], [])).toBe("2 outgoing webhooks");
    expect(managersSummary([{ direction: "outgoing" }], ["a", "b", "c"])).toBe("Sends to 3 services");
  });

  test("switch-off lines; the URL prefix; the curl example; reauth codes", () => {
    expect(switchOffText("outgoing", false)).toBe("Outgoing webhooks are switched off for this workspace. An admin can switch them on in Settings → Workspace.");
    expect(switchOffText("incoming", true)).toMatch(/^Incoming webhooks are switched off.*You can switch them on/);
    expect(incomingPrefixLabel("ab12cd34")).toBe("…/hooks/ab12cd34…");
    expect(curlExample("https://nook.example/api/public/messages/hooks/T")).toContain(`'{"text": "Hello"}'`);
    expect(isReauthCode("REAUTH_FAILED") && isReauthCode("GOOGLE_REAUTH_REQUIRED") && isReauthCode("REAUTH_UNAVAILABLE")).toBe(true);
    expect(isReauthCode("URL_REFUSED")).toBe(false);
  });

  test("the destination as typed", () => {
    expect(checkDestination("")).toEqual({ host: null, problem: "Enter the address to send to." });
    expect(checkDestination("hooks.example.com").problem).toMatch(/full address/);
    expect(checkDestination("ftp://files.example.com/x").problem).toMatch(/https:\/\//);
    expect(checkDestination("https://user:pw@hooks.example.com").problem).toMatch(/name and password/);
    expect(checkDestination("https://Hooks.Example.com/nook")).toEqual({ host: "hooks.example.com", problem: null });
    expect(checkDestination(`https://a.example/${"x".repeat(2100)}`).problem).toMatch(/too long/);
  });

  test("words chips: lower case, unique, comma-separated, at most 10 of 50 characters", () => {
    expect(addWords([], "Deploy, incident,deploy")).toEqual({ words: ["deploy", "incident"], problem: null });
    expect(addWords(["a"], "x".repeat(51)).problem).toMatch(/50 characters/);
    const full = Array.from({ length: WORDS_MAX }, (_, index) => `w${index}`);
    expect(addWords(full, "one more")).toEqual({ words: full, problem: "At most 10 words." });
  });

  test("delivery statuses in plain words (review MSG-D B1, B2): sent, queued, waiting to retry, behind the breaker, paused, not sent, gave up", () => {
    const now = Date.parse("2026-12-06T10:00:00.000Z");
    const row = (extra: Record<string, unknown>) => ({ status: "queued", attempts: 0, lastStatus: null, errorCode: null, nextAt: null, ...extra }) as Parameters<typeof deliveryStatusLabel>[0];
    expect(deliveryStatusLabel(row({ status: "sent", attempts: 1, lastStatus: 200 }), now)).toEqual({ text: "Sent (answer 200)", tone: "ok" });
    expect(deliveryStatusLabel(row({}), now)).toEqual({ text: "Queued", tone: "wait" });
    expect(deliveryStatusLabel(row({ attempts: 1, lastStatus: 500, nextAt: "2026-12-06T10:09:00.000Z" }), now).text).toBe("Waiting to retry (attempt 2, next in 9 min) · last answer 500");
    expect(deliveryStatusLabel(row({ attempts: 1, lastStatus: 500, nextAt: "2026-12-06T09:59:00.000Z" }), now).text).toBe("Waiting to retry (attempt 2, now) · last answer 500");
    expect(deliveryStatusLabel(row({}), now, { paused: false, failureStreak: 3 }).text).toBe("Waiting for an earlier delivery");
    expect(deliveryStatusLabel(row({}), now, { paused: false, failureStreak: 2 }).text).toBe("Queued");
    expect(deliveryStatusLabel(row({ attempts: 1, lastStatus: 500 }), now, true).text).toBe("Waiting: the webhook is paused · last answer 500");
    expect(deliveryStatusLabel(row({}), now, { paused: true, failureStreak: 0 }).text).toBe("Waiting: the webhook is paused");
    expect(deliveryStatusLabel(row({ status: "failed", attempts: 0, errorCode: "message_deleted" }), now)).toEqual({ text: "Not sent: the message was deleted", tone: "error" });
    expect(deliveryStatusLabel(row({ status: "failed", attempts: 0, errorCode: "superseded" }), now).text).toBe("Not sent: the message was edited");
    expect(deliveryStatusLabel(row({ status: "failed", attempts: 1, errorCode: "revoked" }), now).text).toBe("Not sent: the webhook was removed");
    expect(deliveryStatusLabel(row({ status: "failed", attempts: 1, lastStatus: 404, errorCode: "http_404" }), now).text).toBe("Refused (answer 404)");
    expect(deliveryStatusLabel(row({ status: "dead", attempts: 6, lastStatus: 500 }), now)).toEqual({ text: "Gave up after 6 attempts (last answer 500)", tone: "error" });
    expect(deliveryStatusLabel(row({ status: "dead", attempts: 6, errorCode: "TIMEOUT" }), now).text).toBe("Gave up after 6 attempts (last: timed out)");
    expect(deliveryStatusLabel(row({ status: "failed", attempts: 1, errorCode: "timeout" }), now).text).toBe("Failed (timed out)");
    expect(deliveryWaits(row({ attempts: 1, nextAt: "2026-12-06T10:09:00.000Z" }), now)).toBe(true);
    expect(deliveryWaits(row({ status: "sent", attempts: 1 }), now)).toBe(false);
    expect(untilLabel("2026-12-06T10:00:40.000Z", now)).toBe("40 s");
    expect(untilLabel("2026-12-06T12:00:00.000Z", now)).toBe("2 h");
  });

  test("management refusals in words", () => {
    expect(webhookErrorText("REAUTH_FAILED", 401, "x")).toBe("That password or code is not right. Try again.");
    expect(webhookErrorText("TOO_MANY_WEBHOOKS", 409, "x")).toMatch(/at most 10/);
    expect(webhookErrorText("URL_REFUSED", 400, "This address is inside your network.")).toBe("This address is inside your network.");
    // Review MSG-D B3: by reason; an older server's words naming configuration are never shown.
    expect(webhookErrorText("URL_REFUSED", 400, "x", null, "not_https")).toBe("Use an https:// address.");
    expect(webhookErrorText("URL_REFUSED", 400, "x", null, "this_instance")).toBe("This address points at this Nook.");
    expect(webhookErrorText("URL_REFUSED", 400, "list it in MESSAGES_WEBHOOK_ALLOWED_HOSTS")).toBe("That address can't be used.");
    // Review MSG-D B2: DELIVERY_EXPIRED by reason.
    expect(webhookErrorText("DELIVERY_EXPIRED", 409, "x", null, "too_old")).toBe("Not sent again: it is older than 7 days.");
    expect(webhookErrorText("DELIVERY_EXPIRED", 409, "x", null, "message_deleted")).toBe("Not sent again: the message was deleted.");
    expect(webhookErrorText("DELIVERY_EXPIRED", 409, "x", null, "url_changed")).toBe("Not sent again: the address changed since.");
    expect(webhookErrorText("DELIVERY_EXPIRED", 409, "x")).toBe("This delivery can no longer be sent again.");
    expect(webhookErrorText("WEBHOOKS_OFF", 403, "x")).toMatch(/switched this kind of webhook off/);
    expect(webhookErrorText("RATE_LIMITED", 429, "x", 12)).toBe("Too many tries. Try again in 12 seconds.");
    expect(webhookErrorText(null, 404, "Not found")).toBe("This webhook is no longer available.");
    expect(webhookErrorText(null, null, null)).toMatch(/Couldn't reach Nook/);
  });

  test("Settings → Workspace overview lines: private channels are a count, never named (D73)", () => {
    expect(webhookCountsLine({ incoming: 0, outgoing: 0 })).toBe("No webhooks in use yet.");
    expect(webhookCountsLine({ incoming: 2, outgoing: 1 })).toBe("2 incoming and 1 outgoing webhooks in use.");
    expect(privateWebhooksLine({ counts: { incoming: 2, outgoing: 1 }, public: [{}] })).toBe("And 2 in private channels.");
    expect(privateWebhooksLine({ counts: { incoming: 1, outgoing: 0 }, public: [] })).toBe("It is in private channels, which are not listed here.");
    expect(privateWebhooksLine({ counts: { incoming: 1, outgoing: 0 }, public: [{}] })).toBeNull();
  });
});

describe("bots in DMs (D1573)", () => {
  const ASHA: MessageAuthor = { id: "00000000-0000-4000-8000-000000000009", name: "Asha Rao", avatarUrl: null, kind: "person" };
  test("choosing a bot takes the people out, and a person takes the bot out, saying so", () => {
    expect(chooseWithBots([], BOT)).toEqual({ chosen: [BOT], note: null });
    expect(chooseWithBots([PRIYA], BOT)).toEqual({ chosen: [BOT], note: "A conversation with a bot is one-to-one, so Priya Patel was taken out." });
    expect(chooseWithBots([PRIYA, ASHA], BOT).note).toBe("A conversation with a bot is one-to-one, so Priya Patel and Asha Rao were taken out.");
    expect(chooseWithBots([BOT], PRIYA)).toEqual({ chosen: [PRIYA], note: "Deploy Bot was taken out: a conversation with a bot is one-to-one." });
    expect(chooseWithBots([PRIYA], ASHA)).toEqual({ chosen: [PRIYA, ASHA], note: null });
    expect(chooseWithBots([BOT], BOT)).toEqual({ chosen: [BOT], note: null });
    expect(pickerHint([BOT])).toBe("A conversation with a bot. Enter with an empty search opens it.");
  });

  test("a DM with a bot: the bot, the intro, the placeholder with its whole name", () => {
    const dm = { kind: "dm" as const, name: "", people: [ME, BOT] };
    expect(dmBot(dm, ME.id)).toEqual(BOT);
    expect(dmBot({ kind: "dm" as const, people: [ME, PRIYA] }, ME.id)).toBeNull();
    expect(dmBot({ kind: "group_dm" as const, people: [ME, BOT, PRIYA] }, ME.id)).toBeNull();
    expect(dmIntroText(dm, ME.id)).toEqual({ title: "Deploy Bot", text: "This is your conversation with Deploy Bot. It can read what you write here." });
    expect(composerPlaceholder(dm, ME.id)).toBe("Message Deploy Bot");
    expect(composerPlaceholder({ kind: "dm" as const, name: "", people: [ME, PRIYA] }, ME.id)).toBe("Message Priya");
  });
});

describe("webhook-authored messages (D1574)", () => {
  const hookAuthor = (name: string, emoji: string | null = null): MessageAuthor => ({ id: "01a24ca8-0000-7000-8000-00000000000a", name, avatarUrl: null, kind: "webhook", addedBy: { id: ME.id, name: ME.name }, emoji });
  test("the dropped-parts line", () => {
    expect(droppedText(1)).toBe("1 part of this message could not be shown.");
    expect(droppedText(2)).toBe("2 parts of this message could not be shown.");
  });

  test("a `username` override starts a full row: the name it posted under is never hidden in a compact one", () => {
    const items = timelineItems([
      message(1, { author: hookAuthor("Grafana alerts") }),
      message(2, { author: hookAuthor("Grafana alerts") }),
      message(3, { author: hookAuthor("Priya Patel") }),
      message(4, { author: hookAuthor("Priya Patel", ":robot_face:") })
    ], [], { newLineSeq: null }).filter((item) => item.type === "message") as Array<{ compact: boolean }>;
    expect(items.map((item) => item.compact)).toEqual([false, true, false, false]);
  });
});
