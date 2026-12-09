import { describe, expect, test } from "bun:test";
import {
  claimLocalPreviews, dropRefusal, forgetLocalPreview, LOCAL_PREVIEWS_MAX_BYTES, localPreview, localPreviewSize, noAttachText,
  rememberLocalPreview, resetLocalPreviewsForTests, sendGate, withoutPeriod, type QueuedFile
} from "../src/messages/attachModel";
import { attachRefusal, busyUpload, createUploadLimiter, oversizeText, retryQueued, uploadRetryDelay, UPLOADS_IN_FLIGHT } from "../src/messages/attachQueueModel";
import { chipPlan, channelMentionNote, channelMentionRule, mentionRows, NO_MENTIONS, orderMentionRows, rebaseTokens, storedMentions } from "../src/ui/mentions/mentionTokensModel";
import { applyFormat, formatShortcut, normalizeLinkUrl, shortcutLabel } from "../src/messages/formatModel";
import { completeAsTyped, localSuggestions, nameFilters, operatorProblems, rankSuggestions, suggestKeyAction, tokenAt, type Suggestion } from "../src/messages/searchOperatorsModel";
import { applyBootstrap, applyEvent, applyMembership, initialState, nextUnreadChannel } from "../src/messages/storeModel";
import { unreadCountsOf } from "../src/messages/badgeModel";
import { anyForwardTarget, forwardTargets } from "../src/messages/forwardModel";
import { systemText, timeLabel } from "../src/messages/timelineModel";
import { whenLabel } from "../src/messages/viewsPageModel";
import { textDiff, writeUndoable } from "../src/messages/textEdit";
import { hitFilesLine, type ChannelSummary, type MentionablePerson } from "../shared/messages";
import { PRIYA, summary } from "./support/messagesFixtures";

/**
 * Messages review C fixes, client models (docs/plan/MESSAGES.md §8): the upload line (A1), the image
 * preview cache's bound (B7), drops where files cannot go (B8), and the smaller C items' pure parts.
 */

const queued = (key: string, extra: Partial<QueuedFile> = {}): QueuedFile => ({ key, name: `${key}.png`, size: 10, mime: "image/png", status: "done", progress: 1, documentId: `doc-${key}`, error: null, previewUrl: null, width: null, height: null, confirmed: false, source: "upload", ...extra });

