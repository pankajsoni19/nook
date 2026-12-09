import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { ACCESS, BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelView, ChannelYou, MessageAuthor, MessageView } from "../shared/messages";
import type { ChannelWebhooksResponse, DeliveryView, WebhookView } from "../shared/messageWebhooks";
import type { MessageBlock } from "../shared/messageBlocks";

/**
 * Messages MSG-D UI (docs/plan/MESSAGES.md §9) in happy-dom with the in-memory API: card buttons (click,
 * confirm, pending until the bot's update, refusals, off states, links, copies), webhook-authored
 * messages, channel details → Integrations by role and its dialogs (re-auth, shown once, rotate,
 * revoke, pause, outgoing form, delivery log), the outgoing banner, bots in New message and bot DMs,
 * and Back/Forward over the new dialogs.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();
// A test that pretends the tab is hidden never leaves document.visibilityState as its own property (review MSG-D C).
afterEach(() => { Reflect.deleteProperty(document, "visibilityState"); });

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const MSGD_YOU: Partial<ChannelYou> = { notify: "mentions", notifyIsDefault: true, muted: false, starred: false, canAttach: true, canPin: true, canArchive: true, canDelete: true, canConvertTo: [] };

const approval: MessageBlock[] = [
  { type: "header", text: "Deploy v1 to production?" },
  { type: "actions", elements: [
    { type: "button", text: "Approve", actionId: "approve", value: "v1", style: "primary", confirm: { title: "Deploy v1?", text: "It rolls out now." } },
    { type: "button", text: "Reject", actionId: "reject", value: "v1", style: "danger" },
    { type: "link", text: "Open pipeline", url: "https://ci.example.com/run/1" }
  ] }
];
const card = (seq: number, blocks: MessageBlock[] = approval, extra: Partial<MessageView> = {}) => message(seq, { author: BOT, via: "deploys", markdown: "", text: "Deploy v1?", blocks, updatedAt: null, droppedParts: 0, ...extra } as Partial<MessageView>);
const hookAuthor = (name: string, emoji: string | null = null): MessageAuthor => ({ id: "01a24ca8-0000-7000-8000-00000000000a", name, avatarUrl: null, kind: "webhook", addedBy: { id: PRIYA.id, name: PRIYA.name }, emoji });

function data(you: Partial<ChannelYou> = {}, messages: MessageView[] = [card(1), message(2, { markdown: "Latest from Priya" })], viewExtra: Partial<ChannelView> = {}, extra: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 })],
    views: [channelView({ archivedAt: null, outgoing: { hosts: [] }, ...viewExtra }, { ...MSGD_YOU, ...you })],
    messages: { [CHANNEL_ID]: messages },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    ...extra
  };
}

async function open(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => q(`${ACTIVE} .msg-row`) || q(".msg-dm-intro") || q(".msg-intro"));
  return { view, server, env };
}
const cardButtons = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(".msg-card-actions .msg-card-button")];
const buttonNamed = (row: HTMLElement, label: string) => cardButtons(row).find((element) => element.textContent?.trim() === label)!;
const frame = (type: string, payload: unknown) => act(async () => { FakeEventSource.last!.emit(type, payload); });

// ---------------------------------------------------------------- card buttons

describe("card buttons (D1570)", () => {
  test("buttons and links render as real buttons in tab order after the text; a click posts only the actionId; “Sent to …” until the bot's update, which shows no “(edited)”", async () => {
    const { view, server } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    expect(cardButtons(row).map((element) => element.textContent?.trim())).toEqual(["Approve", "Reject", "Open pipeline"]);
    expect(buttonNamed(row, "Reject").tagName).toBe("BUTTON");
    expect(buttonNamed(row, "Approve").className).toContain("msg-button-primary");
    expect(buttonNamed(row, "Reject").className).toContain("msg-card-danger");
    expect(buttonNamed(row, "Reject").tabIndex).toBe(0);
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => row.querySelector(".msg-card-action-note")?.textContent === "Sent to Deploy Bot…");
    const calls = server.callsTo("POST", /\/actions$/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe(`/messages/messages/${messageId(1)}/actions`);
    expect(calls[0]!.body).toEqual({ actionId: "reject" });
    expect(cardButtons(row).filter((element) => element.tagName === "BUTTON").every((element) => element.getAttribute("aria-disabled") === "true")).toBe(true);
    // A second click while waiting sends nothing.
    await view.click(buttonNamed(row, "Approve"));
    expect(server.callsTo("POST", /\/actions$/)).toHaveLength(1);
    // The bot replaces the card (updatedAt set, editedAt not): the wait ends, no "(edited)".
    const updated = card(1, [{ type: "header", text: "Rejected by Ada" }, { type: "status", tone: "danger", label: "Rejected" }], { updatedAt: new Date().toISOString() });
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: messageId(1), message: updated });
    const fresh = await view.waitFor(() => rowWith("Rejected by Ada"));
    expect(fresh.querySelector(".msg-card-action-note")).toBeNull();
    expect(fresh.querySelector(".msg-edited")).toBeNull();
  });

  test("a button with confirm asks first: Cancel sends nothing, the confirm sends the click", async () => {
    const { view, server } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    await view.click(buttonNamed(row, "Approve"));
    await view.waitFor(() => q(".confirm-dialog, .file-dialog")?.textContent?.includes("It rolls out now."));
    await view.click(view.button("Cancel")!);
    expect(server.callsTo("POST", /\/actions$/)).toHaveLength(0);
    await view.click(buttonNamed(row, "Approve"));
    await view.waitFor(() => view.button("Approve", q(".file-dialog") ?? document.body));
    await view.click(view.button("Approve", q(".file-dialog")!)!);
    await view.waitFor(() => server.callsTo("POST", /\/actions$/).length === 1);
    expect(server.callsTo("POST", /\/actions$/)[0]!.body).toEqual({ actionId: "approve" });
  });

  test("refusals are said under the card: 404, archived, 429 with the wait; the buttons work again", async () => {
    const { view, server } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
    server.override("POST", /\/actions$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => row.querySelector(".msg-card-action-note")?.textContent === "This button no longer works.");
    expect(buttonNamed(row, "Reject").getAttribute("aria-disabled")).toBeNull();
    server.clearOverrides();
    server.override("POST", /\/actions$/, () => answer(429, { error: "Slow down a little.", code: "RATE_LIMITED", retryAfter: 4 }));
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => row.querySelector(".msg-card-action-note")?.textContent === "Too many clicks. Try again in 4 seconds.");
    server.clearOverrides();
    server.override("POST", /\/actions$/, () => answer(403, { error: "Archived", code: "CHANNEL_ARCHIVED" }));
    await view.click(buttonNamed(row, "Reject"));
    await view.waitFor(() => row.querySelector(".msg-card-action-note[role=alert]")?.textContent?.includes("archived"));
  });

  test("off, with the reason on hover and focus: previewing a channel you have not joined, read-only, archived", async () => {
    for (const [you, viewExtra, reason] of [
      [ACCESS.nonMember, {}, "Join the channel to use its buttons."],
      [{ ...ACCESS.member, canPost: false }, {}, "You can read this conversation but not use its buttons."],
      [{ ...ACCESS.owner, canPost: false }, { archivedAt: "2026-12-06T10:00:00.000Z" }, "This conversation is archived, so its buttons no longer work."]
    ] as const) {
      const { view, server } = await open(data(you, undefined, viewExtra), { role: "member" });
      const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-actions") ? rowWith("Deploy v1 to production?") : null);
      const reject = buttonNamed(row, "Reject");
      expect(reject.getAttribute("aria-disabled")).toBe("true");
      expect(reject.getAttribute("title")).toBe(reason);
      expect(document.getElementById(reject.getAttribute("aria-describedby")!)?.textContent).toBe(reason);
      await view.click(reject);
      expect(server.callsTo("POST", /\/actions$/)).toHaveLength(0);
      // The link still opens (it only shows an address).
      expect(buttonNamed(row, "Open pipeline").getAttribute("aria-disabled")).toBeNull();
      await view.unmount();
      const { cleanupMessagesHarness } = await import("./support/messagesHarness");
      cleanupMessagesHarness();
    }
  });

  test("a link button opens the external-link sheet; a click never reaches the row's own handlers", async () => {
    const { view } = await open();
    const row = await view.waitFor(() => rowWith("Deploy v1 to production?")?.querySelector(".msg-card-link") ? rowWith("Deploy v1 to production?") : null);
    // The press goes to the link, never the row's own long press, menu or navigation.
    await act(async () => { row.querySelector(".msg-card-link")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" } as PointerEventInit)); });
    await view.click(row.querySelector(".msg-card-link")!);
    const sheet = await view.waitFor(() => q(".msg-link-sheet"));
    expect(sheet.textContent).toContain("https://ci.example.com/run/1");
    await wait(600);
    expect(q(".msg-action-sheet")).toBeNull();
    expect(location.pathname).toBe(`/messages/${SEGMENT}`);
  });

  test("hostile labels are text; a forward card keeps links and drops buttons", async () => {
    const hostile: MessageBlock[] = [{ type: "actions", elements: [{ type: "button", text: "<img src=x onerror=alert(1)>", actionId: "x" }] }];
    const forward = message(3, { markdown: "Look", forward: { source: { kind: "public", name: "deploys" }, author: { name: "Deploy Bot", kind: "integration" }, createdAt: new Date().toISOString(), markdown: "", text: "Deploy v1?", blocks: approval, mentions: null, files: [] } } as Partial<MessageView>);
    const { view } = await open(data({}, [card(1, hostile), forward]));
    const row = await view.waitFor(() => rowWith("<img src=x onerror=alert(1)>"));
    expect(row.querySelector("img[src=x]")).toBeNull();
    const copy = await view.waitFor(() => q(`${ACTIVE} .msg-forward .msg-card`));
    expect(copy.querySelectorAll("button.msg-card-button")).toHaveLength(0);
    expect(copy.querySelector(".msg-card-link")?.textContent).toContain("Open pipeline");
  });
});

// ---------------------------------------------------------------- webhook-authored messages

describe("webhook-authored messages (D1574)", () => {
  test("its name with the BOT badge (even under a person's name), added by, the emoji picture, the dropped-parts line, no Edit; managers may delete", async () => {
    const messages = [
      message(1, { author: hookAuthor("Grafana alerts", "thumbs_up"), markdown: "Disk at 91%", droppedParts: 2 } as Partial<MessageView>),
      message(2, { author: hookAuthor("Priya Patel"), markdown: "I am totally Priya" } as Partial<MessageView>)
    ];
    const { view } = await open(data({}, messages));
    const first = await view.waitFor(() => rowWith("Disk at 91%"));
    expect(first.querySelector(".msg-bot-badge")?.textContent).toBe("BOT");
    expect(first.querySelector(".msg-author")?.getAttribute("title")).toBe("Incoming webhook · added by Priya Patel");
    expect(first.querySelector(".msg-hook-by")?.textContent).toBe("added by Priya Patel");
    expect(first.querySelector(".msg-webhook-avatar")?.textContent).toBe("👍");
    expect(first.querySelector(".msg-dropped")?.textContent).toBe("2 parts of this message could not be shown.");
    expect(first.getAttribute("aria-label")).toContain("Incoming webhook · added by Priya Patel");
    const second = rowWith("I am totally Priya")!;
    // Same webhook, another shown name: a full row with its own badge (never compact under the first).
    expect(second.className).not.toContain("msg-compact");
    expect(second.querySelector(".msg-bot-badge")?.textContent).toBe("BOT");
    expect(second.querySelector(".msg-webhook-avatar svg")).not.toBeNull();
    expect(second.querySelector('[aria-label="Edit message"]')).toBeNull();
    // A manager (owner) gets Delete in the menu.
    await view.click(second.querySelector(".msg-tool-menu button")!);
    expect(qa(".ui-menu-item").map((item) => item.textContent)).toContain("Delete message…");
  });
});

// ---------------------------------------------------------------- Integrations

const hook = (extra: Partial<WebhookView>): WebhookView => ({
  id: "01a24ca8-1111-7000-8000-000000000001", channelId: CHANNEL_ID, direction: "incoming", name: "Grafana alerts", createdBy: { id: ME.id, name: ME.name }, createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z", lastUsedAt: null, paused: false, pauseReason: null, active: true, tokenPrefix: "ab12cd34", allowChannelMention: false, url: null, host: null, events: [], words: [], failureStreak: 0, ...extra
});
const OUT = hook({ id: "01a24ca8-1111-7000-8000-000000000002", direction: "outgoing", name: "Pager relay", tokenPrefix: null, url: "https://hooks.example.com/nook", host: "hooks.example.com", events: ["message.created"] });
const listing = (extra: Partial<ChannelWebhooksResponse> = {}): ChannelWebhooksResponse => ({ webhooks: [hook({}), OUT], canManage: true, switches: { incoming: true, outgoing: true }, outgoing: { hosts: ["hooks.example.com"] }, ...extra });

async function details(view: Awaited<ReturnType<typeof open>>["view"]) {
  await view.click(q(`${ACTIVE} .msg-members-button`)!);
  return view.waitFor(() => q(".msg-integrations .msg-hook-summary") ? q(".msg-integrations") : null);
}
async function menu(view: Awaited<ReturnType<typeof open>>["view"], name: string, label: string) {
  const row = qa(".msg-hook-row").find((item) => item.querySelector(".msg-hook-name")?.textContent === name)!;
  await view.click(row.querySelector(".msg-hook-menu button")!);
  const item = qa(".ui-menu-item").find((element) => element.textContent?.includes(label));
  if (!item) throw new Error(`no ${label}`);
  await view.click(item);
}
const dialog = () => q(".msg-hook-dialog");
async function password(view: Awaited<ReturnType<typeof open>>["view"], value: string) {
  const input = await view.waitFor(() => q(".msg-hook-dialog input[name=password]") as HTMLInputElement | null);
  await typeInto(input, value);
}
const submit = (view: Awaited<ReturnType<typeof open>>["view"], label: string) => view.click(view.button(label, dialog()!)!);

describe("channel details → Integrations (D1574, D1575)", () => {
  test("members see a read-only summary of what leaves; managers see both lists with states; a DM has no Integrations", async () => {
    const member = data(ACCESS.member, undefined, {}, { d: { webhooks: { webhooks: [], canManage: false, switches: { incoming: true, outgoing: true }, outgoing: { hosts: ["hooks.example.com"] } } } });
    const { view } = await open(member, { role: "member" });
    const section = await details(view);
    expect(section.textContent).toContain("Messages here are sent to hooks.example.com.");
    expect(section.querySelector(".msg-hook-add")).toBeNull();
    await view.unmount();
    (await import("./support/messagesHarness")).cleanupMessagesHarness();
    const manager = await open(data({}, undefined, {}, { d: { webhooks: listing({ webhooks: [hook({}), { ...OUT, paused: true, pauseReason: "failures", failureStreak: 20 }] }) } }));
    const lists = await details(manager.view);
    expect(lists.querySelector(".msg-hook-summary")?.textContent).toBe("1 incoming webhook · sends to hooks.example.com");
    expect(qa(".msg-hook-row .msg-hook-state").map((element) => element.textContent)).toEqual(["Active", "Paused after failures (20)"]);
    expect(qa(".msg-hook-row .msg-hook-meta")[0]!.textContent).toContain("…/hooks/ab12cd34…");
    expect(qa(".msg-hook-add").map((element) => element.textContent)).toEqual(["Add incoming webhook", "Add outgoing webhook"]);
  });

  test("a switched-off direction: its Add button gives way to a quiet line (with the Settings link for admins)", async () => {
    const { view } = await open(data({}, undefined, {}, { d: { webhooks: listing({ webhooks: [], switches: { incoming: true, outgoing: false }, outgoing: { hosts: [] } }) } }));
    await details(view);
    expect(qa(".msg-hook-add").map((element) => element.textContent)).toEqual(["Add incoming webhook"]);
    expect(q(".msg-hook-off")?.textContent).toContain("Outgoing webhooks are switched off for this workspace. You can switch them on in Settings → Workspace.");
    expect(q(".msg-hook-off button")?.textContent).toBe("Open Settings → Workspace");
  });

  test("Add incoming: name → Confirm it's you (a wrong password said there) → the URL once with Copy; closing forgets it; Back and Forward never bring it back", async () => {
    const fake = data({}, undefined, {}, { d: { webhooks: listing({ webhooks: [] }) } });
    const { view, server, env } = await open(fake, { phone: true });
    await details(view);
    await view.click(view.button("Add incoming webhook")!);
    await view.waitFor(() => dialog());
    await view.click(view.button("Continue", dialog()!)!);
    expect(dialog()!.textContent).toContain("Give it a name");
    expect(server.callsTo("POST", /\/webhooks$/)).toHaveLength(0);
    await typeInto(dialog()!.querySelector("input")!, "Sentry errors");
    await view.click(dialog()!.querySelector<HTMLInputElement>(".msg-hook-check input")!);
    let attempt = 0;
    server.override("POST", /^\/messages\/channels\/[^/]+\/webhooks$/, (_m, call) => {
      attempt += 1;
      if (!call.body.password) return answer(401, { error: "Invalid password", code: "REAUTH_FAILED" });
      if (call.body.password !== "right") return answer(401, { error: "Invalid password", code: "REAUTH_FAILED" });
      return answer(201, { webhook: hook({ name: "Sentry errors", allowChannelMention: true }), url: "https://nook.test/api/public/messages/hooks/SECRET-TOKEN-VALUE" });
    });
    await view.click(view.button("Continue", dialog()!)!);
    await password(view, "wrong");
    expect(server.callsTo("POST", /\/webhooks$/)[0]!.body).toEqual({ direction: "incoming", name: "Sentry errors", allowChannelMention: true });
    await submit(view, "Create webhook");
    await view.waitFor(() => dialog()?.textContent?.includes("That password or code is not right. Try again."));
    await password(view, "right");
    await submit(view, "Create webhook");
    const secret = await view.waitFor(() => q(".msg-hook-secret") as HTMLTextAreaElement | null);
    expect(secret.value).toBe("https://nook.test/api/public/messages/hooks/SECRET-TOKEN-VALUE");
    expect(dialog()!.textContent).toContain("This is the only time it is shown. Once you close this, it is gone");
    expect(dialog()!.textContent).toContain(`{"text": "Hello"}`);
    await view.click(view.button("Copy URL", dialog()!)!);
    expect(env.copied).toEqual(["https://nook.test/api/public/messages/hooks/SECRET-TOKEN-VALUE"]);
    expect(attempt).toBe(3);
    // Back on the URL screen closes it (it is gone); Forward never shows it again.
    await browser(view, "back");
    expect(q(".msg-hook-secret")).toBeNull();
    expect(document.body.textContent).not.toContain("SECRET-TOKEN-VALUE");
    await browser(view, "forward");
    await browser(view, "forward");
    expect(document.body.textContent).not.toContain("SECRET-TOKEN-VALUE");
  });

  test("a session confirmed with Google lately: Continue creates at once (no re-auth step); the secret screen's “I've copied it” forgets it", async () => {
    const fake = data({}, undefined, {}, { d: { webhooks: listing({ webhooks: [] }) } });
    const { view, server } = await open(fake);
    server.override("POST", /^\/messages\/channels\/[^/]+\/webhooks$/, () => answer(201, { webhook: OUT, secret: "whsec_SECRETSECRET" }));
    await details(view);
    await view.click(view.button("Add outgoing webhook")!);
    await view.waitFor(() => dialog());
    await typeInto(dialog()!.querySelector<HTMLInputElement>("input[id$='-name']")!, "Pager relay");
    await typeInto(dialog()!.querySelector<HTMLInputElement>("input[id$='-url']")!, "https://hooks.example.com/nook");
    await view.click(view.button("Continue", dialog()!)!);
    await view.waitFor(() => (q(".msg-hook-secret") as HTMLTextAreaElement | null)?.value === "whsec_SECRETSECRET");
    expect(dialog()!.textContent).toContain("Standard Webhooks");
    await view.click(view.button("I've copied it", dialog()!)!);
    expect(document.body.textContent).not.toContain("whsec_SECRETSECRET");
    await view.waitFor(() => q(".msg-integrations"));
  });

  test("the outgoing form: inline URL checks, URL_REFUSED in the server's words, what to send, words chips (≤ 10), the plain statement, TOO_MANY_WEBHOOKS", async () => {
    const fake = data({}, undefined, {}, { d: { webhooks: listing({ webhooks: [] }) } });
    const { view, server } = await open(fake);
    await details(view);
    await view.click(view.button("Add outgoing webhook")!);
    await view.waitFor(() => dialog());
    const url = dialog()!.querySelector<HTMLInputElement>("input[id$='-url']")!;
    await typeInto(dialog()!.querySelector<HTMLInputElement>("input[id$='-name']")!, "Audit");
    await typeInto(url, "ftp://files.example.com/in");
    await view.click(view.button("Continue", dialog()!)!);
    expect(dialog()!.textContent).toContain("The address must start with https://");
    expect(server.callsTo("POST", /\/webhooks$/)).toHaveLength(0);
    await typeInto(url, "https://10.0.0.5/hooks");
    expect(dialog()!.querySelector(".msg-hook-statement")?.textContent).toBe("Every matching message in #engineering is sent to 10.0.0.5: its text, who wrote it, the channel's name, and the names, types and sizes of its files (not the files themselves). Members will see a notice.");
    server.override("POST", /\/webhooks$/, () => answer(400, { error: "This address is inside your network. An admin must allow it first.", code: "URL_REFUSED", reason: "private_address" }));
    await view.click(view.button("Continue", dialog()!)!);
    await view.waitFor(() => dialog()?.textContent?.includes("This address is inside your network. An admin must allow it first."));
    // Review MSG-D B3: the refusal names no configuration; the statement hides while the address is refused;
    // an admin (this harness signs in as one) also gets "How to allow it", which names the setting.
    expect(url.closest("form")!.querySelector("[id$='-url-hint']")!.textContent).not.toContain("MESSAGES_");
    expect(dialog()!.querySelector(".msg-hook-allow-help summary")?.textContent).toBe("How to allow it");
    expect(dialog()!.querySelector<HTMLAnchorElement>(".msg-hook-allow-help a")?.getAttribute("href")).toContain("docs/OPERATIONS.md#messages-outgoing-webhooks-to-internal-addresses");
    expect(dialog()!.querySelector(".msg-hook-statement")).toBeNull();
    expect(url.getAttribute("aria-invalid")).toBe("true");
    // Words: Enter or a comma adds; the 11th is refused.
    const words = dialog()!.querySelector<HTMLInputElement>(".msg-hook-chips input")!;
    await typeInto(words, "deploy, Incident, deploy");
    words.dispatchEvent(new FocusEvent("blur"));
    await act(async () => { words.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await wait(0);
    await view.waitFor(() => qa(".msg-hook-chip").length === 2);
    expect(qa(".msg-hook-chip").map((chip) => chip.textContent)).toEqual(["deploy", "incident"]);
    await view.click(qa(".msg-hook-events input")[2]!);
    server.clearOverrides();
    server.override("POST", /\/webhooks$/, () => answer(409, { error: "Too many", code: "TOO_MANY_WEBHOOKS" }));
    await typeInto(url, "https://hooks.example.com/nook");
    await view.click(view.button("Continue", dialog()!)!);
    await view.waitFor(() => dialog()?.textContent?.includes("A channel can have at most 10 webhooks of each kind"));
    const sent = server.callsTo("POST", /\/webhooks$/).at(-1)!.body;
    expect(sent).toEqual({ direction: "outgoing", name: "Audit", url: "https://hooks.example.com/nook", events: ["message.created", "message.deleted"], words: ["deploy", "incident"] });
  });

  test("New URL… warns, asks to confirm it's you, then shows it once; Revoke… confirms and asks too; Pause and Resume need nothing", async () => {
    const fake = data({}, undefined, {}, { d: { webhooks: listing() } });
    const { view, server } = await open(fake);
    server.override("POST", /\/rotate$/, (_m, call) => call.body.password ? { webhook: hook({ tokenPrefix: "zz99" }), url: "https://nook.test/api/public/messages/hooks/NEW-TOKEN" } : answer(401, { error: "x", code: "REAUTH_FAILED" }));
    server.override("DELETE", /^\/messages\/webhooks\/[^/]+$/, (_m, call) => call.body?.password ? { revoked: true } : answer(401, { error: "x", code: "REAUTH_FAILED" }));
    server.override("PATCH", /^\/messages\/webhooks\/[^/]+$/, (_m, call) => ({ webhook: { ...OUT, paused: call.body.paused } }));
    await details(view);
    await menu(view, "Grafana alerts", "New URL");
    expect(dialog()!.textContent).toContain("The current URL stops working at once");
    await view.click(view.button("Make a new URL", dialog()!)!);
    await password(view, "pw");
    await submit(view, "Make a new URL");
    await view.waitFor(() => (q(".msg-hook-secret") as HTMLTextAreaElement | null)?.value.endsWith("NEW-TOKEN"));
    expect(dialog()!.textContent).toContain("has a new URL. The old one stopped working.");
    await view.click(view.button("I've copied it", dialog()!)!);
    await view.waitFor(() => q(".msg-integrations"));
    await menu(view, "Pager relay", "Remove");
    expect(dialog()!.textContent).toContain("Nothing more is sent to hooks.example.com");
    await view.click(view.button("Remove webhook", dialog()!)!);
    await password(view, "pw");
    await submit(view, "Remove webhook");
    await view.waitFor(() => server.callsTo("DELETE", /\/webhooks\//).some((call) => call.body?.password === "pw"));
    await view.waitFor(() => q(".msg-integrations"));
    await menu(view, "Pager relay", "Pause");
    await view.waitFor(() => server.callsTo("PATCH", /\/webhooks\//).length === 1);
    expect(server.callsTo("PATCH", /\/webhooks\//)[0]!.body).toEqual({ paused: true });
    // The badge says it: no second "Paused." line (review MSG-D C).
    await view.waitFor(() => server.callsTo("GET", /\/webhooks$/).length >= 2);
    expect(q(".msg-hook-note")).toBeNull();
  });

  test("the delivery log: statuses, no content, Send again (refusals inline), paging by cursor, refreshing every 10 s only while visible; Back ×2 then Forward ×2", async () => {
    const delivery = (id: number, extra: Partial<DeliveryView>): DeliveryView => ({ id: `01a24ca8-2222-7000-8000-${String(id).padStart(12, "0")}`, type: "message.created", status: "sent", attempts: 1, lastStatus: 200, errorCode: null, createdAt: "2026-12-06T10:00:00.000Z", sentAt: null, nextAt: null, canResend: true, ...extra });
    const fake = data({}, undefined, {}, { d: { webhooks: listing() } });
    const { view, server } = await open(fake, { phone: true });
    let loads = 0;
    server.override("GET", /\/deliveries(\?.*)?$/, (m) => {
      loads += 1;
      if (m[1]?.includes("cursor")) return { deliveries: [delivery(9, { status: "dead", attempts: 6, lastStatus: 500 })], nextCursor: null };
      return { deliveries: [delivery(1, {}), delivery(2, { status: "queued", attempts: 2, lastStatus: 500, nextAt: new Date(Date.now() + 540_000).toISOString(), canResend: false }), delivery(3, { status: "failed", lastStatus: 410, type: "ping" }), delivery(4, { status: "failed", errorCode: "message_deleted", lastStatus: null, attempts: 0, canResend: false })], nextCursor: "c1" };
    });
    server.override("POST", /\/resend$/, () => answer(409, { error: "x", code: "DELIVERY_EXPIRED", reason: "message_edited" }));
    await details(view);
    await menu(view, "Pager relay", "Delivery log");
    await view.waitFor(() => qa(".msg-hook-log-row").length === 4);
    expect(qa(".msg-hook-log-status").map((element) => element.textContent)).toEqual(["Sent (answer 200)", "Waiting to retry (attempt 3, next in 9 min) · last answer 500", "Refused (answer 410)", "Not sent: the message was deleted"]);
    // Review MSG-D B2: Send again only where it would work; date and time on every row.
    expect(qa(".msg-hook-log-row").map((row) => Boolean(row.querySelector(".msg-hook-resend")))).toEqual([true, false, true, false]);
    expect(qa(".msg-hook-log-when time")[0]!.textContent).toMatch(/Dec/);
    expect(q(".msg-hook-log")!.textContent).toContain("Message content is not kept here.");
    await view.click(qa(".msg-hook-resend")[0]!);
    await view.waitFor(() => q(".msg-hook-log .msg-hook-note-error")?.textContent === "Not sent again: the message was edited.");
    // Refused: the row stops offering it.
    await view.waitFor(() => !qa(".msg-hook-log-row")[0]!.querySelector(".msg-hook-resend"));
    await view.click(view.button("Show older", dialog()!)!);
    await view.waitFor(() => qa(".msg-hook-log-row").length === 5);
    expect(qa(".msg-hook-log-status").at(-1)!.textContent).toBe("Gave up after 6 attempts (last answer 500)");
    // Hidden: no refresh; visible again: it refreshes.
    const before = loads;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(loads).toBe(before);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await view.waitFor(() => loads === before + 1);
    // The page's own visibilityState again (an own property left here leaked into later files).
    Reflect.deleteProperty(document, "visibilityState");
    // Back closes the log, then the details; Forward shows the details, then the log again.
    await browser(view, "back");
    expect(q(".msg-hook-log")).toBeNull();
    await view.waitFor(() => q(".msg-integrations"));
    await browser(view, "back");
    expect(q(".msg-details")).toBeNull();
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-integrations"));
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-hook-log"));
  });
});

// ---------------------------------------------------------------- the outgoing banner

describe("the outgoing banner (D1575)", () => {
  test("a private channel shows it with the channel; a public one too (MSG-F, D1598); it follows channel.updated live", async () => {
    const { view, server } = await open(data({}, undefined, { kind: "private", outgoing: { hosts: ["a.example", "b.example"] } }));
    expect(q(`${ACTIVE} .msg-outgoing-banner`)?.textContent).toBe("Messages here are sent to a.example and b.example.");
    // A third host arrives: channel.updated (nothing in the list changed) → the channel is fetched again.
    server.data.views = server.data.views.map((item) => ({ ...item, outgoing: { hosts: ["a.example", "b.example", "c.example"] } }));
    await frame("channel.updated", { type: "channel.updated", channelId: CHANNEL_ID, channel: summary({ kind: "private" }) });
    await view.waitFor(() => q(`${ACTIVE} .msg-outgoing-banner`)?.textContent === "Messages here are sent to 3 services. See which");
    await view.click(q(".msg-outgoing-banner button")!);
    await view.waitFor(() => q(".msg-integrations"));
    await view.unmount();
    (await import("./support/messagesHarness")).cleanupMessagesHarness();
    await open(data({}, undefined, { outgoing: { hosts: ["a.example"] } }));
    expect(q(`${ACTIVE} .msg-outgoing-banner`)?.textContent).toBe("Messages here are sent to a.example.");
  });
});

// ---------------------------------------------------------------- bots in DMs

describe("bots in DMs (D1573)", () => {
  test("New message lists a Bots group; a bot replaces the people chosen, saying so; BOT_DM_ONE_TO_ONE is said inline", async () => {
    const fake = data({}, undefined, {}, { b: { candidates: [PRIYA] }, d: { bots: [BOT] } });
    const { view, server } = await open(fake);
    await view.click(q("button[aria-label='New message']")!);
    await view.waitFor(() => q(".msg-dm-group-label"));
    expect(q(".msg-dm-group-label")?.textContent).toBe("Bots");
    const options = qa(".msg-dm-option");
    expect(options.map((option) => `${option.querySelector(".msg-dm-option-name")?.textContent}${option.querySelector(".msg-bot-badge") ? " BOT" : ""}`)).toEqual(["Deploy Bot BOT", "Priya Patel"]);
    // Review MSG-D B7: with nothing typed, bots come first, then people (a "People" heading).
    expect(qa(".msg-dm-group-label").map((label) => label.textContent)).toEqual(["Bots", "People"]);
    await view.click(options[1]!);
    await view.click(qa(".msg-dm-option").find((option) => option.textContent?.includes("Deploy Bot"))!);
    expect(qa(".msg-dm-chip-name").map((chip) => chip.textContent)).toEqual(["Deploy Bot"]);
    expect(q(".msg-dm-hint")?.textContent).toBe("A conversation with a bot is one-to-one, so Priya Patel was taken out.");
    server.override("POST", /^\/messages\/dms$/, () => answer(400, { error: "x", code: "BOT_DM_ONE_TO_ONE" }));
    await view.click(view.button("Open conversation")!);
    await view.waitFor(() => q(".msg-dm-picker .file-dialog-error")?.textContent?.includes("one-to-one"));
  });

  test("viewers and guests get no Bots group (the server sends none)", async () => {
    await open(data(), { role: "viewer" }).then(async ({ view }) => {
      await view.click(q("button[aria-label='New message']")!);
      await view.waitFor(() => q(".msg-dm-picker"));
      await wait(50);
      expect(q(".msg-dm-group-label")).toBeNull();
    });
  });

  test("a DM with a bot: BOT in the list row and the header, and the intro says it reads what you write", async () => {
    const dmId = "01a2451e-53d2-751e-b208-1302a86d00ff";
    const fake: FakeData = {
      channels: [summary({ id: dmId, shortId: "7dmbot0001", kind: "dm", name: "", title: "Deploy Bot", people: [BOT], topic: "", role: "member", href: "/messages/dm-7dmbot0001" } as never)],
      views: [channelView({ id: dmId, shortId: "7dmbot0001", kind: "dm", name: "", title: "Deploy Bot", people: [BOT], topic: "", memberCount: 2, href: "/messages/dm-7dmbot0001", outgoing: { hosts: [] } }, { ...ACCESS.member, role: null, canHide: true })],
      messages: { [dmId]: [message(5, { channelId: dmId, author: BOT, markdown: "Hello from the bot", href: `/messages/dm-7dmbot0001/m/${messageId(5)}` })] }, members: {}, threads: {}
    };
    const { view } = await open(fake, { path: ["dm-7dmbot0001"] });
    await view.waitFor(() => q(".msg-dm-intro"));
    expect(q(".msg-dm-intro .msg-intro-text")?.textContent).toBe("This is your conversation with Deploy Bot. It can read what you write here.");
    expect(q(`${ACTIVE} .msg-dm-title .msg-bot-badge`)?.textContent).toBe("BOT");
    expect(q(".msg-dm-row .msg-bot-badge")?.textContent).toBe("BOT");
    expect((q(`${ACTIVE} .msg-composer-input`) as HTMLTextAreaElement).getAttribute("placeholder")).toBe("Message Deploy Bot");
  });
});
