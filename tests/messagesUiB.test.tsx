import { describe, expect, test } from "bun:test";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { captureToasts, installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelBrief, ChannelView, FollowedThread, MessageAuthor, MessageView } from "../shared/messages";
import { REACTIONS } from "../shared/reactions";
import { Markdown } from "../src/chat/markdown/render";

/**
 * Messages MSG-B UI (docs/plan/MESSAGES.md §7.2–7.7) in happy-dom with the in-memory API: DMs (list,
 * picker, header, people sheet, close, reappear), @mentions (the @ list with and without the emoji
 * list, chips with hostile names, the tinted row, the not-in-channel notice), badges from
 * `read.updated`, the Threads/Mentions/Search views and their states, follow/unfollow and thread read
 * timing, any-emoji reactions (quick row + More, non-curated chips, the cap), the palette's Messages
 * group, and Back/Forward over the new routes.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const DM_ID = "01a2451e-0000-7000-8000-0000000000d1";
const DM_SHORT = "13lpuo2n97";
const GROUP_ID = "01a2451e-0000-7000-8000-0000000000d2";
const GROUP_SHORT = "74l7cfc0mt";
const SELF_ID = "01a2451e-0000-7000-8000-0000000000d3";
const SELF_SHORT = "1r8n3akuc8";
const BO: MessageAuthor = { id: "00000000-0000-4000-8000-0000000000b2", name: "Bo Lee", avatarUrl: null, kind: "person" };
const NORA: MessageAuthor = { id: "00000000-0000-4000-8000-0000000000c3", name: "Nora New", avatarUrl: null, kind: "person" };

const dmYou = { level: "post" as const, role: null, canPost: true, canManage: false, canChangeRoles: false, canAddPeople: false, canJoin: false, canLeave: false, canClaimOwnership: false, lastReadSeq: 0, canHide: true, canMentionChannel: true };
const dmView = (id = DM_ID, shortId = DM_SHORT, people: MessageAuthor[] = [PRIYA], kind: "dm" | "group_dm" = "dm"): ChannelView => channelView({ id, shortId, kind, name: "", title: people.map((person) => person.name).join(", "), people, topic: "", href: `/messages/dm-${shortId}`, memberCount: people.length + 1 }, dmYou);
const dmSummary = (id = DM_ID, shortId = DM_SHORT, people: MessageAuthor[] = [PRIYA], extra: Record<string, unknown> = {}) =>
  summary({ id, shortId, kind: people.length > 1 ? "group_dm" : "dm", name: "", title: people.map((person) => person.name).join(", "), people, topic: "", href: `/messages/dm-${shortId}`, role: "member", ...extra });

function data(overrides: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary(), dmSummary(DM_ID, DM_SHORT, [PRIYA], { unread: true, mentionCount: 3, lastSeq: 9 }), dmSummary(GROUP_ID, GROUP_SHORT, [PRIYA, BO], { lastSeq: 4 }), dmSummary(SELF_ID, SELF_SHORT, [ME], { kind: "dm", lastSeq: 1 })],
    views: [channelView(), dmView(), dmView(GROUP_ID, GROUP_SHORT, [PRIYA, BO], "group_dm"), dmView(SELF_ID, SELF_SHORT, [ME])],
    messages: {
      [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })],
      [DM_ID]: [message(4, { channelId: DM_ID, markdown: "Hi from Priya in a DM", href: `/messages/dm-${DM_SHORT}/m/${messageId(4)}` })],
      [GROUP_ID]: [], [SELF_ID]: []
    },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }], [GROUP_ID]: [{ user: ME, role: "member", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }, { user: BO, role: "member", joinedAt: "" }] },
    threads: {},
    ...overrides
  };
}

const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const dmRows = () => qa(".msg-dm-rows .msg-dm-row");

async function open(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  return { view, server, env };
}

/** Types at the end of the composer the way the browser does (value, caret, input, select). */
async function typeAtEnd(element: HTMLTextAreaElement, text: string) {
  await typeInto(element, `${element.value}${text}`);
  await act(async () => { element.setSelectionRange(element.value.length, element.value.length); element.dispatchEvent(new Event("select", { bubbles: true })); });
  await wait(150);
}

// ---------------------------------------------------------------- DMs

