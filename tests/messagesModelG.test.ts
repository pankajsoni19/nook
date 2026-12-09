import { describe, expect, test } from "bun:test";
import type { ChannelBrief, FollowedThread } from "../shared/messages";
import { applyEvent, applyThreadsUnread, initialState, settleCoveredFrame, trackThreadsPage, type MessagesState } from "../src/messages/storeModel";
import { settleCoveredThreads, threadsUnreadCount } from "../src/messages/viewsModel";
import { CHANNEL_ID, ME, message, messageId, summary } from "./support/messagesFixtures";

/**
 * MSG-G item 5b (D1608): at 390 the Threads row dropped by 2 after Back from a thread read in another
 * page. The page came back from the back-forward cache, fetched the bootstrap (whose count already had
 * the read) and the stream replayed the read: the stale badge said the thread was counted, so the replay
 * took one more off. A frame the bootstrap's count already has must not move the number.
 */
describe("5b: a replayed frame the bootstrap already counted does not move the Threads number", () => {
  const brief = { id: CHANNEL_ID } as unknown as ChannelBrief;
  const root = (n: number, unread: number, following = true) => message(n, { following, threadUnread: unread, replyCount: unread + 1 });
  const followed = (n: number, unread: number): FollowedThread => ({ root: root(n, unread), latestReplies: [], unread, channel: brief });
  const count = (state: MessagesState) => threadsUnreadCount(state.threadBadges, state.threadsBase);
  const read = (n: number) => ({ type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: false, mentionCount: 0, hidden: false, threadRootId: messageId(n), following: true, threadUnread: 0 }) as never;
  const updated = (n: number, unread: number) => ({ type: "message.updated", channelId: CHANNEL_ID, message: root(n, unread) }) as never;
  const covered = (state: MessagesState, event: never) => settleCoveredFrame(state, applyEvent(state, event));
  // The list page: 43 unread threads, the first Threads page named 20 of them (thread 1 among them).
  const listPage = () => trackThreadsPage(applyThreadsUnread({ ...initialState(ME.id), channels: [summary()] }, 43), Array.from({ length: 20 }, (_, index) => followed(index + 1, 2)));

  test("the QA sequence: restored page, fresh count 42 (the read in it), replayed read: 42, not 41", () => {
    let state = listPage();
    expect(count(state)).toBe(43);
    // Back from the cache: the bootstrap already has thread 1 read; this page's badge still says unread.
    state = applyThreadsUnread(state, 42);
    expect(count(state)).toBe(42);
    expect(count(covered(state, read(1)))).toBe(42);
    // The same frame as live news (after the bootstrap) is a read the count did not have: one off.
    expect(count(applyEvent(state, read(1)))).toBe(41);
  });

  test("then a later live answer makes thread 1 unread again: back to the server's 43", () => {
    let state = covered(applyThreadsUnread(listPage(), 42), read(1));
    state = applyEvent(state, updated(1, 1));
    expect(count(state)).toBe(43);
  });

  test("a replayed frame that turned a thread unread, and one for a thread never seen here, leave the count as the bootstrap said", () => {
    const state = applyThreadsUnread(listPage(), 44);
    expect(count(covered(state, updated(40, 1)))).toBe(44);
    expect(count(covered(state, read(41)))).toBe(44);
    // As live news both move it.
    expect(count(applyEvent(state, updated(40, 1)))).toBe(45);
    expect(count(applyEvent(state, read(41)))).toBe(43);
  });

  test("settleCoveredThreads: only the threads the frame moved are noted, as they are now; no base, no change", () => {
    const before = { count: 10, prior: { a: true, b: false } };
    expect(settleCoveredThreads(before, before, { a: 1 }, { a: 1 })).toBe(before);
    expect(settleCoveredThreads(before, null, { a: 1 }, {})).toBeNull();
    expect(settleCoveredThreads(before, before, { a: 1 }, {})).toEqual({ count: 10, prior: { a: false, b: false } });
    expect(settleCoveredThreads(before, { count: 10, prior: { a: true, b: false, c: true } }, { a: 1 }, { a: 1 })).toEqual({ count: 10, prior: { a: true, b: false, c: false } });
    expect(settleCoveredThreads(before, before, { a: 1 }, { a: 1, d: 2 })).toEqual({ count: 10, prior: { a: true, b: false, d: true } });
  });
});