/** A started upload the test settles by hand. */
function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the upload line (review C A1)", () => {
  test("ten files: never more than three at once, started in the order they were added", async () => {
    const line = createUploadLimiter(UPLOADS_IN_FLIGHT);
    const started: string[] = [];
    const pending = new Map<string, ReturnType<typeof deferred>>();
    let most = 0;
    for (let index = 0; index < 10; index += 1) {
      const key = `f${index}`;
      line.run(key, () => { started.push(key); const job = deferred(); pending.set(key, job); most = Math.max(most, line.running().length); return job.promise; });
    }
    expect(started).toEqual(["f0", "f1", "f2"]);
    expect(line.waiting()).toEqual(["f3", "f4", "f5", "f6", "f7", "f8", "f9"]);
    // Finish them one by one, in any order: the next in line starts each time.
    for (const key of ["f1", "f0", "f2", "f3", "f5", "f4", "f6", "f7", "f8", "f9"]) {
      pending.get(key)!.resolve();
      await tick();
      expect(line.running().length).toBeLessThanOrEqual(3);
    }
    expect(started).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"]);
    expect(most).toBe(3);
    expect(line.running()).toEqual([]);
  });
  test("a file removed while it waits never starts; a failure frees its slot like a success", async () => {
    const line = createUploadLimiter(3);
    const started: string[] = [];
    const jobs = new Map<string, ReturnType<typeof deferred>>();
    for (const key of ["a", "b", "c", "d", "e"]) line.run(key, () => { started.push(key); const job = deferred(); jobs.set(key, job); return job.promise; });
    line.cancel("d");
    expect(line.waiting()).toEqual(["e"]);
    jobs.get("a")!.reject(new Error("network"));
    await tick();
    expect(started).toEqual(["a", "b", "c", "e"]);
  });
  test("the same key is never queued twice; a key runs again once it has settled (a retry)", async () => {
    const line = createUploadLimiter(1);
    let runs = 0;
    const job = deferred();
    line.run("x", () => { runs += 1; return job.promise; });
    line.run("x", () => { runs += 1; return undefined; });
    expect(runs).toBe(1);
    job.resolve();
    await tick();
    line.run("x", () => { runs += 1; return undefined; });
    await tick();
    expect(runs).toBe(2);
  });
  test("a busy server (429, TOO_MANY_UPLOADS, STORAGE_BUSY) is retried with growing waits, a few times; anything else is a failure", () => {
    expect(busyUpload({ status: 429, code: "TOO_MANY_UPLOADS" })).toBe(true);
    expect(busyUpload({ status: 503, code: "STORAGE_BUSY" })).toBe(true);
    expect(busyUpload({ status: 413, code: "FILE_TOO_LARGE" })).toBe(false);
    expect(busyUpload({ status: 0, code: null })).toBe(false);
    expect(busyUpload(new DOMException("Upload canceled", "AbortError"))).toBe(false);
    const waits = [0, 1, 2, 3, 4].map(uploadRetryDelay);
    expect(waits.every((wait) => typeof wait === "number")).toBe(true);
    expect(waits).toEqual([...waits].sort((left, right) => left! - right!));
    expect(uploadRetryDelay(5)).toBeNull();
  });
  test("waiting files hold Send like uploading ones; Retry puts a failed file back in line", () => {
    expect(sendGate([queued("a", { status: "waiting" }), queued("b", { status: "uploading" }), queued("c")], true)).toEqual({ canSend: false, reason: "Uploading 2 files…" });
    expect(retryQueued([queued("a", { status: "failed", error: "x" })], "a")[0]).toMatchObject({ status: "waiting", progress: 0, error: null });
  });
  test("the busy message's own period is not doubled", () => {
    expect(withoutPeriod("Too many uploads at once. Retry in a moment.")).toBe("Too many uploads at once. Retry in a moment");
    expect(`x did not upload: ${withoutPeriod("Too many uploads at once. Retry in a moment.")}.`).not.toContain("..");
  });
  test("a file over the server's limit is refused before it is sent, naming the limit", () => {
    const mb = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;
    expect(oversizeText(200 * 1048576, 100 * 1048576, mb)).toBe("Larger than the 100 MB limit");
    expect(oversizeText(5, 100 * 1048576, mb)).toBeNull();
    expect(oversizeText(5_000_000_000, null, mb)).toBeNull();
  });
});

describe("local image previews are bounded (review C B7)", () => {
  test("by total size, least recently used first", () => {
    resetLocalPreviewsForTests();
    const big = "x".repeat(8 * 1024 * 1024);
    rememberLocalPreview("a", big);
    rememberLocalPreview("b", big);
    rememberLocalPreview("c", big);
    expect(localPreview("a")).toBe(big); // used: now the most recent
    rememberLocalPreview("d", big);
    expect(localPreviewSize().bytes).toBeLessThanOrEqual(LOCAL_PREVIEWS_MAX_BYTES);
    expect(localPreview("b")).toBeNull();
    expect(localPreview("a")).toBe(big);
    expect(localPreview("d")).toBe(big);
    resetLocalPreviewsForTests();
  });
  test("a removed chip's preview goes; another person on the tab starts with none", () => {
    resetLocalPreviewsForTests();
    claimLocalPreviews("me");
    rememberLocalPreview("a", "data:a");
    rememberLocalPreview("b", "data:b");
    forgetLocalPreview("a");
    expect(localPreview("a")).toBeNull();
    claimLocalPreviews("me");
    expect(localPreview("b")).toBe("data:b");
    claimLocalPreviews("someone-else");
    expect(localPreview("b")).toBeNull();
    expect(localPreviewSize()).toEqual({ count: 0, bytes: 0 });
    resetLocalPreviewsForTests();
  });
});

describe("drops where files cannot go (review C B8) and the role wording", () => {
  test("each refusal says why", () => {
    const open = { archived: false, canPost: true, canJoin: false, canAttach: true, role: "member" };
    expect(dropRefusal(open)).toBeNull();
    expect(dropRefusal({ ...open, archived: true })).toBe("This channel is archived: nobody can post in it.");
    expect(dropRefusal({ ...open, canPost: false, canJoin: true })).toBe("Join the channel to share files in it.");
    expect(dropRefusal({ ...open, canPost: false })).toBe("You can read this conversation but not post in it.");
    expect(dropRefusal({ ...open, gone: true })).toBe("This thread isn't available.");
    expect(dropRefusal({ ...open, canAttach: false, role: "guest" })).toBe("Guests can't attach files.");
    expect(dropRefusal({ ...open, canAttach: false, role: "viewer" })).toBe("Viewers can't attach files.");
    expect(dropRefusal({ ...open, loaded: false })).toBe("This conversation is still loading.");
  });
  test("the attach refusal names the role", () => {
    expect(noAttachText("guest")).toBe("Guests can't attach files.");
    expect(attachRefusal(false, 0, "viewer")).toBe("Viewers can't attach files. You can still send text.");
    expect(attachRefusal(false, 0)).toBe("You can't attach files here. You can still send text.");
  });
});


