import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "../src/api";
import { absoluteHref, channelSegment, formatMessagesPath, messagesRoute, parseMessagesSegments, phonePane, routeSegments } from "../src/messages/routeModel";
import { dayGroups, dayLabel, FIRST_FRAME_ROWS, firstUnreadSeq, formatterFor, fullTimeLabel, timeLabel, GROUP_WINDOW_MS, tailItems, lastReplyLabel, repliesLabel, systemText, timelineItems, type PendingMessage } from "../src/messages/timelineModel";
import {
  addPending, adjacentChannel, applyChannelView, applyEvent, applyTimelinePage, applyThreadPage, channelIdForShortId, emptyThread, failPending, findPending, initialState,
  insertMessage, lastOwnEditable, mergeMessages, newClientId, nextUnreadChannel, receiveMessage, removePending, renamePending, retryPending, trimCache, upsertSummary, type MessagesState
} from "../src/messages/storeModel";
import {
  bottomVisible, captureAnchor, isPinned, jumpPill, openTarget, readTarget, restoreScrollTop, rowOpenScrollTop, shouldLoadNewer, shouldLoadOlder, UNREAD_TOP_MARGIN_PX
} from "../src/messages/scrollModel";
import { composerHint, composerKeyAction, draftKey, editKeyAction, navigationKeyAction, pickerAnchorBox, readDraft, sendableText, writeDraft } from "../src/messages/composerModel";
import { failureText, retryAfterSeconds, unreachableText } from "../src/messages/api";
import {
  KEEP_ALIVE_PANES, keepPane, layoutFrom, LIST_NARROW_BELOW, LIST_WIDTH, LIST_WIDTH_NARROW, listWidth, messagesLayout, prunePanes, THREAD_MAX, THREAD_MIN, THREAD_SHARE, threadWidth, TIMELINE_MIN, type KeptPane
} from "../src/messages/layoutModel";
import { messagesBadge, sameCounts, unreadCountsOf } from "../src/messages/badgeModel";
import { omittedInFirstDay, paintsProgressively } from "../src/messages/timelineModel";
import { MESSAGE_LIMITS } from "../shared/messages";
import { BASE_TIME, BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";

/**
 * The Messages client's pure logic (docs/plan/MESSAGES.md §5.6 "Logic lives in model files"):
 * routes, timeline rows, the cache and event reducer with the optimistic send queue (D1522), the
 * scroll maths, the composer's keys and drafts, and failures in words.
 */

const UUID = messageId(7);

describe("routes (D1515)", () => {
  test("parse: a channel, its thread, a permalink; anything malformed is the list", () => {
    expect(parseMessagesSegments([])).toEqual([]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`])).toEqual([`engineering-${SHORT_ID}`]);
    expect(parseMessagesSegments([`Engineering-${SHORT_ID.toUpperCase()}`])).toEqual([`engineering-${SHORT_ID}`]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "t", UUID])).toEqual([`engineering-${SHORT_ID}`, "t", UUID]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "m", UUID])).toEqual([`engineering-${SHORT_ID}`, "m", UUID]);
    // MSG-I (D1617): a malformed thread id keeps its address (the pane says "not available"); an unknown kind, extra segments: the channel alone.
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "t", "not-a-uuid"])).toEqual([`engineering-${SHORT_ID}`, "t", "not-a-uuid"]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "m", "not-a-uuid"])).toEqual([`engineering-${SHORT_ID}`]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "x", UUID])).toEqual([`engineering-${SHORT_ID}`]);
    expect(parseMessagesSegments([`engineering-${SHORT_ID}`, "t", UUID, "more"])).toEqual([`engineering-${SHORT_ID}`]);
    expect(parseMessagesSegments(["<script>"])).toEqual([]);
    expect(parseMessagesSegments(["a".repeat(200)])).toEqual([]);
  });

  test("route, segments and URL round-trip; the phone pane follows the route", () => {
    const home = messagesRoute([]);
    expect(home).toEqual({ view: "home" });
    expect(phonePane(home)).toBe("list");
    const channel = messagesRoute([`engineering-${SHORT_ID}`]);
    expect(channel).toEqual({ view: "channel", segment: `engineering-${SHORT_ID}`, shortId: SHORT_ID, threadId: null, messageId: null });
    expect(phonePane(channel)).toBe("channel");
    const thread = messagesRoute([`engineering-${SHORT_ID}`, "t", UUID]);
    expect(phonePane(thread)).toBe("thread");
    expect(routeSegments(thread)).toEqual([`engineering-${SHORT_ID}`, "t", UUID]);
    const permalink = messagesRoute([`engineering-${SHORT_ID}`, "m", UUID]);
    expect(permalink).toMatchObject({ threadId: null, messageId: UUID });
    expect(phonePane(permalink)).toBe("channel");
    expect(formatMessagesPath([])).toBe("/messages");
    expect(formatMessagesPath(routeSegments(thread))).toBe(`/messages/engineering-${SHORT_ID}/t/${UUID}`);
  });

  test("the short id decides, the name is cosmetic; links are absolute on this origin", () => {
    expect(channelSegment({ name: "plan-budget", shortId: SHORT_ID })).toBe(`plan-budget-${SHORT_ID}`);
    expect(messagesRoute([`old-name-${SHORT_ID}`])).toMatchObject({ shortId: SHORT_ID });
    expect(absoluteHref("/messages/x", "http://nook.test/")).toBe("http://nook.test/messages/x");
  });
});

describe("timeline rows", () => {
  const now = new Date(BASE_TIME + 3 * 3600_000);

  test("the same author within five minutes groups into compact rows", () => {
    const rows = timelineItems([message(1), message(2), message(3, { author: ME }), message(4, { author: ME, createdAt: new Date(BASE_TIME + 4 * 60_000 + GROUP_WINDOW_MS).toISOString() })], [], { now });
    const compact = rows.filter((row) => row.type === "message").map((row) => row.type === "message" && row.compact);
    expect(compact).toEqual([false, true, false, false]);
  });

  test("a person through a key, an integration, a tombstone or a reply sent to the channel never groups", () => {
    const rows = timelineItems([
      message(1), message(2, { via: "ci-key" }), message(3, { via: "ci-key" }), message(4, { author: BOT }), message(5, { deleted: true }), message(6),
      message(7, { threadRootId: messageId(1), broadcast: true }), message(8)
    ], [], { now });
    expect(rows.filter((row) => row.type === "message").map((row) => row.type === "message" && row.compact)).toEqual([false, false, true, false, false, false, false, false]);
  });

  test("day dividers split days, each its own group (its sticky band stays inside it)", () => {
    const yesterday = new Date(BASE_TIME - 24 * 3600_000).toISOString();
    const rows = timelineItems([message(1, { createdAt: yesterday }), message(2)], [], { now });
    expect(rows.map((row) => row.type)).toEqual(["day", "message", "day", "message"]);
    const groups = dayGroups(rows);
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([["Yesterday", 1], ["Today", 1]]);
    expect(dayLabel(new Date(BASE_TIME).toISOString(), now)).toBe("Today");
    expect(dayLabel("2025-03-04T12:00:00.000Z", now, "en-US")).toContain("2025");
  });

  test("the New line sits before the first unread message and breaks grouping", () => {
    const rows = timelineItems([message(1), message(2), message(3)], [], { newLineSeq: 2, now });
    expect(rows.map((row) => row.type)).toEqual(["day", "message", "new", "message", "message"]);
    expect(rows[3]!.type === "message" && rows[3]!.compact).toBe(false);
    expect(rows[4]!.type === "message" && rows[4]!.compact).toBe(true);
  });

  test("the first unread skips your own messages, system rows and tombstones (T768)", () => {
    const list = [message(1), message(2, { author: ME }), message(3, { kind: "system", author: null }), message(4, { deleted: true }), message(5)];
    expect(firstUnreadSeq(list, 1, ME.id)).toBe(5);
    expect(firstUnreadSeq(list, 5, ME.id)).toBeNull();
    expect(firstUnreadSeq(list, null, ME.id)).toBeNull();
  });

  test("consecutive system messages are one row; a message ends the run", () => {
    const system = (seq: number) => message(seq, { kind: "system", author: null, system: { type: "joined", actor: PRIYA, users: [] } });
    const rows = timelineItems([system(1), system(2), message(3), system(4)], [], { now });
    expect(rows.filter((row) => row.type === "system").map((row) => row.type === "system" ? row.messages.length : 0)).toEqual([2, 1]);
  });

  test("pending sends follow the messages, keyed by clientId; a failed one stands alone", () => {
    const pending = (clientId: string, status: PendingMessage["status"]): PendingMessage => ({ clientId, channelId: CHANNEL_ID, threadRootId: null, broadcast: false, markdown: "hi", status, error: null, createdAt: new Date(BASE_TIME + 3 * 60_000).toISOString(), author: ME });
    const rows = timelineItems([message(2, { author: ME })], [pending("c1", "sending"), pending("c2", "failed"), pending("c3", "sending")], { now });
    expect(rows.filter((row) => row.type === "pending").map((row) => [row.key, row.type === "pending" && row.compact])).toEqual([["c1", true], ["c2", false], ["c3", false]]);
  });

  test("the first frame of a switch: the newest rows, starting with their day (perf budget, D1518)", () => {
    const yesterday = (seq: number) => message(seq, { createdAt: new Date(BASE_TIME - 24 * 3600_000 + seq * 1000).toISOString() });
    const rows = timelineItems([...Array.from({ length: 30 }, (_, index) => yesterday(index + 1)), ...Array.from({ length: 30 }, (_, index) => message(index + 31))], [], { now });
    const tail = tailItems(rows, FIRST_FRAME_ROWS);
    expect(tail[0]!.type).toBe("day");
    expect(tail.at(-1)).toBe(rows.at(-1)!);
    expect(tail.length).toBeLessThanOrEqual(FIRST_FRAME_ROWS + 1);
    expect(tail.length).toBeGreaterThanOrEqual(FIRST_FRAME_ROWS);
    // Today's band starts the tail when the cut lands inside today.
    const today = timelineItems(Array.from({ length: 60 }, (_, index) => message(index + 1)), [], { now });
    const cut = tailItems(today, 10);
    expect(cut.map((item) => item.type)).toEqual(["day", ...Array(10).fill("message")]);
    expect(tailItems(today, 500)).toBe(today);
  });

  test("time labels reuse one Intl formatter per locale and pattern (QA profile: a fifth of a switch)", () => {
    expect(formatterFor("en-US", { hour: "numeric" })).toBe(formatterFor("en-US", { hour: "numeric" }));
    expect(formatterFor("en-US", { hour: "numeric" })).not.toBe(formatterFor("de-DE", { hour: "numeric" }));
    const iso = "2026-12-05T15:04:00.000Z";
    expect(timeLabel(iso, "en-US")).toBe(new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }));
    expect(fullTimeLabel(iso, "en-US")).toBe(new Date(iso).toLocaleString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }));
  });

  test("system sentences, reply labels", () => {
    expect(systemText({ type: "added", actor: ME, users: [PRIYA, BOT, { ...PRIYA, name: "Lena" }] })).toBe("Ada Admin added Priya Patel, Deploy Bot, and Lena.");
    expect(systemText({ type: "renamed", actor: null, users: [], from: "a", to: "b" })).toBe("Someone renamed the channel from #a to #b.");
    expect(systemText(null)).toBe("");
    expect(repliesLabel(1)).toBe("1 reply");
    expect(repliesLabel(12)).toBe("12 replies");
    expect(lastReplyLabel(null)).toBe("");
    expect(lastReplyLabel(new Date(BASE_TIME).toISOString(), new Date(BASE_TIME + 60_000))).toStartWith("Last reply today at ");
  });
});

describe("the cache and the stream (D1507, D1522)", () => {
  const loaded = (messages = [message(1), message(2)]): MessagesState => applyTimelinePage({ ...initialState(ME.id), channels: [summary()] }, CHANNEL_ID, { messages, hasMoreBefore: true, hasMoreAfter: false }, "latest");
  const pending = (clientId: string, extra: Partial<PendingMessage> = {}): PendingMessage => ({ clientId, channelId: CHANNEL_ID, threadRootId: null, broadcast: false, markdown: "hello", status: "sending", error: null, createdAt: new Date().toISOString(), author: ME, ...extra });

  test("insert and merge keep seq order and drop duplicates; an unchanged view keeps its object", () => {
    const list = [message(1), message(3)];
    expect(insertMessage(list, message(2)).map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(insertMessage(list, { ...message(3), markdown: "edited" })[1]!.markdown).toBe("edited");
    const same = message(1);
    const merged = mergeMessages([same, message(2)], [{ ...same }, message(4)]);
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 4]);
    expect(merged[0]).toBe(same);
  });

  test("the own message's ack swaps the pending row in place: no duplicate whichever arrives first", () => {
    let state = addPending(loaded(), pending("c1"));
    expect(state.caches[CHANNEL_ID]!.pending).toHaveLength(1);
    const acked = message(3, { author: ME, clientId: "c1" });
    // The POST answer first, then the stream's frame.
    state = receiveMessage(state, acked);
    expect(state.caches[CHANNEL_ID]!.pending).toHaveLength(0);
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1, 2, 3]);
    const again = applyEvent(state, { type: "message.created", channelId: CHANNEL_ID, messageId: acked.id, message: acked });
    expect(again.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1, 2, 3]);
    // The stream first, then the POST answer.
    let other = addPending(loaded(), pending("c2"));
    const echo = message(3, { author: ME, clientId: "c2" });
    other = applyEvent(other, { type: "message.created", channelId: CHANNEL_ID, messageId: echo.id, message: echo });
    other = receiveMessage(other, echo);
    expect(other.caches[CHANNEL_ID]!.messages.filter((item) => item.clientId === "c2")).toHaveLength(1);
    expect(other.caches[CHANNEL_ID]!.pending).toHaveLength(0);
    // The row's key is the clientId on both sides (timelineItems), so React keeps the element.
    const items = timelineItems(other.caches[CHANNEL_ID]!.messages, []);
    expect(items.some((item) => item.key === "c2")).toBe(true);
  });

  test("the queue: sending → failed → retry → sent; discard; a renamed send keeps its place", () => {
    let state = addPending(loaded(), pending("c1"));
    state = failPending(state, "c1", "Offline");
    expect(findPending(state, "c1")).toMatchObject({ status: "failed", error: "Offline" });
    state = retryPending(state, "c1");
    expect(findPending(state, "c1")).toMatchObject({ status: "sending", error: null });
    state = addPending(state, pending("c2"));
    state = renamePending(state, "c1", "c9");
    expect(state.caches[CHANNEL_ID]!.pending.map((item) => item.clientId)).toEqual(["c9", "c2"]);
    state = removePending(state, "c2");
    expect(findPending(state, "c2")).toBeNull();
  });

  test("a thread reply goes to its thread; one also sent to the channel goes to both", () => {
    const root = message(2, { replyCount: 0 });
    let state = applyThreadPage(loaded(), root.id, { root, replies: [], hasMore: false });
    state = addPending(state, pending("r1", { threadRootId: root.id }));
    expect(state.caches[CHANNEL_ID]!.pending).toHaveLength(0);
    expect(state.threads[root.id]!.pending).toHaveLength(1);
    state = addPending(state, pending("r2", { threadRootId: root.id, broadcast: true }));
    expect(state.caches[CHANNEL_ID]!.pending).toHaveLength(1);
    state = receiveMessage(state, message(3, { author: ME, clientId: "r1", threadRootId: root.id }));
    state = receiveMessage(state, message(4, { author: ME, clientId: "r2", threadRootId: root.id, broadcast: true }));
    expect(state.threads[root.id]!.replies.map((item) => item.seq)).toEqual([3, 4]);
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1, 2, 4]);
    expect(state.caches[CHANNEL_ID]!.pending).toHaveLength(0);
    expect(state.threads[root.id]!.pending).toHaveLength(0);
  });

  test("someone else's message makes the channel unread; yours and system rows do not", () => {
    let state = loaded();
    state = applyEvent(state, { type: "message.created", channelId: CHANNEL_ID, messageId: messageId(3), message: message(3, { author: ME }) });
    expect(state.channels[0]!.unread).toBe(false);
    state = applyEvent(state, { type: "message.created", channelId: CHANNEL_ID, messageId: messageId(4), message: message(4) });
    expect(state.channels[0]!.unread).toBe(true);
    state = applyEvent(state, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 4, unread: false });
    expect(state.channels[0]).toMatchObject({ unread: false, lastReadSeq: 4 });
  });

  test("a window away from the newest page does not gain live messages (no gap)", () => {
    const state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: [message(1)], hasMoreBefore: false, hasMoreAfter: true }, "around");
    const next = receiveMessage(state, message(50));
    expect(next.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1]);
  });

  test("updates, tombstones, deletes and reactions apply everywhere the message is cached", () => {
    const root = message(2, { replyCount: 1 });
    let state = applyThreadPage(loaded([message(1), root]), root.id, { root, replies: [message(3, { threadRootId: root.id })], hasMore: false });
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, messageId: root.id, message: { ...root, markdown: "edited", editedAt: new Date().toISOString() } });
    expect(state.caches[CHANNEL_ID]!.messages[1]!.markdown).toBe("edited");
    expect(state.threads[root.id]!.root!.markdown).toBe("edited");
    state = applyEvent(state, { type: "reaction.changed", channelId: CHANNEL_ID, messageId: root.id, reactions: [{ emoji: "thumbs_up", count: 1, reacted: true, users: [] }] as never });
    expect(state.threads[root.id]!.root!.reactions).toHaveLength(1);
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: messageId(3) });
    expect(state.threads[root.id]!.replies).toHaveLength(0);
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: root.id });
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1]);
    expect(state.threads[root.id]!.gone).toBe(true);
  });

  test("leaving (or being removed) drops the channel and its cache; renames follow into the list", () => {
    let state = applyChannelView(loaded(), channelView());
    state = applyChannelView(state, channelView({ name: "eng", href: `/messages/eng-${SHORT_ID}` }));
    expect(state.channels[0]!.name).toBe("eng");
    state = applyEvent(state, { type: "channel.updated", channelId: CHANNEL_ID, channel: summary({ name: "builds", topic: "t" }) });
    expect(state.caches[CHANNEL_ID]!.view!.name).toBe("builds");
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: PRIYA.id, memberCount: 9 });
    expect(state.caches[CHANNEL_ID]!.view!.memberCount).toBe(9);
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    expect(state.channels).toHaveLength(0);
    expect(state.caches[CHANNEL_ID]).toBeUndefined();
  });

  test("a fresh newest page keeps touching older history; a trim keeps the newest; the thread page appends", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: [message(1), message(2), message(3)], hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = applyTimelinePage(state, CHANNEL_ID, { messages: [message(3), message(4)], hasMoreBefore: true, hasMoreAfter: false }, "latest");
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([1, 2, 3, 4]);
    expect(state.caches[CHANNEL_ID]!.hasMoreBefore).toBe(false);
    state = trimCache(state, CHANNEL_ID, 2);
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual([3, 4]);
    expect(state.caches[CHANNEL_ID]!.hasMoreBefore).toBe(true);
    const root = message(9);
    let threads = applyThreadPage(state, root.id, { root, replies: [message(10)], hasMore: true });
    threads = applyThreadPage(threads, root.id, { root, replies: [message(11)], hasMore: false }, true);
    expect(threads.threads[root.id]!.replies.map((item) => item.seq)).toEqual([10, 11]);
    expect(emptyThread("x")).toMatchObject({ loaded: false, gone: false });
  });

  test("channel navigation (Alt+↑/↓, Alt+Shift+↑/↓) wraps; the last own editable message", () => {
    const list = ["a", "b", "c"].map((name, index) => summary({ id: name, shortId: `${name}000000000`, name, unread: index === 0 }));
    expect(adjacentChannel(list, "a", -1)!.id).toBe("c");
    expect(adjacentChannel(list, "c", 1)!.id).toBe("a");
    expect(adjacentChannel([], null, 1)).toBeNull();
    expect(nextUnreadChannel(list, "b", 1)!.id).toBe("a");
    expect(nextUnreadChannel(list, "a", 1)).toBeNull();
    expect(channelIdForShortId({ ...initialState(ME.id), channels: list }, "b000000000")).toBe("b");
    expect(upsertSummary(list, summary({ id: "0", name: "0" }))[0]!.id).toBe("0");
    expect(lastOwnEditable([message(1, { author: ME }), message(2), message(3, { author: ME, deleted: true })], ME.id)!.seq).toBe(1);
    expect(lastOwnEditable([message(2)], ME.id)).toBeNull();
  });

  test("clientIds fit the server's pattern", () => {
    expect(newClientId(() => 0.5, 1_700_000_000_000)).toMatch(/^[A-Za-z0-9_:.-]{1,64}$/);
    expect(newClientId()).not.toBe(newClientId());
  });
});

describe("scrolling (D1518)", () => {
  const metrics = (scrollTop: number, scrollHeight = 5000, clientHeight = 800) => ({ scrollTop, scrollHeight, clientHeight });

  test("sticks within 80 px of the bottom; read only with the bottom on screen", () => {
    expect(isPinned(metrics(4200))).toBe(true);
    expect(isPinned(metrics(4119))).toBe(false);
    expect(bottomVisible(metrics(4199))).toBe(true);
    expect(bottomVisible(metrics(4190))).toBe(false);
  });

  test("prepending keeps the first visible row exactly where it was (0 px drift)", () => {
    const rows = [{ key: "a", top: 0, height: 100 }, { key: "b", top: 100, height: 60 }, { key: "c", top: 160, height: 80 }];
    const anchor = captureAnchor(rows, 130)!;
    expect(anchor).toEqual({ key: "b", offset: -30 });
    // 2,000 px of older rows arrive above: b now starts at 2,100.
    const restored = restoreScrollTop(anchor, 2100);
    expect(restored).toBe(2130);
    expect(2100 - restored).toBe(anchor.offset);
    expect(captureAnchor([], 0)).toBeNull();
  });

  test("open target: a permalink, then the first unread (even over where you left it, B2), then where you left it, else the bottom", () => {
    expect(openTarget({ saved: { key: "x", offset: 4 }, permalinkKey: "p", unreadKey: "new-line" })).toEqual({ kind: "row", key: "p" });
    expect(openTarget({ saved: { key: "x", offset: 4 }, permalinkKey: null, unreadKey: "new-line" })).toEqual({ kind: "row", key: "new-line" });
    expect(openTarget({ saved: "bottom", permalinkKey: null, unreadKey: "new-line" })).toEqual({ kind: "row", key: "new-line" });
    expect(openTarget({ saved: { key: "x", offset: 4 }, permalinkKey: null, unreadKey: null })).toEqual({ kind: "anchor", anchor: { key: "x", offset: 4 } });
    expect(openTarget({ saved: null, permalinkKey: null, unreadKey: "new-line" })).toEqual({ kind: "row", key: "new-line" });
    expect(openTarget({ saved: null, permalinkKey: null, unreadKey: null })).toEqual({ kind: "bottom" });
    // A thread whose replies fit opens at its top (its first message whole); a saved place still wins.
    expect(openTarget({ saved: null, permalinkKey: null, unreadKey: null, headFirst: true })).toEqual({ kind: "top" });
    expect(openTarget({ saved: "bottom", permalinkKey: null, unreadKey: null, headFirst: true })).toEqual({ kind: "bottom" });
  });

  test("opening at a row leaves room for the sticky day band above it, or the bottom when the rest fits", () => {
    // Regression (QA 1585): the New line opened 24 px from the top, under the 36 px day band.
    expect(UNREAD_TOP_MARGIN_PX).toBeGreaterThanOrEqual(36 + 8);
    expect(rowOpenScrollTop(1000, metrics(0))).toBe(1000 - UNREAD_TOP_MARGIN_PX);
    expect(rowOpenScrollTop(4900, metrics(0))).toBe(4200);
    expect(rowOpenScrollTop(10, metrics(0))).toBe(0);
  });

  test("the pill: new messages while scrolled up, else the way back to the newest whenever not at the bottom (B2)", () => {
    expect(jumpPill({ pinned: false, hasMoreAfter: false, newBelow: 1 })).toEqual({ label: "1 new message" });
    expect(jumpPill({ pinned: false, hasMoreAfter: false, newBelow: 150 })).toEqual({ label: "99+ new messages" });
    expect(jumpPill({ pinned: true, hasMoreAfter: false, newBelow: 3 })).toBeNull();
    expect(jumpPill({ pinned: true, hasMoreAfter: true, newBelow: 0 })).toEqual({ label: "Jump to recent" });
    // Regression (B2): a little above the bottom (not "far") still offers the way down.
    expect(jumpPill({ pinned: false, hasMoreAfter: false, newBelow: 0 })).toEqual({ label: "Jump to recent" });
    expect(jumpPill({ pinned: true, hasMoreAfter: false, newBelow: 0 })).toBeNull();
  });

  test("older and newer pages load near the edges; read targets move forward only", () => {
    expect(shouldLoadOlder(metrics(500), true, false)).toBe(true);
    expect(shouldLoadOlder(metrics(500), false, false)).toBe(false);
    expect(shouldLoadOlder(metrics(500), true, true)).toBe(false);
    expect(shouldLoadNewer(metrics(3700), true, false)).toBe(true);
    expect(readTarget(10, 5, false)).toBe(10);
    expect(readTarget(5, 5, false)).toBeNull();
    expect(readTarget(5, 5, true)).toBe(5);
    expect(readTarget(null, 5, true)).toBeNull();
  });
});

describe("the composer's keys and drafts", () => {
  const key = (input: Parameters<typeof composerKeyAction>[0], context = { touch: false, empty: false }) => composerKeyAction(input, context);

  test("Enter sends, Shift+Enter is a new line, nothing during IME composition", () => {
    expect(key({ key: "Enter" })).toBe("send");
    expect(key({ key: "Enter", shiftKey: true })).toBeNull();
    expect(key({ key: "Enter", isComposing: true })).toBeNull();
    expect(key({ key: "Enter", keyCode: 229 })).toBeNull();
    expect(key({ key: "Enter", ctrlKey: true })).toBe("send");
    expect(key({ key: "Enter", altKey: true })).toBeNull();
  });

  test("on touch Enter is a new line (Send sends)", () => {
    expect(key({ key: "Enter" }, { touch: true, empty: false })).toBeNull();
    expect(key({ key: "Enter", metaKey: true }, { touch: true, empty: false })).toBe("send");
  });

  test("Up in an empty composer edits; Escape; Alt+arrows navigate channels", () => {
    expect(key({ key: "ArrowUp" }, { touch: false, empty: true })).toBe("edit-last");
    expect(key({ key: "ArrowUp" }, { touch: false, empty: false })).toBeNull();
    expect(key({ key: "Escape" })).toBe("escape");
    expect(key({ key: "ArrowUp", altKey: true })).toBe("channel-prev");
    expect(key({ key: "ArrowDown", altKey: true, shiftKey: true })).toBe("unread-next");
    expect(navigationKeyAction({ key: "ArrowUp", altKey: true, ctrlKey: true })).toBeNull();
  });

  test("inline edit: Enter saves (not on touch, not composing), Escape cancels", () => {
    expect(editKeyAction({ key: "Enter" }, { touch: false })).toBe("save");
    expect(editKeyAction({ key: "Enter" }, { touch: true })).toBeNull();
    expect(editKeyAction({ key: "Enter", isComposing: true }, { touch: false })).toBeNull();
    expect(editKeyAction({ key: "Enter", shiftKey: true }, { touch: false })).toBeNull();
    expect(editKeyAction({ key: "Escape" }, { touch: false })).toBe("cancel");
  });

  test("sendable text and the hint", () => {
    expect(sendableText("  \n ")).toBeNull();
    expect(sendableText("hi  \n")).toBe("hi");
    expect(sendableText("x".repeat(MESSAGE_LIMITS.body + 1))).toBeNull();
    expect(composerHint({ touch: false, length: 0 })).toContain("Enter to send");
    expect(composerHint({ touch: false, length: MESSAGE_LIMITS.body + 5 })).toBe("5 characters over the limit");
  });

  test("regression (QA 1585): the emoji picker is anchored on the whole composer box, right-aligned with it", () => {
    const box = { top: 800, left: 520, width: 1048, height: 70, right: 1568 };
    const button = { top: 832, left: 1446, width: 32, height: 32 };
    // The anchor spans the box's height (the popover goes above or below it, never over the text or Send).
    expect(pickerAnchorBox(box, button, 330)).toEqual({ top: 800, left: 1238, width: 32, height: 70 });
    // Before the popover is measured: the button's left; a box narrower than the popover: the box's left.
    expect(pickerAnchorBox(box, button, 0).left).toBe(1446);
    expect(pickerAnchorBox({ top: 0, left: 10, width: 200, height: 40 }, button, 330).left).toBe(10);
    expect(pickerAnchorBox(null, button, 330)).toEqual({ top: 832, left: 1446, width: 32, height: 32 });
  });

  test("drafts per channel and per thread; empty ones are removed; refused storage is ignored", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    const u = "u1";
    writeDraft({ userId: u, channelId: "c" }, "channel draft", storage);
    writeDraft({ userId: u, channelId: "c", threadRootId: "r" }, "thread draft", storage);
    expect(readDraft({ userId: u, channelId: "c" }, storage)).toBe("channel draft");
    expect(readDraft({ userId: u, channelId: "c", threadRootId: "r" }, storage)).toBe("thread draft");
    expect(draftKey({ userId: u, channelId: "c", threadRootId: "r" })).not.toBe(draftKey({ userId: u, channelId: "c" }));
    writeDraft({ userId: u, channelId: "c" }, "   ", storage);
    expect(store.has(draftKey({ userId: u, channelId: "c" }))).toBe(false);
    const refusing = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
    expect(readDraft({ userId: u, channelId: "c" }, refusing)).toBe("");
    expect(() => writeDraft({ userId: u, channelId: "c" }, "x", refusing)).not.toThrow();
  });
});

describe("failures in words", () => {
  test("429 says how long to wait; known codes; offline", () => {
    const limited = new ApiError("Slow down a little.", 429, { code: "RATE_LIMITED", retryAfter: 12 });
    expect(retryAfterSeconds(limited)).toBe(12);
    expect(failureText(limited, "x")).toBe("Slow down a little: try again in 12 seconds.");
    expect(failureText(new ApiError("", 429, { code: "RATE_LIMITED" }), "x")).toBe("Slow down a little: try again in a moment.");
    expect(failureText(new ApiError("", 409, { code: "LAST_OWNER" }), "x")).toContain("owner");
    expect(failureText(new ApiError("", 404, {}), "x")).toBe("This is no longer available.");
    expect(failureText(new ApiError("", 503, {}), "x")).toContain("server");
    // No answer at all: offline only when the browser says so, else Nook did not answer (C: "Couldn't reach Nook").
    expect(failureText(new TypeError("fetch"), "x")).toBe(unreachableText());
    expect(unreachableText(false)).toBe("You appear to be offline.");
    expect(unreachableText(true)).toBe("Couldn't reach Nook.");
    expect(failureText("odd", "fallback")).toBe("fallback");
  });
});

describe("MSG-B: the thread ladder (D1535)", () => {
  test("by the module's width: three columns, then the channel column collapses, then the thread replaces the timeline", () => {
    // Without a thread: the channel column and the timeline, at any width.
    for (const width of [0, 600, 1040, 1585]) expect(messagesLayout(width, false)).toBe("columns");
    // 1585 with the sidebar expanded (1345) and 1280 with it (1040): three columns, the thread 340–400.
    expect(messagesLayout(1345, true)).toBe("three");
    expect(threadWidth(1345)).toBe(400);
    expect(messagesLayout(1040, true)).toBe("three");
    expect(threadWidth(1040)).toBe(340);
    expect(listWidth(1040)).toBe(232);
    expect(listWidth(1100)).toBe(260);
    // ~1000 px of window with the sidebar in the rail (944): the channel column gives way.
    expect(messagesLayout(944, true)).toBe("side");
    // ~800 px of window with the rail (744), and phones: the thread replaces the timeline.
    expect(messagesLayout(744, true)).toBe("replace");
    expect(messagesLayout(390, true)).toBe("replace");
    // The edges: three columns from 1012 (232 + 440 + 340), side by side from 780 (440 + 340).
    expect(layoutFrom("three")).toBe(1012);
    expect(layoutFrom("side")).toBe(780);
    expect(messagesLayout(1011, true)).toBe("side");
    expect(messagesLayout(779, true)).toBe("replace");
    // In every thread layout the timeline keeps at least 440 px where it is shown, and the thread 340–400.
    for (let width = 780; width <= 2400; width += 7) {
      const thread = threadWidth(width);
      expect(thread).toBeGreaterThanOrEqual(THREAD_MIN);
      expect(thread).toBeLessThanOrEqual(THREAD_MAX);
      const list = messagesLayout(width, true) === "three" ? listWidth(width) : 0;
      expect(width - list - thread).toBeGreaterThanOrEqual(TIMELINE_MIN);
    }
  });

  test("the CSS carries the same thresholds and never overlays the thread (regression: QA 1280 cut cards and tables)", () => {
    const css = readFileSync(join(import.meta.dir, "../src/messages/messages.css"), "utf8");
    expect(css).toContain(`@container msg-app (max-width: ${layoutFrom("three") - 1}px)`);
    expect(css).toContain(`@container msg-app (max-width: ${layoutFrom("side") - 1}px)`);
    expect(css).toContain(`@container msg-app (max-width: ${LIST_NARROW_BELOW - 1}px) { .msg-layout { grid-template-columns: ${LIST_WIDTH_NARROW}px minmax(0, 1fr); } }`);
    expect(css).toContain(`.msg-layout { position: relative; flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: ${LIST_WIDTH}px minmax(0, 1fr);`);
    expect(css).toContain(`.msg-channel-pane.msg-has-thread { grid-template-columns: minmax(0, 1fr) clamp(${THREAD_MIN}px, ${THREAD_SHARE * 100}cqi, ${THREAD_MAX}px); }`);
    // Nothing positions the thread over the timeline any more, at any width.
    const thread = css.match(/\.msg-thread-pane[^{]*\{[^}]*\}/g) ?? [];
    expect(thread.length).toBeGreaterThan(2);
    for (const rule of thread) expect(rule).not.toMatch(/position:\s*(absolute|fixed)|box-shadow/);
    // Step 3: the channel under the thread is not drawn (and so not read out or focused).
    const step3 = css.slice(css.indexOf(`@container msg-app (max-width: ${layoutFrom("side") - 1}px)`));
    expect(step3).toMatch(/\.msg-channel-pane\.msg-has-thread > :is\(\.msg-channel-header, \.msg-timeline-wrap, \.msg-composer-slot\) \{ visibility: hidden; \}/);
    // The jump pill and the day band are centred on the timeline: no offsets for a covered part.
    expect(css).not.toMatch(/\.msg-jump \{ left: max\(/);
    expect(css).not.toMatch(/\.msg-day \{ padding-right/);
  });
});

describe("MSG-B: keep-alive panes (D1534)", () => {
  const same = (left: string, right: string) => left === right;
  test("the four most recently used stay (MSG-E fixes: a 4-channel rotation never remounts), in the order first opened; the least recently used goes", () => {
    let panes = keepPane<string>([], "a", "a/");
    panes = keepPane(panes, "b", "b/");
    panes = keepPane(panes, "c", "c/");
    panes = keepPane(panes, "e", "e/");
    expect(panes.map((pane) => pane.shortId)).toEqual(["a", "b", "c", "e"]);
    // Back to a: a visibility flip, the DOM order unchanged.
    panes = keepPane(panes, "a", "a/");
    expect(panes.map((pane) => pane.shortId)).toEqual(["a", "b", "c", "e"]);
    // A fifth: b (least recently used) goes, not a.
    panes = keepPane(panes, "d", "d/");
    expect(panes.map((pane) => pane.shortId)).toEqual(["a", "c", "e", "d"]);
    expect(KEEP_ALIVE_PANES).toBe(4);
    // Nothing changed: the same array (no render).
    expect(keepPane(panes, "d", "d/", same)).toBe(panes);
    // A pane remembers the route it last showed (its thread).
    panes = keepPane(panes, "d", "d/t/1", same);
    expect(panes.find((pane) => pane.shortId === "d")!.route).toBe("d/t/1");
  });

  test("a pane whose channel is gone (removed, left, a 404) is dropped; the one on screen stays", () => {
    const panes = ["a", "b", "c"].reduce((list, id) => keepPane(list, id, id), [] as KeptPane<string>[]);
    expect(prunePanes(panes, "c", () => true)).toBe(panes);
    expect(prunePanes(panes, "c", (id) => id !== "b").map((pane) => pane.shortId)).toEqual(["a", "c"]);
    expect(prunePanes(panes, "c", () => false).map((pane) => pane.shortId)).toEqual(["c"]);
  });

  test("the first frame of a long channel holds the place of its top day's rows still to come (no layout shift)", () => {
    const now = new Date(BASE_TIME + 400 * 60_000);
    const today = Array.from({ length: 50 }, (_, index) => message(index + 1, { createdAt: new Date(BASE_TIME + index * 60_000 + GROUP_WINDOW_MS * index).toISOString() }));
    const items = timelineItems(today, [], { now });
    const omitted = omittedInFirstDay(items, FIRST_FRAME_ROWS);
    expect(omitted).toBe(items.filter((item) => item.type !== "day").length - FIRST_FRAME_ROWS);
    expect(omitted).toBeGreaterThan(0);
    // The cut on a day's start, or nothing cut: nothing to hold.
    expect(omittedInFirstDay(items, items.length)).toBe(0);
    const twoDays = timelineItems([message(1, { createdAt: new Date(BASE_TIME - 86_400_000).toISOString() }), message(2), message(3)], [], { now });
    expect(omittedInFirstDay(twoDays, twoDays.length - 1)).toBe(0);
    // A first page (50, or 100 around the unread) paints whole: its day never grows after first paint.
    expect(paintsProgressively(MESSAGE_LIMITS.pageDefault)).toBe(false);
    expect(paintsProgressively(MESSAGE_LIMITS.pageMax)).toBe(false);
    expect(paintsProgressively(200)).toBe(true);
  });
});

describe("MSG-B: the sidebar badge (D1536)", () => {
  test("a yellow count for mentions (99+ past 99 in the sidebar), a dot for unread channels, else nothing", () => {
    expect(messagesBadge(null)).toBeNull();
    expect(messagesBadge({ unreadChannels: 0, mentions: 0 })).toBeNull();
    expect(messagesBadge({ unreadChannels: 2, mentions: 0 })).toEqual({ kind: "dot", label: "unread messages" });
    expect(messagesBadge({ unreadChannels: 2, mentions: 1 })).toEqual({ kind: "count", count: 1, label: "1 mention" });
    expect(messagesBadge({ unreadChannels: 0, mentions: 3 })).toEqual({ kind: "count", count: 3, label: "3 mentions" });
    expect(messagesBadge({ unreadChannels: 0, mentions: 140 })).toEqual({ kind: "count", count: 140, label: "100 or more mentions" });
  });

  test("the store's counts are the server's: unread channels, and the sum of mention counts", () => {
    expect(unreadCountsOf([])).toEqual({ unreadChannels: 0, mentions: 0 });
    expect(unreadCountsOf([summary({ unread: true }), summary({ unread: false, mentionCount: 2 }), summary({ unread: true, mentionCount: 1 })])).toEqual({ unreadChannels: 2, mentions: 3 });
    expect(sameCounts({ unreadChannels: 1, mentions: 0 }, { unreadChannels: 1, mentions: 0 })).toBe(true);
    expect(sameCounts({ unreadChannels: 1, mentions: 0 }, null)).toBe(false);
  });
});

test("no HTML strings anywhere in the Messages client (T764): no dangerouslySetInnerHTML, innerHTML or eval", () => {
  const dir = join(import.meta.dir, "../src/messages");
  const files = readdirSync(dir).filter((name) => /\.(tsx?|css)$/.test(name));
  expect(files.length).toBeGreaterThan(10);
  for (const name of files) {
    const source = readFileSync(join(dir, name), "utf8");
    expect(source).not.toContain("dangerouslySetInnerHTML");
    expect(source).not.toMatch(/\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|\beval\(|new Function\(/);
  }
});
