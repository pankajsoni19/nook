import { describe, expect, test } from "bun:test";
import type { ReactionAggregate } from "../shared/reactions";
import type { ChannelSummary } from "../shared/messages";
import {
  addPending, applyBootstrap, applyChannelView, applyEvent, applyIfCurrent, applyThreadPage, applyTimelinePage, channelEpoch, dropChannel, ensureThread, failPending,
  initialState, lastOwnEditable, networkFailedSends, receiveMessage, retryPending, setReactions, setThreadFailed, stableReactions, type MessagesState
} from "../src/messages/storeModel";
import { channelKeysAllowed, draftKey, lastChannelKey, purgeOtherUsersStorage } from "../src/messages/composerModel";
import { revealScrollTop } from "../src/messages/scrollModel";
import { hasKnownBlock, type PendingMessage } from "../src/messages/timelineModel";
import { channelNameHint, tidyChannelName } from "../src/messages/routeModel";
import { listRows } from "../src/messages/ChannelList";
import { ACCESS, CHANNEL_ID, channelView, ME, message, summary } from "./support/messagesFixtures";

/**
 * Regression tests for the MSG-A code and UX reviews (A1–A9, B1–B5, C): the client's pure logic.
 * The reviewers' proof tests asserted the defects; these assert the fixed behaviour.
 */

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => message(from + index));
const pending = (clientId: string, extra: Partial<PendingMessage> = {}): PendingMessage => ({
  clientId, channelId: CHANNEL_ID, threadRootId: null, broadcast: false, markdown: "hi", status: "sending", error: null, createdAt: new Date().toISOString(), author: ME, ...extra
});
const reaction = (emoji: string, count = 1): ReactionAggregate => ({ emoji, count, reacted: false, names: [], more: 0 }) as unknown as ReactionAggregate;
const withChannel = (): MessagesState => applyChannelView({ ...initialState(ME.id), channels: [summary()], ready: true }, channelView());

describe("A1: drafts and the last channel are per person on this browser", () => {
  test("the keys name the person; another person's (and the old un-keyed) ones are purged when Messages starts", () => {
    expect(draftKey({ userId: "a", channelId: "c" })).toBe("nook.messages.a.draft.c");
    expect(draftKey({ userId: "a", channelId: "c", threadRootId: "r" })).toBe("nook.messages.a.draft.c.t.r");
    expect(draftKey({ userId: "a", channelId: "c" })).not.toBe(draftKey({ userId: "b", channelId: "c" }));
    expect(lastChannelKey("a")).toBe("nook.messages.a.last");
    const items = new Map<string, string>([
      ["nook.messages.a.draft.c", "A's draft"], ["nook.messages.b.draft.c", "B's draft"], ["nook.messages.draft.c", "legacy"],
      ["nook.messages.last", "legacy last"], ["nook.messages.b.last", "x"], ["nook.notes.keep", "other module"]
    ]);
    const storage = {
      get length() { return items.size; },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => { items.set(key, value); },
      removeItem: (key: string) => { items.delete(key); }
    };
    expect(purgeOtherUsersStorage("a", storage)).toBe(4);
    expect([...items.keys()].sort()).toEqual(["nook.messages.a.draft.c", "nook.notes.keep"]);
  });
});