const UID = "11111111-2222-4333-8444-555555555555";
const CID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("forward cards draw recorded mentions only (review C A2, D1548)", () => {
  test("no recorded mentions: every token is text, never a chip", () => {
    const markdown = `hi @[The CEO](user:${UID}) and @[channel](channel:${CID})`;
    expect(chipPlan(markdown, NO_MENTIONS, CID, "n").chips).toEqual([]);
    expect(chipPlan(markdown, { users: { [UID]: "Priya" }, channel: false, me: false }, CID, "n").chips).toEqual([{ kind: "user", id: UID, label: "The CEO" }]);
  });
});

describe("emphasis around a picked mention (review C B5)", () => {
  for (const kind of ["bold", "italic", "strike"] as const) {
    test(`${kind} over a picked mention keeps it a mention`, () => {
      const next = applyFormat({ text: "@Priya ", start: 0, end: 6 }, kind);
      // The box's tokens follow the format (MSG-E fixes A2: bound to their place, moved by the wrap).
      const tokens = rebaseTokens([{ text: "@Priya", kind: "user", id: UID, at: 0 }], "@Priya ", next.text);
      expect(storedMentions(next.text, tokens, { channelId: CID })).toContain(`user:${UID}`);
    });
  }
  test("list prefixes and quotes shift the text: the mention still converts; a word around it does not", () => {
    for (const kind of ["bullet", "number", "quote"] as const) {
      const next = applyFormat({ text: "@Priya hi", start: 0, end: 0 }, kind);
      const tokens = rebaseTokens([{ text: "@Priya", kind: "user", id: UID, at: 0 }], "@Priya hi", next.text);
      expect({ kind, stored: storedMentions(next.text, tokens, { channelId: CID }).includes(`user:${UID}`) }).toEqual({ kind, stored: true });
    }
    const at = (place: number) => [{ text: "@Priya", kind: "user" as const, id: UID, at: place }];
    expect(storedMentions("x@Priya", at(1), { channelId: CID })).toBe("x@Priya");
    expect(storedMentions("**@Priya_x**", at(2), { channelId: CID })).toBe("**@Priya_x**");
    expect(storedMentions("_@Priya_", at(1), { channelId: CID })).toBe(`_@[Priya](user:${UID})_`);
    expect(storedMentions("`**@Priya**`", at(3), { channelId: CID })).toBe("`**@Priya**`");
  });
});

describe("a muted conversation stays read (review C B6)", () => {
  const muted = { ...summary({ id: CID, muted: true, notify: "all", notifyIsDefault: false, starred: false, lastReadSeq: 5, lastSeq: 5 } as Partial<ChannelSummary>) };
  const created = (seq: number) => ({ type: "message.created", channelId: CID, message: { id: `m${seq}`, channelId: CID, seq, kind: "user", threadRootId: null, broadcast: false,
    author: PRIYA, markdown: "hi", text: "hi", reactions: [], createdAt: new Date().toISOString(), editedAt: null, deleted: false } }) as never;
  test("a new message leaves it read; the dot, Alt+Shift+↓ ignore it", () => {
    let state = applyBootstrap(initialState("me"), [muted]);
    state = applyEvent(state, created(6));
    expect(state.channels[0]!.unread).toBe(false);
    expect(unreadCountsOf(state.channels).unreadChannels).toBe(0);
    expect(unreadCountsOf([{ unread: true, mentionCount: 1, muted: true }])).toEqual({ unreadChannels: 0, mentions: 1 });
    expect(nextUnreadChannel([{ ...muted, unread: true }], null, 1)).toBeNull();
  });
  test("muting clears unread at once; unmuted, a message makes it unread again", () => {
    let state = applyBootstrap(initialState("me"), [{ ...muted, muted: false, unread: true }]);
    state = applyMembership(state, CID, { notify: "all", notifyIsDefault: false, muted: true, starred: false });
    expect(state.channels[0]!.unread).toBe(false);
    state = applyMembership(state, CID, { notify: "all", notifyIsDefault: false, muted: false, starred: false });
    state = applyEvent(state, created(7));
    expect(state.channels[0]!.unread).toBe(true);
  });
});

