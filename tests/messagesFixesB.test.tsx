import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { emulate, fakeServer, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { MessageAuthor } from "../shared/messages";
import { formatRoute, type Route } from "../src/router";

/**
 * MSG-B review fixes (UI, happy-dom with the in-memory API): the screen follows a move into Messages
 * made outside it (the bell), mention chips only for recorded mentions, the composer's @Name tokens,
 * search paging past empty pages, thread reads for non-followers, the @ list closing on spaces.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const OTHER_ID = "01a2451e-0000-7000-8000-0000000000e1";
const OTHER_SHORT = "5x1vq0m2ab";
const OTHER_SEGMENT = `general-${OTHER_SHORT}`;

const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;

function data(overrides: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary(), summary({ id: OTHER_ID, shortId: OTHER_SHORT, name: "general", href: `/messages/${OTHER_SEGMENT}`, unread: true, mentionCount: 1, lastReadSeq: 1, lastSeq: 2 })],
    views: [channelView(), channelView({ id: OTHER_ID, shortId: OTHER_SHORT, name: "general", href: `/messages/${OTHER_SEGMENT}` }, { lastReadSeq: 1 })],
    messages: {
      [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })],
      [OTHER_ID]: [message(11, { channelId: OTHER_ID, seq: 1, markdown: "Older in general" }), message(12, { channelId: OTHER_ID, seq: 2, markdown: `Hey @[${ME.name}](user:${ME.id}) look`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } })]
    },
    members: {},
    threads: {},
    ...overrides
  };
}

// ---------------------------------------------------------------- A1

describe("A1: a move into Messages from outside it (the bell) while Messages is on screen", () => {
  test("the module host follows the history write: the message is shown and flashed, the conversation marked read", async () => {
    const { WorkspaceModuleHost } = await import("../src/workspaceModules/WorkspaceModuleHost");
    await import("../src/workspaceModules");
    emulate({});
    const server = fakeServer(data());
    window.history.pushState(null, "", `/messages/${SEGMENT}`);
    // App's navigate: a pushState only (the module is not remounted: the bell is in the shell).
    const navigate = (route: Route) => { window.history.pushState(null, "", formatRoute(route)); };
    const noop = () => undefined;
    const { render } = await import("./support/dom");
    const view = await render(<WorkspaceModuleHost id="messages" userId={ME.id} displayName={ME.name} role="admin" navigate={navigate} onOpenPath={noop} flash={noop} onHome={noop} onSettings={noop} onSignOut={noop} />);
    await view.waitFor(() => rowWith("Latest from Priya"));
    // The bell: App.openNotificationPath → navigate(route): one pushState, nothing else.
    const target = messageId(12);
    await act(async () => { window.history.pushState(null, "", `/messages/${OTHER_SEGMENT}/m/${target}`); await Promise.resolve(); });
    const row = await view.waitFor(() => qa(`${ACTIVE} .msg-rows > .msg-row`).find((item) => item.getAttribute("data-message-id") === target) ?? null);
    expect(q(`${ACTIVE} h1`)?.textContent).toContain("general");
    await view.waitFor(() => row.classList.contains("msg-flash") || q(`${ACTIVE} .msg-flash`));
    await wait(1300);
    expect(server.callsTo("POST", new RegExp(`/channels/${OTHER_ID}/read$`)).length).toBeGreaterThan(0);
    view.unmount?.();
  });
});

// ---------------------------------------------------------------- A2, B4, B5: @Name in the three boxes

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function open(fake = data(), options: { path?: string[]; phone?: boolean; search?: string } = {}) {
  emulate({ phone: options.phone });
  const server = fakeServer(fake);
  // As the server: people whose name starts with the query (any word), `@channel` when you may.
  server.override("GET", /^\/messages\/channels\/[^/]+\/mentionable\?q=([^&]*)/, (match) => {
    const query = decodeURIComponent((match[1] ?? "").replace(/\+/g, " ")).toLowerCase();
    const people = (fake.b?.mentionable ?? []).filter((person) => !query || person.name.toLowerCase().startsWith(query) || person.name.toLowerCase().split(/\s+/).some((word) => word.startsWith(query)));
    return { people, canMentionChannel: fake.b?.canMentionChannel ?? false };
  });
  const view = await mountMessages({ role: "admin", path: options.path ?? [SEGMENT], search: options.search });
  return { view, server };
}

async function typeAtEnd(element: HTMLTextAreaElement, text: string) {
  await typeInto(element, `${element.value}${text}`);
  await act(async () => { element.setSelectionRange(element.value.length, element.value.length); element.dispatchEvent(new Event("select", { bubbles: true })); });
  await wait(150);
}

async function keyDown(element: Element, key: string) {
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  await wait(0);
}

const withPeople = (canMentionChannel = true) => {
  const fake = data();
  fake.b = { mentionable: [{ ...PRIYA, member: true }], canMentionChannel };
  fake.views = fake.views.map((item) => ({ ...item, you: { ...item.you, canMentionChannel } }));
  return fake;
};
const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/channels\/[^/]+\/messages$/);

describe("A2 (D1545): picks show @Name; the stored syntax is sent", () => {
  test("composer: a person and @channel show as @Name / @channel, no id anywhere; Send converts; the sent row has chips; the draft keeps them", async () => {
    const { view, server } = await open(withPeople());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    await typeAtEnd(box, "Thanks @Pri");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1);
    await keyDown(box, "Enter");
    expect(box.value).toBe("Thanks @Priya Patel ");
    await typeAtEnd(box, "and @cha");
    await view.waitFor(() => q(".msg-mention-popover .mention-option")?.textContent?.includes("@channel"));
    await keyDown(box, "Enter");
    expect(box.value).toBe("Thanks @Priya Patel and @channel ");
    expect(box.value).not.toMatch(UUID);
    // The draft is saved in the stored syntax, never shown.
    await wait(300);
    expect(localStorage.getItem(`nook.messages.${ME.id}.draft.${CHANNEL_ID}`)).toBe(`Thanks @[Priya Patel](user:${PRIYA.id}) and @[channel](channel:${CHANNEL_ID}) `);
    await keyDown(box, "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`Thanks @[Priya Patel](user:${PRIYA.id}) and @[channel](channel:${CHANNEL_ID})`);
    const sent = await view.waitFor(() => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.querySelector(".mention-chip") && row.textContent?.includes("Thanks")) ?? null);
    expect(sent.textContent).toContain("@Priya Patel");
    expect(sent.textContent).toContain("@channel");
    expect(sent.textContent).not.toMatch(UUID);
  });

  test("a saved draft with mentions opens as @Name and sends the stored syntax", async () => {
    localStorage.setItem(`nook.messages.${ME.id}.draft.${CHANNEL_ID}`, `Draft for @[Priya Patel](user:${PRIYA.id})`);
    const { view, server } = await open(withPeople());
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(composer().value).toBe("Draft for @Priya Patel");
    await keyDown(composer(), "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`Draft for @[Priya Patel](user:${PRIYA.id})`);
  });

  test("thread composer: the same", async () => {
    const fake = withPeople();
    const root = message(3, { markdown: "Latest from Priya", replyCount: 0 });
    fake.messages[CHANNEL_ID] = [root];
    const { view, server } = await open(fake, { path: [SEGMENT, "t", root.id] });
    const box = await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-composer-input`) as HTMLTextAreaElement | null);
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-thread-root .msg-row`));
    await typeAtEnd(box, "@pri");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1);
    await keyDown(box, "Enter");
    expect(box.value).toBe("@Priya Patel ");
    await typeAtEnd(box, "on it");
    await keyDown(box, "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body).toMatchObject({ markdown: `@[Priya Patel](user:${PRIYA.id}) on it`, threadRootId: root.id });
  });

  test("inline edit: opens as @Name (no id), an unchanged save sends nothing, a typed @channel converts back with the rest", async () => {
    const fake = withPeople();
    fake.messages[CHANNEL_ID]![1] = message(2, { author: ME, markdown: `Ping @[Old label](user:${PRIYA.id})`, mentions: { users: { [PRIYA.id]: "Priya Patel" }, channel: false, me: false } });
    const { view, server } = await open(fake);
    await view.waitFor(() => rowWith("Ping"));
    await keyDown(composer(), "ArrowUp");
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    expect(edit.value).toBe("Ping @Priya Patel");
    expect(edit.value).not.toMatch(UUID);
    await keyDown(edit, "Enter");
    await view.waitFor(() => !q(".msg-edit"));
    expect(server.callsTo("PATCH", /\/messages\/messages\//)).toHaveLength(0);
    await keyDown(composer(), "ArrowUp");
    const again = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    await typeAtEnd(again, " and @channel please");
    await keyDown(again, "Enter");
    await view.waitFor(() => server.callsTo("PATCH", /\/messages\/messages\//).length === 1);
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body.markdown).toBe(`Ping @[Priya Patel](user:${PRIYA.id}) and @[channel](channel:${CHANNEL_ID}) please`);
  });

  test("B5: a typed @channel converts when you may use it", async () => {
    const { view, server } = await open(withPeople(true));
    await view.waitFor(() => rowWith("Latest from Priya"));
    await typeInto(composer(), "@channel standup in 5");
    await keyDown(composer(), "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`@[channel](channel:${CHANNEL_ID}) standup in 5`);
  });

  test("B5: without the right, @channel is sent as typed", async () => {
    const { view, server } = await open(withPeople(false));
    await view.waitFor(() => rowWith("Latest from Priya"));
    await typeInto(composer(), "@channel standup in 5");
    await keyDown(composer(), "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe("@channel standup in 5");
  });

  test("B4: \"No one matches\": Enter sends; a query with a space and no match closes the list", async () => {
    const { view, server } = await open(data());
    server.override("GET", /^\/messages\/channels\/[^/]+\/mentionable/, () => ({ people: [], canMentionChannel: false }));
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    await typeAtEnd(box, "mail me @zz");
    await view.waitFor(() => q(".msg-mention-popover .mention-empty")?.textContent === "No one matches");
    await typeAtEnd(box, " at 5");
    await view.waitFor(() => !q(".msg-mention-popover"));
    await typeAtEnd(box, " @qq");
    await view.waitFor(() => q(".msg-mention-popover .mention-empty")?.textContent === "No one matches");
    await keyDown(box, "Enter");
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe("mail me @zz at 5 @qq");
  });
});

// ---------------------------------------------------------------- B1

describe("B1: chips only for recorded mentions", () => {
  test("a plain [Name](user:<id>) link renders as text: no chip, no avatar, no highlight", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID]!.push(message(4, { markdown: `FYI [Admin Team](user:${PRIYA.id}) and [you](user:${ME.id}) and @[Ghost](user:${PRIYA.id})`, mentions: { users: {}, channel: false, me: false } }));
    const { view } = await open(fake);
    const row = await view.waitFor(() => rowWith("FYI"));
    expect(row.querySelectorAll(".mention-chip")).toHaveLength(0);
    expect(row.querySelectorAll(".msg-mention-me")).toHaveLength(0);
    expect(row.querySelector(".msg-body")?.textContent).toBe("FYI Admin Team and you and @Ghost");
  });

  test("a recorded mention is a chip; you are highlighted only when the message mentions you", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID]!.push(message(4, { markdown: `Hi @[Ada](user:${ME.id})`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: false } }));
    fake.messages[CHANNEL_ID]!.push(message(5, { markdown: `Yo @[Ada](user:${ME.id})`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } }));
    const { view } = await open(fake);
    const first = await view.waitFor(() => q(`${ACTIVE} [data-message-id="${messageId(4)}"]`));
    expect(first.querySelectorAll(".mention-chip")).toHaveLength(1);
    expect(first.querySelectorAll(".msg-mention-me")).toHaveLength(0);
    expect(q(`${ACTIVE} [data-message-id="${messageId(5)}"]`)!.querySelectorAll(".msg-mention-me")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- B2

describe("B2: search pages past empty ones", () => {
  test("an empty first page with a cursor: Searching…, then the hit; never “No messages match” meanwhile", async () => {
    emulate({});
    const server = fakeServer(data());
    const cv = channelView();
    const hit = { message: { id: messageId(3), seq: 3, channelId: CHANNEL_ID, threadRootId: null, author: PRIYA, via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/${SEGMENT}/m/${messageId(3)}` }, snippet: "release notes", channel: { id: cv.id, shortId: cv.shortId, kind: cv.kind, name: cv.name, title: cv.title, href: cv.href, people: cv.people } };
    const seen: string[] = [];
    let page = 0;
    server.override("GET", /^\/messages\/search/, () => { page += 1; seen.push(q(".msg-view-pane")?.textContent ?? ""); return page < 3 ? { hits: [], nextCursor: `c${page}` } : { hits: [hit], nextCursor: null }; });
    const view = await mountMessages({ role: "admin", path: ["search"], search: "?q=release" });
    await view.waitFor(() => q(".msg-view-pane .msg-search-hit"));
    expect(page).toBe(3);
    expect(seen.join(" ")).not.toContain("No messages match");
    expect(q(".msg-view-pane")?.textContent).not.toContain("No messages match");
  });

  test("only an empty page with no cursor says “No messages match”", async () => {
    emulate({});
    const server = fakeServer(data());
    server.override("GET", /^\/messages\/search/, () => ({ hits: [], nextCursor: null }));
    const view = await mountMessages({ role: "admin", path: ["search"], search: "?q=nothing" });
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("No messages match"));
  });
});

// ---------------------------------------------------------------- B3

describe("B3: a thread you do not follow is marked read when it holds your mention", () => {
  test("not following, the conversation counts a mention: thread/read after 1 s visible, once", async () => {
    const fake = data();
    fake.channels = [summary({ mentionCount: 1 })];
    const root = message(3, { markdown: "Root", replyCount: 1, following: false, threadUnread: 0 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [message(4, { threadRootId: root.id, markdown: `@[Ada](user:${ME.id}) can you?`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } })];
    const { view, server } = await open(fake, { path: [SEGMENT, "t", root.id] });
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-rows .msg-row`));
    await wait(1400);
    expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(1);
    expect(server.callsTo("POST", /\/thread\/read$/)[0]!.body).toEqual({ seq: 4 });
    await wait(1200);
    expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(1);
  });

  test("not following and no mention counted: nothing is written", async () => {
    const fake = data();
    const root = message(3, { markdown: "Root", replyCount: 1, following: false, threadUnread: 0 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [message(4, { threadRootId: root.id, markdown: "Reply" })];
    const { view, server } = await open(fake, { path: [SEGMENT, "t", root.id] });
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-rows .msg-row`));
    await wait(1300);
    expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(0);
  });
});
