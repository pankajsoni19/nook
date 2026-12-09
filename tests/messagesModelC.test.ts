import { describe, expect, test } from "bun:test";
import { addToQueue, attachRefusal, removeFromQueue, retryQueued } from "../src/messages/attachQueueModel";
import { FILES_MAX, imageBox, imageGrid, IMAGE_MAX, IMAGE_MAX_PHONE_WIDTH, isPreviewImage, localPreview, nameParts, pendingFileView, rememberLocalPreview, resetLocalPreviewsForTests, sendGate, transferKind, type QueuedFile } from "../src/messages/attachModel";
import { applyFormat, formatActive, formatShortcut, insertLink, normalizeLinkUrl, readFormatBar, writeFormatBar, formatBarKey, type Selection } from "../src/messages/formatModel";
import { applySuggestion, localSuggestions, operatorsOnly, personOperator, plainWords, readOperator, setOperator, splitQuery, suggestKeyAction, tokenAt } from "../src/messages/searchOperatorsModel";
import { addTarget, FORWARD_MAX, FORWARD_TOO_LARGE_TEXT, filesToConfirm, forwardedText, forwardHint, forwardSourceLabel, forwardTargets, refusalText, removeTarget, shareFilesText } from "../src/messages/forwardModel";
import { bellState, levelPatch, notifyOptions, rowLook } from "../src/messages/settingsModel";
import { dmActivity, listSections, conversationOrder } from "../src/messages/dmModel";
import { applyEvent, applyMembership, initialState, setPins, trackPin, applyBootstrap, applyChannelView, applyThreadPage, applyTimelinePage, type MessagesState } from "../src/messages/storeModel";
import { messagesRoute, parseMessagesSegments, phonePane, routeSegments } from "../src/messages/routeModel";
import { systemText } from "../src/messages/timelineModel";
import { resultGroups, moduleResultRenderer } from "../src/shell/paletteSearch";
import { module as messagesModule } from "../src/messages/module";
import { Hash, Lock } from "lucide-react";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelSummary, MessageFile } from "../shared/messages";

/**
 * Messages MSG-C client models (docs/plan/MESSAGES.md §8): the attachment queue and image boxes, the
 * formatting toolbar, search operators, forward, levels/mute/star, the list's Starred section and DM
 * order (D1562), pins and archive in the reducer, the Pins route, and ⌘K's lock for private channels.
 */

const queued = (key: string, extra: Partial<QueuedFile> = {}): QueuedFile => ({ key, name: `${key}.png`, size: 10, mime: "image/png", status: "done", progress: 1, documentId: `doc-${key}`, error: null, previewUrl: null, width: null, height: null, confirmed: false, source: "upload", ...extra });