describe("A2: losing access leaves nothing readable", () => {
  test("removal drops the channel's threads and unsent rows, not only its timeline", () => {
    let state = withChannel();
    state = applyTimelinePage(state, CHANNEL_ID, { messages: range(1, 3), hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = addPending(state, pending("w-1"));
    state = ensureThread(state, "root", CHANNEL_ID);
    state = applyThreadPage(state, "root", { root: message(1, { id: "root" }), replies: [message(2, { threadRootId: "root", markdown: "secret" })], hasMore: false });
    state = ensureThread(state, "elsewhere", "another-channel");
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    expect(state.caches[CHANNEL_ID]).toBeUndefined();
    expect(state.threads.root).toBeUndefined();
    expect(state.threads.elsewhere).toBeDefined();
    expect(state.channels).toHaveLength(0);
    expect(channelEpoch(state, CHANNEL_ID)).toBe(1);
  });

  test("a page that was already on its way when access ended changes nothing", () => {
    let state = withChannel();
    const epoch = channelEpoch(state, CHANNEL_ID);
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    const late = applyIfCurrent(state, CHANNEL_ID, epoch, (current) => applyTimelinePage(current, CHANNEL_ID, { messages: range(1, 5), hasMoreBefore: false, hasMoreAfter: false }, "older"));
    expect(late).toBe(state);
    expect(late.caches[CHANNEL_ID]).toBeUndefined();
    // A request started after the drop applies.
    const fresh = applyIfCurrent(state, CHANNEL_ID, channelEpoch(state, CHANNEL_ID), (current) => applyTimelinePage(current, CHANNEL_ID, { messages: range(1, 2), hasMoreBefore: false, hasMoreAfter: false }, "latest"));
    expect(fresh.caches[CHANNEL_ID]!.messages).toHaveLength(2);
  });

  test("a bootstrap that no longer lists a channel you were in drops it; a previewed public channel stays", () => {
    let state = withChannel();
    state = applyTimelinePage(state, CHANNEL_ID, { messages: range(1, 3), hasMoreBefore: false, hasMoreAfter: false }, "latest");
    const preview = channelView({ id: "pub", shortId: "pub0000000", name: "random" }, ACCESS.nonMember);
    state = applyChannelView(state, preview);
    state = applyTimelinePage(state, "pub", { messages: [message(1, { channelId: "pub" })], hasMoreBefore: false, hasMoreAfter: false }, "latest");
    const next = applyBootstrap(state, []);
    expect(next.caches[CHANNEL_ID]).toBeUndefined();
    expect(next.caches.pub).toBeDefined();
    expect(next.ready).toBe(true);
    // Still listed: kept.
    expect(applyBootstrap(state, [summary()]).caches[CHANNEL_ID]).toBeDefined();
  });

  test("a 404 drop is a no-op when nothing of the channel is held (the pane does not reload forever)", () => {
    const state = initialState(ME.id);
    expect(dropChannel(state, CHANNEL_ID, false)).toBe(state);
    expect(channelEpoch(dropChannel(state, CHANNEL_ID), CHANNEL_ID)).toBe(1);
  });
});

describe("A3: a window that does not reach the newest page never gains a message after a gap", () => {
  test("your own ack in a permalink window clears the pending row but is not placed after the gap (reviewer's case)", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: range(10, 20), hasMoreBefore: true, hasMoreAfter: true }, "around");
    state = addPending(state, pending("w-1"));
    state = receiveMessage(state, message(500, { author: ME, clientId: "w-1" }));
    const cache = state.caches[CHANNEL_ID]!;
    expect(cache.messages.at(-1)!.seq).toBe(20);
    expect(cache.pending).toHaveLength(0);
    expect(cache.hasMoreAfter).toBe(true);
    // Reading on down loads 21… after 20: nothing between is skipped.
    const next = applyTimelinePage(state, CHANNEL_ID, { messages: range(21, 30), hasMoreBefore: true, hasMoreAfter: true }, "newer");
    expect(next.caches[CHANNEL_ID]!.messages.map((item) => item.seq)).toEqual(range(10, 30).map((item) => item.seq));
  });
});

