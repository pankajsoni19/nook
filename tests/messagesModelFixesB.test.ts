import { describe, expect, test } from "bun:test";
import type { MentionablePerson, MessageAuthor, UnreadCounts } from "../shared/messages";
import { authorActivity, chipPlan, displayMentions, insertMentionRow, mentionListCloses, mergeKnownNames, orderMentionRows, storedMentions, type MentionRow, type MentionToken } from "../src/ui/mentions/mentionTokensModel";
import { threadReadDue } from "../src/messages/viewsModel";
import { pagingStep } from "../src/messages/viewsPageModel";
import { createUnreadPoller, UNREAD_BACKOFF_MS, UNREAD_POLL_MS, type PollClock } from "../src/messages/badgeModel";

/** MSG-B review fixes, pure parts: @Name tokens both ways (D1545), chips only for recorded mentions, the @ list's rules, paging, thread reads, the badge's poll. */

const CH = "01a2451e-53d2-751e-b208-1302a86d00e5";
const DAN = "00000000-0000-4000-8000-0000000000d1";
const DAN2 = "00000000-0000-4000-8000-0000000000d2";
const ME = "00000000-0000-4000-8000-000000000001";
const person = (id: string, name: string, member = true): MentionablePerson => ({ id, name, avatarUrl: null, kind: "person", member });
const pick = (text: string, query: string, row: MentionRow) => {
  const start = text.lastIndexOf(`@${query}`);
  return insertMentionRow(text, { start, query }, text.length, row, CH);
};