describe("attachment queue (D1553)", () => {
  test("adds up to ten; the rest are refused with a count; a role without upload adds none", () => {
    const make = (n: number) => queued(`f${n}`);
    const first = addToQueue([], [1, 2, 3], make, true);
    expect(first.queue.map((item) => item.key)).toEqual(["f1", "f2", "f3"]);
    expect(first.refused).toBeNull();
    const full = addToQueue(first.queue, Array.from({ length: 9 }, (_, index) => index + 10), make, true);
    expect(full.queue).toHaveLength(FILES_MAX);
    expect(full.added).toHaveLength(7);
    expect(full.refused).toBe("Only 10 files fit in one message: 2 files were left out.");
    expect(addToQueue(full.queue, [99], make, true).refused).toBe("That's the most: a message can have 10 files.");
    const viewer = addToQueue([], [1], make, false);
    expect(viewer.queue).toEqual([]);
    expect(viewer.refused).toBe("You can't attach files here. You can still send text.");
    expect(attachRefusal(true, 0)).toBeNull();
  });
  test("remove and retry", () => {
    const list = [queued("a"), queued("b", { status: "failed", error: "Upload failed", progress: 0.4 })];
    expect(removeFromQueue(list, "a").map((item) => item.key)).toEqual(["b"]);
    expect(retryQueued(list, "b")[1]).toMatchObject({ status: "waiting", progress: 0, error: null });
  });
  test("Send waits for uploads and says why; a failed file blocks it; files alone may go", () => {
    expect(sendGate([queued("a", { status: "uploading" }), queued("b", { status: "uploading" })], true)).toEqual({ canSend: false, reason: "Uploading 2 files…" });
    expect(sendGate([queued("a", { status: "uploading" })], true).reason).toBe("Uploading 1 file…");
    expect(sendGate([queued("a", { status: "failed" })], true)).toEqual({ canSend: false, reason: "A file did not upload: retry or remove it." });
    expect(sendGate([queued("a")], false)).toEqual({ canSend: true, reason: null });
    expect(sendGate([], false)).toEqual({ canSend: false, reason: null });
    expect(sendGate([], true)).toEqual({ canSend: true, reason: null });
  });
  test("paste and drop: only a transfer with files is taken over (text is the browser's)", () => {
    expect(transferKind(["Files", "text/plain"])).toBe("files");
    expect(transferKind(["text/plain", "text/html"])).toBe("other");
    expect(transferKind(undefined)).toBe("other");
  });
  test("the optimistic row's file is the sent file's shape (same id as the document, same box)", () => {
    const view = pendingFileView(queued("a", { width: 800, height: 600, previewUrl: "data:image/png;base64,AA" }));
    expect(view).toMatchObject({ id: "doc-a", removed: false, previewKind: "image", width: 800, height: 600, url: "data:image/png;base64,AA" });
    expect(isPreviewImage(view)).toBe(true);
    expect(isPreviewImage({ ...view, mime: "application/pdf", previewKind: "pdf" })).toBe(false);
    expect(isPreviewImage({ ...view, removed: true })).toBe(false);
  });
  test("local previews are remembered for the sent message, bounded", () => {
    resetLocalPreviewsForTests();
    rememberLocalPreview("doc-1", "data:1");
    expect(localPreview("doc-1")).toBe("data:1");
    for (let index = 0; index < 70; index += 1) rememberLocalPreview(`d${index}`, `data:${index}`);
    expect(localPreview("doc-1")).toBeNull();
    expect(localPreview("d69")).toBe("data:69");
    resetLocalPreviewsForTests();
  });
  test("names keep their extension when cut", () => {
    expect(nameParts("quarterly-report.final.pdf")).toEqual({ stem: "quarterly-report.final", ext: ".pdf" });
    expect(nameParts("README")).toEqual({ stem: "README", ext: "" });
    expect(nameParts(".env")).toEqual({ stem: ".env", ext: "" });
    expect(nameParts("archive.verylongextension")).toEqual({ stem: "archive.verylongextension", ext: "" });
  });
});

describe("image boxes (layout shift 0)", () => {
  test("scaled from the stored size inside 360 × 280 (never up), 240 wide on phones", () => {
    expect(imageBox(1600, 1000)).toEqual({ width: 360, height: 225 });
    expect(imageBox(600, 1800)).toEqual({ width: 93, height: 280 });
    expect(imageBox(2400, 500)).toEqual({ width: 360, height: 75 });
    expect(imageBox(100, 80)).toEqual({ width: 100, height: 80 });
    expect(imageBox(1600, 1000, { width: IMAGE_MAX_PHONE_WIDTH, height: IMAGE_MAX.height })).toEqual({ width: 240, height: 150 });
    // A strip stays visible; unknown dimensions take the fallback box.
    expect(imageBox(1, 2000)).toEqual({ width: 48, height: 280 });
    expect(imageBox(null, null)).toEqual({ width: 360, height: 240 });
    expect(imageBox(0, 10)).toEqual({ width: 360, height: 240 });
  });
  test("several images: a tidy grid of square cells", () => {
    expect(imageGrid(2)).toEqual({ columns: 2, cell: 178 });
    expect(imageGrid(3)).toEqual({ columns: 3, cell: 117 });
    expect(imageGrid(4)).toEqual({ columns: 2, cell: 178 });
    expect(imageGrid(7)).toEqual({ columns: 3, cell: 117 });
    expect(imageGrid(4, 240)).toEqual({ columns: 2, cell: 118 });
  });
});