describe("A4: a stale cache is replaced by the newest page", () => {
  test("after a reset, older cached rows (maybe deleted or edited meanwhile) do not linger", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: range(1, 60), hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = { ...state, caches: { ...state.caches, [CHANNEL_ID]: { ...state.caches[CHANNEL_ID]!, stale: true } } };
    state = applyTimelinePage(state, CHANNEL_ID, { messages: range(11, 60), hasMoreBefore: true, hasMoreAfter: false }, "latest");
    const cache = state.caches[CHANNEL_ID]!;
    expect(cache.messages.some((item) => item.seq === 5)).toBe(false);
    expect(cache.messages[0]!.seq).toBe(11);
    expect(cache.hasMoreBefore).toBe(true);
    expect(cache.stale).toBe(false);
  });

  test("not stale: the newest page still joins the history it touches", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: range(1, 60), hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = applyTimelinePage(state, CHANNEL_ID, { messages: range(11, 61), hasMoreBefore: true, hasMoreAfter: false }, "latest");
    expect(state.caches[CHANNEL_ID]!.messages[0]!.seq).toBe(1);
  });
});

describe("A8: Up-to-edit never opens a card", () => {
  test("the newest own message is a card: nothing to edit (channel and thread alike)", () => {
    const card = message(3, { author: ME, blocks: [{ type: "header", text: "Deploy" }] as never });
    expect(lastOwnEditable([message(1, { author: ME }), card], ME.id)).toBeNull();
    expect(lastOwnEditable([card, message(4, { author: ME })], ME.id)!.seq).toBe(4);
  });
});

describe("A9: a card of unknown blocks falls back to its text", () => {
  test("known types draw; only unknown ones do not", () => {
    expect(hasKnownBlock([{ type: "header" }, { type: "chart" }])).toBe(true);
    expect(hasKnownBlock([{ type: "chart" }, { type: "carousel" }])).toBe(false);
    expect(hasKnownBlock([])).toBe(false);
  });
});

describe("B1: the edited row is shown whole", () => {
  test("a row whose bottom is below the view scrolls up just enough; one in view stays; a taller one shows its top", () => {
    const metrics = { scrollTop: 1000, scrollHeight: 3000, clientHeight: 600 };
    // The edit box (with Save and Cancel) ends 120 px below the view.
    expect(revealScrollTop(1500, 220, metrics)).toBe(1500 + 220 + 8 - 600);
    expect(revealScrollTop(1100, 100, metrics)).toBe(1000);
    expect(revealScrollTop(900, 100, metrics)).toBe(892);
    expect(revealScrollTop(1200, 900, metrics)).toBe(1192);
    expect(revealScrollTop(2900, 200, metrics)).toBe(2400);
  });
});

describe("B3: reaction chips keep their places", () => {
  test("existing chips keep their order whatever the counts; new ones are added at the end", () => {
    const shown = [reaction("heart", 1), reaction("tada", 1)];
    // The server (or an older answer) lists them in another order: the chips do not move.
    expect(stableReactions(shown, [reaction("tada", 2), reaction("heart", 1)]).map((item) => item.emoji)).toEqual(["heart", "tada"]);
    expect(stableReactions(shown, [reaction("fire", 1), reaction("tada", 2), reaction("heart", 1)]).map((item) => item.emoji)).toEqual(["heart", "tada", "fire"]);
    expect(stableReactions(shown, [reaction("tada", 1)]).map((item) => item.emoji)).toEqual(["tada"]);
    const same = [reaction("heart", 2), reaction("tada", 1)];
    expect(stableReactions(shown, same)).toBe(same);
  });

  test("a reaction.changed frame keeps the chips' order in the cache", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: [message(1, { reactions: [reaction("heart"), reaction("tada")] })], hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = applyEvent(state, { type: "reaction.changed", channelId: CHANNEL_ID, messageId: message(1).id, reactions: [reaction("tada", 2), reaction("heart", 1)] });
    expect(state.caches[CHANNEL_ID]!.messages[0]!.reactions.map((item) => item.emoji)).toEqual(["heart", "tada"]);
    expect(state.caches[CHANNEL_ID]!.messages[0]!.reactions[1]!.count).toBe(2);
    state = setReactions(state, message(1).id, [reaction("tada", 3), reaction("heart", 1)]);
    expect(state.caches[CHANNEL_ID]!.messages[0]!.reactions.map((item) => item.emoji)).toEqual(["heart", "tada"]);
    // A revalidated page in server order keeps the cached order too.
    state = applyTimelinePage(state, CHANNEL_ID, { messages: [message(1, { reactions: [reaction("tada", 3), reaction("heart", 1)] })], hasMoreBefore: false, hasMoreAfter: false }, "newer");
    expect(state.caches[CHANNEL_ID]!.messages[0]!.reactions.map((item) => item.emoji)).toEqual(["heart", "tada"]);
  });
});

