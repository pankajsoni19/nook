import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { markdownOptions, noteContentExtensions } from "../src/editor/extensions";
import { anchorState, canDelete, canEditText, docRangeToText, docText, filterThreads, isUnread, locateThreads, selectionAnchor, textRangeToDoc, threadCounts, threadFilterOf, threadUnread, unreadCount, upsertThread } from "../src/notes/comments/model";
import { inAppPathTarget, threadParam, threadRequestFrom, withoutThreadParam } from "../src/notes/comments/threadLink";
import { safeNotificationPath } from "../src/notifications/notificationsApi";
import { levelDescription } from "../src/access/accessLevels";
import { comment, thread } from "./support/noteComments";

/**
 * The note comments panel's logic (docs/plan/NOTE_COMMENTS.md §3, §8): filter and counts, unread,
 * who edits or deletes, the document ↔ text map the anchors use, and the `?thread=` link.
 */

const schema = getSchema(noteContentExtensions());
const manager = new MarkdownManager({ extensions: noteContentExtensions(), markedOptions: markdownOptions });
const docOf = (markdown: string) => ProseMirrorNode.fromJSON(schema, manager.parse(markdown));

describe("filter, counts, unread", () => {
  test("Open and Resolved split the threads, oldest first, with counts", () => {
    const late = thread({ rootOver: { createdAt: "2026-12-03T00:00:00.000Z" } });
    const early = thread({ rootOver: { createdAt: "2026-12-01T00:00:00.000Z" } });
    const done = thread({ resolved: true });
    const list = [late, done, early];
    expect(filterThreads(list, "open").map((item) => item.id)).toEqual([early.id, late.id]);
    expect(filterThreads(list, "resolved").map((item) => item.id)).toEqual([done.id]);
    expect(threadCounts(list)).toEqual({ open: 2, resolved: 1 });
    expect(threadCounts([])).toEqual({ open: 0, resolved: 0 });
    expect(threadFilterOf(done)).toBe("resolved");
    expect(threadFilterOf(late)).toBe("open");
  });

  test("unread: other people's live comments after the marker; all of them without one", () => {
    const mine = comment({ authorId: "me", createdAt: "2026-12-02T00:00:00.000Z" });
    const theirsOld = comment({ createdAt: "2026-12-01T00:00:00.000Z" });
    const theirsNew = comment({ createdAt: "2026-12-03T00:00:00.000Z" });
    const deleted = comment({ deleted: true, createdAt: "2026-12-04T00:00:00.000Z" });
    expect(isUnread(mine, "me", null)).toBe(false);
    expect(isUnread(theirsOld, "me", null)).toBe(true);
    expect(isUnread(theirsOld, "me", "2026-12-02T00:00:00.000Z")).toBe(false);
    expect(isUnread(theirsNew, "me", "2026-12-02T00:00:00.000Z")).toBe(true);
    expect(isUnread(deleted, "me", null)).toBe(false);
    const withReplies = thread({ rootOver: { authorId: "me" }, replies: [theirsNew] });
    expect(threadUnread(withReplies, "me", "2026-12-02T00:00:00.000Z")).toBe(true);
    expect(threadUnread(withReplies, "me", "2026-12-05T00:00:00.000Z")).toBe(false);
    expect(unreadCount([withReplies, thread()], "me", "2026-12-02T00:00:00.000Z")).toBe(1);
  });

  test("upsert replaces by id or appends", () => {
    const a = thread();
    const b = thread();
    expect(upsertThread([a], b).map((item) => item.id)).toEqual([a.id, b.id]);
    expect(upsertThread([a, b], { ...a, resolved: true })[0]!.resolved).toBe(true);
  });

  test("only the author edits the text; canEdit (author or owner) deletes", () => {
    const own = comment({ authorId: "me", canEdit: true });
    const othersAsOwner = comment({ authorId: "u-x", canEdit: true });
    const othersAsReader = comment({ authorId: "u-x", canEdit: false });
    expect(canEditText(own, "me")).toBe(true);
    expect(canEditText(othersAsOwner, "me")).toBe(false);
    expect(canDelete(othersAsOwner)).toBe(true);
    expect(canDelete(othersAsReader)).toBe(false);
    expect(canDelete({ ...own, deleted: true })).toBe(false);
  });
});

