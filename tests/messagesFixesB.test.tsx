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
    expect(server.callsTo("POST", /\/thread\/read$/)[0]!.body).toEqual({ seq: 4, activity: 4 });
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

// ---------------------------------------------------------------- B8

describe("B8: nothing per person survives a change of person on the tab", () => {
  test("the @ list cache is per person: a different person asks the server again", async () => {
    const { claimMentionCaches } = await import("../src/messages/useComposerMentions");
    const { view, server } = await open(withPeople());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    const lookups = () => server.callsTo("GET", /\/mentionable/).length;
    await typeAtEnd(box, "@");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1);
    const first = lookups();
    await keyDown(box, "Escape");
    await typeAtEnd(box, " @");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1);
    expect(lookups()).toBe(first);
    await keyDown(box, "Escape");
    // Someone else signs in on this tab (in-app, no reload), then this person again: nothing cached is reused.
    claimMentionCaches("00000000-0000-4000-8000-00000000ffff");
    claimMentionCaches(ME.id);
    await typeAtEnd(box, " @");
    await view.waitFor(() => lookups() > first);
  });

  test("the badge's last live counts seed only the same sidebar, never a fresh one after another person", async () => {
    const { publishLiveUnread, forgetLiveUnread, useMessagesSidebarBadge } = await import("../src/messages/sidebarBadge");
    const { render } = await import("./support/dom");
    emulate({});
    const server = fakeServer(data());
    server.override("GET", /^\/messages\/unread$/, () => new Promise(() => undefined));
    let shown: ReturnType<typeof useMessagesSidebarBadge> = null;
    function Probe() { shown = useMessagesSidebarBadge({ current: false }); return null; }
    // Same person, same sidebar: leaving Messages shows its last counts at once.
    await act(async () => { publishLiveUnread({ unreadChannels: 1, mentions: 5 }, "u1"); });
    const probe = await render(<Probe />);
    expect(shown).toEqual({ kind: "count", count: 5, label: "5 mentions" });
    await act(async () => { publishLiveUnread(null); });
    await wait(20);
    expect(shown).toEqual({ kind: "count", count: 5, label: "5 mentions" });
    await probe.unmount();
    // Signed out and someone else signed in: a fresh sidebar starts empty (no seed), even within the 2 s.
    await act(async () => { publishLiveUnread({ unreadChannels: 1, mentions: 7 }, "u1"); publishLiveUnread(null); forgetLiveUnread("u2"); });
    shown = null;
    const fresh = await render(<Probe />);
    await wait(20);
    expect(shown).toBeNull();
    await fresh.unmount();
  });
});

// ---------------------------------------------------------------- missing tests the code review listed

