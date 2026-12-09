import { describe, expect, test } from "bun:test";
import { channelSegment, formatMessagesPath, formatSearchQuery, messagesRoute, parseMessagesRoute, parseMessagesSegments, parseSearchQuery, phonePane, routeSegments } from "../src/messages/routeModel";
import { addChosen, composerPlaceholder, conversationOrder, conversationTitle, countLabel, dmIntroText, isSelfDm, PICKER_MAX, pickerHint, pickerKeyAction, pickerResults, removeChosen, splitConversations } from "../src/messages/dmModel";
import { chipPlan, findMentions, insertMentionRow, mentionName, mentionRows, mentionTarget, moveRow, notInChannelText, plainMentions } from "../src/ui/mentions/mentionTokensModel";
import { anyNeedsCatalog, chipLabel, needsCatalog, reactionCapReached, reactionGlyphOf, reactionKeyForGlyph, reactionNameOf, reactionShortcode, stripTone } from "../src/messages/reactionModel";
import { mentionsRowCount, threadBadgesFrom, threadsRowCount, trackThreadBadge } from "../src/messages/viewsModel";
import { appendPage, conversationOptions, highlightParts, searchProblem, whenLabel } from "../src/messages/viewsPageModel";
import { applyEvent, applyReadUpdated, applyThreadState, initialState, removeFromNotice, setNotice, type MessagesState } from "../src/messages/storeModel";
import { unreadCountsOf, messagesBadge } from "../src/messages/badgeModel";
import { catalogFromFile, type CatalogFile } from "../src/ui/emojiModel";
import catalogFile from "../src/ui/emojiCatalog.json";
import type { ChannelSummary, FollowedThread, MessageAuthor, MessageView } from "../shared/messages";
import { ME, PRIYA, BOT, CHANNEL_ID, SHORT_ID, message, summary, channelView } from "./support/messagesFixtures";

/**
 * MSG-B client models (docs/plan/MESSAGES.md §7.2–7.7): routes for DMs and the module's views, the
 * DM list and people picker, @mentions (chips, copy text, the @ list), any-emoji reactions, the
 * Threads/Mentions/Search views, and the store reducer for `read.updated` (badges, hidden DMs, thread
 * follows). Pure: no DOM.
 */

const DM_SHORT = "13lpuo2n97";
const ASHA: MessageAuthor = { id: "00000000-0000-4000-8000-0000000000a1", name: "Asha Patel", avatarUrl: null, kind: "person" };
const BO: MessageAuthor = { id: "00000000-0000-4000-8000-0000000000b2", name: "Bo Lee", avatarUrl: null, kind: "person" };
const catalog = catalogFromFile(catalogFile as unknown as CatalogFile);

describe("routes: DMs, Threads, Mentions, Search", () => {
  test("a DM's segment is dm-<shortId>; a channel's is name-<shortId>", () => {
    expect(channelSegment({ name: "", shortId: DM_SHORT })).toBe(`dm-${DM_SHORT}`);
    expect(channelSegment({ name: "general", shortId: SHORT_ID })).toBe(`general-${SHORT_ID}`);
    expect(parseMessagesSegments([`dm-${DM_SHORT}`])).toEqual([`dm-${DM_SHORT}`]);
    expect(parseMessagesSegments([`DM-${DM_SHORT.toUpperCase()}`, "t", "00000000-0000-4000-9000-000000000001"])).toEqual([`dm-${DM_SHORT}`, "t", "00000000-0000-4000-9000-000000000001"]);
    expect(messagesRoute([`dm-${DM_SHORT}`])).toMatchObject({ view: "channel", shortId: DM_SHORT, threadId: null });
  });

  test("threads, mentions and search are views; anything after them is the list", () => {
    expect(parseMessagesSegments(["threads"])).toEqual(["threads"]);
    expect(parseMessagesSegments(["Mentions"])).toEqual(["mentions"]);
    expect(parseMessagesSegments(["search"])).toEqual(["search"]);
    expect(parseMessagesSegments(["threads", "x"])).toEqual([]);
    expect(messagesRoute(["threads"])).toEqual({ view: "threads" });
    expect(messagesRoute(["mentions"])).toEqual({ view: "mentions" });
    expect(messagesRoute(["search"], "?q=release+notes&channel=general-1yikza3c8a&from=abc")).toEqual({ view: "search", query: { q: "release notes", channel: "general-1yikza3c8a", from: "abc" } });
    expect(routeSegments({ view: "threads" })).toEqual(["threads"]);
    expect(phonePane({ view: "mentions" })).toBe("view");
    expect(phonePane({ view: "search", query: { q: "", channel: "", from: "" } })).toBe("view");
  });

  test("the search query round-trips; only the search page keeps a query string", () => {
    expect(formatSearchQuery({ q: "  a b  ", channel: "", from: "" })).toBe("?q=a+b");
    expect(formatSearchQuery({ q: "", channel: "", from: "" })).toBe("");
    expect(parseSearchQuery(formatSearchQuery({ q: "café & co", channel: "x-1", from: "u" }))).toEqual({ q: "café & co", channel: "x-1", from: "u" });
    expect(parseSearchQuery(`?q=${"a".repeat(500)}`).q).toHaveLength(200);
    expect(formatMessagesPath(["search"], "?q=x")).toBe("/messages/search?q=x");
    expect(formatMessagesPath([`general-${SHORT_ID}`], "?q=x")).toBe(`/messages/general-${SHORT_ID}`);
    expect(parseMessagesRoute(["search"], "?q=hi&junk=1")).toEqual({ path: ["search"], search: "?q=hi" });
    expect(parseMessagesRoute(["threads"], "?q=hi")).toEqual({ path: ["threads"], search: "" });
  });
});