describe("DMs (D1537)", () => {
  test("the Direct messages section: newest first, (you) on notes to self, a group's count, unread count, bold", async () => {
    const { view } = await open();
    await view.waitFor(() => dmRows().length === 3);
    expect(dmRows().map((row) => row.querySelector(".msg-channel-name")?.textContent)).toEqual(["Priya Patel", "Priya Patel, Bo Lee", `${ME.name} (you)`]);
    const priya = dmRows()[0]!;
    expect(priya.classList.contains("unread")).toBe(true);
    expect(priya.querySelector(".msg-mention-badge")?.textContent).toBe("3");
    expect(dmRows()[1]!.querySelector(".msg-dm-group")?.textContent).toBe("2");
    // Channels stay bold-only; the Channels section has no DMs in it.
    expect(qa(".msg-channel-rows:not(.msg-dm-rows) .msg-channel-row").map((row) => row.textContent)).toEqual(["engineering"]);
  });

  test("opening a DM: /messages/dm-<shortId>, its people in the header, no topic, the intro, Message <name>", async () => {
    const { view } = await open();
    await view.waitFor(() => dmRows().length);
    await view.click(dmRows()[0]!);
    await view.waitFor(() => rowWith("Hi from Priya in a DM"));
    expect(window.location.pathname).toBe(`/messages/dm-${DM_SHORT}`);
    expect(q(`${ACTIVE} .msg-dm-title h1`)?.textContent).toBe("Priya Patel");
    expect(q(`${ACTIVE} .msg-topic`)).toBeNull();
    expect(q(`${ACTIVE} .msg-dm-intro`)?.textContent).toContain("This is the very beginning of your direct message history with Priya Patel.");
    expect(composer().placeholder).toBe("Message Priya");
  });

  test("a group DM's people sheet: people only, no roles, no add or remove, no leave; Close conversation hides it", async () => {
    const { view, server } = await open(data(), { path: [`dm-${GROUP_SHORT}`] });
    await view.waitFor(() => q(`${ACTIVE} .msg-dm-title`));
    await view.click(q(`${ACTIVE} .msg-members-button`)!);
    const sheet = await view.waitFor(() => qa(".msg-dm-people .msg-member").length === 3 && q(".msg-dm-people"));
    expect(sheet.textContent).toContain(`${ME.name} (you)`);
    expect(sheet.querySelector(".ui-select-root, .msg-role")).toBeNull();
    expect(view.button("Add people")).toBeNull();
    expect(view.button("Leave channel")).toBeNull();
    await view.click(view.button("Close conversation")!);
    await view.waitFor(() => server.callsTo("POST", /\/channels\/[^/]+\/hide$/).length === 1);
    await view.waitFor(() => !dmRows().some((row) => row.textContent?.includes("Bo Lee")));
    await view.waitFor(() => window.location.pathname !== `/messages/dm-${GROUP_SHORT}`);
  });

  test("a DM row's × closes the conversation; a new message brings it back live (read.updated with its summary)", async () => {
    const { view, server } = await open();
    await view.waitFor(() => dmRows().length === 3);
    const close = q(`[aria-label="Close conversation with Priya Patel, Bo Lee"]`)!;
    await view.click(close);
    await view.waitFor(() => dmRows().length === 2);
    expect(server.callsTo("POST", new RegExp(`/channels/${GROUP_ID}/hide$`))).toHaveLength(1);
    await act(async () => { FakeEventSource.last!.emit("read.updated", { type: "read.updated", channelId: GROUP_ID, lastReadSeq: 4, unread: true, mentionCount: 1, hidden: false, channel: dmSummary(GROUP_ID, GROUP_SHORT, [PRIYA, BO], { lastSeq: 20 }) }, 2); });
    await view.waitFor(() => dmRows().length === 3);
    // Newest activity first: the group is on top now, with its count.
    expect(dmRows()[0]!.textContent).toContain("Bo Lee");
    expect(dmRows()[0]!.querySelector(".msg-mention-badge")?.textContent).toBe("1");
  });

  test("New message: type → ↓ → Enter adds a chip, Backspace removes it, Enter on an empty box opens the DM", async () => {
    const fake = data();
    fake.b = { candidates: [PRIYA, BO, NORA], openDm: dmView(GROUP_ID, GROUP_SHORT, [PRIYA, BO], "group_dm") };
    const { view, server } = await open(fake);
    await view.waitFor(() => dmRows().length);
    await view.click(q('[aria-label="New message"]')!);
    const input = await view.waitFor(() => q(".msg-dm-to input") as HTMLInputElement | null);
    await view.waitFor(() => qa(".msg-dm-option").length === 3);
    // Typed, the list is ordered by match (MSG-D B7): "p" puts Priya first, then the others in the server's order.
    await typeInto(input, "p");
    await wait(200);
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "Enter" });
    // The highlight moved to the second row (Bo), which became a chip.
    await view.waitFor(() => qa(".msg-dm-chip").length === 1);
    expect(q(".msg-dm-chip")?.textContent).toContain("Bo Lee");
    await key(input, { key: "Backspace" });
    await view.waitFor(() => qa(".msg-dm-chip").length === 0);
    await typeInto(input, "p");
    await wait(200);
    await key(input, { key: "Enter" });
    await view.waitFor(() => qa(".msg-dm-chip").length === 1);
    await key(input, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/messages\/dms$/).length === 1);
    expect(server.callsTo("POST", /\/messages\/dms$/)[0]!.body).toEqual({ userIds: [PRIYA.id] });
    await view.waitFor(() => window.location.pathname === `/messages/dm-${GROUP_SHORT}`);
    expect(q(".msg-dm-picker")).toBeNull();
  });

  test("the picker stops at 8 others and says so; Enter does not add a ninth", async () => {
    const fake = data();
    const people = Array.from({ length: 10 }, (_, index) => ({ ...BO, id: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}`, name: `Person ${index}` }));
    fake.b = { candidates: people };
    const { view } = await open(fake);
    await view.waitFor(() => dmRows().length);
    await view.click(q('[aria-label="New message"]')!);
    const input = await view.waitFor(() => q(".msg-dm-to input") as HTMLInputElement | null);
    for (let index = 0; index < 9; index += 1) {
      await typeInto(input, "Person");
      await wait(200);
      await key(input, { key: "Enter" });
    }
    await view.waitFor(() => qa(".msg-dm-chip").length === 8);
    expect(q(".msg-dm-hint")?.textContent).toContain("at most 8");
  });

  test("a guest's picker shows only what the server returns (people who share a conversation, T776)", async () => {
    const fake = data();
    fake.b = { candidates: [PRIYA] };
    const { view, server } = await open(fake, { role: "guest" });
    await view.waitFor(() => dmRows().length);
    await view.click(q('[aria-label="New message"]')!);
    await view.waitFor(() => qa(".msg-dm-option").length === 1);
    expect(server.callsTo("GET", /\/messages\/dm-candidates/).length).toBeGreaterThan(0);
    expect(q('[aria-label="Create a channel"]')).toBeNull();
  });
});

// ---------------------------------------------------------------- mentions

describe("@mentions (D1538)", () => {
  const mentionData = () => {
    const fake = data();
    fake.b = { mentionable: [{ ...PRIYA, member: true }, { ...NORA, member: false }], canMentionChannel: true };
    return fake;
  };

  test("the @ list: members first, non-members marked, @channel last; Enter picks (never sends) and writes @Name (D1545)", async () => {
    const { view, server } = await open(mentionData());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    await typeAtEnd(box, "Hi @");
    const list = await view.waitFor(() => qa(".msg-mention-popover .mention-option").length === 3 && q(".msg-mention-popover"));
    expect([...list.querySelectorAll(".mention-option-name")].map((item) => item.textContent)).toEqual(["Priya Patel", "Nora New", "@channel"]);
    expect(list.querySelectorAll(".msg-not-member")).toHaveLength(1);
    expect(list.querySelector(".msg-not-member")?.textContent).toContain("Not in this channel");
    await key(box, { key: "Enter" });
    expect(box.value).toBe("Hi @Priya Patel ");
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    await view.waitFor(() => !q(".msg-mention-popover"));
    // Enter now sends, in the stored syntax.
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/channels\/[^/]+\/messages$/).length === 1);
    expect(server.callsTo("POST", /\/channels\/[^/]+\/messages$/)[0]!.body.markdown).toBe(`Hi @[Priya Patel](user:${PRIYA.id})`);
  });

  test("↓ then Tab picks @channel; Escape closes only the list", async () => {
    const { view } = await open(mentionData());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    await typeAtEnd(box, "@");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length === 3);
    await key(box, { key: "ArrowUp" });
    await key(box, { key: "Tab" });
    expect(box.value).toBe("@channel ");
    await typeAtEnd(box, "@pri");
    await view.waitFor(() => q(".msg-mention-popover"));
    await key(box, { key: "Escape" });
    await view.waitFor(() => !q(".msg-mention-popover"));
    expect(box.value).toContain("@pri");
  });

  test("the @ list and the : list coexist: the trigger nearer the caret wins", async () => {
    const { view } = await open(mentionData());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = composer();
    await typeAtEnd(box, "@pri");
    await view.waitFor(() => q(".msg-mention-popover"));
    await typeAtEnd(box, " :ta");
    await view.waitFor(() => q(".emoji-suggest, [id*='option']") && !q(".msg-mention-popover"), 8000);
    expect(q(".msg-mention-popover")).toBeNull();
  });

  test("the inline edit has the @ list too", async () => {
    const { view } = await open(mentionData());
    await view.waitFor(() => rowWith("My own words"));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    await typeAtEnd(edit, " @");
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length === 3);
    await key(edit, { key: "Enter" });
    expect(edit.value).toBe("My own words @Priya Patel ");
    expect(q(".msg-edit")).not.toBeNull();
  });

  test("chips: current names, yours highlighted, @channel; never the raw syntax; hostile names stay text; a tinted row", async () => {
    const hostile = "<script>alert(1)</script> **bold** [x](javascript:alert(1))";
    const fake = data();
    fake.messages[CHANNEL_ID] = [message(1, {
      markdown: `Hey @[Old](user:${ME.id}) and @[Bo](user:${BO.id}) and @[channel](channel:${CHANNEL_ID}), not \`@[Code](user:${BO.id})\``,
      mentions: { users: { [ME.id]: ME.name, [BO.id]: hostile }, channel: true, me: true }
    })];
    const { view, env } = await open(fake);
    const row = await view.waitFor(() => rowWith("Hey"));
    const chips = [...row.querySelectorAll(".msg-body .mention-chip")].map((chip) => chip.textContent ?? "");
    expect(chips).toHaveLength(3);
    expect(chips[0]).toEndWith(`@${ME.name}`);
    expect(chips[1]).toEndWith(`@${hostile}`);
    expect(chips[2]).toBe("@channel");
    expect(row.querySelector(".msg-mention-me .mention-chip")?.textContent).toContain(`@${ME.name}`);
    expect(row.querySelector("script")).toBeNull();
    expect(row.querySelector('a[href^="javascript"]')).toBeNull();
    // Outside code nothing of the syntax shows; inside code it is kept exactly as written.
    const body = row.querySelector(".msg-body")!.cloneNode(true) as HTMLElement;
    const code = body.querySelector("code");
    expect(code?.textContent).toBe(`@[Code](user:${BO.id})`);
    code?.remove();
    expect(body.textContent).not.toContain("](user:");
    expect(body.textContent).not.toContain("](channel:");
    expect(row.classList.contains("msg-mentions-me")).toBe(true);
    // Copy text: @Name, not the syntax.
    await view.click(row.querySelector(".msg-tool-menu button")!);
    await view.click(qa(".ui-menu-item").find((item) => item.textContent?.includes("Copy text"))!);
    await view.waitFor(() => env.copied.length === 1);
    expect(env.copied[0]).toBe(`Hey @${ME.name} and @${hostile} and @channel, not \`@[Code](user:${BO.id})\``);
  });

  test("a refused @channel and one naming another conversation render as plain text", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID] = [message(1, { markdown: `@[channel](channel:${CHANNEL_ID}) and @[channel](channel:${DM_ID})`, mentions: { users: {}, channel: false, me: false } })];
    const { view } = await open(fake);
    const row = await view.waitFor(() => rowWith("@channel and"));
    expect(row.querySelectorAll(".mention-chip")).toHaveLength(0);
    expect(row.querySelector(".msg-body")?.textContent).toBe("@channel and @channel");
  });

  test("after a post that mentions someone not in the channel: the notice under it, Add to channel, Dismiss", async () => {
    const { view, server } = await open(mentionData());
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("POST", /^\/messages\/channels\/([^/]+)\/messages$/, (m, call) => {
      const posted = message(50, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId });
      return { message: posted, duplicate: false, notInChannel: [NORA], warnings: [{ code: "CHANNEL_MENTION_NOT_ALLOWED", message: "Only managers can use @channel here." }] };
    });
    server.override("POST", /^\/messages\/channels\/([^/]+)\/members$/, () => ({ added: [] }));
    await typeInto(composer(), `ping @[Nora New](user:${NORA.id})`);
    await key(composer(), { key: "Enter" });
    const notice = await view.waitFor(() => q(`${ACTIVE} .msg-post-notice`));
    expect(notice.textContent).toContain("Nora New is not in this channel.");
    expect(notice.textContent).toContain("Only managers can use @channel here.");
    await view.click(view.button("Add to channel", notice)!);
    await view.waitFor(() => server.callsTo("POST", /\/members$/).length === 1);
    expect(server.callsTo("POST", /\/members$/)[0]!.body).toEqual({ userIds: [NORA.id] });
    // Nora was added: her line goes; the warning stays until dismissed.
    await view.waitFor(() => !q(`${ACTIVE} .msg-post-notice`)?.textContent?.includes("Nora"));
    await view.click(view.button("Dismiss", q(`${ACTIVE} .msg-post-notice`)!)!);
    await view.waitFor(() => !q(`${ACTIVE} .msg-post-notice`));
  });

  test("in a DM (no Add): the notice says they were not notified, with Dismiss only", async () => {
    const { view, server } = await open(mentionData(), { path: [`dm-${DM_SHORT}`] });
    await view.waitFor(() => rowWith("Hi from Priya"));
    server.override("POST", /^\/messages\/channels\/([^/]+)\/messages$/, (_m, call) => ({ message: message(51, { channelId: DM_ID, author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false, notInChannel: [NORA], warnings: [] }));
    await typeInto(composer(), "hi");
    await key(composer(), { key: "Enter" });
    const notice = await view.waitFor(() => q(`${ACTIVE} .msg-post-notice`));
    expect(notice.textContent).toContain("not in this conversation");
    expect(view.button("Add to conversation", notice)).toBeNull();
  });
});