describe("review: further regressions", () => {
  test("“/” typed in the composer or in a dialog's field does not open search; outside a field it does", async () => {
    const { view } = await open(data());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await keyDown(composer(), "/");
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await view.click(qa("button").find((button) => button.getAttribute("aria-label") === "New message" || button.getAttribute("title") === "New message")!);
    const find = await view.waitFor(() => q('.msg-dm-picker input[aria-label="Find people"]'));
    await keyDown(find, "/");
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await keyDown(find, "Escape");
    await view.waitFor(() => !q(".msg-dm-picker"));
    await keyDown(document.body, "/");
    await view.waitFor(() => window.location.pathname === "/messages/search");
  });

  test("Escape in the people picker clears typed words first, then closes", async () => {
    const { view } = await open(data());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(qa("button").find((button) => button.getAttribute("aria-label") === "New message" || button.getAttribute("title") === "New message")!);
    const find = await view.waitFor(() => q('.msg-dm-picker input[aria-label="Find people"]') as HTMLInputElement | null);
    await typeInto(find, "pri");
    await keyDown(find, "Escape");
    expect(find.value).toBe("");
    expect(q(".msg-dm-picker")).not.toBeNull();
    await keyDown(find, "Escape");
    await view.waitFor(() => !q(".msg-dm-picker"));
  });

  test("the cap: a 21st different emoji is refused in the client, inline under the message (also from the phone's sheet)", async () => {
    const fake = data();
    const twenty = Array.from({ length: 20 }, (_, index) => ({ emoji: `e${index}`, count: 1, reacted: false, names: ["Bo"], more: 0 }));
    fake.messages[CHANNEL_ID]![2] = { ...fake.messages[CHANNEL_ID]![2]!, reactions: twenty };
    const { view, server } = await open(fake, { phone: true });
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(row.querySelector(".msg-row-more")!);
    const sheet = await view.waitFor(() => q(".msg-action-sheet"));
    await view.click(sheet.querySelector(".msg-quick-reactions button")!);
    const error = await view.waitFor(() => rowWith("Latest from Priya")?.querySelector(".msg-react-error"));
    expect(error.textContent).toContain("at most 20 different emoji");
    expect(server.callsTo("PUT", /\/reactions\/message\//)).toHaveLength(0);
    expect(q(".toast, [role='status'].notify")).toBeNull();
  });

  test("a hidden pane receiving message.created: no read mark while hidden; shown again: the New line, then a read mark", async () => {
    const RANDOM_ID = "02b2451e-53d2-751e-b208-1302a86d00e6";
    const RANDOM_SHORT = "7a0yduhnbh";
    const fake = data({
      channels: [summary({ lastReadSeq: 3 }), summary({ id: RANDOM_ID, shortId: RANDOM_SHORT, name: "random", href: `/messages/random-${RANDOM_SHORT}`, lastReadSeq: 1 })],
      views: [channelView({}, { lastReadSeq: 3 }), channelView({ id: RANDOM_ID, shortId: RANDOM_SHORT, name: "random", href: `/messages/random-${RANDOM_SHORT}` }, { lastReadSeq: 1 })],
      messages: { [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })], [RANDOM_ID]: [message(1, { id: messageId(901), channelId: RANDOM_ID, markdown: "Chatter in random" })] }
    });
    const { view, server } = await open(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    const pane = (name: string) => qa(".msg-channel-pane").find((element) => element.getAttribute("aria-label") === `#${name}`) ?? null;
    const goTo = async (name: string) => {
      await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === name)!);
      await view.waitFor(() => pane(name)?.getAttribute("data-active") === "true" && pane(name)!.querySelector(".msg-row"));
    };
    await goTo("random");
    const reads = () => server.callsTo("POST", new RegExp(`/messages/channels/${CHANNEL_ID}/read`)).length;
    const before = reads();
    const { FakeEventSource } = await import("./support/messagesHarness");
    fake.messages[CHANNEL_ID]!.push(message(9, { markdown: "While you were away" }));
    await act(async () => { FakeEventSource.last!.emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(9).id, message: message(9, { markdown: "While you were away" }) }, 70); });
    await view.waitFor(() => q(".msg-channel-rows .msg-channel-row.unread")?.textContent?.includes("engineering"));
    await wait(1300);
    expect(reads()).toBe(before);
    await goTo("engineering");
    await view.waitFor(() => pane("engineering")!.querySelector(".msg-new-line"));
    await wait(1300);
    expect(reads()).toBeGreaterThan(before);
  });

  test("a pane past the four kept evicts the oldest while a send there is still pending: the send completes and is not lost", async () => {
    const MORE = [
      { id: "02b2451e-53d2-751e-b208-1302a86d00e6", shortId: "7a0yduhnbh", name: "random" },
      { id: "03b2451e-53d2-751e-b208-1302a86d00e7", shortId: "7b0yduhnbh", name: "design" },
      { id: "04b2451e-53d2-751e-b208-1302a86d00e8", shortId: "7c0yduhnbh", name: "support" },
      // MSG-E fixes (D1534): four panes are kept, so a fifth conversation evicts the oldest.
      { id: "05b2451e-53d2-751e-b208-1302a86d00e9", shortId: "7d0yduhnbh", name: "ops" }
    ];
    const fake = data({
      channels: [summary({ lastReadSeq: 3 }), ...MORE.map((item) => summary({ ...item, href: `/messages/${item.name}-${item.shortId}`, lastReadSeq: 1 }))],
      views: [channelView({}, { lastReadSeq: 3 }), ...MORE.map((item) => channelView({ ...item, href: `/messages/${item.name}-${item.shortId}` }, { lastReadSeq: 1 }))],
      messages: { [CHANNEL_ID]: [message(3, { markdown: "Latest from Priya" })], ...Object.fromEntries(MORE.map((item, index) => [item.id, [message(1, { id: messageId(900 + index), channelId: item.id, markdown: `Chatter in ${item.name}` })]])) }
    });
    const { view, server } = await open(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    let release: () => void = () => undefined;
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, (_m, call) => new Promise((resolve) => { release = () => resolve({ message: message(4, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false }); }));
    await typeInto(composer(), "Pending while I wander");
    await keyDown(composer(), "Enter");
    await view.waitFor(() => q(".msg-pending"));
    const pane = (name: string) => qa(".msg-channel-pane").find((element) => element.getAttribute("aria-label") === `#${name}`) ?? null;
    for (const name of ["random", "design", "support", "ops"]) {
      await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === name)!);
      await view.waitFor(() => pane(name)?.getAttribute("data-active") === "true" && pane(name)!.querySelector(".msg-row"));
    }
    expect(pane("engineering")).toBeNull();
    await act(async () => { release(); });
    await wait(20);
    await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === "engineering")!);
    await view.waitFor(() => rowWith("Pending while I wander") && !q(`${ACTIVE} .msg-pending`));
    expect(posts(server)).toHaveLength(1);
  });

  test("module-level state is reset between tests (Back targets, the sidebar's live counts)", async () => {
    const { cameFromSizeForTests } = await import("../src/messages/MessagesApp");
    const { cleanupMessagesHarness } = await import("./support/messagesHarness");
    const { publishLiveUnread, useMessagesSidebarBadge } = await import("../src/messages/sidebarBadge");
    const { view } = await open(data());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(qa(".msg-view-row, button").find((button) => button.textContent?.trim() === "Threads")!);
    await view.waitFor(() => window.location.pathname === "/messages/threads");
    expect(cameFromSizeForTests()).toBeGreaterThan(0);
    publishLiveUnread({ unreadChannels: 2, mentions: 0 }, ME.id);
    await view.unmount();
    cleanupMessagesHarness();
    expect(cameFromSizeForTests()).toBe(0);
    const { render } = await import("./support/dom");
    let shown: ReturnType<typeof useMessagesSidebarBadge> = { kind: "dot", label: "x" };
    emulate({});
    const server = fakeServer(data());
    server.override("GET", /^\/messages\/unread$/, () => new Promise(() => undefined));
    function Probe() { shown = useMessagesSidebarBadge({ current: false }); return null; }
    const probe = await render(<Probe />);
    expect(shown).toBeNull();
    await probe.unmount();
  });
});