describe("D1545: the box shows @Name; the stored syntax is made on send", () => {
  test("a picked name with spaces converts; the box never shows an id", () => {
    const first = pick("Thanks @Dan", "Dan", { kind: "person", person: person(DAN, "Daniel Kim") });
    expect(first.text).toBe("Thanks @Daniel Kim ");
    expect(first.text).not.toContain(DAN);
    expect(storedMentions(`${first.text}for this`, [first.token], { channelId: CH })).toBe(`Thanks @[Daniel Kim](user:${DAN}) for this`);
  });

  test("brackets and emoji in a name: shown as typed, the stored label drops the brackets", () => {
    const odd = pick("cc @Ro", "Ro", { kind: "person", person: person(DAN, "Ro [ops] 🚀 Lee") });
    expect(odd.text).toBe("cc @Ro [ops] 🚀 Lee ");
    expect(storedMentions(odd.text, [odd.token], { channelId: CH })).toBe(`cc @[Ro ops 🚀 Lee](user:${DAN}) `);
  });

  test("a picked name converts where it was picked only (MSG-E fixes A2); the same name picked for two people goes to each by place", () => {
    const token: MentionToken = { text: "@Daniel Kim", kind: "user", id: DAN, at: 0 };
    // The second "@Daniel Kim" was typed, not picked: text (unless the @ list resolved the name, `known`).
    expect(storedMentions("@Daniel Kim and again @Daniel Kim.", [token], { channelId: CH })).toBe(`@[Daniel Kim](user:${DAN}) and again @Daniel Kim.`);
    expect(storedMentions("@Daniel Kim and again @Daniel Kim.", [token], { channelId: CH, known: new Map([["Daniel Kim", DAN]]) })).toBe(`@[Daniel Kim](user:${DAN}) and again @[Daniel Kim](user:${DAN}).`);
    const second: MentionToken = { text: "@Daniel Kim", kind: "user", id: DAN2, at: 16 };
    expect(storedMentions("@Daniel Kim and @Daniel Kim", [second, token], { channelId: CH })).toBe(`@[Daniel Kim](user:${DAN}) and @[Daniel Kim](user:${DAN2})`);
  });

  test("one name a prefix of another: the longest wins; a name run on into a word is not a mention", () => {
    const dan: MentionToken = { text: "@Dan", kind: "user", id: DAN2, at: 0 };
    const daniel: MentionToken = { text: "@Dan Kim", kind: "user", id: DAN, at: 5 };
    expect(storedMentions("@Dan @Dan Kim", [dan, daniel], { channelId: CH })).toBe(`@[Dan](user:${DAN2}) @[Dan Kim](user:${DAN})`);
    expect(storedMentions("@Danny says hi", [dan], { channelId: CH })).toBe("@Danny says hi");
    expect(storedMentions("mail@Dan", [dan], { channelId: CH })).toBe("mail@Dan");
  });

  test("an edited token stays plain text; code spans and blocks are left exactly as written", () => {
    const token: MentionToken = { text: "@Daniel Kim", kind: "user", id: DAN, at: 0 };
    expect(storedMentions("@Daniel Kimball", [token], { channelId: CH })).toBe("@Daniel Kimball");
    expect(storedMentions("@Daniel K", [token], { channelId: CH })).toBe("@Daniel K");
    expect(storedMentions("`@Daniel Kim` and\n```\n@Daniel Kim\n```", [token], { channelId: CH })).toBe("`@Daniel Kim` and\n```\n@Daniel Kim\n```");
    // Stored syntax already in the text (pasted) is left alone.
    const pasted = `@[Bo](user:${DAN2}) @Daniel Kim`;
    expect(storedMentions(pasted, [{ ...token, at: pasted.indexOf("@Daniel") }], { channelId: CH })).toBe(`@[Bo](user:${DAN2}) @[Daniel Kim](user:${DAN})`);
  });

  test("@channel: picked converts; typed converts only when you may use it (B5)", () => {
    const picked = pick("standup @ch", "ch", { kind: "channel" });
    expect(picked.text).toBe("standup @channel ");
    expect(storedMentions(picked.text, [picked.token], { channelId: CH })).toBe(`standup @[channel](channel:${CH}) `);
    expect(storedMentions("hey @channel, standup", [], { channelId: CH, canMentionChannel: true })).toBe(`hey @[channel](channel:${CH}), standup`);
    expect(storedMentions("hey @channel, standup", [], { channelId: CH, canMentionChannel: false })).toBe("hey @channel, standup");
    expect(storedMentions("hey @channels", [], { channelId: CH, canMentionChannel: true })).toBe("hey @channels");
  });

  test("a typed exact @Full Name converts only when the list resolved it to one member here", () => {
    const known = mergeKnownNames(new Map(), [person(DAN, "Daniel Kim"), person(DAN2, "Nora Out", false)]);
    expect(storedMentions("ask @Daniel Kim", [], { channelId: CH, known })).toBe(`ask @[Daniel Kim](user:${DAN})`);
    expect(storedMentions("ask @Daniel", [], { channelId: CH, known })).toBe("ask @Daniel");
    expect(storedMentions("ask @Nora Out", [], { channelId: CH, known })).toBe("ask @Nora Out");
    const twice = mergeKnownNames(known, [person(DAN2, "Daniel Kim")]);
    expect(twice.get("Daniel Kim")).toBeNull();
    expect(storedMentions("ask @Daniel Kim", [], { channelId: CH, known: twice })).toBe("ask @Daniel Kim");
  });

  test("opening stored text (an edit, a draft) shows @Name with the current name, and converts back", () => {
    const stored = `Hi @[Old Name](user:${DAN}) and @[channel](channel:${CH}) and \`@[X](user:${DAN2})\``;
    const opened = displayMentions(stored, { users: { [DAN]: "Daniel Kim" }, channel: true, me: false });
    expect(opened.text).toBe(`Hi @Daniel Kim and @channel and \`@[X](user:${DAN2})\``);
    expect(opened.tokens.map((token) => [token.text, token.id])).toEqual([["@Daniel Kim", DAN], ["@channel", CH]]);
    expect(storedMentions(opened.text, opened.tokens, { channelId: CH })).toBe(`Hi @[Daniel Kim](user:${DAN}) and @[channel](channel:${CH}) and \`@[X](user:${DAN2})\``);
    // No mentions record (a draft): the label as written.
    expect(displayMentions(`@[Old Name](user:${DAN})`, null).text).toBe("@Old Name");
  });
});