describe("document ↔ text (D1432, D1433)", () => {
  const doc = docOf("# Plan\n\nThe budget line for travel.\n\n- one\n- two\n");

  test("blocks are separated by one space; each character maps to its position", () => {
    const map = docText(doc);
    expect(map.text).toBe("Plan The budget line for travel. one two");
    for (let index = 0; index < map.text.length; index += 1) {
      if (map.text[index] === " " && map.from[index] === map.to[index]) continue;
      expect(doc.textBetween(map.from[index]!, map.to[index]!)).toBe(map.text[index]!);
    }
    expect(map.from.length).toBe(map.text.length);
  });

  test("a text range maps to the document and back", () => {
    const map = docText(doc);
    const start = map.text.indexOf("budget line");
    const range = textRangeToDoc(map, start, start + "budget line".length)!;
    expect(doc.textBetween(range.from, range.to)).toBe("budget line");
    expect(docRangeToText(map, range.from, range.to)).toEqual({ start, end: start + "budget line".length });
    // Reversed selections and empty ones.
    expect(docRangeToText(map, range.to, range.from)).toEqual({ start, end: start + "budget line".length });
    expect(docRangeToText(map, range.from, range.from)).toBeNull();
    expect(textRangeToDoc(map, 3, 3)).toBeNull();
  });

  test("a range across blocks keeps both sides", () => {
    const map = docText(doc);
    const start = map.text.indexOf("travel.");
    const end = map.text.indexOf("one") + 3;
    const range = textRangeToDoc(map, start, end)!;
    expect(doc.textBetween(range.from, range.to, " ")).toBe("travel. one");
  });

  test("a selection becomes the stored anchor with context", () => {
    const map = docText(doc);
    const start = map.text.indexOf("budget");
    const range = textRangeToDoc(map, start, start + 6)!;
    const anchor = selectionAnchor(map, range.from, range.to)!;
    expect(anchor.quote).toBe("budget");
    expect(anchor.prefix.endsWith("Plan The ")).toBe(true);
    expect(anchor.suffix.startsWith(" line for travel.")).toBe(true);
    expect(selectionAnchor(map, range.from, range.from)).toBeNull();
  });

  test("open anchored threads are located; resolved, unanchored and orphaned ones are not", () => {
    const text = docOf("The budget line for contractors. The budget line for travel.\n");
    const map = docText(text);
    const second = thread({ anchor: { quote: "The budget line", prefix: "contractors. ", suffix: " for travel." } });
    const resolved = thread({ resolved: true, anchor: { quote: "contractors", prefix: "", suffix: "" } });
    const orphan = thread({ anchor: { quote: "a sentence that is gone", prefix: "", suffix: "" } });
    const whole = thread();
    const located = locateThreads(map, [second, resolved, orphan, whole]);
    expect(located.map((item) => item.id)).toEqual([second.id]);
    // The second occurrence, chosen by its context.
    expect(located[0]!.from).toBeGreaterThan(text.textContent.indexOf("travel") - 20);
    expect(text.textBetween(located[0]!.from, located[0]!.to)).toBe("The budget line");
    expect(anchorState(map, orphan)).toBe("orphan");
    expect(anchorState(map, second)).toBe("located");
    expect(anchorState(map, resolved)).toBe("located");
    expect(anchorState(map, whole)).toBe("none");
    expect(anchorState(null, second)).toBe("unknown");
  });

  test("whitespace differences and a returning quote re-attach", () => {
    const anchor = { quote: "line   for\ntravel", prefix: "", suffix: "" };
    const map = docText(docOf("The budget line for travel.\n"));
    expect(locateThreads(map, [thread({ anchor })])).toHaveLength(1);
    expect(locateThreads(docText(docOf("Something else.\n")), [thread({ anchor })])).toHaveLength(0);
  });
});