describe("search: Enter searches as typed (review C B1)", () => {
  const remote = (label: string, insert: string): Suggestion => ({ key: insert, label, insert, remote: true });
  test("no row is highlighted: Enter submits; ↓ then Enter, or Tab, picks", () => {
    expect(suggestKeyAction("Enter", { open: true, count: 3, active: -1 })).toBeNull();
    expect(suggestKeyAction("Enter", { open: true, count: 3, active: 1 })).toBe("pick");
    expect(suggestKeyAction("Tab", { open: true, count: 3, active: -1 })).toBe("pick");
    expect(suggestKeyAction("ArrowDown", { open: true, count: 3, active: -1 })).toBe("down");
  });
  test("a value complete as typed ranks first: from:me never picks Montgomery", () => {
    const token = tokenAt("from:me", 7);
    expect(completeAsTyped(token)).toBe(true);
    const local = localSuggestions(token);
    // The typed value is offered first (recognised), and still not highlighted: Enter searches it as typed.
    expect(local.items.map((item) => item.insert)).toEqual(["from:me"]);
    const typedMe = tokenAt("from:m", 6);
    expect(localSuggestions(typedMe).items.map((item) => item.insert)).toEqual(["from:me"]);
    const ranked = rankSuggestions([remote("Bartholomew Montgomery", 'from:"@Bartholomew Montgomery"'), remote("Mo Member", 'from:"@Mo Member"'), remote("Me", "from:@Me")], tokenAt("from:me", 7));
    expect(ranked[0]!.label).toBe("Me");
    expect(completeAsTyped(tokenAt("before:2026-12-01", 17))).toBe(true);
    expect(completeAsTyped(tokenAt("on:today", 8))).toBe(true);
    expect(completeAsTyped(tokenAt("in:fi", 5))).toBe(false);
  });
  test("nonsense values get a specific note; in: and from: never confirm or deny a name", () => {
    expect(operatorProblems("x before:banana")).toEqual(["before: needs a date like 2026-12-01, today or yesterday."]);
    expect(operatorProblems("has:pdf is:pinned")).toEqual(["has: takes file, link, pin or reaction.", "is: takes thread."]);
    expect(operatorProblems("in:#nope from:@Nobody")).toEqual([]);
    expect(nameFilters("deploy in:#nope from:\"@Bo Li\"")).toEqual(["in:#nope", 'from:"@Bo Li"']);
  });
});

describe("@channel in the composer (review C B3)", () => {
  const person = (name: string, member = true): MentionablePerson => ({ id: `id-${name}`, name, avatarUrl: null, kind: "person", member });
  test("the rule: allowed, blocked with the reason, never in a 1:1 DM", () => {
    const view = (kind: "public" | "dm", memberCount: number, canMentionChannel: boolean) => ({ kind, memberCount, you: { canPost: true, canMentionChannel } });
    expect(channelMentionRule(view("public", 34, false))).toEqual({ allowed: false, blocked: "Only managers can use @channel in conversations over 30 people", reach: 33 });
    expect(channelMentionRule(view("public", 34, true))).toEqual({ allowed: true, blocked: null, reach: 33 });
    expect(channelMentionRule(view("dm", 2, true)).allowed).toBe(false);
    expect(channelMentionRule(view("public", 10, false)).blocked).toBeNull();
  });
  test("the note while @channel is in the box (outside code)", () => {
    const blocked = { allowed: false, blocked: "Only managers can use @channel in conversations over 30 people", reach: 33 };
    expect(channelMentionNote("standup @channel", blocked)).toBe("@channel won't notify anyone here: only managers can use @channel in conversations over 30 people.");
    expect(channelMentionNote("standup @channel", { allowed: true, blocked: null, reach: 33 })).toBe("@channel will notify the 33 other people here.");
    expect(channelMentionNote("standup @channel", { allowed: true, blocked: null, reach: 5 })).toBeNull();
    expect(channelMentionNote("`@channel`", blocked)).toBeNull();
    expect(channelMentionNote("@channels", blocked)).toBeNull();
  });
  test("the list: a disabled row says why; it sits after the best matches; names sort naturally", () => {
    const people = ["Person 10", "Person 2", "Person 1", "Person 3", "Person 4"].map((name) => person(name));
    const rows = mentionRows(people, false, "", "Only managers can use @channel in conversations over 30 people");
    const ordered = orderMentionRows(rows, "me");
    expect(ordered.map((row) => row.kind === "channel" ? `@channel:${row.disabled ?? ""}` : row.person.name)).toEqual(["Person 1", "Person 2", "Person 3", "@channel:Only managers can use @channel in conversations over 30 people", "Person 4", "Person 10"]);
    expect(mentionRows(people, false, "cha", null).some((row) => row.kind === "channel")).toBe(false);
    expect(mentionRows(people, true, "cha")[0]).toEqual({ kind: "channel" });
  });
});