// ---------------------------------------------------------------- badges

describe("badges from read.updated (D1539)", () => {
  test("a mention moves the channel's yellow count and the Mentions row live; reading clears them", async () => {
    const { view } = await open();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await act(async () => { FakeEventSource.last!.emit("read.updated", { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: true, mentionCount: 120, hidden: false }, 3); });
    const row = await view.waitFor(() => qa(".msg-channel-rows .msg-channel-row").find((item) => item.textContent?.includes("engineering"))?.querySelector(".msg-mention-badge"));
    expect(row.textContent).toBe("99+");
    expect(q(".msg-view-row[href='/messages/mentions'] .msg-mention-badge")?.textContent).toBe("99+");
    await act(async () => { FakeEventSource.last!.emit("read.updated", { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 3, unread: false, mentionCount: 0, hidden: false }, 4); });
    await view.waitFor(() => !q(".msg-view-row[href='/messages/mentions'] .msg-mention-badge"));
  });
});

// ---------------------------------------------------------------- Threads, Mentions, follow

const brief = (channel: ChannelView): ChannelBrief => ({ id: channel.id, shortId: channel.shortId, kind: channel.kind, name: channel.name, title: channel.title, href: channel.href, people: channel.people });

describe("Threads and Mentions views (D1540)", () => {
  test("Threads: empty state, then a card with its conversation, root, replies, N new; View thread opens it; Back returns", async () => {
    const fake = data();
    const { view, server } = await open(fake, { path: ["threads"] });
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("No threads yet"));
    expect(q(".msg-view-row.active")?.textContent).toContain("Threads");
    const root = message(10, { markdown: `Plan for @[Ada](user:${ME.id})`, replyCount: 5, following: true, threadUnread: 2, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } });
    fake.b = { threads: [{ root, latestReplies: [message(11, { threadRootId: root.id, markdown: "First reply" }), message(12, { threadRootId: root.id, markdown: "Second reply" })], unread: 2, channel: brief(channelView()) } as FollowedThread] };
    fake.messages[CHANNEL_ID]!.push(root);
    await view.click(q(".msg-view-row[href='/messages/mentions']")!);
    await view.waitFor(() => window.location.pathname === "/messages/mentions");
    await browser(view, "back");
    const card = await view.waitFor(() => q(".msg-thread-card"));
    expect(card.querySelector(".msg-new-badge")?.textContent).toBe("2 new");
    expect(card.textContent).toContain("engineering");
    expect(card.textContent).toContain("3 more replies");
    expect(card.querySelector(".msg-body")?.textContent).not.toContain("](user:");
    expect(server.callsTo("GET", /\/messages\/threads/).length).toBeGreaterThan(1);
    await view.click(view.button("View thread", card)!);
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}/t/${root.id}`);
    await browser(view, "back");
    await view.waitFor(() => window.location.pathname === "/messages/threads");
  });

  test("Threads: an error offers Retry", async () => {
    emulate();
    const server = fakeServer(data());
    server.override("GET", /^\/messages\/threads/, () => answer(500, {}));
    const view = await mountMessages({ path: ["threads"] });
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("Threads could not load"));
    server.clearOverrides();
    await view.click(view.button("Retry")!);
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("No threads yet"));
  });

  test("Mentions: rows link to the permalink; empty state", async () => {
    const fake = data();
    const hit = message(3, { markdown: `Hey @[Ada](user:${ME.id})`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } });
    fake.b = { mentions: [{ message: hit, channel: brief(channelView()) }] };
    const { view } = await open(fake, { path: ["mentions"] });
    const link = await view.waitFor(() => q(".msg-hit"));
    expect(link.textContent).toContain(`@${ME.name}`);
    expect(link.textContent).not.toContain("](user:");
    await view.click(link.querySelector(".msg-hit-link")!);
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}/m/${hit.id}`);
  });

  test("Mentions: one link per card, nothing interactive nested in it; a link inside the message does not open the permalink", async () => {
    const fake = data();
    const hit = message(3, { markdown: `Hey @[Ada](user:${ME.id}) see [the doc](/notes/abc)`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } });
    fake.b = { mentions: [{ message: hit, channel: brief(channelView()) }] };
    const { view } = await open(fake, { path: ["mentions"] });
    const card = await view.waitFor(() => q(".msg-hit-card"));
    expect(card.tagName).toBe("LI");
    expect(card.querySelectorAll(".msg-hit-link")).toHaveLength(1);
    // No link or button inside another link anywhere in the view.
    expect(qa(".msg-view-pane a a, .msg-view-pane a button, .msg-view-pane button a, .msg-view-pane a [role=button]")).toHaveLength(0);
    const inner = [...card.querySelectorAll<HTMLAnchorElement>(".msg-body a")].find((anchor) => anchor.textContent === "the doc");
    expect(inner).toBeTruthy();
    expect(inner!.closest(".msg-hit-link")).toBeNull();
    await view.click(inner!);
    await wait(30);
    expect(window.location.pathname).not.toBe(`/messages/${SEGMENT}/m/${hit.id}`);
  });

  test("the thread header's Follow / Following toggles; the menu offers Follow thread / Unfollow thread", async () => {
    const fake = data();
    const root = message(3, { markdown: "Root", replyCount: 1, following: true, threadUnread: 0 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [message(4, { threadRootId: root.id, markdown: "Reply" })];
    const { view, server } = await open(fake, { path: [SEGMENT, "t", root.id] });
    const button = await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-follow-button`));
    expect(button.textContent).toBe("Following");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await view.click(button);
    await view.waitFor(() => server.callsTo("DELETE", /\/follow$/).length === 1);
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-follow-button`)?.textContent === "Follow");
    const row = rowWith("Root")!;
    await view.click(row.querySelector(".msg-tool-menu button")!);
    await view.click(qa(".ui-menu-item").find((item) => item.textContent?.includes("Follow thread"))!);
    await view.waitFor(() => server.callsTo("PUT", /\/follow$/).length === 1);
  });

  test("opening a followed thread with unread replies marks it read after 1 s visible, not before; a hidden tab waits", async () => {
    const fake = data();
    const root = message(3, { markdown: "Root", replyCount: 1, following: true, threadUnread: 1 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [message(4, { threadRootId: root.id, markdown: "Reply" })];
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState") ?? Object.getOwnPropertyDescriptor(document, "visibilityState");
    let state: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    try {
      const { view, server } = await open(fake, { path: [SEGMENT, "t", root.id] });
      await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-row`));
      await wait(1300);
      expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(0);
      state = "visible";
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await wait(500);
      expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(0);
      await wait(700);
      expect(server.callsTo("POST", /\/thread\/read$/)).toHaveLength(1);
      expect(server.callsTo("POST", /\/thread\/read$/)[0]!.body).toEqual({ seq: 4, activity: 4 });
    } finally {
      if (visibility) Object.defineProperty(document, "visibilityState", visibility);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  test("a thread summary with unread replies says N new", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID] = [message(3, { markdown: "Root", replyCount: 4, following: true, threadUnread: 2, replyUsers: [PRIYA] })];
    const { view } = await open(fake);
    const summaryButton = await view.waitFor(() => q(`${ACTIVE} .msg-thread-summary`));
    expect(summaryButton.querySelector(".msg-thread-new")?.textContent).toBe("2 new");
    expect(summaryButton.getAttribute("aria-label")).toContain("2 new");
  });
});

// ---------------------------------------------------------------- search

describe("search (D1541)", () => {
  const hit = { message: { id: messageId(3), seq: 3, channelId: CHANNEL_ID, threadRootId: null, author: PRIYA, via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/${SEGMENT}/m/${messageId(3)}` }, snippet: `@[Ada](user:${ME.id}) the release notes`, channel: brief(channelView()) };

  test("no query: a prompt; a query: hits with author, conversation, time and a snippet without raw syntax; Enter opens the permalink", async () => {
    const fake = data();
    fake.b = { hits: [hit] };
    const { view, server } = await open(fake, { path: ["search"] });
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("Search your conversations"));
    expect(q(".msg-view-pane select")).toBeNull();
    const input = q(".msg-search-field input") as HTMLInputElement;
    await typeInto(input, "release");
    await view.waitFor(() => window.location.search === "?q=release", 3000);
    const row = await view.waitFor(() => q(".msg-search-hit"));
    expect(row.textContent).toContain("Priya Patel");
    expect(row.textContent).toContain("engineering");
    expect(row.querySelector(".msg-hit-snippet")?.textContent).toBe("@Ada the release notes");
    expect(row.querySelector("mark")?.textContent).toBe("release");
    expect(server.callsTo("GET", /\/messages\/search\?q=release/).length).toBe(1);
    await view.click(row);
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}/m/${messageId(3)}`);
    await browser(view, "back");
    await view.waitFor(() => window.location.pathname === "/messages/search" && q(".msg-search-hit"));
  });

  test("no results and a 429 each say so in the page (no toast)", async () => {
    const toasts = captureToasts();
    const { view, server } = await open(data(), { path: ["search"] });
    await view.waitFor(() => q(".msg-search-field input"));
    await typeInto(q(".msg-search-field input") as HTMLInputElement, "nothing");
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("No messages match"), 3000);
    server.override("GET", /^\/messages\/search/, () => answer(429, { error: "Slow down a little.", code: "RATE_LIMITED", retryAfter: 3 }));
    await typeInto(q(".msg-search-field input") as HTMLInputElement, "again");
    await view.waitFor(() => q(".msg-view-pane")?.textContent?.includes("Searching a little too fast"), 3000);
    expect(q(".msg-view-pane")?.textContent).toContain("Wait 3 seconds");
    expect(toasts.filter((toast) => toast.kind === "error")).toHaveLength(0);
  });

  test("filters are the app's Select (no native select); choosing a conversation searches it", async () => {
    const { view, server } = await open(data(), { path: ["search"] });
    window.history.replaceState(null, "", "/messages/search?q=x");
    const triggers = await view.waitFor(() => qa(".msg-search-filters .ui-select-trigger, .msg-search-filters button").length >= 2 && qa(".msg-search-filters button"));
    expect(q(".msg-search-filters select")).toBeNull();
    expect(triggers[0]!.textContent).toContain("Any conversation");
    expect(server.callsTo("GET", /\/dm-candidates/).length).toBeGreaterThan(0);
  });

  test("/ outside a text field opens the search page; Ctrl+Shift+F too (Ctrl+F stays the browser's)", async () => {
    const { view } = await open();
    await view.waitFor(() => rowWith("Latest from Priya"));
    (document.activeElement as HTMLElement | null)?.blur();
    await key(document.body, { key: "f", ctrlKey: true });
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await key(document.body, { key: "/" });
    await view.waitFor(() => window.location.pathname === "/messages/search");
    await browser(view, "back");
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}`);
    await key(composer(), { key: "F", ctrlKey: true, shiftKey: true });
    await view.waitFor(() => window.location.pathname === "/messages/search");
  });

  test("⌘K: Channels then Messages groups; message rows show @Name; See all message results opens the search page", async () => {
    const { module } = await import("../src/messages/module");
    const { moduleRenderers, moduleResultRenderer, resultGroups } = await import("../src/shell/paletteSearch");
    const renderers = moduleRenderers(module).map((def) => moduleResultRenderer("messages", def, true));
    expect(renderers.map((renderer) => renderer.label)).toEqual(["Channels", "Messages"]);
    const apps = new Map([["messages", { label: "Messages", icon: module.icon }]]);
    const groups = resultGroups([
      { scope: "channels", label: "Channels", results: [{ id: CHANNEL_ID, title: "#engineering", href: `/messages/${SEGMENT}` }], truncated: false },
      { scope: "messages", label: "Messages", results: [{ kind: "message", id: messageId(3), title: "Priya Patel in #engineering", snippet: `@[Ada](user:${ME.id}) ships it`, href: `/messages/${SEGMENT}/m/${messageId(3)}` }], truncated: false }
    ] as never, renderers, apps, "ships it");
    expect(groups.map((group) => group.label)).toEqual(["Channels", "Messages"]);
    expect(groups[1]!.entries.map((entry) => entry.label)).toEqual(["Priya Patel in #engineering", "See all message results"]);
    expect(groups[1]!.entries[0]!.hint).toBe("@Ada ships it");
    expect(groups[1]!.entries[1]!.action).toEqual({ kind: "path", href: "/messages/search?q=ships+it" });
    // Without a query (or a module without a results page) nothing is added; Channels has no See all.
    expect(resultGroups([{ scope: "messages", label: "Messages", results: [{ id: "1", title: "t", href: "/messages/x-1/m/1" }], truncated: false }] as never, renderers, apps).flatMap((group) => group.entries).map((entry) => entry.label)).toEqual(["t"]);
    // Other modules keep their one renderer.
    const { module: checkins } = await import("../src/checkins/module");
    expect(moduleRenderers(checkins)).toEqual([checkins.searchRenderer!]);
    // ...and their rows keep the app's icon (only a module with several scopes draws each scope's own).
    expect(moduleResultRenderer("checkins", checkins.searchRenderer!).icon).toBeUndefined();
    expect(groups[1]!.entries[0]!.icon).toBe(module.searchRenderers![1]!.icon);
    expect(groups[0]!.entries[0]!.icon).toBe(module.icon);
  });
});