describe("?thread= links (D1442)", () => {
  const T = "0b5d3c55-4a8e-4f8b-9a43-1f2e3d4c5b6a";
  const N = "63a754a5-ef88-421b-9ab5-9214777be242";

  test("only a UUID is taken, lowercased", () => {
    expect(threadParam(`/notes/${N}?thread=${T.toUpperCase()}`)).toBe(T);
    expect(threadParam(`/notes/${N}?thread=nope`)).toBeNull();
    expect(threadParam(`/notes/${N}`)).toBeNull();
    expect(withoutThreadParam(`/notes/${N}?thread=${T}`)).toBe(`/notes/${N}`);
    expect(withoutThreadParam(`/tasks/x?view=a&thread=${T}`)).toBe("/tasks/x?view=a");
  });

  test("a note path names its note; anything else is no request", () => {
    expect(threadRequestFrom(`/notes/${N}?thread=${T}`, 3)).toEqual({ threadId: T, noteId: N, shortId: null, seq: 3 });
    const friendly = threadRequestFrom(`/notes/quarterly-roadmap-5899lautvp?thread=${T}`, 1);
    expect(friendly?.threadId).toBe(T);
    expect(friendly?.noteId ?? friendly?.shortId).toBeTruthy();
    expect(threadRequestFrom(`/tasks?thread=${T}`, 1)).toBeNull();
    expect(threadRequestFrom(`/notes/${N}`, 1)).toBeNull();
  });

  test("QA d1: a notification on a note opens the note (from another app, and inside Notes), not only its URL", () => {
    // From Notifications or the bell elsewhere: the Notes loader (openLinkedNote).
    expect(inAppPathTarget(`/notes/${N}?thread=${T}`, [], "notifications")).toEqual({ kind: "note", noteId: N, within: false });
    // Inside Notes, on another note or the same one: selectNote (saves the open note; same note keeps it).
    expect(inAppPathTarget(`/notes/${N}?thread=${T}`, [], "notes")).toEqual({ kind: "note", noteId: N, within: true });
    expect(inAppPathTarget(`/notes/${N}`, [], "home")).toEqual({ kind: "note", noteId: N, within: false });
    // A friendly URL is found in the loaded list by its short id, or is missing.
    const friendly = threadRequestFrom(`/notes/quarterly-roadmap-5899lautvp?thread=${T}`, 1)!;
    expect(friendly.shortId).toBe("5899lautvp");
    {
      expect(inAppPathTarget(`/notes/quarterly-roadmap-5899lautvp?thread=${T}`, [{ id: N, short_id: friendly.shortId }], "inbox")).toEqual({ kind: "note", noteId: N, within: false });
      expect(inAppPathTarget(`/notes/quarterly-roadmap-5899lautvp?thread=${T}`, [], "inbox")).toEqual({ kind: "missing-note" });
    }
    // Anything else keeps its plain route.
    expect(inAppPathTarget("/tasks", [], "notifications")).toEqual({ kind: "route" });
    expect(inAppPathTarget("/notes", [], "notifications")).toEqual({ kind: "route" });
  });

  test("a notification href with ?thread= stays a note path (it was turned into /notifications)", () => {
    expect(safeNotificationPath(`/notes/${N}?thread=${T}`)).toBe(`/notes/${N}?thread=${T}`);
    expect(safeNotificationPath(`/notes/${N}?thread=${T}&x=1`)).toBe("/notifications");
    expect(safeNotificationPath(`/notes/${N}?thread=<script>`)).toBe("/notifications");
    expect(safeNotificationPath(`/tasks/${N}?thread=${T}`)).toBe("/notifications");
    expect(safeNotificationPath(`/notes/${N}`)).toBe(`/notes/${N}`);
  });
});

describe("Can comment in the Access sheet (D1435)", () => {
  test("notes and folders describe the comment level", () => {
    expect(levelDescription("note", "comment")).toBe("Read, comment, and react");
    expect(levelDescription("note", "view")).toBe("Read the published note");
    expect(levelDescription("folder", "comment")).toContain("comment");
    expect(levelDescription("folder", "comment")).toContain("files stay view-only");
  });
});