const sel = (text: string, start: number, end = start): Selection => ({ text, start, end });

describe("formatting (D1561)", () => {
  test("wraps the selection and toggles it off (inside or around)", () => {
    expect(applyFormat(sel("Ship it today", 8, 13), "bold")).toEqual({ text: "Ship it **today**", start: 10, end: 15 });
    expect(applyFormat(sel("Ship it **today**", 10, 15), "bold")).toEqual({ text: "Ship it today", start: 8, end: 13 });
    expect(applyFormat(sel("Ship it **today**", 8, 17), "bold")).toEqual({ text: "Ship it today", start: 8, end: 13 });
    expect(applyFormat(sel("a b", 2, 3), "italic").text).toBe("a _b_");
    expect(applyFormat(sel("a b", 2, 3), "strike").text).toBe("a ~~b~~");
    expect(applyFormat(sel("run npm i", 4, 9), "code").text).toBe("run `npm i`");
  });
  test("an empty selection puts the caret between the markers; spaces stay outside", () => {
    expect(applyFormat(sel("go ", 3), "bold")).toEqual({ text: "go ****", start: 5, end: 5 });
    expect(applyFormat(sel("say  hi ", 3, 8), "bold").text).toBe("say  **hi** ");
  });
  test("lists and quotes prefix every selected line, and come off again", () => {
    const text = "one\ntwo\nthree";
    expect(applyFormat(sel(text, 0, text.length), "bullet").text).toBe("- one\n- two\n- three");
    expect(applyFormat(sel(text, 0, text.length), "number").text).toBe("1. one\n2. two\n3. three");
    expect(applyFormat(sel(text, 0, text.length), "quote").text).toBe("> one\n> two\n> three");
    expect(applyFormat(sel("- one\n- two", 0, 11), "bullet").text).toBe("one\ntwo");
    expect(applyFormat(sel("1. one\n2. two", 0, 13), "bullet").text).toBe("- one\n- two");
    // A caret on one line: the prefix goes in, the caret moves with it.
    expect(applyFormat(sel("first\nsecond", 8), "bullet")).toEqual({ text: "first\n- second", start: 10, end: 10 });
    expect(formatActive(sel("- a\n- b", 0, 7), "bullet")).toBe(true);
    expect(formatActive(sel("Ship it **today**", 10, 15), "bold")).toBe(true);
  });
  test("code blocks fence the lines (and multi-line code is a block); toggled off again", () => {
    const block = applyFormat(sel("a\nb", 0, 3), "codeblock");
    expect(block.text).toBe("```\na\nb\n```");
    expect(block.text.slice(block.start, block.end)).toBe("a\nb");
    expect(applyFormat(block, "codeblock").text).toBe("a\nb");
    expect(applyFormat(sel("x a\nb", 2, 5), "code").text).toBe("```\nx a\nb\n```");
  });
  test("links: http(s) and mailto only; the selection becomes the label; the caret after", () => {
    expect(normalizeLinkUrl("example.com/a")).toEqual({ url: "https://example.com/a", problem: null });
    expect(normalizeLinkUrl("javascript:alert(1)").problem).toBe("Use an http, https or mailto address");
    expect(normalizeLinkUrl("")).toEqual({ url: null, problem: "Enter an address" });
    expect(normalizeLinkUrl("a b").problem).toBe("An address has no spaces");
    expect(normalizeLinkUrl("mailto:a@b.co").url).toBe("mailto:a@b.co");
    expect(insertLink(sel("see docs here", 4, 8), "https://x.io")).toEqual({ text: "see [docs](https://x.io) here", start: 24, end: 24 });
    expect(insertLink(sel("", 0), "https://x.io").text).toBe("[https://x.io](https://x.io)");
  });
  test("Slack's shortcuts, Ctrl on Windows/Linux and ⌘ on a Mac; digits by code", () => {
    const key = (key: string, extra: Record<string, unknown> = {}) => ({ key, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...extra });
    expect(formatShortcut(key("b"))).toBe("bold");
    expect(formatShortcut(key("i"))).toBe("italic");
    expect(formatShortcut(key("k"))).toBe("link");
    expect(formatShortcut(key("X", { shiftKey: true }))).toBe("strike");
    expect(formatShortcut(key("C", { shiftKey: true }))).toBe("code");
    expect(formatShortcut(key("&", { shiftKey: true, code: "Digit7" }))).toBe("number");
    expect(formatShortcut(key("*", { shiftKey: true, code: "Digit8" }))).toBe("bullet");
    expect(formatShortcut(key("(", { shiftKey: true, code: "Digit9" }))).toBe("quote");
    expect(formatShortcut(key("b", { altKey: true }))).toBeNull();
    expect(formatShortcut(key("b"), true)).toBeNull();
    expect(formatShortcut({ key: "b", ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }, true)).toBe("bold");
    expect(formatShortcut(key("z"))).toBeNull();
  });
  test("the row's open state is kept per person", () => {
    // No DOM in this file: an in-memory storage for the one test that needs it (removed after).
    const had = "localStorage" in globalThis;
    const memory = new Map<string, string>();
    if (!had) (globalThis as any).localStorage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); }, clear: () => memory.clear() };
    localStorage.clear();
    writeFormatBar("u1", true);
    expect(readFormatBar("u1")).toBe(true);
    expect(readFormatBar("u2")).toBe(false);
    expect(formatBarKey("u1").startsWith("nook.messages.u1.")).toBe(true);
    writeFormatBar("u1", false);
    expect(readFormatBar("u1")).toBe(false);
    if (!had) delete (globalThis as any).localStorage;
  });
});