describe("B1: chips only for mentions the server recorded", () => {
  test("a plain link to user:<id>, an unrecorded @mention, another conversation's @channel: no chip", () => {
    const md = `FYI [Admin Team](user:${DAN}) @[you](user:${ME}) @[Daniel](user:${DAN}) @[channel](channel:${DAN2})`;
    const plan = chipPlan(md, { users: { [DAN]: "Daniel Kim" }, channel: true, me: false }, CH, "nk");
    expect(plan.chips).toEqual([{ kind: "user", id: DAN, label: "Daniel" }]);
    expect(plan.markdown).toBe(`FYI [Admin Team](user:${DAN}) @[you](user:${ME}) [Daniel](nk:0) @[channel](channel:${DAN2})`);
    expect(chipPlan(`@[channel](channel:${CH})`, { users: {}, channel: false, me: false }, CH, "nk").chips).toEqual([]);
    // An unsent row (mentions null): your own labels as written.
    expect(chipPlan(`@[Daniel](user:${DAN})`, null, CH, "nk").chips).toHaveLength(1);
  });
});

describe("the @ list", () => {
  test("B4: closes on a space with no match, or a query run on (two spaces, a fourth word)", () => {
    expect(mentionListCloses("ana and", 0)).toBe(true);
    expect(mentionListCloses("ana", 0)).toBe(false);
    expect(mentionListCloses("Daniel K", 1)).toBe(false);
    expect(mentionListCloses("Mary Ann Smith", 1)).toBe(false);
    expect(mentionListCloses("Mary Ann Smith is", 1)).toBe(true);
    expect(mentionListCloses("Mary  ", null)).toBe(true);
  });

  test("order: @channel kept in place; members by latest activity, else alphabetical; you after them; non-members last", () => {
    const rows: MentionRow[] = [{ kind: "channel" }, ...[person(ME, "Ada Me"), person(DAN, "Zed"), person(DAN2, "Bea"), person("00000000-0000-4000-8000-0000000000e1", "Al Out", false), person("00000000-0000-4000-8000-0000000000e2", "Cy")].map((p) => ({ kind: "person" as const, person: p }))];
    const activity = authorActivity([{ seq: 4, kind: "user", author: { id: DAN } as MessageAuthor }, { seq: 9, kind: "user", author: { id: ME } as MessageAuthor }, { seq: 2, kind: "user", author: { id: DAN2 } as MessageAuthor }]);
    expect(orderMentionRows(rows, ME, activity).map((row) => row.kind === "channel" ? "@channel" : row.person.name)).toEqual(["@channel", "Zed", "Bea", "Cy", "Ada Me", "Al Out"]);
    expect(orderMentionRows(rows.slice(1), ME).map((row) => row.kind === "channel" ? "@channel" : row.person.name)).toEqual(["Bea", "Cy", "Zed", "Ada Me", "Al Out"]);
  });
});

describe("B2 paging and B3 thread reads", () => {
  const base = { status: "ready" as const, items: [] as unknown[], nextCursor: "c1", more: false, hops: 0, error: null };
  test("no items with a cursor left loads on (Searching…); empty only without a cursor; capped hops stop", () => {
    expect(pagingStep(base, 6)).toBe("next");
    expect(pagingStep({ ...base, nextCursor: null }, 6)).toBe("empty");
    expect(pagingStep({ ...base, hops: 6 }, 6)).toBe("stuck");
    expect(pagingStep({ ...base, error: "x" }, 6)).toBe("stuck");
    expect(pagingStep({ ...base, items: [1] }, 6)).toBe("list");
    expect(pagingStep({ ...base, status: "loading" }, 6)).toBe("idle");
  });

  test("a thread you do not follow is marked read while its conversation counts mentions and has newer replies", () => {
    expect(threadReadDue({ following: true, threadUnread: 2, mentionCount: 0, lastSeq: 5, marked: null })).toBe(true);
    expect(threadReadDue({ following: true, threadUnread: 0, mentionCount: 3, lastSeq: 5, marked: null })).toBe(false);
    expect(threadReadDue({ following: false, threadUnread: 0, mentionCount: 1, lastSeq: 5, marked: null })).toBe(true);
    expect(threadReadDue({ following: false, threadUnread: 0, mentionCount: 1, lastSeq: 5, marked: 5 })).toBe(false);
    expect(threadReadDue({ following: false, threadUnread: 0, mentionCount: 0, lastSeq: 5, marked: null })).toBe(false);
    expect(threadReadDue({ following: null, threadUnread: null, mentionCount: 1, lastSeq: null, marked: null })).toBe(false);
  });
});