describe("DMs: the list, titles, the picker", () => {
  const list = [
    summary({ id: "c1", name: "zeta", kind: "public" }),
    summary({ id: "d1", name: "", kind: "dm", title: "Asha Patel", people: [ASHA], lastSeq: 5 }),
    summary({ id: "c2", name: "alpha", kind: "private" }),
    summary({ id: "d2", name: "", kind: "group_dm", title: "Asha Patel, Bo Lee", people: [ASHA, BO], lastSeq: 9 })
  ] as ChannelSummary[];

  test("channels keep their order; DMs come newest activity first; Alt+↑/↓ walks channels then DMs", () => {
    const { channels, dms } = splitConversations(list);
    expect(channels.map((item) => item.id)).toEqual(["c1", "c2"]);
    expect(dms.map((item) => item.id)).toEqual(["d2", "d1"]);
    expect(conversationOrder(list).map((item) => item.id)).toEqual(["c1", "c2", "d2", "d1"]);
  });

  test("titles: the other people; notes to self says (you); a channel is its name", () => {
    expect(conversationTitle({ kind: "dm", name: "", people: [ASHA] }, ME.id)).toBe("Asha Patel");
    expect(conversationTitle({ kind: "group_dm", name: "", people: [ASHA, ME, BO] }, ME.id)).toBe("Asha Patel, Bo Lee");
    expect(conversationTitle({ kind: "dm", name: "", people: [ME] }, ME.id)).toBe(`${ME.name} (you)`);
    expect(isSelfDm({ kind: "dm", people: [ME] }, ME.id)).toBe(true);
    expect(conversationTitle({ kind: "public", name: "general" }, ME.id)).toBe("general");
    expect(conversationTitle({ kind: "dm", name: "", people: [], title: "Former person" }, ME.id)).toBe("Former person");
  });

  test("composer placeholder and the intro's words", () => {
    expect(composerPlaceholder({ kind: "public", name: "general" }, ME.id)).toBe("Message #general");
    expect(composerPlaceholder({ kind: "dm", name: "", people: [ASHA] }, ME.id)).toBe("Message Asha");
    expect(composerPlaceholder({ kind: "dm", name: "", people: [ME] }, ME.id)).toBe("Jot something down");
    expect(composerPlaceholder({ kind: "group_dm", name: "", people: [ASHA, BO, PRIYA, BOT] }, ME.id)).toBe("Message 4 people");
    expect(dmIntroText({ kind: "dm", name: "", people: [ASHA] }, ME.id).text).toBe("This is the very beginning of your direct message history with Asha Patel.");
    expect(dmIntroText({ kind: "group_dm", name: "", people: [ASHA, BO] }, ME.id).text).toContain("your conversation with Asha Patel, Bo Lee");
    expect(dmIntroText({ kind: "dm", name: "", people: [ME] }, ME.id).title).toBe("This is your space");
  });

  test("the picker: chips once each, at most 8, results without the chosen", () => {
    let chosen: MessageAuthor[] = [];
    chosen = addChosen(chosen, ASHA);
    chosen = addChosen(chosen, ASHA);
    expect(chosen).toEqual([ASHA]);
    for (let index = 0; index < 12; index += 1) chosen = addChosen(chosen, { ...BO, id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}` });
    expect(chosen).toHaveLength(PICKER_MAX);
    expect(PICKER_MAX).toBe(8);
    expect(removeChosen(chosen, ASHA.id)).toHaveLength(7);
    expect(pickerResults([ASHA, BO], [ASHA])).toEqual([BO]);
    expect(pickerHint(chosen)).toContain("at most 8");
    expect(pickerHint([])).toContain("several for a group");
    expect(pickerHint([ASHA, BO])).toContain("group of 3");
  });

  test("the picker's keys: type → ↑↓ → Enter adds; Backspace removes; Enter on empty opens", () => {
    expect(pickerKeyAction("ArrowDown", { query: "a", results: 2, chosen: 0, full: false })).toBe("down");
    expect(pickerKeyAction("ArrowUp", { query: "a", results: 0, chosen: 0, full: false })).toBeNull();
    expect(pickerKeyAction("Enter", { query: "a", results: 2, chosen: 0, full: false })).toBe("add");
    expect(pickerKeyAction("Enter", { query: "a", results: 2, chosen: 8, full: true })).toBeNull();
    expect(pickerKeyAction("Enter", { query: "", results: 2, chosen: 1, full: false })).toBe("open");
    expect(pickerKeyAction("Enter", { query: "", results: 2, chosen: 0, full: false })).toBeNull();
    expect(pickerKeyAction("Backspace", { query: "", results: 0, chosen: 2, full: false })).toBe("remove-last");
    expect(pickerKeyAction("Backspace", { query: "a", results: 0, chosen: 2, full: false })).toBeNull();
  });

  test("counts cap at 99+", () => {
    expect(countLabel(5)).toBe("5");
    expect(countLabel(99)).toBe("99");
    expect(countLabel(100)).toBe("99+");
  });
});

describe("mentions: chips, copy text, the @ list", () => {
  const md = `Hi @[Asha Patel](user:${ASHA.id}), see \`@[Bo](user:${BO.id})\` and @[channel](channel:${CHANNEL_ID})!`;

  test("mentions outside code are found in order; code is left as written", () => {
    expect(findMentions(md).map((item) => [item.kind, item.id])).toEqual([["user", ASHA.id], ["channel", CHANNEL_ID]]);
    expect(findMentions("```\n@[Bo](user:" + BO.id + ")\n```")).toEqual([]);
  });

  test("the renderer gets each recorded mention without its @ (one chip link); code keeps it", () => {
    const recorded = { users: { [ASHA.id]: "Asha Patel" }, channel: true, me: false };
    expect(chipPlan(md, recorded, CHANNEL_ID, "n0nce").markdown).toBe(`Hi [Asha Patel](n0nce:0), see \`@[Bo](user:${BO.id})\` and [channel](n0nce:1)!`);
    expect(chipPlan("no mentions @ all", recorded, CHANNEL_ID, "n0nce")).toEqual({ markdown: "no mentions @ all", chips: [] });
  });

  test("Copy text and previews: @Name with the current name, @channel; never the raw syntax", () => {
    const mentions = { users: { [ASHA.id]: "Asha P. (renamed)" }, channel: true, me: false };
    expect(plainMentions(md, mentions)).toBe(`Hi @Asha P. (renamed), see \`@[Bo](user:${BO.id})\` and @channel!`);
    expect(plainMentions(`@[Old Label](user:${BO.id})`, null)).toBe("@Old Label");
    expect(mentionName(mentions, ASHA.id, "x")).toBe("Asha P. (renamed)");
    expect(mentionName(mentions, BO.id, "Bo")).toBe("Bo");
  });

  test("hostile names stay text: brackets cannot be stored, Markdown and HTML are just characters", () => {
    expect(plainMentions(`@[<script>alert(1)</script>](user:${BO.id})`, { users: { [BO.id]: "**bold** <img src=x>" }, channel: false, me: false })).toBe("@**bold** <img src=x>");
    expect(mentionTarget(`user:${ASHA.id.toUpperCase()}`)).toEqual({ kind: "user", id: ASHA.id });
    expect(mentionTarget("javascript:alert(1)")).toBeNull();
    expect(mentionTarget(`channel:${CHANNEL_ID}`)).toEqual({ kind: "channel", id: CHANNEL_ID });
  });

  test("the @ list: members first as sent, @channel when allowed (first for 'cha'/'here', last when empty)", () => {
    const people = [{ ...ASHA, member: true }, { ...BO, member: false }];
    expect(mentionRows(people, false, "").map((row) => row.kind)).toEqual(["person", "person"]);
    expect(mentionRows(people, true, "").map((row) => row.kind)).toEqual(["person", "person", "channel"]);
    expect(mentionRows(people, true, "cha")[0]).toEqual({ kind: "channel" });
    expect(mentionRows(people, true, "her")[0]).toEqual({ kind: "channel" });
    expect(mentionRows(people, true, "asha").map((row) => row.kind)).toEqual(["person", "person"]);
  });

  test("inserting at the caret writes @Name (never the stored syntax) and a space (not doubled), with its token", () => {
    const trigger = { start: 4, query: "as" };
    expect(insertMentionRow("Hey @as", trigger, 7, { kind: "person", person: { ...ASHA, member: true } }, CHANNEL_ID))
      .toEqual({ text: "Hey @Asha Patel ", caret: "Hey @Asha Patel ".length, token: { text: "@Asha Patel", kind: "user", id: ASHA.id, at: 4 } });
    const mid = insertMentionRow("Hey @as there", trigger, 7, { kind: "channel" }, CHANNEL_ID);
    expect(mid.text).toBe("Hey @channel there");
    expect(mid.caret).toBe("Hey @channel ".length);
    expect(moveRow(3, 2, 1)).toBe(0);
    expect(moveRow(3, 0, -1)).toBe(2);
    expect(moveRow(0, 0, 1)).toBe(-1);
  });

  test("the not-in-channel notice names people", () => {
    expect(notInChannelText(["Priya"], "channel")).toBe("Priya is not in this channel.");
    expect(notInChannelText(["Priya", "Bo"], "channel")).toBe("Priya and Bo are not in this channel.");
    expect(notInChannelText(["A", "B", "C", "D"], "conversation")).toBe("A, B and 2 others are not in this conversation.");
  });
});

describe("any emoji as a reaction (D1542)", () => {
  test("glyphs: curated first, then the catalog; unknown or not loaded is null", () => {
    expect(reactionGlyphOf("thumbs_up", null)).toBe("👍");
    expect(reactionGlyphOf("sparkles", null)).toBeNull();
    expect(reactionGlyphOf("sparkles", catalog)).toBe("✨");
    expect(reactionGlyphOf("not_an_emoji_at_all", catalog)).toBeNull();
    expect(needsCatalog("heart")).toBe(false);
    expect(needsCatalog("100")).toBe(true);
    expect(anyNeedsCatalog([{ emoji: "heart", count: 1, reacted: false, names: [], more: 0 }])).toBe(false);
    expect(anyNeedsCatalog([{ emoji: "taco", count: 1, reacted: false, names: [], more: 0 }])).toBe(true);
  });

  test("a pick becomes the stored key: curated key for the 12, the canonical shortcode otherwise, base emoji for a skin tone", () => {
    expect(reactionKeyForGlyph("👍", catalog)).toBe("thumbs_up");
    expect(reactionKeyForGlyph("👍🏽", catalog)).toBe("thumbs_up");
    expect(reactionKeyForGlyph("❤️", catalog)).toBe("heart");
    expect(reactionKeyForGlyph("✨", catalog)).toBe("sparkles");
    expect(reactionKeyForGlyph("👋🏿", catalog)).toBe(catalog.byKey.get("👋")!.shortcodes[0]);
    expect(stripTone("👋🏿")).toBe("👋");
    expect(reactionKeyForGlyph("zz", catalog)).toBeNull();
  });

  test("names, shortcodes and labels", () => {
    expect(reactionNameOf("thumbs_up", null)).toBe("Thumbs up");
    expect(reactionNameOf("sparkles", null)).toBe(":sparkles:");
    expect(reactionShortcode("thumbs_up")).toBe(":+1:");
    expect(reactionShortcode("taco")).toBe(":taco:");
    expect(chipLabel({ emoji: "taco", count: 2, reacted: true, names: ["Bo"], more: 0 }, "🌮", "taco", false, "Bo and you")).toBe("🌮 2: Bo and you. Press to remove yours.");
  });

  test("the 20-emoji cap: a new emoji past 20 is refused before asking; an existing one can always be added to", () => {
    const twenty = Array.from({ length: 20 }, (_, index) => ({ emoji: `e${index}`, count: 1, reacted: false, names: [], more: 0 }));
    expect(reactionCapReached(twenty, "taco")).toBe(true);
    expect(reactionCapReached(twenty, "e3")).toBe(false);
    expect(reactionCapReached(twenty.slice(0, 19), "taco")).toBe(false);
  });
});

describe("views: paging, counts, times, search", () => {
  test("pages append without repeats", () => {
    expect(appendPage([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }, { id: "c" }], (item) => item.id).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  test("the Mentions row counts channels' mentions (DMs count on their own row)", () => {
    expect(mentionsRowCount([{ kind: "public", mentionCount: 2 }, { kind: "dm", mentionCount: 5 }, { kind: "private", mentionCount: 1 }, { kind: "group_dm", mentionCount: 3 }])).toBe(3);
  });

  test("the Threads row: unread followed threads, kept live from roots seen", () => {
    const root = message(1, { following: true, threadUnread: 2 });
    const threads = [{ root, latestReplies: [], unread: 2, channel: { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", href: "", people: [] } }] as FollowedThread[];
    let badges = threadBadgesFrom(threads);
    expect(threadsRowCount(badges)).toBe(1);
    badges = trackThreadBadge(badges, { ...root, threadUnread: 0 });
    expect(threadsRowCount(badges)).toBe(0);
    badges = trackThreadBadge(badges, { ...root, following: false, threadUnread: 4 });
    expect(threadsRowCount(badges)).toBe(0);
    const same = trackThreadBadge(badges, { ...root, threadRootId: "x", following: null, threadUnread: null });
    expect(same).toBe(badges);
  });

  test("times: today, yesterday, this year, earlier", () => {
    const now = new Date(2026, 11, 5, 15, 0);
    expect(whenLabel(new Date(2026, 11, 5, 9, 30).toISOString(), now)).not.toContain(",");
    expect(whenLabel(new Date(2026, 11, 4, 9, 30).toISOString(), now)).toStartWith("Yesterday");
    expect(whenLabel(new Date(2026, 2, 4, 9, 30).toISOString(), now)).toContain(",");
    expect(whenLabel(new Date(2024, 2, 4).toISOString(), now)).toContain("2024");
    expect(whenLabel("nope", now)).toBe("");
  });

  test("the conversation filter: Any first, channels by name, then DMs", () => {
    const options = conversationOptions([
      summary({ shortId: "s2", kind: "dm", name: "", title: "Asha" }),
      summary({ shortId: "s1", kind: "public", name: "zeta" }),
      summary({ shortId: "s3", kind: "public", name: "alpha" })
    ], (channel) => channel.kind === "dm" ? channel.title : `#${channel.name}`);
    expect(options.map((option) => option.label)).toEqual(["Any conversation", "#alpha", "#zeta", "Asha"]);
  });

  test("snippets mark the searched words at word starts; plain text only", () => {
    expect(highlightParts("The release notes are out", "release")).toEqual([{ text: "The ", hit: false }, { text: "release", hit: true }, { text: " notes are out", hit: false }]);
    expect(highlightParts("prerelease", "release")).toEqual([{ text: "prerelease", hit: false }]);
    expect(highlightParts("a.b(c)", "(c")).toEqual([{ text: "a.b(", hit: false }, { text: "c", hit: true }, { text: ")", hit: false }]);
    expect(highlightParts("x", "")).toEqual([{ text: "x", hit: false }]);
  });

  test("search failures in words: a 429 says how long to wait", () => {
    expect(searchProblem("RATE_LIMITED", 429, 4)).toEqual({ title: "Searching a little too fast", text: "Wait 4 seconds, then search again." });
    expect(searchProblem(null, 404, null).title).toContain("not available");
    expect(searchProblem(null, 500, null).title).toBe("Search could not load");
  });
});

describe("the store reducer: read.updated (badges, hidden DMs, threads) and notices", () => {
  const dm = summary({ id: "dm-1", shortId: DM_SHORT, kind: "dm", name: "", title: "Asha Patel", people: [ASHA], href: `/messages/dm-${DM_SHORT}`, lastSeq: 3 });
  const base = (): MessagesState => ({ ...initialState(ME.id), ready: true, channels: [summary(), dm] });

  test("a read.updated moves the badge: mentionCount, unread, lastReadSeq", () => {
    const next = applyReadUpdated(base(), { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 4, unread: true, mentionCount: 3, hidden: false });
    expect(next.channels.find((item) => item.id === CHANNEL_ID)).toMatchObject({ lastReadSeq: 4, unread: true, mentionCount: 3 });
    expect(unreadCountsOf(next.channels)).toEqual({ unreadChannels: 1, mentions: 3 });
    expect(messagesBadge(unreadCountsOf(next.channels))).toMatchObject({ kind: "count", count: 3 });
    // The same again changes nothing (the same state object: no render).
    expect(applyReadUpdated(next, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 4, unread: true, mentionCount: 3, hidden: false })).toBe(next);
  });

  test("hidden takes a DM out of the list; a new message brings it back with its summary", () => {
    const hidden = applyEvent(base(), { type: "read.updated", channelId: "dm-1", lastReadSeq: 3, unread: false, mentionCount: 0, hidden: true });
    expect(hidden.channels.map((item) => item.id)).toEqual([CHANNEL_ID]);
    const back = applyEvent(hidden, { type: "read.updated", channelId: "dm-1", lastReadSeq: 3, unread: true, mentionCount: 1, hidden: false, channel: { ...dm, lastSeq: 4 } });
    expect(back.channels.find((item) => item.id === "dm-1")).toMatchObject({ unread: true, mentionCount: 1, lastSeq: 4 });
  });

  test("thread fields set the root's follow and unread wherever it is cached, and the Threads row's count", () => {
    const root = message(7, { following: true, threadUnread: 0, replyCount: 2 });
    let state: MessagesState = { ...base(), caches: { [CHANNEL_ID]: { channelId: CHANNEL_ID, view: channelView(), messages: [root], pending: [], hasMoreBefore: false, hasMoreAfter: false, loaded: true, stale: false, newLineSeq: null } } };
    state = applyEvent(state, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: false, mentionCount: 0, hidden: false, threadRootId: root.id, following: true, threadUnread: 2 });
    expect(state.caches[CHANNEL_ID]!.messages[0]).toMatchObject({ following: true, threadUnread: 2 });
    expect(state.threadBadges).toEqual({ [root.id]: 2 });
    state = applyThreadState(state, root.id, { following: false });
    expect(state.caches[CHANNEL_ID]!.messages[0]!.following).toBe(false);
    expect(state.threadBadges).toEqual({});
  });

  test("a thread.updated frame keeps the Threads count live", () => {
    const root = message(8, { following: true, threadUnread: 3, replyCount: 3 }) as MessageView;
    const next = applyEvent(base(), { type: "thread.updated", channelId: CHANNEL_ID, messageId: root.id, message: root });
    expect(next.threadBadges).toEqual({ [root.id]: 3 });
  });

  test("a new message moves its DM up the list (lastSeq)", () => {
    const next = applyEvent(base(), { type: "message.created", channelId: "dm-1", messageId: "m", message: message(9, { channelId: "dm-1" }) });
    expect(next.channels.find((item) => item.id === "dm-1")!.lastSeq).toBe(9);
  });

  test("post notices: kept per message, emptied when everyone was added, cleared on dismiss", () => {
    let state = setNotice(base(), "m1", { notInChannel: [PRIYA, BO], warnings: [] });
    expect(state.notices.m1!.notInChannel).toHaveLength(2);
    state = removeFromNotice(state, "m1", [PRIYA.id]);
    expect(state.notices.m1!.notInChannel).toEqual([BO]);
    state = removeFromNotice(state, "m1", [BO.id]);
    expect(state.notices.m1).toBeUndefined();
    const none = base();
    expect(setNotice(none, "m2", { notInChannel: [], warnings: [] })).toBe(none);
    expect(setNotice(state, "m3", { notInChannel: [], warnings: [{ code: "CHANNEL_MENTION_NOT_ALLOWED", message: "@channel is for managers here." }] }).notices.m3!.warnings).toHaveLength(1);
  });
});