describe("search operators (D1560)", () => {
  test("the word at the caret and what the list offers", () => {
    expect(tokenAt("launch in:gen", 13)).toMatchObject({ start: 7, operator: "in", value: "gen" });
    expect(tokenAt("from:\"Priya P", 13)).toMatchObject({ start: 0, operator: "from", value: "\"Priya P" });
    expect(localSuggestions(tokenAt("ha", 2)).items.map((item) => item.insert)).toEqual(["has:"]);
    expect(localSuggestions(tokenAt("i", 1)).items.map((item) => item.insert)).toEqual(["in:", "is:thread"]);
    expect(localSuggestions(tokenAt("has:f", 5)).items.map((item) => item.insert)).toEqual(["has:file"]);
    expect(localSuggestions(tokenAt("on:to", 5)).items.map((item) => item.insert)).toEqual(["on:today"]);
    expect(localSuggestions(tokenAt("in:gen", 6))).toEqual({ items: [], remote: true });
    expect(localSuggestions(tokenAt("deploy", 6)).items).toEqual([]);
  });
  test("a pick replaces the word; an operator name stays open for its value", () => {
    expect(applySuggestion("x ha", tokenAt("x ha", 4), "has:")).toEqual({ text: "x has:", caret: 6 });
    expect(applySuggestion("x has:f y", tokenAt("x has:f y", 7), "has:file")).toEqual({ text: "x has:file y", caret: 11 });
    expect(applySuggestion("in:gen", tokenAt("in:gen", 6), "in:#general")).toEqual({ text: "in:#general ", caret: 12 });
  });
  test("the pickers write and remove in: and from: in the query (one source of truth)", () => {
    expect(setOperator("deploy in:#ops", "in", "in:#general")).toBe("deploy in:#general");
    expect(setOperator("deploy in:#ops from:me", "in", null)).toBe("deploy from:me");
    expect(setOperator("deploy", "from", personOperator("from", "Priya Patel"))).toBe(`deploy from:"@Priya Patel"`);
    expect(personOperator("in", "Asha")).toBe("in:@Asha");
    expect(readOperator(`x from:"@Priya Patel" y`, "from")).toBe(`from:"@Priya Patel"`);
    expect(readOperator("x", "in")).toBeNull();
    expect(splitQuery("a in:#b").map((part) => part.operator)).toEqual([null, "in"]);
  });
  test("operator-only queries and the words a snippet highlights", () => {
    expect(operatorsOnly("from:me has:pin")).toBe(true);
    expect(operatorsOnly("deploy from:me")).toBe(false);
    expect(operatorsOnly("foo:bar")).toBe(false);
    expect(plainWords("deploy in:#ops now")).toBe("deploy now");
  });
  test("the list's keys (as Messages' other lists)", () => {
    expect(suggestKeyAction("ArrowDown", { open: true, count: 2 })).toBe("down");
    expect(suggestKeyAction("Tab", { open: true, count: 2 })).toBe("pick");
    expect(suggestKeyAction("Enter", { open: true, count: 2, active: 0 })).toBe("pick");
    expect(suggestKeyAction("Enter", { open: true, count: 2, active: -1 })).toBeNull();
    expect(suggestKeyAction("Escape", { open: true, count: 0 })).toBe("close");
    expect(suggestKeyAction("Enter", { open: false, count: 2 })).toBeNull();
    expect(suggestKeyAction("a", { open: true, count: 2 })).toBeNull();
  });
});