describe("smaller review C items", () => {
  test("undoable writes replace only what changed (execCommand insertText), with fallbacks", () => {
    expect(textDiff("Ship it today", "Ship **it** today")).toEqual({ start: 5, end: 7, insert: "**it**" });
    expect(textDiff("abc", "abc")).toEqual({ start: 3, end: 3, insert: "" });
    expect(textDiff("hello :smile", "hello 😄 ")).toEqual({ start: 6, end: 12, insert: "😄 " });
    const calls: string[] = [];
    const element = { value: "Ship it today", selectionStart: 0, selectionEnd: 0, focus: () => calls.push("focus"),
      setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; },
      setRangeText(text: string, start: number, end: number) { this.value = this.value.slice(0, start) + text + this.value.slice(end); } } as unknown as HTMLTextAreaElement;
    const doc = { activeElement: element, execCommand: (command: string, _ui?: boolean, value?: string) => {
      calls.push(`${command}:${value}`);
      const target = element as unknown as { value: string; selectionStart: number; selectionEnd: number };
      target.value = target.value.slice(0, target.selectionStart) + (value ?? "") + target.value.slice(target.selectionEnd);
      return true;
    } };
    expect(writeUndoable(element, "Ship **it** today", doc)).toBe("insertText");
    expect(calls).toEqual(["insertText:**it**"]);
    const refused = { activeElement: element, execCommand: () => false };
    expect(writeUndoable(element, "Ship it today", refused)).toBe("setRangeText");
    expect(element.value).toBe("Ship it today");
  });
  test("links: a bare domain gets https; other schemes are refused; Ctrl/⌘+Shift+U asks for a link; Shift+C is not advertised", () => {
    expect(normalizeLinkUrl("example.com")).toEqual({ url: "https://example.com", problem: null });
    expect(normalizeLinkUrl("javascript:alert(1)").url).toBeNull();
    expect(normalizeLinkUrl("ftp://example.com").url).toBeNull();
    expect(formatShortcut({ key: "U", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe("link");
    expect(formatShortcut({ key: "u", ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }, true)).toBe("link");
    expect(formatShortcut({ key: "C", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe("code");
    expect(shortcutLabel("code", false)).toBeNull();
    expect(shortcutLabel("link", false)).toBe("Ctrl+Shift+U");
  });
  test("forward goes only where you can post; none possible, none offered", () => {
    const channels = [summary({ id: "a", name: "open" }), summary({ id: "b", name: "old", archivedAt: "2026-12-01T00:00:00.000Z" } as Partial<ChannelSummary>)];
    expect(forwardTargets(channels, () => "").map((target) => target.id)).toEqual(["a"]);
    expect(anyForwardTarget([channels[1]!])).toBe(false);
    expect(anyForwardTarget([])).toBe(false);
  });
  test("system lines' final wording, the owner line; one time format; a hit's files line", () => {
    expect(systemText({ type: "owner", actor: PRIYA, users: [] })).toBe("Priya Patel is now the owner of this channel.");
    expect(systemText({ type: "converted", actor: PRIYA, users: [], from: "private", to: "public" })).toBe("Priya Patel made this channel public.");
    expect(systemText({ type: "unarchived", actor: PRIYA, users: [] })).toBe("Priya Patel unarchived this channel.");
    const at = new Date();
    at.setHours(6, 3, 0, 0);
    expect(whenLabel(at.toISOString(), new Date(at.getTime() + 60_000))).toBe(timeLabel(at.toISOString()));
    expect(hitFilesLine({ items: [{ name: "report.pdf", previewKind: "pdf" }], count: 3 })).toBe("report.pdf +2 more");
    expect(hitFilesLine({ items: [{ name: "report.pdf", previewKind: "pdf" }], count: 1 })).toBe("report.pdf");
    expect(hitFilesLine(undefined)).toBe("");
  });
});
