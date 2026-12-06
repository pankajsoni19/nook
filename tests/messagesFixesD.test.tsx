import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, mountMessages, typeInto, useMessagesHarnessCleanup, type FakeData } from "./support/messagesHarness";
import { BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelView, ChannelYou, MessageAuthor, MessageView } from "../shared/messages";
import type { ChannelWebhooksResponse, DeliveryView, WebhookView } from "../shared/messageWebhooks";
import type { MessageBlock } from "../shared/messageBlocks";
import { CardClicks, choiceLine, newerCard } from "../src/messages/cardClicksModel";
import { viewCardBlocked } from "../src/messages/cardActionsModel";
import { matchRank, pickerList, PICKER_BOTS_SHOWN } from "../src/messages/dmModel";
import { copyText } from "../src/messages/webhookModel";
import { messagesRoute, parseMessagesSegments, routeSegments } from "../src/messages/routeModel";

/**
 * The MSG-D fix round, client side (docs/plan/MESSAGES.md §9, D1577, D1578): Allow @channel through
 * "Confirm it's you" (A1), Retry now and the breaker's words (B1), Send again's busy guard (B2), the
 * bell row's Integrations route (B4), card clicks (B6: "You chose", stale notes, the sending limit,
 * keys, the 404 refetch, focus), bots first in New message (B7), the channel name opening details
 * (B8), Integrations reloading on every channel.updated (B9), and the shown-once close check, copy on
 * an insecure origin, and the re-auth focus (C).
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();
afterEach(() => { Reflect.deleteProperty(document, "visibilityState"); });

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const MSGD_YOU: Partial<ChannelYou> = { notify: "mentions", notifyIsDefault: true, muted: false, starred: false, canAttach: true, canPin: true, canArchive: true, canDelete: true, canConvertTo: [] };
const approval: MessageBlock[] = [
  { type: "header", text: "Deploy v1 to production?" },
  { type: "actions", elements: [{ type: "button", text: "Approve", actionId: "approve", value: "v1", style: "primary" }, { type: "button", text: "Reject", actionId: "reject", value: "v1", style: "danger" }] }
];
const card = (seq: number, blocks: MessageBlock[] = approval, extra: Partial<MessageView> = {}) => message(seq, { author: BOT, via: "deploys", markdown: "", text: "Deploy v1?", blocks, updatedAt: null, droppedParts: 0, ...extra } as Partial<MessageView>);
const hook = (extra: Partial<WebhookView>): WebhookView => ({
  id: "01a24ca8-1111-7000-8000-000000000001", channelId: CHANNEL_ID, direction: "incoming", name: "Grafana alerts", createdBy: { id: ME.id, name: ME.name }, createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z", lastUsedAt: null, paused: false, pauseReason: null, active: true, tokenPrefix: "ab12cd34", allowChannelMention: false, url: null, host: null, events: [], words: [], failureStreak: 0, ...extra
});
const OUT = hook({ id: "01a24ca8-1111-7000-8000-000000000002", direction: "outgoing", name: "Pager relay", tokenPrefix: null, url: "https://hooks.example.com/nook", host: "hooks.example.com", events: ["message.created"] });
const listing = (extra: Partial<ChannelWebhooksResponse> = {}): ChannelWebhooksResponse => ({ webhooks: [hook({}), OUT], canManage: true, switches: { incoming: true, outgoing: true }, outgoing: { hosts: ["hooks.example.com"] }, ...extra });

function data(extra: Partial<FakeData> = {}, messages: MessageView[] = [card(1), message(2, { markdown: "Latest from Priya" })], viewExtra: Partial<ChannelView> = {}): FakeData {
  return {
    channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 })],
    views: [channelView({ archivedAt: null, outgoing: { hosts: [] }, ...viewExtra }, { ...MSGD_YOU })],
    messages: { [CHANNEL_ID]: messages },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    ...extra
  };
}
async function open(fake = data(), options: { phone?: boolean; path?: string[]; role?: "admin" | "member" } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => q(`${ACTIVE} .msg-row`) || q(".msg-intro"));
  return { view, server, env };
}
type View = Awaited<ReturnType<typeof open>>["view"];
const frame = (type: string, payload: unknown) => act(async () => { FakeEventSource.last!.emit(type, payload); });
const dialog = () => q(".msg-hook-dialog");
async function details(view: View) {
  await view.click(q(`${ACTIVE} .msg-members-button`)!);
  return view.waitFor(() => q(".msg-integrations .msg-hook-summary") ? q(".msg-integrations") : null);
}
async function menu(view: View, name: string, label: string) {
  const row = qa(".msg-hook-row").find((item) => item.querySelector(".msg-hook-name")?.textContent === name)!;
  await view.click(row.querySelector(".msg-hook-menu button")!);
  const item = qa(".ui-menu-item").find((element) => element.textContent?.includes(label));
  if (!item) throw new Error(`no ${label}`);
  await view.click(item);
}
const cardButtons = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(".msg-card-actions .msg-card-button")];
const buttonNamed = (row: HTMLElement, label: string) => cardButtons(row).find((element) => element.textContent?.trim() === label)!;
const webhooksData = (webhooks = listing()): Partial<FakeData> => ({ d: { webhooks } });

describe("A1: Allow @channel asks “Confirm it's you”; Stop allowing does not", () => {
  test("ON: tried without proof, the 401 opens the step silently (no wrong-password words); the password sends it. OFF: a plain PATCH", async () => {
    const { view, server } = await open(data(webhooksData()));
    server.override("PATCH", /^\/messages\/webhooks\/[^/]+$/, (_m, call) => call.body.allowChannelMention === true && !call.body.password
      ? answer(401, { error: "Invalid password", code: "REAUTH_FAILED" })
      : { webhook: hook({ allowChannelMention: call.body.allowChannelMention }) });
    await details(view);
    await menu(view, "Grafana alerts", "Allow @channel");
    await view.waitFor(() => dialog()?.querySelector("input[name=password]"));
    expect(dialog()!.textContent).toContain("Allow Grafana alerts to use @channel?");
    expect(dialog()!.textContent).not.toContain("not right");
    expect(q(".msg-hook-note-error")).toBeNull();
    expect(server.callsTo("PATCH", /\/webhooks\//)[0]!.body).toEqual({ allowChannelMention: true });
    await typeInto(dialog()!.querySelector<HTMLInputElement>("input[name=password]")!, "pw");
    await view.click(view.button("Allow @channel", dialog()!)!);
    await view.waitFor(() => server.callsTo("PATCH", /\/webhooks\//).some((call) => call.body.password === "pw" && call.body.allowChannelMention === true));
    await view.waitFor(() => !dialog() && q(".msg-integrations"));
    // OFF: no step.
    server.clearOverrides();
    server.override("GET", /\/webhooks$/, () => listing({ webhooks: [hook({ allowChannelMention: true }), OUT] }));
    server.override("PATCH", /^\/messages\/webhooks\/[^/]+$/, (_m, call) => ({ webhook: hook({ allowChannelMention: call.body.allowChannelMention }) }));
    await act(async () => { await frame("channel.updated", { type: "channel.updated", channelId: CHANNEL_ID }); });
    await view.waitFor(() => qa(".msg-hook-meta")[0]?.textContent?.includes("may use @channel"));
    await menu(view, "Grafana alerts", "Stop allowing @channel");
    await view.waitFor(() => server.callsTo("PATCH", /\/webhooks\//).some((call) => call.body.allowChannelMention === false));
    expect(server.callsTo("PATCH", /\/webhooks\//).at(-1)!.body).toEqual({ allowChannelMention: false });
    expect(dialog()).toBeNull();
    await view.waitFor(() => q(".msg-hook-note")?.textContent === "It can no longer notify everyone.");
  });

  test("a wrong password says so and puts focus back in the password field", async () => {
    const { view, server } = await open(data(webhooksData()));
    server.override("PATCH", /^\/messages\/webhooks\/[^/]+$/, () => answer(401, { error: "Invalid password", code: "REAUTH_FAILED" }));
    await details(view);
    await menu(view, "Grafana alerts", "Allow @channel");
    const field = await view.waitFor(() => dialog()?.querySelector<HTMLInputElement>("input[name=password]") ?? null);
    await typeInto(field, "wrong");
    await view.click(view.button("Allow @channel", dialog()!)!);
    await view.waitFor(() => dialog()?.textContent?.includes("That password or code is not right. Try again."));
    await view.waitFor(() => document.activeElement === dialog()!.querySelector("input[name=password]"));
  });
});

describe("B1, B2: Retry now, the breaker's words, one Send again and one Send test at a time", () => {
  test("a webhook behind the breaker says so with Retry now (POST /retry); the log offers it too", async () => {
    const delivery = (id: number, extra: Partial<DeliveryView>): DeliveryView => ({ id: `01a24ca8-2222-7000-8000-${String(id).padStart(12, "0")}`, type: "message.created", status: "queued", attempts: 0, lastStatus: null, errorCode: null, createdAt: "2026-12-06T10:00:00.000Z", sentAt: null, nextAt: null, canResend: false, ...extra });
    const stuck = { ...OUT, failureStreak: 3 };
    const { view, server } = await open(data(webhooksData(listing({ webhooks: [hook({}), stuck] }))));
    server.override("POST", /\/retry$/, () => ({ due: 4 }));
    server.override("GET", /\/deliveries(\?.*)?$/, () => ({ deliveries: [delivery(2, {}), delivery(1, { attempts: 3, lastStatus: 500, nextAt: new Date(Date.now() + 540_000).toISOString() })], nextCursor: null }));
    await details(view);
    const row = qa(".msg-hook-row").find((item) => item.textContent?.includes("Pager relay"))!;
    expect(row.querySelector(".msg-hook-note-error")?.textContent).toContain("The last 3 deliveries failed: new ones wait for the next retry.");
    await view.click(view.button("Retry now", row)!);
    await view.waitFor(() => server.callsTo("POST", /\/retry$/).length === 1);
    expect(server.callsTo("POST", /\/retry$/)[0]!.path).toBe(`/messages/webhooks/${OUT.id}/retry`);
    await menu(view, "Pager relay", "Delivery log");
    await view.waitFor(() => qa(".msg-hook-log-row").length === 2);
    expect(qa(".msg-hook-log-status").map((element) => element.textContent)).toEqual(["Waiting for an earlier delivery", "Waiting to retry (attempt 4, next in 9 min) · last answer 500"]);
    await view.click(view.button("Retry now", q(".msg-hook-log-waiting")!)!);
    await view.waitFor(() => server.callsTo("POST", /\/retry$/).length === 2);
  });

  test("Send again and Send test: a double click sends once", async () => {
    const sent: DeliveryView = { id: "01a24ca8-2222-7000-8000-000000000001", type: "message.created", status: "sent", attempts: 1, lastStatus: 200, errorCode: null, createdAt: "2026-12-06T10:00:00.000Z", sentAt: "2026-12-06T10:00:01.000Z", nextAt: null, canResend: true };
    const { view, server } = await open(data(webhooksData()));
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    server.override("GET", /\/deliveries(\?.*)?$/, () => ({ deliveries: [sent], nextCursor: null }));
    server.override("POST", /\/resend$/, async () => { await slow; return { delivery: { ...sent, id: "01a24ca8-2222-7000-8000-000000000009", status: "queued", attempts: 0, canResend: false } }; });
    server.override("POST", /\/test$/, async () => { await slow; return { delivery: { ...sent, type: "ping", status: "queued" } }; });
    await details(view);
    await menu(view, "Pager relay", "Send test");
    // While the first is on its way the item is off, so a second click sends nothing.
    const relay = qa(".msg-hook-row").find((item) => item.querySelector(".msg-hook-name")?.textContent === "Pager relay")!;
    await view.click(relay.querySelector(".msg-hook-menu button")!);
    const again1 = qa(".ui-menu-item").find((element) => element.textContent?.includes("Send test")) as HTMLButtonElement;
    expect(again1.disabled).toBe(true);
    await view.click(again1);
    await view.click(relay.querySelector(".msg-hook-menu button")!);
    expect(server.callsTo("POST", /\/test$/)).toHaveLength(1);
    await menu(view, "Pager relay", "Delivery log");
    const again = await view.waitFor(() => q(".msg-hook-resend"));
    expect(q(".msg-hook-log-sent")?.textContent).toMatch(/^Sent at /);
    await view.click(again);
    await view.click(again);
    expect(server.callsTo("POST", /\/resend$/)).toHaveLength(1);
    await act(async () => { release(); });
  });
});

describe("B4: a webhook's bell row opens the channel's details at Integrations", () => {
  test("the route parses and formats; the row is highlighted; Back closes the sheet and leaves the channel", async () => {
    expect(parseMessagesSegments([SEGMENT, "integrations", OUT.id])).toEqual([SEGMENT, "integrations", OUT.id]);
    expect(parseMessagesSegments([SEGMENT, "integrations", "nope"])).toEqual([SEGMENT]);
    const route = messagesRoute([SEGMENT, "integrations", OUT.id]);
    expect(route).toMatchObject({ view: "channel", panel: "integrations", webhookId: OUT.id });
    expect(routeSegments(route)).toEqual([SEGMENT, "integrations", OUT.id]);
    const { view } = await open(data(webhooksData()), { path: [SEGMENT, "integrations", OUT.id] });
    await view.waitFor(() => q(".msg-integrations .msg-hook-summary"));
    const row = await view.waitFor(() => q(".msg-hook-row.msg-hook-flash"));
    expect(row.textContent).toContain("Pager relay");
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await browser(view, "back");
    expect(q(".msg-details")).toBeNull();
    expect(q(ACTIVE)).not.toBeNull();
  });
});

describe("B6: card clicks", () => {
  test("the clicker sees “You chose Reject · time” after the bot's update; a new person in the tab does not", async () => {
    const { view } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => row.querySelector(".msg-card-action-note")?.textContent === "Sent to Deploy Bot…");
    expect(row.querySelector(".msg-card-choice")).toBeNull();
    const updated = card(1, [{ type: "header", text: "Rejected" }, { type: "status", tone: "danger", label: "Rejected" }], { updatedAt: new Date().toISOString() });
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: messageId(1), message: updated });
    const fresh = await view.waitFor(() => rowWith("Rejected")?.querySelector(".msg-card-choice") ? rowWith("Rejected") : null);
    expect(fresh.querySelector(".msg-card-choice")!.textContent).toMatch(/^You chose Reject · \d{1,2}:\d{2}/);
    const { cardClicks } = await import("../src/messages/CardActions");
    await act(async () => { cardClicks.forUser("someone-else"); });
    await view.waitFor(() => !fresh.querySelector(".msg-card-choice"));
  });

  test("a 404 (the card was replaced) fetches the message again; Escape and Alt+↓ are not swallowed by a focused button", async () => {
    const { view, server } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    server.override("POST", /\/actions$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    const before = server.callsTo("GET", new RegExp(`/messages/messages/${messageId(1)}$`)).length;
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => server.callsTo("GET", new RegExp(`/messages/messages/${messageId(1)}$`)).length > before);
    const button = buttonNamed(row, "Approve");
    let reached: string[] = [];
    const listener = (event: KeyboardEvent) => { reached.push(event.key); };
    document.addEventListener("keydown", listener);
    try {
      for (const init of [{ key: "Escape" }, { key: "ArrowDown", altKey: true }, { key: "Enter" }]) {
        await act(async () => { button.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true })); });
      }
    } finally {
      document.removeEventListener("keydown", listener);
    }
    expect(reached).toEqual(["Escape", "ArrowDown"]);
    reached = [];
  });

  test("the model: a hung request gives up; a note clears on a later card; an older copy never ends a newer wait", async () => {
    const clicks = new CardClicks(1_000, 30);
    clicks.start("m1", "approve", "2026-12-06T10:00:00Z|x", "Approve");
    await Bun.sleep(60);
    expect(clicks.get("m1")).toMatchObject({ phase: "error", text: "Nook did not answer. Try again." });
    clicks.start("m2", "approve", "2026-12-06T10:00:00Z|x", "Approve");
    clicks.sent("m2", "Bot", Date.parse("2026-12-06T13:45:00"));
    expect(clicks.seen("m2", "2026-12-06T09:00:00Z|old")).toBe(false);
    expect(clicks.get("m2")?.phase).toBe("sent");
    expect(clicks.seen("m2", "2026-12-06T10:05:00Z|new")).toBe(true);
    expect(choiceLine(clicks.choice("m2")!, "en-GB")).toBe("You chose Approve · 13:45");
    expect(newerCard("|a", "|b")).toBe(true);
    expect(newerCard("2026-01-01|a", "2026-01-02|a")).toBe(false);
    clicks.forUser("u1");
    expect(clicks.choice("m2")).toBeNull();
    clicks.reset();
  });

  test("the Threads view: a channel not in your list has its card buttons off, with the reason", () => {
    const listed = [{ id: "c1" }];
    expect(viewCardBlocked({ id: "c1", kind: "public" }, listed)).toBeNull();
    expect(viewCardBlocked({ id: "c2", kind: "private" }, listed)).toMatch(/archived or you are not in it/);
    expect(viewCardBlocked({ id: "d1", kind: "dm" }, listed)).toBeNull();
    expect(viewCardBlocked(null, listed)).toBeNull();
  });

  test("focus on a replaced card's button moves to the new card's first button, not the page", async () => {
    const { view } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    buttonNamed(row, "Reject").focus();
    expect(document.activeElement?.textContent?.trim()).toBe("Reject");
    const updated = card(1, [{ type: "header", text: "Again?" }, { type: "actions", elements: [{ type: "button", text: "Retry", actionId: "retry", value: "1" }] }], { updatedAt: new Date().toISOString() });
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: messageId(1), message: updated });
    await view.waitFor(() => rowWith("Again?")?.querySelector(".msg-card-actions"));
    await view.waitFor(() => document.activeElement?.textContent?.trim() === "Retry" || document.activeElement?.classList.contains("msg-card"));
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("B7: bots first in New message", () => {
  const person = (id: number, name: string): MessageAuthor => ({ id: `p${id}`, name, avatarUrl: null, kind: "person" });
  const bot = (id: number, name: string): MessageAuthor => ({ id: `b${id}`, name, avatarUrl: null, kind: "integration" });
  test("nothing typed: Bots (three, then Show all) before People; typing: one list by match quality", () => {
    const people = [person(1, "Ada Lovelace"), person(2, "Deploy Watcher")];
    const bots = [bot(1, "Deploy Bot"), bot(2, "CI"), bot(3, "Pager"), bot(4, "Sentry")];
    const idle = pickerList(people, bots, "", false);
    expect(idle.groups.map((group) => [group.label, group.items.map((item) => item.name)])).toEqual([["Bots", ["Deploy Bot", "CI", "Pager"]], ["People", ["Ada Lovelace", "Deploy Watcher"]]]);
    expect(idle.hiddenBots).toBe(bots.length - PICKER_BOTS_SHOWN);
    expect(pickerList(people, bots, "", true).groups[0]!.items).toHaveLength(4);
    const typed = pickerList([person(3, "Andy Deploys"), ...people], bots, "deploy", false);
    expect(typed.order.slice(0, 3).map((item) => item.name)).toEqual(["Deploy Watcher", "Deploy Bot", "Andy Deploys"]);
    expect(matchRank("Deploy", "deploy")).toBe(0);
    expect(matchRank("ci-bot", "bot")).toBe(2);
  });
});

describe("B8, B9: the channel name opens details; Integrations reload on every channel.updated", () => {
  test("clicking the name opens the details; a frame that changes nothing shown still reloads the webhooks", async () => {
    const { view, server } = await open(data(webhooksData()));
    await view.click(q(`${ACTIVE} .msg-title-button`)!);
    await view.waitFor(() => q(".msg-integrations .msg-hook-summary"));
    const loads = server.callsTo("GET", /\/webhooks$/).length;
    server.override("GET", /\/webhooks$/, () => listing({ switches: { incoming: true, outgoing: false } }));
    await frame("channel.updated", { type: "channel.updated", channelId: CHANNEL_ID });
    await view.waitFor(() => server.callsTo("GET", /\/webhooks$/).length > loads);
    await view.waitFor(() => q(".msg-hook-off")?.textContent?.includes("Outgoing webhooks are switched off"));
  });
});

describe("C: the shown-once screen", () => {
  test("× without Copy asks “Close without copying?”; Go back keeps it; Close anyway forgets it; Back asks too", async () => {
    const { view, server } = await open(data(webhooksData(listing({ webhooks: [] }))), { phone: true });
    server.override("POST", /^\/messages\/channels\/[^/]+\/webhooks$/, () => answer(201, { webhook: hook({ name: "Sentry" }), url: "https://nook.test/api/public/messages/hooks/ONCE-TOKEN" }));
    await details(view);
    await view.click(view.button("Add incoming webhook")!);
    await typeInto(await view.waitFor(() => dialog()?.querySelector<HTMLInputElement>("input") ?? null), "Sentry");
    await view.click(view.button("Continue", dialog()!)!);
    await view.waitFor(() => q(".msg-hook-secret"));
    expect(q(".msg-hook-code-wrap")?.textContent).toContain("ONCE-TOKEN");
    // Back first: it asks, and the screen stays.
    await browser(view, "back");
    await view.waitFor(() => q(".msg-hook-ask-close"));
    expect(q(".msg-hook-ask-close")!.textContent).toContain("Close without copying? It can't be shown again.");
    expect(q(".msg-hook-secret")).not.toBeNull();
    await view.click(view.button("Go back", dialog()!)!);
    expect(q(".msg-hook-ask-close")).toBeNull();
    // ×: asks again; Close anyway forgets it.
    await view.click(dialog()!.querySelector<HTMLElement>("button[aria-label^='Close']")!);
    await view.waitFor(() => q(".msg-hook-ask-close"));
    await view.click(view.button("Close anyway", dialog()!)!);
    await view.waitFor(() => !q(".msg-hook-secret"));
    expect(document.body.textContent).not.toContain("ONCE-TOKEN");
  });

  test("copy on an insecure origin (no clipboard) selects the text and says how; Copy example copies the curl in one piece", async () => {
    const { view, server, env } = await open(data(webhooksData(listing({ webhooks: [] }))));
    server.override("POST", /^\/messages\/channels\/[^/]+\/webhooks$/, () => answer(201, { webhook: hook({ name: "Sentry" }), url: "https://nook.test/api/public/messages/hooks/ONCE-TOKEN" }));
    await details(view);
    await view.click(view.button("Add incoming webhook")!);
    await typeInto(await view.waitFor(() => dialog()?.querySelector<HTMLInputElement>("input") ?? null), "Sentry");
    await view.click(view.button("Continue", dialog()!)!);
    await view.waitFor(() => q(".msg-hook-secret"));
    await view.click(view.button("Copy example", dialog()!)!);
    await view.waitFor(() => env.copied.length === 1);
    expect(env.copied[0]).toContain("curl -X POST");
    expect(env.copied[0]).toContain("ONCE-TOKEN");
    await view.waitFor(() => q(".msg-hook-copy-status")?.textContent === "Example copied.");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    expect(await copyText("x")).toBe("manual");
    await view.click(view.button("Copy URL", dialog()!)!);
    await view.waitFor(() => /Press (Ctrl|⌘)\+C to copy/.test(q(".msg-hook-copy-status")?.textContent ?? ""));
    expect(q(".msg-hook-copy-status")!.getAttribute("role")).toBe("status");
    // Copied (by hand): closing does not ask.
    await view.click(dialog()!.querySelector<HTMLElement>("button[aria-label^='Close']")!);
    await view.waitFor(() => !q(".msg-hook-secret"));
  });
});