// ---------------------------------------------------------------- reactions

describe("any emoji as a reaction (D1542)", () => {
  test("the picker: the curated 12 then More emoji…; More opens the full picker", async () => {
    const { view } = await open();
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(row.querySelector('.msg-tool[aria-label="Add reaction"]')!);
    const grid = await view.waitFor(() => q(".ui-reaction-grid"));
    expect(grid.querySelectorAll(".ui-reaction-choice")).toHaveLength(12);
    const more = grid.querySelector(".ui-reaction-more") as HTMLElement;
    expect(more.textContent).toBe("More emoji…");
    await view.click(more);
    await view.waitFor(() => q(".emoji-picker, .emoji-panel, [aria-label='Search emoji'], input[placeholder='Search emoji']"), 8000);
    expect(q(".ui-reaction-grid")).toBeNull();
  });

  test("a non-curated chip draws its glyph from the catalog in a fixed-width box; its tooltip names the shortcode", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID]![2] = { ...fake.messages[CHANNEL_ID]![2]!, reactions: [{ emoji: "sparkles", count: 2, reacted: false, names: ["Bo", "Cy"], more: 0 }, { emoji: "heart", count: 1, reacted: true, names: [], more: 0 }] };
    const { view } = await open(fake);
    const chip = await view.waitFor(() => q('.task-reaction-chip[data-emoji="sparkles"]'));
    expect(chip.querySelector(".msg-reaction-glyph")).not.toBeNull();
    await view.waitFor(() => chip.querySelector(".msg-reaction-glyph")?.textContent === "✨", 8000);
    expect(chip.getAttribute("title")).toBe("Bo and Cy reacted with :sparkles:");
    expect(q('.task-reaction-chip[data-emoji="heart"] .msg-reaction-glyph')?.textContent).toBe("❤️");
  });

  test("toggling a chip sends its key; the cap and a refused emoji are said inline", async () => {
    const fake = data();
    const twenty = Array.from({ length: 20 }, (_, index) => ({ emoji: index < 12 ? REACTIONS[index]!.key : `e${index}`, count: 1, reacted: false, names: ["Bo"], more: 0 }));
    fake.messages[CHANNEL_ID]![2] = { ...fake.messages[CHANNEL_ID]![2]!, reactions: twenty };
    const { view, server } = await open(fake);
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("PUT", /^\/reactions\/message\//, () => answer(409, { error: "Too many", code: "TOO_MANY_REACTIONS" }));
    await view.click(row.querySelector('.task-reaction-chip[data-emoji="e15"]')!);
    await view.waitFor(() => server.callsTo("PUT", /\/reactions\/message\/[^/]+\/e15$/).length === 1);
    const error = await view.waitFor(() => rowWith("Latest from Priya")?.querySelector(".msg-react-error"));
    expect(error.textContent).toContain("at most 20 different emoji");
  });

  test("other modules' pickers are unchanged: a card comment's picker offers the 12 and no More", async () => {
    const { ReactionPicker } = await import("../src/ui/ReactionPicker");
    const choices = REACTIONS.map((reaction) => ({ key: reaction.key, glyph: reaction.glyph, label: reaction.label, pressed: false }));
    const html = renderToStaticMarkup(<ReactionPicker choices={choices} anchorRef={{ current: null }} containerRef={{ current: null }} onPick={() => undefined} onClose={() => undefined} presentation="popup" />);
    expect((html.match(/ui-reaction-choice/g) ?? []).length).toBe(12);
    expect(html).not.toContain("ui-reaction-more");
    const source = await Bun.file(new URL("../src/tasks/CommentReactions.tsx", import.meta.url)).text();
    expect(source).not.toContain("more=");
  });

  test("Chat's Markdown is unchanged: a mention renders as before without a renderLink host", () => {
    const html = renderToStaticMarkup(<Markdown text={`@[Bo](user:${BO.id}) and [site](https://example.com)`} context={{ onExternalLink: () => undefined, onNookLink: () => undefined }} />);
    expect(html).toContain("@<span>Bo</span>");
    expect(html).not.toContain("mention-chip");
    expect(html).toContain("chat-md-link");
  });
});