describe("B4: a thread that fails to load", () => {
  test("is marked failed (Retry), and a new try clears it", () => {
    let state = ensureThread(initialState(ME.id), "root", CHANNEL_ID);
    state = setThreadFailed(state, "root", true);
    expect(state.threads.root!.failed).toBe(true);
    expect(setThreadFailed(state, "root", true)).toBe(state);
    state = applyThreadPage(state, "root", { root: message(1, { id: "root" }), replies: [], hasMore: false });
    expect(state.threads.root!.failed).toBe(false);
  });
});

describe("A6: Alt+↑/↓ only switches channel outside fields", () => {
  test("not from the inline edit, an input or a textarea; from a row or the page yes", () => {
    const element = (tagName: string, inEdit = false) => ({ tagName, isContentEditable: false, closest: (selector: string) => selector === ".msg-edit" && inEdit ? {} : null });
    expect(channelKeysAllowed(element("TEXTAREA", true))).toBe(false);
    expect(channelKeysAllowed(element("BUTTON", true))).toBe(false);
    expect(channelKeysAllowed(element("INPUT"))).toBe(false);
    expect(channelKeysAllowed({ tagName: "DIV", isContentEditable: true, closest: () => null })).toBe(false);
    expect(channelKeysAllowed(element("LI"))).toBe(true);
    expect(channelKeysAllowed(null)).toBe(true);
  });
});

describe("C: small fixes", () => {
  test("a send that failed only because Nook was unreachable is retried on reconnect; a refused one is not", () => {
    let state = applyTimelinePage(initialState(ME.id), CHANNEL_ID, { messages: [], hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = addPending(state, pending("w-net"));
    state = addPending(state, pending("w-refused"));
    state = failPending(state, "w-net", "Couldn't reach Nook.", true);
    state = failPending(state, "w-refused", "Too long", false);
    expect(networkFailedSends(state)).toEqual(["w-net"]);
    state = retryPending(state, "w-net");
    expect(networkFailedSends(state)).toEqual([]);
  });

  test("channel names: no trailing hyphen from the length cut; symbols only says what a name may contain; a taken name is said under the field", () => {
    const long = "This Is A Really Long Channel Name That Keeps Going Past Any Sensible Limit For A Sidebar Row 123456";
    expect(tidyChannelName(long).endsWith("-")).toBe(false);
    expect(channelNameHint("!!!", { touched: true })).toEqual({ text: "Use letters, numbers, - or _ in the name.", invalid: true });
    expect(channelNameHint("", { touched: true }).text).toBe("Enter a name");
    expect(channelNameHint("Plan Budget", { touched: false })).toEqual({ text: "Will be #plan-budget", invalid: false });
    expect(channelNameHint("plan", { touched: true, serverError: "That name is taken." })).toEqual({ text: "That name is taken.", invalid: true });
  });

  test("a previewed public channel gets a temporary row in its place by name, never a duplicate", () => {
    const mine: ChannelSummary[] = [summary({ id: "a", name: "alpha" }), summary({ id: "z", name: "zeta" })];
    const rows = listRows(mine, { id: "p", shortId: "p000000000", kind: "public", name: "middle", href: "/messages/middle-p000000000" });
    expect(rows.map((row) => [row.name, row.preview])).toEqual([["alpha", false], ["middle", true], ["zeta", false]]);
    expect(listRows(mine, { id: "a", shortId: "x", kind: "public", name: "alpha", href: "" })).toHaveLength(2);
    expect(listRows(mine, null)).toHaveLength(2);
  });
});
