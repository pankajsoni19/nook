import { describe, expect, test } from "bun:test";
import { agentRefusalText, type ChannelBrief, type FollowedThread } from "../shared/messages";
import { applyEvent, applyThreadState, applyThreadsUnread, forgetChannelExtras, initialState, postNoticeOf, receiveOwnReply, trackThreadsPage, type MessagesState } from "../src/messages/storeModel";
import { threadsUnreadCount } from "../src/messages/viewsModel";
import { mentionablesReloadMs } from "../src/messages/useMessageStream";
import { cardUnread, pinClamp, quickReplyKey, quickReplyOpen } from "../src/messages/viewsPageModel";
import { threadPathIn, threadPlace } from "../src/messages/routeModel";
import { channelMentionAsks } from "../src/ui/mentions/mentionTokensModel";
import { CHANNEL_ID, channelView, ME, message, messageId, summary } from "./support/messagesFixtures";

/** MSG-F (docs/plan/MESSAGES.md §11): the client models behind this wave's screens. */

describe("1a: a post's notice carries the server's wait", () => {
  test("a refusal with retryAfterS keeps it; the words say it", () => {
    const notice = postNoticeOf({ agent: { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 95 } });
    expect(notice).toEqual({ notInChannel: [], warnings: [], agent: "YOUR_LIMIT", agentWindow: "minute", agentRetryAfterS: 95 });
    expect(agentRefusalText(notice.agent!, notice.agentWindow, notice.agentRetryAfterS)).toBe("You've just asked agents here twice. Try again in about 2 minutes.");
  });

  test("no wait, a zero, a negative or a non-number: none (the sentence falls back to the window's longest)", () => {
    for (const retryAfterS of [undefined, 0, -5, Number.NaN, "60" as unknown as number]) {
      expect(postNoticeOf({ agent: { refused: "YOUR_LIMIT", window: "minute", retryAfterS } }).agentRetryAfterS).toBeNull();
    }
  });

  test("a started run or no agent at all leaves no refusal", () => {
    expect(postNoticeOf({ agent: { started: true, messageId: "m" } })).toEqual({ notInChannel: [], warnings: [], agent: null, agentWindow: null, agentRetryAfterS: null });
    expect(postNoticeOf({}).agent).toBeNull();
  });
});

describe("1c: the reload after mentionables.changed is spread", () => {
  test("between 0.4 and 1.4 seconds", () => {
    expect(mentionablesReloadMs(0)).toBe(400);
    expect(mentionablesReloadMs(0.5)).toBe(900);
    expect(mentionablesReloadMs(0.9999)).toBe(1400);
  });
});