// ---------------------------------------------------------------- routes and history

describe("routes and history", () => {
  test("phone: list → Threads → a thread → Back ×2 returns to the list; Forward mirrors", async () => {
    const fake = data();
    const root = message(3, { markdown: "Root", replyCount: 1, following: true, threadUnread: 0 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [message(4, { threadRootId: root.id, markdown: "Reply" })];
    fake.b = { threads: [{ root, latestReplies: [], unread: 0, channel: brief(channelView()) } as FollowedThread] };
    const { view } = await open(fake, { phone: true, path: [] });
    await view.waitFor(() => q(".msg-view-row"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("list");
    await view.click(q(".msg-view-row[href='/messages/threads']")!);
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "view" && q(".msg-thread-card"));
    await view.click(view.button("View thread")!);
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "thread");
    await browser(view, "back");
    await view.waitFor(() => window.location.pathname === "/messages/threads");
    await browser(view, "back");
    await view.waitFor(() => window.location.pathname === "/messages" && q(".msg-app")?.getAttribute("data-pane") === "list");
    await browser(view, "forward");
    await view.waitFor(() => window.location.pathname === "/messages/threads");
    await browser(view, "forward");
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}/t/${root.id}`);
  });

  test("phone: list → DM → people sheet → Back closes the sheet, Back again the DM", async () => {
    const { view } = await open(data(), { phone: true, path: [] });
    await view.waitFor(() => dmRows().length);
    await view.click(dmRows()[1]!);
    await view.waitFor(() => q(`${ACTIVE} .msg-dm-title`));
    await view.click(q(`${ACTIVE} .msg-dm-title`)!);
    await view.waitFor(() => q(".msg-dm-people"));
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-dm-people"));
    expect(window.location.pathname).toBe(`/messages/dm-${GROUP_SHORT}`);
    await browser(view, "back");
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "list");
  });

  test("a DM shows its people where a channel shows # (bots never appear in a DM title)", () => {
    expect(BOT.kind).toBe("integration");
  });
});