describe("B7: the badge's poll outside Messages (fake timers)", () => {
  function fakeClock() {
    let now = 0;
    let seq = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    const clock: PollClock = {
      setTimeout: (run, ms) => { seq += 1; timers.set(seq, { at: now + ms, run }); return seq; },
      clearTimeout: (handle) => { timers.delete(handle as number); },
      now: () => now
    };
    const advance = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].run();
        await Promise.resolve(); await Promise.resolve();
      }
      now = end;
      await Promise.resolve(); await Promise.resolve();
    };
    return { clock, advance };
  }
  const counts = (mentions: number): UnreadCounts => ({ unreadChannels: 1, mentions });

  test("every 15 s while visible; nothing while hidden; at once when visible again", async () => {
    const { clock, advance } = fakeClock();
    let visible = true;
    let polls = 0;
    const shown: number[] = [];
    const poller = createUnreadPoller({ load: async () => { polls += 1; return counts(polls); }, onCounts: (value) => shown.push(value.mentions), visible: () => visible, clock });
    poller.start();
    await advance(0);
    expect(polls).toBe(1);
    await advance(UNREAD_POLL_MS - 1);
    expect(polls).toBe(1);
    await advance(1);
    expect(polls).toBe(2);
    visible = false;
    await advance(UNREAD_POLL_MS * 4);
    expect(polls).toBe(2);
    visible = true;
    poller.poke();
    await advance(0);
    expect(polls).toBe(3);
    expect(shown).toEqual([1, 2, 3]);
    poller.stop();
    await advance(UNREAD_POLL_MS * 2);
    expect(polls).toBe(3);
  });

  test("a 429 keeps the last counts and backs off 60 s (a focus meanwhile does not ask)", async () => {
    const { clock, advance } = fakeClock();
    let polls = 0;
    let fail = false;
    const shown: number[] = [];
    const poller = createUnreadPoller({ load: async () => { polls += 1; if (fail) throw Object.assign(new Error("429"), { status: 429 }); return counts(7); }, onCounts: (value) => shown.push(value.mentions), visible: () => true, clock });
    poller.start();
    await advance(0);
    fail = true;
    await advance(UNREAD_POLL_MS);
    expect(polls).toBe(2);
    expect(shown).toEqual([7]);
    poller.poke();
    await advance(UNREAD_POLL_MS);
    expect(polls).toBe(2);
    fail = false;
    await advance(UNREAD_BACKOFF_MS - UNREAD_POLL_MS);
    expect(polls).toBe(3);
    expect(shown).toEqual([7, 7]);
    poller.stop();
  });

  test("another tab's fresh counts are shown and push this tab's next poll a full interval out", async () => {
    const { clock, advance } = fakeClock();
    let polls = 0;
    const shared: number[] = [];
    const shown: number[] = [];
    const poller = createUnreadPoller({ load: async () => { polls += 1; return counts(1); }, onCounts: (value) => shown.push(value.mentions), onShare: (value) => shared.push(value.mentions), visible: () => true, clock });
    poller.start();
    await advance(10_000);
    poller.receive(counts(4));
    await advance(10_000);
    expect(polls).toBe(1);
    await advance(5_000);
    expect(polls).toBe(2);
    expect(shown).toEqual([1, 4, 1]);
    expect(shared).toEqual([1, 1]);
    poller.stop();
  });
});