describe("1b: the Threads row starts from the bootstrap's exact count", () => {
  const brief = { id: CHANNEL_ID } as unknown as ChannelBrief;
  const root = (n: number, unread: number, following = true) => message(n, { following, threadUnread: unread, replyCount: unread + 1 });
  const followed = (n: number, unread: number): FollowedThread => ({ root: root(n, unread), latestReplies: [], unread, channel: brief });
  const count = (state: MessagesState) => threadsUnreadCount(state.threadBadges, state.threadsBase);
  const updated = (state: MessagesState, n: number, unread: number, following = true) => applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, message: root(n, unread, following) } as never);
  const read = (state: MessagesState, n: number, unread = 0) => applyEvent(state, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: false, mentionCount: 0, hidden: false, threadRootId: messageId(n), following: true, threadUnread: unread } as never);
  // 30 followed threads with unread replies; the first Threads page names 20 of them.
  const start = () => trackThreadsPage(applyThreadsUnread({ ...initialState(ME.id), channels: [summary()] }, 30), Array.from({ length: 20 }, (_, index) => followed(index + 1, 2)));

  test("the first page's threads are not counted twice; beyond it the server's number holds", () => {
    expect(count(start())).toBe(30);
    // Without a server count (an older server): the threads known here (MSG-B).
    expect(count(trackThreadsPage(initialState(ME.id), [followed(1, 2), followed(2, 1)]))).toBe(2);
  });

  test("a frame for a thread on the first page (another reply) changes nothing; one read takes one off", () => {
    let state = updated(start(), 3, 3);
    expect(count(state)).toBe(30);
    state = read(state, 3);
    expect(count(state)).toBe(29);
    // The same read again (another tab, a retry): still 29.
    expect(count(read(state, 3))).toBe(29);
  });

  test("a thread beyond the first page: its first unread reply adds one, a later reply on one already counted does not", () => {
    // Thread 40 had nothing unread: this reply makes it unread (it was not in the 30).
    let state = updated(start(), 40, 1);
    expect(count(state)).toBe(31);
    state = updated(state, 40, 2);
    expect(count(state)).toBe(31);
    // Thread 41 already had unread replies (in the 30): a frame with 3 now does not add it again.
    expect(count(updated(state, 41, 3))).toBe(31);
  });

  test("reading a thread beyond the first page that the server counted takes it off once", () => {
    let state = read(start(), 50);
    expect(count(state)).toBe(29);
    state = read(state, 50);
    expect(count(state)).toBe(29);
    // Unread again in a frame: back.
    expect(count(updated(state, 50, 1))).toBe(30);
  });

  test("never negative, never below the threads known unread here", () => {
    let state = applyThreadsUnread(initialState(ME.id), 0);
    for (const n of [60, 61, 62]) state = read(state, n);
    expect(count(state)).toBe(0);
    state = updated(state, 63, 4);
    expect(count(state)).toBe(1);
  });

  test("an unfollow and a follow again, judged by the cached root's own state", () => {
    const cachedRoot = root(70, 2);
    let state: MessagesState = { ...start(), caches: { [CHANNEL_ID]: { channelId: CHANNEL_ID, view: channelView(), messages: [cachedRoot], pending: [], hasMoreBefore: false, hasMoreAfter: false, loaded: true, stale: false, newLineSeq: null } } };
    // Thread 70 is followed with 2 unread (counted in the 30, never on the first page): unfollowing it takes it off.
    state = applyThreadState(state, messageId(70), { following: false });
    expect(count(state)).toBe(29);
    // Following it again with its unread replies (the server's answer) brings it back.
    state = applyThreadState(state, messageId(70), { following: true, threadUnread: 2 });
    expect(count(state)).toBe(30);
  });

  test("a dropped conversation's known threads count no more; a new bootstrap starts again from its number", () => {
    const state = start();
    const withCache: MessagesState = { ...state, caches: { [CHANNEL_ID]: { channelId: CHANNEL_ID, view: channelView(), messages: [root(1, 2), root(2, 2)], pending: [], hasMoreBefore: false, hasMoreAfter: false, loaded: true, stale: false, newLineSeq: null } } };
    expect(count(forgetChannelExtras(withCache, CHANNEL_ID))).toBe(28);
    // A reconnect's bootstrap (more threads turned unread meanwhile): its number, the known ones already in it.
    const again = applyThreadsUnread(updated(state, 40, 1), 40);
    expect(count(again)).toBe(40);
    expect(count(read(again, 40))).toBe(39);
  });
});

describe("2: a pin's clamp", () => {
  test("long when the content is taller than the 9em box (a rounding pixel is not); opened keeps Show less; no measure keeps what was known", () => {
    expect(pinClamp({ scrollHeight: 420, clientHeight: 144 }, false, false)).toEqual({ long: true, clamped: true });
    expect(pinClamp({ scrollHeight: 145, clientHeight: 144 }, false, false)).toEqual({ long: false, clamped: false });
    expect(pinClamp({ scrollHeight: 60, clientHeight: 60 }, false, true)).toEqual({ long: false, clamped: false });
    expect(pinClamp({ scrollHeight: 420, clientHeight: 420 }, true, true)).toEqual({ long: true, clamped: false });
    expect(pinClamp(null, false, true)).toEqual({ long: true, clamped: true });
    expect(pinClamp(null, false, false)).toEqual({ long: false, clamped: false });
  });
});

describe("3: where a thread opened under a conversation belongs (D1596)", () => {
  const A = CHANNEL_ID;
  const B = "01a2451e-53d2-751e-b208-1302a86d00b2";
  test("its own conversation: here; another's: elsewhere, with that one's id; refused or made up: gone; not loaded yet: wait", () => {
    expect(threadPlace(A, null)).toEqual({ kind: "wait" });
    expect(threadPlace(A, { loaded: false, gone: false, root: null })).toEqual({ kind: "wait" });
    expect(threadPlace(A, { loaded: true, gone: false, root: { channelId: A } })).toEqual({ kind: "here" });
    expect(threadPlace(A, { loaded: true, gone: false, root: { channelId: B } })).toEqual({ kind: "elsewhere", channelId: B });
    // The server's 404 (unreadable, deleted or no such message) is one state: nothing tells them apart (T810).
    expect(threadPlace(A, { loaded: false, gone: true, root: null })).toEqual({ kind: "gone" });
    expect(threadPlace(A, { loaded: true, gone: true, root: { channelId: B } })).toEqual({ kind: "gone" });
  });
  test("the replacing address is the thread under its own conversation's segment", () => {
    expect(threadPathIn({ name: "design", shortId: "4b8dkz2qra" }, messageId(5))).toEqual(["design-4b8dkz2qra", "t", messageId(5)]);
    expect(threadPathIn({ name: "", shortId: "4b8dkz2qra" }, messageId(5))).toEqual(["dm-4b8dkz2qra", "t", messageId(5)]);
  });
});