describe("forward (D1554)", () => {
  const list: ChannelSummary[] = [summary({ id: "c1", name: "general" }), summary({ id: "c2", name: "zeta", kind: "private" }), summary({ id: "d1", kind: "dm", name: "", people: [PRIYA] })];
  test("targets: channels then DMs, searchable, five at most, once each", () => {
    const targets = forwardTargets(list, () => "Priya Patel");
    expect(targets.map((item) => item.label)).toEqual(["#general", "#zeta", "Priya Patel"]);
    expect(targets[1]!.private).toBe(true);
    expect(forwardTargets(list, () => "Priya Patel", "#gen").map((item) => item.id)).toEqual(["c1"]);
    let chosen = addTarget([], targets[0]!);
    chosen = addTarget(chosen, targets[0]!);
    expect(chosen).toHaveLength(1);
    for (let index = 0; index < 8; index += 1) chosen = addTarget(chosen, { ...targets[1]!, id: `x${index}` });
    expect(chosen).toHaveLength(FORWARD_MAX);
    expect(removeTarget(chosen, "c1")).toHaveLength(4);
    expect(forwardHint(5)).toContain("That's the most");
    expect(forwardHint(2)).toBe("2 of 5 chosen.");
  });
  test("where a forward came from, and the refusal codes in words", () => {
    expect(forwardSourceLabel({ kind: "public", name: "general" })).toBe("Forwarded from #general");
    expect(forwardSourceLabel({ kind: "public" })).toBe("Forwarded from a private conversation");
    expect(forwardSourceLabel({ kind: "private", name: "x" })).toBe("Forwarded from a private conversation");
    expect(forwardSourceLabel({ kind: "dm" })).toBe("Forwarded from a direct message");
    expect(forwardSourceLabel({ kind: "group_dm" })).toBe("Forwarded from a direct message");
    expect(refusalText("NOT_A_MEMBER")).toBe("You can't post there");
    expect(refusalText("CHANNEL_ARCHIVED")).toBe("It is archived");
    expect(refusalText("NOT_FOUND")).toBe("No longer available");
    expect(forwardedText(["#a", "#b", "#c"])).toBe("Forwarded to #a and 2 more");
  });
  test("CONFIRM_REQUIRED names the files to share; other answers are not a question; FORWARD_TOO_LARGE in words", () => {
    expect(filesToConfirm("CONFIRM_REQUIRED", { files: [{ id: "a", name: "report.pdf" }, { id: "b", name: "plan.txt" }] })).toEqual([{ id: "a", name: "report.pdf" }, { id: "b", name: "plan.txt" }]);
    // Malformed entries are skipped; a missing name stays empty; a missing list still asks.
    expect(filesToConfirm("CONFIRM_REQUIRED", { files: [null, { name: "x" }, { id: "c" }] })).toEqual([{ id: "c", name: "" }]);
    expect(filesToConfirm("CONFIRM_REQUIRED", undefined)).toEqual([]);
    expect(filesToConfirm("FORWARD_REFUSED", { files: [{ id: "a", name: "report.pdf" }] })).toBeNull();
    expect(filesToConfirm(null, null)).toBeNull();
    expect(shareFilesText([{ id: "a", name: "report.pdf" }])).toBe("People in the conversations you picked will be able to open: report.pdf");
    expect(shareFilesText([{ id: "a", name: "report.pdf" }, { id: "c", name: " " }])).toBe("People in the conversations you picked will be able to open: report.pdf, an untitled file");
    expect(shareFilesText([])).toBe("People in the conversations you picked will be able to open: your files");
    expect(FORWARD_TOO_LARGE_TEXT).toBe("This message is too long to forward.");
  });
});

