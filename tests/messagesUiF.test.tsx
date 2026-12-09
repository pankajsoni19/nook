import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { agentMentionMarkdown, type ChannelYou, type MentionableAgent, type MessageView } from "../shared/messages";

/**
 * MSG-F (docs/plan/MESSAGES.md §11), the screens in happy-dom with the in-memory API: the limit note
 * with the server's wait, the Threads row from the bootstrap's count, the `@` refresh frame, the Pins
 * pane's long pins, the thread URL under another conversation, the formatting row in the inline edit,
 * quick reply on Threads cards, the `@channel` confirm and the public channel's outgoing notice.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = (scope = ACTIVE) => q(`${scope} .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string, scope = ACTIVE) => qa(`${scope} .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const RESEARCH: MentionableAgent = { id: "0a6e0000-0000-4000-8000-000000000001", name: "Research Agent", icon: "🔎", color: "#5b5bd6", description: "Finds things" };
const ROOT = messageId(1);

function data(you: Partial<ChannelYou> = {}, messages: MessageView[] = [message(1, { markdown: "Root question" })], extra: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary()], views: [channelView({}, { canMentionAgents: true, agentsReason: null, ...you })], messages: { [CHANNEL_ID]: messages },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] }, threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }] }, e: { agents: [RESEARCH], filter: true }, ...extra
  };
}
async function open(fake = data(), options: { phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => q(`${ACTIVE} .msg-row`) || q(".msg-view-pane") || q(".msg-thread-pane"));
  return { view, server, env };
}
const frame = (type: string, payload: unknown) => act(async () => { FakeEventSource.last!.emit(type, payload); });

describe("1b: the Threads row's number beyond the first page", () => {
  test("the bootstrap's 30 with a first page of 20: 30 (not 20, not 50); a read takes one off; a reply on an uncounted thread adds one", async () => {
    const brief = { id: CHANNEL_ID, kind: "public", name: "engineering", title: "", people: [], href: `/messages/${SEGMENT}` } as never;
    const threads = Array.from({ length: 20 }, (_, index) => ({ root: message(index + 1, { following: true, threadUnread: 2, replyCount: 3 }), latestReplies: [], unread: 2, channel: brief }));
    const fake = data({}, [message(1, { markdown: "Root question" })], { b: { mentionable: [{ ...PRIYA, member: true }], threads } });
    const server = fakeServer(fake);
    server.override("GET", /^\/messages\/bootstrap$/, () => ({ channels: fake.channels, lastEventId: 1, threadsUnread: 30 }));
    emulate();
    const view = await mountMessages({ role: "admin", path: [SEGMENT] });
    const row = () => q(".msg-view-row[href='/messages/threads']");
    await view.waitFor(() => row()?.getAttribute("aria-label") === "Threads, 30 unread");
    await wait(50);
    expect(row()?.querySelector(".msg-mention-badge")?.textContent).toBe("30");
    await frame("read.updated", { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 1, unread: false, mentionCount: 0, hidden: false, threadRootId: messageId(4), following: true, threadUnread: 0 });
    await view.waitFor(() => row()?.getAttribute("aria-label") === "Threads, 29 unread");
    // Thread 90 (beyond the first page, nothing unread before): its first reply for you.
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: message(90, { following: true, threadUnread: 1, replyCount: 1 }) });
    await view.waitFor(() => row()?.getAttribute("aria-label") === "Threads, 30 unread");
  });
});

describe("1c: mentionables.changed refreshes whether agents are offered here", () => {
  test("agents switched off for you: after the frame the open conversation reloads once (several frames, one reload) and @ offers no agent", async () => {
    const fake = data();
    const { view, server } = await open(fake);
    const loads = () => server.calls.filter((call) => call.method === "GET" && new RegExp(`/channels/(${CHANNEL_ID}|${SHORT_ID})$`).test(call.path)).length;
    const offered = () => qa(".mention-list [role='option']").some((option) => option.textContent?.includes("Research Agent"));
    await typeInto(composer(), "@Res");
    await view.waitFor(() => offered());
    await typeInto(composer(), "");
    const before = loads();
    fake.views[0] = channelView({}, { canMentionAgents: false, agentsReason: "role" });
    await frame("mentionables.changed", {});
    await frame("mentionables.changed", {});
    await frame("mentionables.changed", {});
    await view.waitFor(() => loads() === before + 1, 3000);
    await wait(1600);
    expect(loads()).toBe(before + 1);
    await typeInto(composer(), "@Res");
    await wait(400);
    expect(offered()).toBe(false);
  });
});

describe("2: long pins in the Pins pane", () => {
  test("a long pin fades with Show more (aria-expanded), opens in place and closes again; a short one shows neither", async () => {
    // happy-dom lays nothing out: a pin's text box is 144 px (9em) and its content as tall as its text says.
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
    const saved = { scroll: Object.getOwnPropertyDescriptor(proto, "scrollHeight"), client: Object.getOwnPropertyDescriptor(proto, "clientHeight") };
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.classList?.contains("msg-pin-text") ? (this.textContent?.length ?? 0) > 200 ? 420 : 60 : 0; } });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get(this: HTMLElement) { return this.classList?.contains("msg-pin-text") ? this.classList.contains("msg-pin-open") ? 420 : Math.min(144, (this.textContent?.length ?? 0) > 200 ? 420 : 60) : 0; } });
    try {
      const fake = data();
      const long = message(2, { markdown: `Release checklist\n\n${Array.from({ length: 12 }, (_, index) => `${index + 1}. Step number ${index + 1} of the release`).join("\n")}\n\n\`\`\`bash\nbun run build\n\`\`\``, pinned: { by: ME, at: new Date().toISOString() } });
      const short = message(3, { markdown: "Short pin", pinned: { by: PRIYA, at: new Date().toISOString() } });
      fake.c = { pins: { [CHANNEL_ID]: [{ message: long, pinnedBy: ME, pinnedAt: new Date().toISOString() }, { message: short, pinnedBy: PRIYA, pinnedAt: new Date().toISOString() }] } } as never;
      const { view } = await open(fake);
      await view.click(q("button[title='Pinned messages']")!);
      await view.waitFor(() => qa(".msg-pin").length === 2 ? true : null);
      const [first, second] = qa(".msg-pin");
      const more = await view.waitFor(() => first!.querySelector<HTMLButtonElement>(".msg-pin-more"));
      expect(more.textContent).toBe("Show more");
      expect(more.getAttribute("aria-expanded")).toBe("false");
      const text = first!.querySelector(".msg-pin-text")!;
      expect(text.classList.contains("msg-pin-clamped")).toBe(true);
      expect(more.getAttribute("aria-controls")).toBe(text.id);
      expect(second!.querySelector(".msg-pin-more")).toBeNull();
      expect(second!.querySelector(".msg-pin-clamped")).toBeNull();
      await view.click(more);
      await view.waitFor(() => first!.querySelector(".msg-pin-more")?.textContent === "Show less" ? true : null);
      expect(first!.querySelector(".msg-pin-more")!.getAttribute("aria-expanded")).toBe("true");
      expect(text.classList.contains("msg-pin-clamped")).toBe(false);
      expect(text.classList.contains("msg-pin-open")).toBe(true);
      await view.click(first!.querySelector<HTMLElement>(".msg-pin-more")!);
      await view.waitFor(() => first!.querySelector(".msg-pin-more")?.textContent === "Show more" ? true : null);
      expect(text.classList.contains("msg-pin-clamped")).toBe(true);
    } finally {
      if (saved.scroll) Object.defineProperty(proto, "scrollHeight", saved.scroll); else delete proto.scrollHeight;
      if (saved.client) Object.defineProperty(proto, "clientHeight", saved.client); else delete proto.clientHeight;
    }
  });
});

describe("3: a thread URL under the wrong conversation (D1596)", () => {
  const B_ID = "01a2451e-53d2-751e-b208-1302a86d00b2";
  const B_SHORT = "4b8dkz2qra";
  const B_SEGMENT = `design-${B_SHORT}`;
  const B_ROOT = messageId(50);
  const withB = () => {
    const fake = data();
    fake.channels = [summary(), summary({ id: B_ID, shortId: B_SHORT, name: "design", title: "design", href: `/messages/${B_SEGMENT}` })];
    fake.views = [...fake.views, channelView({ id: B_ID, shortId: B_SHORT, name: "design", title: "design", href: `/messages/${B_SEGMENT}` })];
    fake.messages[B_ID] = [message(50, { channelId: B_ID, markdown: "Design root", replyCount: 1, href: `/messages/${B_SEGMENT}/m/${B_ROOT}` })];
    fake.threads[B_ROOT] = [message(51, { channelId: B_ID, threadRootId: B_ROOT, markdown: "Design reply" })];
    fake.members[B_ID] = fake.members[CHANNEL_ID]!;
    return fake;
  };
  const threadText = () => q(`${ACTIVE} .msg-thread-pane`)?.textContent ?? "";

  test("readable elsewhere: the address is replaced (no new entry) and that conversation is shown selected, never under the first", async () => {
    const fake = withB();
    emulate();
    fakeServer(fake);
    const entries = window.history.length;
    // Watched on every change of the page: B's replies never appear while the address is A's.
    let shownUnderA = false;
    const observer = new MutationObserver(() => { if (window.location.pathname.startsWith(`/messages/${SEGMENT}`) && threadText().includes("Design reply")) shownUnderA = true; });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      const view = await mountMessages({ role: "admin", path: [SEGMENT, "t", B_ROOT] });
      await view.waitFor(() => window.location.pathname === `/messages/${B_SEGMENT}/t/${B_ROOT}` ? true : null);
      await view.waitFor(() => threadText().includes("Design reply") ? true : null);
    } finally { observer.disconnect(); }
    expect(shownUnderA).toBe(false);
    // mountMessages pushed the first address; the move to B replaced it.
    expect(window.history.length).toBe(entries + 1);
    expect(q(`${ACTIVE} .msg-channel-title h1`)?.textContent).toContain("design");
    expect(q(".msg-channel-row[aria-current='page']")?.textContent).toContain("design");
    expect(threadText()).toContain("#design");
  });

  test("unreadable elsewhere looks exactly like a made-up id (T810), and the address stays", async () => {
    const fake = withB();
    const server = fakeServer(fake);
    // The server's answer for a thread you cannot read is the same 404 as for no such message.
    server.override("GET", new RegExp(`^/messages/messages/${B_ROOT}/thread`), () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    emulate();
    const view = await mountMessages({ role: "admin", path: [SEGMENT, "t", B_ROOT] });
    await view.waitFor(() => threadText().includes("not available") ? true : null);
    const unreadable = threadText();
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/t/${B_ROOT}`);
    await view.unmount();
    document.body.innerHTML = "";
    const again = await mountMessages({ role: "admin", path: [SEGMENT, "t", messageId(777)] });
    await again.waitFor(() => threadText().includes("not available") ? true : null);
    expect(threadText()).toBe(unreadable);
  });

  test("the conversation cannot be opened after all: not available, not the thread under the first", async () => {
    const fake = withB();
    const server = fakeServer(fake);
    server.override("GET", new RegExp(`^/messages/channels/(${B_ID}|${B_SHORT})$`), () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    emulate();
    const view = await mountMessages({ role: "admin", path: [SEGMENT, "t", B_ROOT] });
    await view.waitFor(() => threadText().includes("not available") ? true : null);
    expect(threadText()).not.toContain("Design reply");
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/t/${B_ROOT}`);
  });
});

describe("4: the formatting row in the inline edit", () => {
  const editOwn = async () => {
    const fake = data({}, [message(1, { markdown: "Root question" }), message(2, { author: ME, markdown: "make this bold" })]);
    const { view, server } = await open(fake);
    await view.waitFor(() => rowWith("make this bold"));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    return { view, server, edit };
  };

  test("the row comes with the edit box, its buttons write Markdown, and Save and Cancel stay on their own line", async () => {
    const { view, server, edit } = await editOwn();
    const bar = await view.waitFor(() => q(".msg-edit [role='toolbar'][aria-label='Formatting']"));
    expect(qa(".msg-edit .msg-format-button").map((button) => button.getAttribute("aria-label"))).toContain("Bold");
    // The row is not inside the actions line.
    expect(bar.closest(".msg-edit-actions")).toBeNull();
    expect(q(".msg-edit-actions")!.textContent).toContain("Cancel");
    expect(q(".msg-edit-actions")!.textContent).toContain("Save");
    edit.setSelectionRange(10, 14);
    await view.click(q(".msg-edit .msg-format-button[aria-label='Bold']")!);
    await view.waitFor(() => edit.value === "make this **bold**" ? true : null);
    await key(edit, { key: "Enter" });
    await view.waitFor(() => server.callsTo("PATCH", /\/messages\/messages\//).length ? true : null);
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body).toEqual({ markdown: "make this **bold**" });
  });

  test("shortcuts: Ctrl+I over a selection; Ctrl+Shift+U asks for a link without one; Escape in the link box goes back to the text, not out of the edit", async () => {
    const { view, edit } = await editOwn();
    edit.setSelectionRange(0, 4);
    await key(edit, { key: "i", code: "KeyI", ctrlKey: true });
    await view.waitFor(() => edit.value === "_make_ this bold" ? true : null);
    edit.setSelectionRange(edit.value.length, edit.value.length);
    await key(edit, { key: "U", code: "KeyU", ctrlKey: true, shiftKey: true });
    const input = await view.waitFor(() => q(".msg-edit .msg-link-prompt input") as HTMLInputElement | null);
    await key(input, { key: "Escape" });
    await view.waitFor(() => q(".msg-link-prompt") ? null : true);
    expect(q(".msg-edit")).not.toBeNull();
    // Ctrl+K with nothing selected is not a link here either (it stays the app's search).
    await key(edit, { key: "k", code: "KeyK", ctrlKey: true });
    await wait(50);
    expect(q(".msg-link-prompt")).toBeNull();
    await key(edit, { key: "Escape" });
    expect(q(".msg-edit")).toBeNull();
  });
});

describe("5: quick reply on a Threads card", () => {
  const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
  const threadsData = (listed = true, archived = false) => {
    const root = message(1, { markdown: "Root question", following: true, threadUnread: 2, replyCount: 2 });
    const replies = [message(2, { threadRootId: ROOT, markdown: "First answer" }), message(3, { threadRootId: ROOT, markdown: "Second answer" })];
    const fake = data({}, [root], { b: { mentionable: [{ ...PRIYA, member: true }], threads: [{ root, latestReplies: replies, unread: 2, channel: brief }] } });
    fake.threads[ROOT] = replies;
    if (!listed) fake.channels = [];
    if (archived) fake.channels = fake.channels.map((item) => ({ ...item, archivedAt: "2026-12-10T00:00:00.000Z" }));
    return fake;
  };
  const card = () => q(".msg-thread-card");
  const box = () => card()?.querySelector<HTMLTextAreaElement>(".msg-quick-reply-input") ?? null;

  test("Enter sends (an optimistic row, then the reply; the card's new count clears); Shift+Enter is a new line; Escape leaves the box; View thread stays", async () => {
    const fake = threadsData();
    const { view, server } = await open(fake, { path: ["threads"] });
    const input = await view.waitFor(() => box());
    expect(card()!.querySelector(".msg-new-badge")?.textContent).toBe("2 new");
    expect(view.button("View thread")).toBeTruthy();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, async (_m, call) => {
      await held;
      return { message: message(4, { threadRootId: ROOT, author: ME, markdown: String(call.body.markdown), clientId: String(call.body.clientId) }) };
    });
    await typeInto(input, "Looks good");
    await key(input, { key: "Enter", shiftKey: true });
    expect(server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/).length).toBe(0);
    await key(input, { key: "Enter" });
    expect(server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/)[0]!.body).toMatchObject({ markdown: "Looks good", threadRootId: ROOT });
    // At once: the row on its way, the box empty.
    await view.waitFor(() => card()!.querySelector(".msg-card-pending")?.textContent?.includes("Looks good") ? true : null);
    expect(input.value).toBe("");
    release();
    await view.waitFor(() => card()!.querySelector(".msg-card-pending") ? null : true);
    await view.waitFor(() => card()!.querySelector(".msg-thread-card-replies")?.textContent?.includes("Looks good") ? true : null);
    expect(card()!.querySelector(".msg-new-badge")).toBeNull();
    // Escape leaves the box (the view stays).
    input.focus();
    await key(input, { key: "Escape" });
    expect(document.activeElement).not.toBe(input);
    expect(card()).not.toBeNull();
  });

  test("a refused reply (left the conversation meanwhile, T812) shows the timeline's Not sent line with Retry and Delete", async () => {
    const fake = threadsData();
    const { view, server } = await open(fake, { path: ["threads"] });
    const input = await view.waitFor(() => box());
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, () => answer(403, { error: "You are not in this conversation.", code: "FORBIDDEN" }));
    await typeInto(input, "Still here?");
    await key(input, { key: "Enter" });
    const alert = await view.waitFor(() => card()!.querySelector(".msg-card-pending .msg-failed-bar[role='alert']"));
    expect(alert.textContent).toContain("Not sent: You are not in this conversation.");
    expect(card()!.querySelector(".msg-new-badge")?.textContent).toBe("2 new");
    // Retry goes again (the same clientId); Delete takes the row away.
    const first = server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/)[0]!.body.clientId;
    await view.click([...alert.querySelectorAll("button")].find((button) => button.textContent?.includes("Retry"))!);
    await view.waitFor(() => server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/).length === 2 ? true : null);
    expect(server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/)[1]!.body.clientId).toBe(first);
    const again = await view.waitFor(() => card()!.querySelector(".msg-card-pending .msg-failed-bar"));
    await view.click([...again.querySelectorAll("button")].find((button) => button.textContent?.includes("Delete"))!);
    await view.waitFor(() => card()!.querySelector(".msg-card-pending") ? null : true);
  });

  test("no box where you cannot post (review F, L4: an archived conversation still in your list): only View thread", async () => {
    const { view } = await open(threadsData(true, true), { path: ["threads"] });
    await view.waitFor(() => card());
    expect(box()).toBeNull();
    expect(view.button("View thread")).toBeTruthy();
  });

  test("no box in a conversation you are not in (not in your list): only View thread", async () => {
    const { view } = await open(threadsData(false), { path: ["threads"] });
    await view.waitFor(() => card());
    expect(box()).toBeNull();
    expect(view.button("View thread")).toBeTruthy();
  });
});

describe("6: @channel in a large conversation asks first (D1597)", () => {
  const big = (members = 36, messages?: MessageView[]) => {
    const fake = data({ canMentionChannel: true }, messages);
    fake.views[0] = { ...fake.views[0]!, memberCount: members };
    return fake;
  };
  const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/);
  const dialog = () => q(".app-confirm-layer [role='dialog']");

  test("the note stays; Send asks 'Notify all 35 people in #engineering?'; Cancel returns with the text and the cursor; Enter on the dialog sends", async () => {
    const { view, server } = await open(big());
    const box = composer();
    await typeInto(box, "@channel the build is green");
    await view.waitFor(() => q(`${ACTIVE} .msg-composer`)?.textContent?.includes("@channel will notify the 35 other people here.") ? true : null);
    box.setSelectionRange(9, 9);
    await key(box, { key: "Enter" });
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify all 35 people in #engineering?");
    expect(posts(server).length).toBe(0);
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    await view.waitFor(() => document.activeElement === box ? true : null);
    expect(box.value).toBe("@channel the build is green");
    expect([box.selectionStart, box.selectionEnd]).toEqual([9, 9]);
    expect(posts(server).length).toBe(0);
    // Again; Enter on the dialog (its Send has focus) sends.
    await key(box, { key: "Enter" });
    const again = await view.waitFor(() => dialog());
    const send = [...again.querySelectorAll("button")].find((button) => button.textContent === "Send")!;
    expect(document.activeElement).toBe(send);
    await view.click(send);
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(String(posts(server)[0]!.body.markdown)).toContain("the build is green");
    expect(box.value).toBe("");
  });

  test("Escape cancels; Back closes the dialog only (the conversation stays, the text too)", async () => {
    const { view, server } = await open(big(), { phone: true });
    const box = composer();
    await typeInto(box, "hello @channel");
    await view.click(q(`${ACTIVE} .msg-send`)!);
    await view.waitFor(() => dialog());
    await key(document.body, { key: "Escape" });
    await view.waitFor(() => dialog() ? null : true);
    expect(box.value).toBe("hello @channel");
    await view.click(q(`${ACTIVE} .msg-send`)!);
    await view.waitFor(() => dialog());
    const path = window.location.pathname;
    await browser(view, "back");
    await view.waitFor(() => dialog() ? null : true);
    expect(window.location.pathname).toBe(path);
    expect(composer().value).toBe("hello @channel");
    expect(posts(server).length).toBe(0);
  });

  test("below the size: no question (code, a blocked rule and edits: the model tests)", async () => {
    const small = await open(big(30));
    await typeInto(composer(), "Heads up @channel.");
    await small.view.click(q(`${ACTIVE} .msg-send`)!);
    await small.view.waitFor(() => posts(small.server).length === 1 ? true : null);
    expect(dialog()).toBeNull();
    await small.view.unmount();
  });

  test("an edit that adds @channel asks; one that keeps it does not", async () => {
    const fake = big(36, [message(1, { markdown: "Root question" }), message(2, { author: ME, markdown: "plain words" }), message(3, { author: ME, markdown: `@[channel](channel:${CHANNEL_ID}) already`, mentions: { users: {}, channel: true, me: false } })]);
    const { view, server } = await open(fake);
    const patches = () => server.callsTo("PATCH", /\/messages\/messages\//);
    await view.waitFor(() => rowWith("already"));
    await key(composer(), { key: "ArrowUp" });
    let edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    expect(edit.value).toBe("@channel already");
    await typeInto(edit, "@channel already, still");
    await wait(300);
    await view.click(q(".msg-edit button[type=submit]")!);
    await view.waitFor(() => patches().length === 1 ? true : null);
    expect(dialog()).toBeNull();
    // The other one: adding @channel asks; Cancel keeps the edit open as typed.
    const row = await view.waitFor(() => rowWith("plain words"));
    await view.click(row.querySelector<HTMLElement>("button[aria-label='Edit message']") ?? [...row.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === "Edit")!);
    edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    await typeInto(edit, "plain words @channel");
    await wait(300);
    await view.click(q(".msg-edit button[type=submit]")!);
    const asked = await view.waitFor(() => dialog());
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect((q(".msg-edit-input") as HTMLTextAreaElement).value).toBe("plain words @channel");
    expect(patches().length).toBe(1);
  });
});

describe("7: a public channel's outgoing notice (D1598)", () => {
  test("a member who does not manage it sees the same line as in a private channel; so does a reader who never joined", async () => {
    const fake = data({ canManage: false, level: "post", role: "member" });
    fake.views[0] = { ...fake.views[0]!, outgoing: { hosts: ["relay.example"] } };
    const { view } = await open(fake);
    await view.waitFor(() => q(`${ACTIVE} .msg-outgoing-banner`));
    expect(q(`${ACTIVE} .msg-outgoing-banner`)!.getAttribute("role")).toBe("note");
    expect(q(`${ACTIVE} .msg-outgoing-banner`)!.textContent).toBe("Messages here are sent to relay.example.");
    await view.unmount();
    (await import("./support/messagesHarness")).cleanupMessagesHarness();
    const reader = data({ level: "read", role: null, canPost: false, canManage: false, canJoin: true, lastReadSeq: null });
    reader.views[0] = { ...reader.views[0]!, outgoing: { hosts: ["relay.example"] } };
    reader.channels = [];
    const second = await open(reader);
    await second.view.waitFor(() => q(`${ACTIVE} .msg-outgoing-banner`));
    expect(q(`${ACTIVE} .msg-outgoing-banner`)!.textContent).toBe("Messages here are sent to relay.example.");
  });
});

describe("1a: the limit note says the server's wait", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["the minute window, 30 s left", { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 30 }, "You've just asked agents here twice. Try again in about a minute."],
    ["the minute window, 95 s left", { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 95 }, "You've just asked agents here twice. Try again in about 2 minutes."],
    ["the hour window, 25 minutes left", { refused: "YOUR_LIMIT", window: "hour", retryAfterS: 1500 }, "in the last hour. Try again in about 25 minutes."],
    ["the conversation's minute, 50 s", { refused: "CONVERSATION_LIMIT", window: "minute", retryAfterS: 50 }, "Agents have answered a lot here in the last minute. Try again in about a minute."]
  ];
  for (const [name, refusal, words] of cases) {
    test(name, async () => {
      const fake = data();
      fake.e!.postAgent = () => refusal as never;
      const { view } = await open(fake);
      await typeInto(composer(), `${agentMentionMarkdown("Research Agent", RESEARCH.id)} help`);
      await key(composer(), { key: "Enter" });
      const note = await view.waitFor(() => rowWith("help")?.querySelector(".msg-post-notice") ?? null);
      expect(note.textContent).toContain(words);
    });
  }
});