// ---------------------------------------------------------------- C: the DM list order, closing a DM

describe("C: order and leftovers", () => {
  test("a DM just opened from the picker is at the top of Direct messages, even with no messages yet", async () => {
    const { bumpOpened, applyBootstrap, forgetChannelExtras, initialState, setNotice } = await import("../src/messages/storeModel");
    const { splitConversations } = await import("../src/messages/dmModel");
    const dm = (id: string, lastSeq: number) => summary({ id, kind: "dm", name: "", lastSeq });
    let state = applyBootstrap(initialState(ME.id), [summary({ lastSeq: 50 }), dm("01a2451e-0000-7000-8000-000000000001", 40), dm("01a2451e-0000-7000-8000-000000000002", 0), dm("01a2451e-0000-7000-8000-000000000003", 0)]);
    // Ties: the newest conversation (a later UUIDv7) first.
    expect(splitConversations(state.channels).dms.map((item) => item.id.slice(-1))).toEqual(["1", "3", "2"]);
    state = bumpOpened(state, "01a2451e-0000-7000-8000-000000000002");
    expect(splitConversations(state.channels).dms.map((item) => item.id.slice(-1))).toEqual(["2", "1", "3"]);
    // A refetched list keeps it there until real activity passes it.
    state = applyBootstrap(state, [summary({ lastSeq: 50 }), dm("01a2451e-0000-7000-8000-000000000001", 40), dm("01a2451e-0000-7000-8000-000000000002", 0), dm("01a2451e-0000-7000-8000-000000000003", 0)]);
    expect(splitConversations(state.channels).dms[0]!.id.slice(-1)).toBe("2");
    state = applyBootstrap(state, [summary({ lastSeq: 50 }), dm("01a2451e-0000-7000-8000-000000000001", 51), dm("01a2451e-0000-7000-8000-000000000002", 0), dm("01a2451e-0000-7000-8000-000000000003", 0)]);
    expect(splitConversations(state.channels).dms[0]!.id.slice(-1)).toBe("1");
    // Closing or dropping a conversation forgets its thread badges and post notices.
    const root = message(3);
    state = { ...state, caches: { [CHANNEL_ID]: { ...(await import("../src/messages/storeModel")).emptyCache(CHANNEL_ID), messages: [root] } }, threadBadges: { [root.id]: 2, other: 1 } };
    state = setNotice(state, root.id, { notInChannel: [PRIYA as MessageAuthor], warnings: [] });
    const forgotten = forgetChannelExtras(state, CHANNEL_ID);
    expect(forgotten.threadBadges).toEqual({ other: 1 });
    expect(forgotten.notices).toEqual({});
  });

  test("a timeline laid out away (a phone-width window with the thread open) reads no scroll: no place remembered, nothing loaded", async () => {
    const { laidOut } = await import("../src/messages/Timeline");
    const many = Array.from({ length: 80 }, (_, index) => message(index + 1, { markdown: index === 79 ? "Latest from Priya" : `Line ${index + 1}` }));
    const { view, server } = await open(data({ messages: { [CHANNEL_ID]: many, [OTHER_ID]: [] } }));
    await view.waitFor(() => rowWith("Latest from Priya"));
    const scroller = q(`${ACTIVE} .msg-scroller`) as HTMLElement & { checkVisibility?: () => boolean };
    const older = () => server.callsTo("GET", /\?before=/).length;
    const before = older();
    // The column is display: none: its scroll event (the box emptied) says nothing about the reader's place.
    scroller.checkVisibility = () => false;
    expect(laidOut(scroller)).toBe(false);
    await act(async () => { scroller.dispatchEvent(new Event("scroll")); await wait(50); });
    expect(older()).toBe(before);
    // Laid out again: the same scroll (at the top) is read and loads older messages.
    scroller.checkVisibility = () => true;
    await act(async () => { scroller.dispatchEvent(new Event("scroll")); await wait(50); });
    await view.waitFor(() => older() > before);
    // No checkVisibility (an older browser): laid out.
    expect(laidOut({} as Element)).toBe(true);
  });
});