describe("levels, mute, star (D1557, D1558)", () => {
  test("the bell's levels with the default marked (channels: Mentions; DMs: All)", () => {
    expect(notifyOptions({ kind: "public", notify: "all" }).map((option) => [option.level, option.checked, option.isDefault])).toEqual([["all", true, false], ["mentions", false, true], ["none", false, false]]);
    expect(notifyOptions({ kind: "dm", notify: "all" }).find((option) => option.isDefault)?.level).toBe("all");
    expect(levelPatch("public", "mentions")).toEqual({ notify: "default" });
    expect(levelPatch("public", "none")).toEqual({ notify: "none" });
    expect(levelPatch("group_dm", "all")).toEqual({ notify: "default" });
    expect(bellState({ notify: "all", muted: true })).toBe("muted");
    expect(bellState({ notify: "none", muted: false })).toBe("none");
  });
  test("a muted row: no bold, no unread look, but a direct-mention count still shows", () => {
    expect(rowLook({ unread: true, mentionCount: 0, muted: true })).toEqual({ bold: false, muted: true, count: 0 });
    expect(rowLook({ unread: false, mentionCount: 1, muted: true })).toEqual({ bold: false, muted: true, count: 1 });
    expect(rowLook({ unread: true, mentionCount: 2 })).toEqual({ bold: true, muted: false, count: 2 });
  });
  test("Starred section first (channels and DMs together), only when something is starred; DMs by activitySeq", () => {
    const rows = [summary({ id: "a", name: "alpha" }), summary({ id: "b", name: "beta", starred: true }), summary({ id: "d1", kind: "dm", name: "", lastSeq: 5, activitySeq: 5 }), summary({ id: "d2", kind: "dm", name: "", lastSeq: 0, activitySeq: 9, starred: true }), summary({ id: "d3", kind: "dm", name: "", lastSeq: 0, activitySeq: 7 })];
    const sections = listSections(rows);
    expect(sections.starred.map((item) => item.id)).toEqual(["b", "d2"]);
    expect(sections.channels.map((item) => item.id)).toEqual(["a"]);
    expect(sections.dms.map((item) => item.id)).toEqual(["d3", "d1"]);
    expect(conversationOrder(rows).map((item) => item.id)).toEqual(["b", "d2", "a", "d3", "d1"]);
    expect(listSections([summary()]).starred).toEqual([]);
    // D1562: a just-opened empty DM keeps its place after a reload (activitySeq), a local bump still counts.
    expect(dmActivity({ lastSeq: 3, activitySeq: 8 })).toBe(8);
    expect(dmActivity({ lastSeq: 9.5, activitySeq: 8 })).toBe(9.5);
  });
});