describe("5: quick reply on a Threads card", () => {
  const key = (over: Partial<Parameters<typeof quickReplyKey>[0]>) => quickReplyKey({ key: "a", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...over });
  test("Enter sends; Shift+Enter and Alt+Enter are new lines; nothing while an IME composes; Escape leaves the box", () => {
    expect(key({ key: "Enter" })).toBe("send");
    expect(key({ key: "Enter", ctrlKey: true })).toBe("send");
    expect(key({ key: "Enter", shiftKey: true })).toBeNull();
    expect(key({ key: "Enter", altKey: true })).toBeNull();
    expect(key({ key: "Enter", isComposing: true })).toBeNull();
    expect(key({ key: "Escape" })).toBe("blur");
    expect(key({ key: "x" })).toBeNull();
  });
  test("the box only in a conversation of yours (T812)", () => {
    expect(quickReplyOpen({ id: "a" }, [{ id: "a" }, { id: "b" }])).toBe(true);
    expect(quickReplyOpen({ id: "c" }, [{ id: "a" }])).toBe(false);
    expect(quickReplyOpen({ id: "c" }, [])).toBe(false);
    // Review F (L4): the can-post rule: an archived conversation (read-only) offers no box, even while listed.
    expect(quickReplyOpen({ id: "a" }, [{ id: "a", archivedAt: "2026-12-10T00:00:00.000Z" }])).toBe(false);
    expect(quickReplyOpen({ id: "a" }, [{ id: "a", archivedAt: null }])).toBe(true);
  });
  test("the card's new count clears once one of its own replies is back, not before and not for someone else's", () => {
    const sent = new Set(["c1"]);
    expect(cardUnread(3, [], sent)).toBe(3);
    expect(cardUnread(3, [{ clientId: "other" }, { clientId: null }], sent)).toBe(3);
    expect(cardUnread(3, [{ clientId: "c1" }], sent)).toBe(0);
    expect(cardUnread(3, [{ clientId: "c1" }], new Set())).toBe(3);
  });
  test("your own reply as the post answered is a live copy (the card shows it before or without its frame); a channel message is not", () => {
    const reply = message(9, { threadRootId: messageId(1), author: ME, clientId: "c1" });
    expect(receiveOwnReply(initialState(ME.id), reply).live?.[reply.id]?.clientId).toBe("c1");
    expect(receiveOwnReply(initialState(ME.id), message(10, { author: ME })).live?.[messageId(10)]).toBeUndefined();
  });
});

describe("6: @channel asks first at the note's size (D1597)", () => {
  const allowed = (reach: number) => ({ allowed: true, blocked: null, reach });
  test("at or above the note's 30, an @channel you may use asks; below, or where it notifies no one, it does not", () => {
    expect(channelMentionAsks("@channel the build is green", allowed(35))).toBe(true);
    expect(channelMentionAsks("hello @channel.", allowed(30))).toBe(true);
    expect(channelMentionAsks("hello @channel.", allowed(29))).toBe(false);
    // Not allowed (a member over the limit: the server ignores it, the note says why) or a DM: nothing to ask.
    expect(channelMentionAsks("hello @channel", { allowed: false, blocked: "Only managers can use @channel in conversations over 30 people", reach: 35 })).toBe(false);
    expect(channelMentionAsks("hello @channel", { allowed: false, blocked: null, reach: 1 })).toBe(false);
  });
  test("only a real mention: not in code, not inside a word, not without one", () => {
    expect(channelMentionAsks("run `@channel` in code", allowed(35))).toBe(false);
    expect(channelMentionAsks("```\n@channel\n```", allowed(35))).toBe(false);
    expect(channelMentionAsks("mail team@channels.example", allowed(35))).toBe(false);
    expect(channelMentionAsks("no mention at all", allowed(35))).toBe(false);
  });
  test("an edit asks only when it adds one", () => {
    expect(channelMentionAsks("plain words @channel", allowed(35), "plain words")).toBe(true);
    expect(channelMentionAsks("@channel already, still", allowed(35), "@channel already")).toBe(false);
    expect(channelMentionAsks("now @channel", allowed(35), "was `@channel` in code")).toBe(true);
  });
});