// ---------------------------------------------------------------- C: hit labels, stale queries, a pick before the emoji set loads

describe("C: hit labels and stale queries", () => {
  test("a DM hit from the other person reads “· Direct message”; your own in a DM, a group and a channel read “in …”", async () => {
    const { hitPlace } = await import("../shared/messages");
    expect(hitPlace("Priya Patel", { kind: "dm", name: "", title: "Priya Patel" })).toEqual({ joiner: "·", place: "Direct message" });
    expect(hitPlace("Ada", { kind: "dm", name: "", title: "Priya Patel" })).toEqual({ joiner: "in", place: "Priya Patel" });
    expect(hitPlace("Bo", { kind: "group_dm", name: "", title: "Asha Patel, Bo Lee" })).toEqual({ joiner: "in", place: "Asha Patel, Bo Lee" });
    expect(hitPlace("Bo", { kind: "public", name: "general", title: "general" })).toEqual({ joiner: "in", place: "#general" });
  });

  test("the search page: a DM hit from the other person shows “Priya Patel · Direct message”", async () => {
    emulate({});
    const server = fakeServer(data());
    const dm = { id: OTHER_ID, shortId: OTHER_SHORT, kind: "dm" as const, name: "", title: "", href: `/messages/dm-${OTHER_SHORT}`, people: [ME, PRIYA] };
    const hit = { message: { id: messageId(3), seq: 3, channelId: OTHER_ID, threadRootId: null, author: PRIYA, via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/dm-${OTHER_SHORT}/m/${messageId(3)}` }, snippet: "release notes", channel: dm };
    server.override("GET", /^\/messages\/search/, () => ({ hits: [hit], nextCursor: null }));
    const view = await mountMessages({ role: "admin", path: ["search"], search: "?q=release" });
    const row = await view.waitFor(() => q(".msg-view-pane .msg-search-hit .msg-meta"));
    expect(row.textContent).toContain(`${PRIYA.name}·Direct message`);
    expect(row.textContent).not.toContain(`in ${PRIYA.name}`);
  });

  test("a filter chosen within the search box's pause is not undone when the words apply", async () => {
    emulate({});
    fakeServer(data());
    const view = await mountMessages({ role: "admin", path: ["search"], search: "?q=one" });
    const input = await view.waitFor(() => q(".msg-search-field input") as HTMLInputElement | null);
    await typeInto(input, "two");
    // A filter change lands in the address within the 300 ms pause (as choosing a conversation does).
    await act(async () => { window.history.replaceState(window.history.state, "", `/messages/search?q=one&channel=${CHANNEL_ID}`); window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state })); });
    await wait(450);
    const params = new URLSearchParams(window.location.search);
    expect(params.get("q")).toBe("two");
    expect(params.get("channel")).toBe(CHANNEL_ID);
  });

  test("⌘K builds its result groups (and “See all results”) from what is typed now, not the query the shown results answered", async () => {
    const { CommandPalette } = await import("../src/shell/CommandPalette");
    const { PALETTE_SEARCH_DEBOUNCE_MS } = await import("../src/shell/usePaletteSearch");
    const { render } = await import("./support/dom");
    const seen: (string | undefined)[] = [];
    const run = () => Promise.resolve([{ scope: "messages", label: "Messages", truncated: false, results: [] }] as never);
    const rendered = await render(<CommandPalette entries={[]} search={{ run, groups: (_sections, query) => { seen.push(query); return []; } }} onRun={() => undefined} onClose={() => undefined} />);
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const setValue = async (value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); };
    await setValue("release");
    await act(async () => { await wait(PALETTE_SEARCH_DEBOUNCE_MS + 60); });
    expect(seen.at(-1)).toBe("release");
    // Typed on before the next answer: the groups (and their "See all" link) use the live text.
    await setValue("release notes");
    expect(seen.at(-1)).toBe("release notes");
    await rendered.unmount();
  });

  test("a reaction picked before the emoji set has loaded waits for it, then reacts; a set that cannot load says so", async () => {
    const { reactionKeyWhenReady } = await import("../src/messages/MessageRow");
    const { setEmojiRuntimeImportForTests, EMOJI_LOAD_FAILED } = await import("../src/ui/emojiData");
    let release: () => void = () => undefined;
    const runtime = await import("../src/ui/emojiRuntime");
    setEmojiRuntimeImportForTests(() => new Promise((resolve) => { release = () => resolve(runtime); }));
    try {
      const picked: string[] = [];
      const failed: string[] = [];
      reactionKeyWhenReady("🎉", (key) => picked.push(key), (text) => failed.push(text));
      await wait(10);
      expect(picked).toEqual([]);
      release();
      await wait(10);
      expect(picked).toHaveLength(1);
      expect(failed).toEqual([]);
      // Loaded: at once.
      reactionKeyWhenReady("🎉", (key) => picked.push(key));
      expect(picked).toHaveLength(2);
      setEmojiRuntimeImportForTests(() => Promise.reject(new Error("offline")));
      reactionKeyWhenReady("🎉", (key) => picked.push(key), (text) => failed.push(text));
      await wait(10);
      expect(picked).toHaveLength(2);
      expect(failed).toEqual([EMOJI_LOAD_FAILED]);
    } finally {
      setEmojiRuntimeImportForTests(null);
    }
  });
});