const ready = (channels: ChannelSummary[] = [summary()]): MessagesState => applyBootstrap(initialState(ME.id), channels);

describe("the reducer: pins, settings, archive", () => {
  test("pins follow message.updated (new first, unpin out, deleted out); unloaded pins stay unloaded", () => {
    const pinned = (seq: number, at: string) => message(seq, { pinned: { by: PRIYA, at } });
    let state = setPins(ready(), CHANNEL_ID, [{ message: pinned(1, "2026-12-05T10:00:00Z"), pinnedBy: PRIYA, pinnedAt: "2026-12-05T10:00:00Z" }]);
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, messageId: "x", message: pinned(2, "2026-12-05T11:00:00Z") });
    expect(state.pins![CHANNEL_ID]!.map((entry) => entry.message.seq)).toEqual([2, 1]);
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, messageId: "x", message: message(1, { pinned: null }) });
    expect(state.pins![CHANNEL_ID]!.map((entry) => entry.message.seq)).toEqual([2]);
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: message(2).id });
    expect(state.pins![CHANNEL_ID]).toEqual([]);
    const unloaded = ready();
    expect(trackPin(unloaded, pinned(3, "x"))).toBe(unloaded);
  });
  test("a file's owner withdraws it: updated in place everywhere (pins too); an emptied message leaves the timeline, its thread and the pins", () => {
    const file = (id: string): MessageFile => ({ id, removed: false, name: `${id}.txt`, mime: "text/plain", size: 1, previewKind: "text", width: null, height: null, url: null, downloadUrl: null });
    const at = "2026-12-05T10:00:00Z";
    const kept = message(1, { markdown: "Two files", files: [file("a"), file("b")], pinned: { by: PRIYA, at } });
    const emptied = message(2, { markdown: "", text: "", files: [file("c")], pinned: { by: PRIYA, at } });
    const reply = message(3, { threadRootId: kept.id, markdown: "", text: "", files: [file("d")] });
    let state = applyTimelinePage(applyChannelView(ready(), channelView()), CHANNEL_ID, { messages: [kept, emptied], hasMoreBefore: false, hasMoreAfter: false }, "latest");
    state = applyThreadPage(state, kept.id, { root: kept, replies: [reply], hasMore: false });
    state = setPins(state, CHANNEL_ID, [kept, emptied].map((item) => ({ message: item, pinnedBy: PRIYA, pinnedAt: at })));
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, messageId: kept.id, message: { ...kept, files: [file("b")] } });
    expect(state.caches[CHANNEL_ID]!.messages[0]!.files!.map((item) => item.id)).toEqual(["b"]);
    expect(state.threads[kept.id]!.root!.files!.map((item) => item.id)).toEqual(["b"]);
    expect(state.pins![CHANNEL_ID]!.find((entry) => entry.message.id === kept.id)!.message.files!.map((item) => item.id)).toEqual(["b"]);
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: emptied.id });
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: reply.id });
    expect(state.caches[CHANNEL_ID]!.messages.map((item) => item.id)).toEqual([kept.id]);
    expect(state.threads[kept.id]!.replies).toEqual([]);
    expect(state.pins![CHANNEL_ID]!.map((entry) => entry.message.id)).toEqual([kept.id]);
  });
  test("your settings: the row and the open view follow a PATCH and a read.updated from another device", () => {
    let state = applyChannelView(ready([summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false })]), channelView({}, { notify: "mentions", notifyIsDefault: true, muted: false, starred: false } as never));
    state = applyMembership(state, CHANNEL_ID, { notify: "all", notifyIsDefault: false, muted: true, starred: true });
    expect(state.channels[0]).toMatchObject({ notify: "all", muted: true, starred: true });
    expect(state.caches[CHANNEL_ID]!.view!.you).toMatchObject({ notify: "all", muted: true, starred: true });
    state = applyEvent(state, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: false, mentionCount: 0, hidden: false, channel: summary({ notify: "none", notifyIsDefault: false, muted: false, starred: false }) });
    expect(state.caches[CHANNEL_ID]!.view!.you).toMatchObject({ notify: "none", muted: false, starred: false });
  });
  test("archived: the channel leaves your list and its open view knows; unarchived it comes back; a read of it does not list it", () => {
    let state = applyChannelView(ready(), channelView());
    state = applyEvent(state, { type: "channel.updated", channelId: CHANNEL_ID, channel: summary({ archivedAt: "2026-12-06T00:00:00Z" }) });
    expect(state.channels).toEqual([]);
    expect(state.caches[CHANNEL_ID]!.view!.archivedAt).toBe("2026-12-06T00:00:00Z");
    state = applyEvent(state, { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 3, unread: false, mentionCount: 0, hidden: false, channel: summary({ archivedAt: "2026-12-06T00:00:00Z" }) });
    expect(state.channels).toEqual([]);
    // A reset's bootstrap keeps the archived channel's cache (still readable).
    state = applyBootstrap(state, []);
    expect(state.caches[CHANNEL_ID]).toBeDefined();
    state = applyEvent(state, { type: "channel.updated", channelId: CHANNEL_ID, channel: summary({ archivedAt: null }) });
    expect(state.channels.map((item) => item.id)).toEqual([CHANNEL_ID]);
    expect(state.caches[CHANNEL_ID]!.view!.archivedAt).toBeNull();
  });
  test("binned by someone else: member.changed removed drops it; a restore adds it back", () => {
    let state = applyChannelView(ready(), channelView());
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    expect(state.channels).toEqual([]);
    expect(state.caches[CHANNEL_ID]).toBeUndefined();
    state = applyEvent(state, { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, channel: summary() });
    expect(state.channels.map((item) => item.id)).toEqual([CHANNEL_ID]);
  });
  test("system lines for MSG-C", () => {
    expect(systemText({ type: "pinned", actor: PRIYA, users: [], messageId: "m" })).toBe("Priya Patel pinned a message.");
    expect(systemText({ type: "archived", actor: PRIYA, users: [] })).toBe("Priya Patel archived this channel. It is read-only now.");
    expect(systemText({ type: "converted", actor: PRIYA, users: [], from: "group_dm", to: "private" })).toBe("Priya Patel turned this conversation into a private channel.");
  });
});

describe("routes and ⌘K", () => {
  test("the Pins panel is a route (…/pins); a phone shows it as the thread's pane", () => {
    const segment = `engineering-${SHORT_ID}`;
    expect(parseMessagesSegments([segment, "pins"])).toEqual([segment, "pins"]);
    expect(parseMessagesSegments([segment, "pins", "x"])).toEqual([segment]);
    const route = messagesRoute([segment, "pins"]);
    expect(route).toMatchObject({ view: "channel", panel: "pins", threadId: null });
    expect(routeSegments(route)).toEqual([segment, "pins"]);
    expect(phonePane(route)).toBe("thread");
    expect(messagesRoute([segment])).not.toHaveProperty("panel");
  });
  test("a private channel's ⌘K row shows the lock (D1562); a public one the #", () => {
    const def = messagesModule.searchRenderers![0]!;
    const renderer = moduleResultRenderer("messages", def, true);
    const groups = resultGroups([{ scope: "channels", results: [{ id: "1", title: "#leadership", href: "/messages/leadership-1", private: true }, { id: "2", title: "#general", href: "/messages/general-2" }] } as never], [renderer], new Map([["messages", { label: "Messages", icon: Hash }]]));
    expect(groups[0]!.entries.map((entry) => entry.icon)).toEqual([Lock, Hash]);
    expect(messagesModule.notificationTopics!.map((topic) => topic.id)).toContain("messages.message");
  });
});

// Keep the file's fixtures referenced (MessageFile shape check).
const sample: MessageFile = { id: "x", removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null };
test("a removed file is never an image preview", () => { expect(isPreviewImage(sample)).toBe(false); });
