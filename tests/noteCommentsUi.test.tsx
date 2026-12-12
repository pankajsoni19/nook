import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { useEffect, useState } from "react";
import { captureToasts, installDom, mockApi, render, reply, type ApiRoutes, type Rendered } from "./support/dom";
import { comment, thread } from "./support/noteComments";
import type { NoteCommentThread } from "../shared/noteComments";

/**
 * The note comments UI (docs/plan/NOTE_COMMENTS.md §8, D1444–D1449), rendered with happy-dom: the
 * button and its counts, the panel's states, who sees which control (§4: viewer, commenter, editor,
 * owner), the composer, resolve and reply, focus and deep links, Escape and Back/Forward, the
 * selection's Comment button and Mod+Alt+M, the highlights in a real editor, and the bugs QA found.
 */

installDom("http://ncomments.test/notes/n1");
setDefaultTimeout(20_000);

const { CommentsButton, CommentsPanel, SelectionCommentButton } = await import("../src/notes/comments/CommentsPanel");
const { useNoteComments } = await import("../src/notes/comments/useNoteComments");
const { NoteEditor } = await import("../src/editor/NoteEditor");
const { popStateClosedDialog, resetHistoryDialogsForTests, whenHistorySettled } = await import("../src/historyDialogs");
const { threadLink } = await import("../src/notes/comments/useNoteComments");
const { act } = await import("react");

type Controller = ReturnType<typeof useNoteComments>;
let latest: Controller | null = null;

function Harness({ canComment, viewerId = "me", isOwner = false, editorMarkdown, version }: { canComment: boolean; viewerId?: string; isOwner?: boolean; editorMarkdown?: string; version?: string }) {
  const [open, setOpen] = useState(false);
  const comments = useNoteComments({ note: { id: "n1", canComment, isOwner, version }, viewerId, open, setOpen });
  latest = comments;
  // As the app does: every popstate asks the dialog guards first (src/historyDialogs.ts).
  useEffect(() => {
    const onPop = (event: PopStateEvent) => { popStateClosedDialog(event); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return <section className="editor-pane">
    <CommentsButton comments={comments} onToggle={() => setOpen(!open)} />
    {editorMarkdown !== undefined && <NoteEditor markdown={editorMarkdown} editable={false} onChange={() => undefined} extraExtensions={comments.extensions} />}
    {open && <CommentsPanel comments={comments} />}
    <SelectionCommentButton comments={comments} />
  </section>;
}

type Data = { threads: NoteCommentThread[]; canComment: boolean; canResolveAny: boolean; lastReadAt: string | null };

function api(data: Data, extra: ApiRoutes = {}, summary = { open: data.threads.filter((item) => !item.resolved).length, unread: 0 }) {
  return mockApi({
    "GET /notes/n1/comment-threads/summary": () => summary,
    "GET /notes/n1/comment-threads": () => data,
    "POST /notes/n1/comment-threads/read": () => ({ lastReadAt: "2026-12-05T00:00:00.000Z" }),
    ...extra
  });
}

const button = (view: Rendered) => view.container.querySelector<HTMLButtonElement>(".note-comments-button")!;
const panel = () => document.querySelector(".note-comments-panel");
async function openPanel(view: Rendered) {
  await view.click(button(view));
  await view.waitFor(() => document.querySelector(".note-comments-threads, .note-comments-empty"));
}
async function typeInto(view: Rendered, element: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await view.waitFor(() => true);
}
async function key(view: Rendered, target: EventTarget, init: KeyboardEventInit) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
  await view.waitFor(() => true);
}
async function historyMove(view: Rendered, move: "back" | "forward") {
  await act(async () => {
    if (move === "back") window.history.back(); else window.history.forward();
    await Bun.sleep(40);
    await new Promise<void>((resolve) => whenHistorySettled(resolve));
  });
  await view.waitFor(() => true);
}
const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('.note-comments-panel [role="menuitem"]')].map((item) => item.textContent?.trim());

const anchored = () => thread({ anchor: { quote: "budget line", prefix: "The ", suffix: " for travel" }, rootOver: { authorId: "u-ann", body: "Which line?" } });

describe("the Comments button (D1444)", () => {
  test("shows the open count, accented while comments are unread; the threads load with the panel closed (QA: highlights)", async () => {
    const calls = api({ threads: [anchored(), thread()], canComment: true, canResolveAny: false, lastReadAt: null }, {}, { open: 2, unread: 3 });
    const view = await render(<Harness canComment />);
    await view.waitFor(() => button(view).getAttribute("aria-label") === "Comments, 2 open, 3 unread");
    expect(button(view).classList.contains("has-unread")).toBe(true);
    expect(button(view).getAttribute("aria-pressed")).toBe("false");
    expect(view.container.querySelector(".note-comments-badge")?.textContent).toBe("2");
    // Regression (QA): the threads are read on opening the note, so highlights show with the panel closed, without marking them read.
    await view.waitFor(() => calls.calls.some((call) => call.method === "GET" && call.path === "/notes/n1/comment-threads"));
    expect(calls.calls.some((call) => call.path.endsWith("/read"))).toBe(false);
  });

  test("the note loaded again (a publish, a restore) reads the threads again (D1449)", async () => {
    const calls = api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null });
    const lists = () => calls.calls.filter((call) => call.method === "GET" && call.path === "/notes/n1/comment-threads").length;
    const view = await render(<Harness canComment version="1:0" />);
    await view.waitFor(() => lists() === 1);
    await view.rerender(<Harness canComment version="1:0" />);
    await view.rerender(<Harness canComment version="2:0" />);
    await view.waitFor(() => lists() === 2);
  });

  test("no badge without open threads", async () => {
    api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null }, {}, { open: 0, unread: 0 });
    const view = await render(<Harness canComment />);
    await view.waitFor(() => button(view).getAttribute("aria-label") === "Comments");
    expect(view.container.querySelector(".note-comments-badge")).toBeNull();
  });
});

describe("the panel (D1445)", () => {
  test("opening reads the threads, marks them read, and shows the Open / Resolved counts", async () => {
    const calls = api({ threads: [anchored(), thread(), thread({ resolved: true })], canComment: true, canResolveAny: false, lastReadAt: null }, {}, { open: 2, unread: 1 });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await view.waitFor(() => calls.calls.some((call) => call.method === "POST" && call.path === "/notes/n1/comment-threads/read"));
    const filters = [...document.querySelectorAll<HTMLButtonElement>(".note-comments-filter button")];
    expect(filters.map((item) => item.textContent)).toEqual(["Open2", "Resolved1"]);
    expect(filters[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll(".note-comment-thread")).toHaveLength(2);
    expect(button(view).classList.contains("has-unread")).toBe(false);
    expect(button(view).getAttribute("aria-pressed")).toBe("true");
    // Unread comments keep an accent while the panel is open.
    expect(document.querySelectorAll(".note-comment-thread.is-unread").length).toBe(2);
    // Regression (QA): the heading takes focus without a stray focus ring (a script's move).
    const heading = document.querySelector(".note-comments-panel h2")!;
    expect(document.activeElement).toBe(heading);
    expect(heading.hasAttribute("data-script-focus")).toBe(true);
    await view.click(filters[1]!);
    expect(document.querySelectorAll(".note-comment-thread")).toHaveLength(1);
    expect(document.querySelector(".note-comment-resolved")?.textContent).toContain("Resolved");
  });

  test("loading, then an error with Retry", async () => {
    let fail = true;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    mockApi({
      "GET /notes/n1/comment-threads/summary": () => ({ open: 0, unread: 0 }),
      "GET /notes/n1/comment-threads": async () => { await held; return fail ? reply(500, { error: "Database is busy" }) : { threads: [], canComment: true, canResolveAny: false, lastReadAt: null }; },
      "POST /notes/n1/comment-threads/read": () => ({ lastReadAt: "x" })
    });
    const view = await render(<Harness canComment />);
    await view.click(button(view));
    expect(document.querySelector(".note-comments-status")?.textContent).toBe("Loading comments…");
    expect(document.querySelector(".note-comments-body")?.getAttribute("aria-busy")).toBe("true");
    release();
    await view.waitFor(() => document.querySelector(".note-comments-error"));
    expect(document.querySelector(".note-comments-error")?.textContent).toContain("Database is busy");
    fail = false;
    await view.click(view.button("Retry")!);
    await view.waitFor(() => document.querySelector(".note-comments-empty"));
    expect(document.querySelector(".note-comments-empty")?.textContent).toContain("Select text in the note");
  });

  test("an orphaned quote says the original text was removed (D1434)", async () => {
    const orphan = thread({ anchor: { quote: "a sentence that is gone", prefix: "", suffix: "" } });
    api({ threads: [orphan, anchored()], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment editorMarkdown={"The budget line for travel is closed.\n"} />);
    await openPanel(view);
    await view.waitFor(() => document.querySelector(".note-comment-orphan"));
    const orphanThread = document.querySelector(".note-comment-orphan")!.closest("li")!;
    expect(orphanThread.querySelector("blockquote")?.textContent).toBe("a sentence that is gone");
    // The located one is a button that shows its text in the note.
    expect(document.querySelectorAll("button.note-comment-quote")).toHaveLength(1);
  });
});

describe("who sees what (§4)", () => {
  test("a viewer reads: no composer, no Reply, no edit or delete, no Resolve, read-only reactions", async () => {
    const withReaction = thread({ rootOver: { reactions: [{ emoji: "thumbs_up", count: 1, reacted: false, names: ["Ann"] }] as never } });
    api({ threads: [withReaction, thread({ canResolve: false })], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} />);
    await openPanel(view);
    expect(document.querySelector(".note-comments-footer textarea")).toBeNull();
    expect(document.querySelector(".note-comments-readonly")?.textContent).toBe("You can read the comments on this note.");
    expect(view.button("Reply")).toBeNull();
    expect(document.querySelector('[aria-label="Edit comment"], [aria-label="Delete comment"], [aria-label="Add reaction"]')).toBeNull();
    expect(document.querySelector(".task-reaction-chip.static")).not.toBeNull();
    expect(document.querySelector(".note-comments-empty")).toBeNull();
    await view.click(document.querySelector<HTMLButtonElement>(".note-comment-thread-menu button")!);
    expect(menuItems()).toEqual(["Copy link"]);
  });

  test("a commenter starts a thread on the whole note; it shows, active", async () => {
    const created = thread({ rootOver: { authorId: "me", canEdit: true, body: "Looks good" } });
    const data: Data = { threads: [], canComment: true, canResolveAny: false, lastReadAt: null };
    const calls = api(data, {
      "POST /notes/n1/comment-threads": () => { data.threads = [created]; return { thread: created }; }
    });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const box = document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!;
    expect(box.getAttribute("aria-label")).toBe("Comment on this note");
    await typeInto(view, box, "Looks good");
    await key(view, box, { key: "Enter", ctrlKey: true });
    await view.waitFor(() => document.querySelector(".note-comment-thread.is-active"));
    const post = calls.calls.find((call) => call.method === "POST" && call.path === "/notes/n1/comment-threads")!;
    expect(post.body).toEqual({ body: "Looks good" });
    expect(document.querySelector(".note-comment-thread.is-active")?.textContent).toContain("Looks good");
    // Their own comment: Edit and Delete.
    expect(document.querySelector('[aria-label="Edit comment"]')).not.toBeNull();
  });

  test("a commenter resolves their own thread, not another's (the server's canResolve)", async () => {
    api({ threads: [thread({ canResolve: true, rootOver: { authorId: "me" } }), thread({ canResolve: false })], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const menus = document.querySelectorAll<HTMLButtonElement>(".note-comment-thread-menu button");
    await view.click(menus[0]!);
    expect(menuItems()).toEqual(["Resolve", "Copy link"]);
    await view.click(menus[0]!);
    await view.click(document.querySelectorAll<HTMLButtonElement>(".note-comment-thread-menu button")[1]!);
    expect(menuItems()).toEqual(["Copy link"]);
  });

  test("an editor resolves any thread: it moves to Resolved, with a toast", async () => {
    const open = thread({ canResolve: true });
    const toasts = captureToasts();
    const data: Data = { threads: [open], canComment: true, canResolveAny: true, lastReadAt: null };
    const calls = api(data, {
      [`PATCH /notes/n1/comment-threads/${open.id}`]: () => { data.threads = [{ ...open, resolved: true, resolvedAt: "2026-12-05T00:00:00.000Z", resolvedByName: "Ed" }]; return { thread: data.threads[0] }; }
    });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await view.click(document.querySelector<HTMLButtonElement>(".note-comment-thread-menu button")!);
    await view.click([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Resolve")!);
    await view.waitFor(() => toasts.some((toast) => toast.message === "Thread resolved"));
    expect(calls.calls.find((call) => call.method === "PATCH")?.body).toEqual({ resolved: true });
    expect([...document.querySelectorAll(".note-comments-filter button")].map((item) => item.textContent)).toEqual(["Open0", "Resolved1"]);
  });

  test("BL-7: the counts are the server's totals for the whole note, moved by a resolve here", async () => {
    const open = thread({ canResolve: true });
    const data = { threads: [open], canComment: true, canResolveAny: true, lastReadAt: null, truncated: true, totals: { open: 612, resolved: 40 } };
    api(data, {
      [`PATCH /notes/n1/comment-threads/${open.id}`]: () => {
        data.threads = [{ ...open, resolved: true, resolvedAt: "2026-12-05T00:00:00.000Z", resolvedByName: "Ed" }];
        data.totals = { open: 611, resolved: 41 };
        return { thread: data.threads[0] };
      }
    }, { open: 612, unread: 0 });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const counts = () => [...document.querySelectorAll(".note-comments-filter button")].map((item) => item.textContent);
    expect(counts()).toEqual(["Open612", "Resolved40"]);
    expect(button(view).getAttribute("aria-label")).toBe("Comments, 612 open");
    await view.click(document.querySelector<HTMLButtonElement>(".note-comment-thread-menu button")!);
    await view.click([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Resolve")!);
    await view.waitFor(() => counts()[0] === "Open611");
    expect(counts()).toEqual(["Open611", "Resolved41"]);
    // Before the list is read again, the change made here already moves the totals.
    const { shownThreadCounts } = await import("../src/notes/comments/model");
    expect(shownThreadCounts([{ resolved: true }], { open: 612, resolved: 40 }, { open: 1, resolved: 0 })).toEqual({ open: 611, resolved: 41 });
    expect(shownThreadCounts([{ resolved: true }], undefined, { open: 1, resolved: 0 })).toEqual({ open: 0, resolved: 1 });
  });

  test("the owner deletes another's comment (no Edit) with the Undo toast", async () => {
    const others = thread({ rootOver: { authorId: "u-ann", canEdit: true, body: "Someone else's" } });
    const toasts = captureToasts();
    const data: Data = { threads: [others], canComment: true, canResolveAny: true, lastReadAt: null };
    const calls = api(data, {
      [`DELETE /items/note/n1/comments/${others.id}`]: () => { data.threads = []; return { undoTicket: "ticket-1" }; }
    });
    const view = await render(<Harness canComment isOwner />);
    await openPanel(view);
    expect(document.querySelector('[aria-label="Edit comment"]')).toBeNull();
    await view.click(document.querySelector<HTMLButtonElement>('[aria-label="Delete comment"]')!);
    await view.waitFor(() => toasts.some((toast) => toast.message === "Comment deleted"));
    expect(calls.calls.some((call) => call.method === "DELETE")).toBe(true);
  });
});

describe("replies, focus, deep links (D1437, D1447, D1442)", () => {
  test("a reply to a resolved thread reopens it and the view follows to Open", async () => {
    const done = thread({ resolved: true, canResolve: true });
    const data: Data = { threads: [done], canComment: true, canResolveAny: false, lastReadAt: null };
    const calls = api(data, {
      [`POST /notes/n1/comment-threads/${done.id}/replies`]: () => { data.threads = [{ ...done, resolved: false, replies: [comment({ authorId: "me", body: "Back on it" })] }]; return { thread: data.threads[0] }; }
    });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await view.click(document.querySelectorAll<HTMLButtonElement>(".note-comments-filter button")[1]!);
    await view.click(view.button("Reply")!);
    const box = document.querySelector<HTMLTextAreaElement>('.note-comment-thread textarea[aria-label="Reply"]')!;
    await typeInto(view, box, "Back on it");
    await key(view, box, { key: "Enter", metaKey: true });
    await view.waitFor(() => document.querySelector(".note-comments-filter button")?.getAttribute("aria-pressed") === "true");
    expect(calls.calls.find((call) => call.path.endsWith("/replies"))?.body).toEqual({ body: "Back on it" });
    expect(document.querySelector(".note-comment-thread.is-active")?.textContent).toContain("Back on it");
  });

  test("focusing a resolved thread (a deep link) opens the panel on Resolved with it active", async () => {
    const done = thread({ resolved: true });
    api({ threads: [thread(), done], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await view.waitFor(() => latest?.threads?.length === 2);
    await act(async () => { await latest!.focusThread(done.id, { scrollEditor: true }); });
    await view.waitFor(() => document.querySelector(`.note-comment-thread.is-active[data-thread-id="${done.id}"]`));
    expect(document.querySelectorAll(".note-comments-filter button")[1]!.getAttribute("aria-pressed")).toBe("true");
  });

  test("QA d1: a notification on the note already open moves the open panel to its thread, in place", async () => {
    const first = thread();
    const second = thread();
    api({ threads: [first, second], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await act(async () => { await latest!.focusThread(first.id, { scrollEditor: true }); });
    await view.waitFor(() => document.querySelector(`.note-comment-thread.is-active[data-thread-id="${first.id}"]`));
    const panelBefore = panel();
    await act(async () => { await latest!.focusThread(second.id, { scrollEditor: true }); });
    await view.waitFor(() => document.querySelector(`.note-comment-thread.is-active[data-thread-id="${second.id}"]`));
    expect(document.querySelector(`.note-comment-thread.is-active[data-thread-id="${first.id}"]`)).toBeNull();
    // The same panel element: the panel was not closed and reopened.
    expect(panel()).toBe(panelBefore);
  });

  test("a thread that is gone says so", async () => {
    const toasts = captureToasts();
    api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null }, { "GET /notes/n1/comment-threads/00000000-0000-4000-8000-999999999999": () => reply(404, { error: "Not found", code: "NOT_FOUND" }) });
    const view = await render(<Harness canComment />);
    await view.waitFor(() => latest?.threads !== null);
    await act(async () => { await latest!.focusThread("00000000-0000-4000-8000-999999999999"); });
    await view.waitFor(() => toasts.some((toast) => toast.message === "That comment is no longer here"));
  });

  test("Copy link puts the note's URL with ?thread= on the clipboard", async () => {
    const one = thread();
    const toasts = captureToasts();
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
    api({ threads: [one], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await view.click(document.querySelector<HTMLButtonElement>(".note-comment-thread-menu button")!);
    await view.click([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Copy link")!);
    await view.waitFor(() => toasts.some((toast) => toast.message === "Link copied"));
    expect(copied).toBe(threadLink("n1", one.id));
    expect(threadLink("63a754a5-ef88-421b-9ab5-9214777be242", one.id, "https://nook.example")).toBe(`https://nook.example/notes/63a754a5-ef88-421b-9ab5-9214777be242?thread=${one.id}`);
  });
});

describe("keyboard and history (D1446, D1448)", () => {
  test("Escape closes the panel, but not from a composer holding text", async () => {
    api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const box = document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!;
    await typeInto(view, box, "draft");
    await key(view, box, { key: "Escape" });
    expect(panel()).not.toBeNull();
    await typeInto(view, box, "");
    await key(view, box, { key: "Escape" });
    await view.waitFor(() => panel() === null);
  });

  test("Back closes the panel and leaves the note; Forward shows it again", async () => {
    resetHistoryDialogsForTests();
    api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    const url = window.location.href;
    await openPanel(view);
    await historyMove(view, "back");
    await view.waitFor(() => panel() === null);
    expect(window.location.href).toBe(url);
    expect(view.container.querySelector(".note-comments-button")).not.toBeNull();
    await historyMove(view, "forward");
    await view.waitFor(() => panel() !== null);
  });

  test("Back with the thread menu open closes only the menu", async () => {
    resetHistoryDialogsForTests();
    api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await view.click(document.querySelector<HTMLButtonElement>(".note-comment-thread-menu button")!);
    expect(document.querySelector('.note-comments-panel [role="menu"]')).not.toBeNull();
    await historyMove(view, "back");
    await view.waitFor(() => document.querySelector('.note-comments-panel [role="menu"]') === null);
    expect(panel()).not.toBeNull();
  });

  test("Mod+Alt+M opens the panel's composer for a commenter, and does nothing for a viewer", async () => {
    api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await key(view, window, { key: "µ", code: "KeyM", altKey: true, ctrlKey: true });
    await view.waitFor(() => panel());
    expect(document.querySelector(".note-comments-footer textarea")).not.toBeNull();
  });

  test("Mod+Alt+M is ignored for a viewer", async () => {
    api({ threads: [], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} />);
    await view.waitFor(() => latest?.threads !== null);
    await key(view, window, { key: "m", code: "KeyM", altKey: true, metaKey: true });
    expect(panel()).toBeNull();
  });
});

describe("the note's highlights and the selection (D1433, D1446)", () => {
  const markdown = "The budget line for travel is closed.\n\nAgree owners for each goal.\n";

  test("located threads are highlighted in the read-only editor; a click opens the panel on the thread", async () => {
    const one = anchored();
    api({ threads: [one], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} editorMarkdown={markdown} />);
    const mark = await view.waitFor(() => document.querySelector<HTMLElement>(`.ProseMirror .note-comment-anchor[data-thread="${one.id}"]`));
    expect(mark.textContent).toBe("budget line");
    await view.click(mark);
    await view.waitFor(() => document.querySelector(`.note-comment-thread.is-active[data-thread-id="${one.id}"]`));
    await view.waitFor(() => document.querySelector(".ProseMirror .note-comment-anchor.is-active"));
  });

  test("selecting text as a commenter shows the Comment button; pressing it starts a thread on the quote", async () => {
    const created = thread({ anchor: { quote: "owners for each", prefix: "travel is closed. Agree ", suffix: " goal." } });
    const data: Data = { threads: [], canComment: true, canResolveAny: false, lastReadAt: null };
    const calls = api(data, { "POST /notes/n1/comment-threads": () => { data.threads = [created]; return { thread: created }; } });
    const view = await render(<Harness canComment editorMarkdown={markdown} />);
    await view.waitFor(() => latest?.threads !== null && document.querySelector(".ProseMirror"));
    await act(async () => {
      const paragraph = [...document.querySelectorAll(".ProseMirror p")].find((item) => item.textContent?.startsWith("Agree"))!;
      const text = paragraph.firstChild!;
      const range = document.createRange();
      range.setStart(text, 6);
      range.setEnd(text, 21);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      await Bun.sleep(60);
    });
    const comment = await view.waitFor(() => document.querySelector<HTMLButtonElement>(".note-comment-selection-button"));
    expect(comment.getAttribute("aria-label")).toBe("Comment on the selected text");
    await act(async () => { comment.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })); });
    await view.waitFor(() => document.querySelector(".note-comment-pending"));
    expect(document.querySelector(".note-comment-pending blockquote")?.textContent).toBe("owners for each");
    const box = document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!;
    expect(box.getAttribute("aria-label")).toBe("Comment on the selected text");
    await typeInto(view, box, "Who?");
    await key(view, box, { key: "Enter", ctrlKey: true });
    await view.waitFor(() => calls.calls.some((call) => call.method === "POST" && call.path === "/notes/n1/comment-threads"));
    const body = calls.calls.find((call) => call.method === "POST" && call.path === "/notes/n1/comment-threads")!.body as { body: string; anchor: { quote: string; prefix: string; suffix: string } };
    expect(body.body).toBe("Who?");
    expect(body.anchor.quote).toBe("owners for each");
    expect(body.anchor.prefix.endsWith("Agree ")).toBe(true);
    expect(body.anchor.suffix.startsWith(" goal.")).toBe(true);
  });

  test("a viewer's selection shows no Comment button", async () => {
    api({ threads: [], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} editorMarkdown={markdown} />);
    await view.waitFor(() => latest?.threads !== null && document.querySelector(".ProseMirror"));
    await act(async () => {
      const text = document.querySelector(".ProseMirror p")!.firstChild!;
      const range = document.createRange();
      range.setStart(text, 4);
      range.setEnd(text, 15);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      await Bun.sleep(60);
    });
    expect(document.querySelector(".note-comment-selection-button")).toBeNull();
  });

  test("a failed send keeps the text and says why", async () => {
    api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null }, { "POST /notes/n1/comment-threads": () => reply(500, { error: "Could not save" }) });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const box = document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!;
    await typeInto(view, box, "Keep me");
    await key(view, box, { key: "Enter", ctrlKey: true });
    await view.waitFor(() => document.querySelector(".note-comments-footer .ui-field-error"));
    expect(document.querySelector(".note-comments-footer .ui-field-error")?.textContent).toBe("Could not save");
    expect(document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!.value).toBe("Keep me");
  });
});

describe("QA regressions in the styles", () => {
  const css = readFileSync(new URL("../src/notes/comments/comments.css", import.meta.url), "utf8");
  test("BL-7: at phone widths a thread's @mention chips and Reply take a 44 px hit area, and the note's ⋯ menu entries are 44 px", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(phone).toContain(".note-comment-thread :is(button.mention-chip, .ui-comment > .ui-text-button)::after { content: \"\"; position: absolute; inset: calc(50% - 22px) min(0px, calc(50% - 22px)); }");
    const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    expect(styles).toMatch(/\.mobile-actions-menu button \{[^}]*min-height: 44px;/);
  });
  test("the panel is never narrower than its header needs (1280 px squeezed it), and docks beside the note", () => {
    expect(css).toContain(".editor-pane.has-comments-panel .document-shell { margin-right: clamp(344px, 46%, 400px);");
    expect(css).toMatch(/\.note-comments-panel \{[^}]*width: clamp\(344px, 46%, 400px\)/);
  });
  test("the header's heading gives way so the close button stays inside the panel", () => {
    expect(css).toMatch(/\.note-comments-header h2 \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/);
    expect(css).toMatch(/\.note-comments-filter \{ flex: none; \}/);
  });
  test("review M3a, QA d3: two-line headers: name and tools on line 1 (tools never wrap), time · edited under the name, never cut", () => {
    const rule = (selector: string) => { const start = css.indexOf(`${selector} {`); expect(start).toBeGreaterThan(-1); return css.slice(start, css.indexOf("}", start)); };
    const header = ".note-comment-thread .ui-comment > header";
    expect(rule(header)).toContain("flex-wrap: wrap");
    // Line 1: the name takes the room left by the avatar and tools; it ellipsizes only when it alone does not fit.
    expect(rule(`${header} strong`)).toContain("flex: 1 1 0; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;");
    expect(rule(`${header} .ui-comment-tools`)).toContain("order: 1; flex: none;");
    // The break: a zero-height item the full width of the header.
    expect(rule(`${header}::after`)).toContain('content: ""; order: 2; flex: 0 0 100%; height: 0;');
    // Line 2: time and "edited", after the break, under the name (avatar 24 px + gap 8 px), never ellipsized.
    const meta = rule(`${header} time, ${header} .ui-comment-edited`);
    expect(meta).toContain("order: 3; flex: none; white-space: nowrap;");
    expect(meta).not.toContain("text-overflow");
    expect(rule(`${header} time`)).toContain("margin-left: 32px;");
    expect(css).toContain(`${header} .ui-comment-edited::before { content: "· ";`);
    // Feature-scoped: the shared header rule is the one every other screen keeps.
    const shared = readFileSync(new URL("../src/ui/workspace.css", import.meta.url), "utf8");
    expect(shared).toContain(".ui-comment header { display: flex; align-items: center; gap: 8px; color: #8d8d94; font-size: .76rem; }");
  });
  test("review M3b: the hover Add reaction button sits in the header's reserved room at the comment's edge, not over the tools", () => {
    const desktop = css.slice(css.indexOf("Review M3b"));
    expect(desktop).toContain(".note-comment-thread-comments > .ui-comment > .task-reactions.empty { top: 0; right: 0; }");
    expect(desktop).toContain(".note-comment-thread .ui-comment-replies .ui-comment > .task-reactions.empty { top: 4px; right: 0; }");
    // The room it waits in is the shared rule's (workspace.css), unchanged for other screens.
    const shared = readFileSync(new URL("../src/ui/workspace.css", import.meta.url), "utf8");
    expect(shared).toContain(".ui-comment:has(> .task-reactions.empty) > header { padding-right: 34px; min-height: 30px; }");
  });
  test("the Access sheet's everyone level stays inside the sheet", () => {
    const access = readFileSync(new URL("../src/access/access.css", import.meta.url), "utf8");
    expect(access).toContain(".access-audience-row > .ui-select-root { margin-left: 34px; max-width: calc(100% - 34px); }");
  });
  test("phone: a full-screen sheet with 44 px targets", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(phone).toContain(".note-comments-panel { position: fixed; z-index: 40; inset: 0; width: 100%;");
    expect(phone).toContain(".note-comments-close { width: 44px; height: 44px; }");
    // Final QA (390 px): the Open and Resolved tabs measured 40 px tall.
    expect(phone).toContain(".note-comments-filter button { min-height: 44px;");
    expect(phone).toContain(".toolbar-actions .note-comments-button.has-threads { display: grid; width: 44px; height: 44px; }");
  });
});

describe("review fixes", () => {
  test("review M2, QA d2: a thread on text the reader may not see says it is not in the published note (draft-only or removed), with no quote", async () => {
    const hidden = thread({ anchor: null, anchorHidden: true, rootOver: { body: "About the draft" } });
    api({ threads: [hidden, thread()], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment editorMarkdown={"Published text only.\n"} />);
    await openPanel(view);
    const item = await view.waitFor(() => document.querySelector(`.note-comment-thread[data-thread-id="${hidden.id}"]`));
    expect(item.querySelector(".note-comment-quote.is-hidden")?.textContent).toBe("On text that isn't in the published note");
    expect(item.querySelector("blockquote")).toBeNull();
    expect(item.querySelector("button.note-comment-quote")).toBeNull();
    expect(item.querySelector(".note-comment-scope")).toBeNull();
    // A thread on the whole note still says so.
    expect(document.querySelectorAll(".note-comment-scope")).toHaveLength(1);
  });

  test("review H1: a cut list says only the newest threads are shown; a whole list says nothing", async () => {
    api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null, truncated: true } as Data);
    const view = await render(<Harness canComment />);
    await openPanel(view);
    expect(document.querySelector(".note-comments-truncated")?.textContent).toBe("Only the newest threads are shown here. Older ones still open from their links.");
  });

  test("review H1: a whole list has no such line", async () => {
    api({ threads: [thread()], canComment: true, canResolveAny: false, lastReadAt: null, truncated: false } as Data);
    const again = await render(<Harness canComment />);
    await openPanel(again);
    expect(document.querySelector(".note-comments-truncated")).toBeNull();
  });

  test("review L2: opening the panel marks read up to the newest comment it was shown, not up to now", async () => {
    const older = thread({ rootOver: { createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" } });
    const newer = thread({ rootOver: { createdAt: "2026-12-01T09:05:00.000Z", updatedAt: "2026-12-01T09:05:00.000Z" } });
    newer.replies = [comment({ parentId: newer.id, createdAt: "2026-12-01T09:30:00.000Z", updatedAt: "2026-12-01T09:30:00.000Z" })];
    const calls = api({ threads: [older, newer], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const read = await view.waitFor(() => calls.calls.find((call) => call.method === "POST" && call.path === "/notes/n1/comment-threads/read"));
    expect(read.body).toEqual({ upTo: "2026-12-01T09:30:00.000Z" });
  });

  test("review L2: with no comments shown, opening the panel marks nothing read", async () => {
    const calls = api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    await Bun.sleep(30);
    expect(calls.calls.some((call) => call.path.endsWith("/read"))).toBe(false);
  });

  test("review L3: an older list answered after a newer one is ignored, and the mark-read it asked for is done by the newer one", async () => {
    const stale = thread({ rootOver: { body: "Stale list" } });
    const fresh = thread({ rootOver: { body: "Fresh list" } });
    let release: (() => void) | null = null;
    let lists = 0;
    const calls = mockApi({
      "GET /notes/n1/comment-threads/summary": () => ({ open: 1, unread: 1 }),
      "GET /notes/n1/comment-threads": async () => {
        lists += 1;
        if (lists === 1) return { threads: [], canComment: true, canResolveAny: false, lastReadAt: null, truncated: false };
        if (lists === 2) {
          // The panel's read (it marks read): held back until a newer read has answered.
          await new Promise<void>((resolve) => { release = resolve; });
          return { threads: [stale], canComment: true, canResolveAny: false, lastReadAt: null, truncated: false };
        }
        return { threads: [fresh], canComment: true, canResolveAny: false, lastReadAt: null, truncated: false };
      },
      "POST /notes/n1/comment-threads/read": () => ({ lastReadAt: "2026-12-05T00:00:00.000Z" })
    });
    const view = await render(<Harness canComment />);
    await view.waitFor(() => lists === 1 && latest?.threads !== null);
    await view.click(button(view));
    await view.waitFor(() => lists === 2 && release !== null);
    // A newer read (as after a write) answers first.
    await act(async () => { await latest!.reload(); });
    await view.waitFor(() => latest?.threads?.[0]?.root.body === "Fresh list");
    await view.waitFor(() => calls.calls.some((call) => call.path.endsWith("/read")));
    await act(async () => { release!(); await Bun.sleep(20); });
    expect(latest!.threads!.map((item) => item.root.body)).toEqual(["Fresh list"]);
    expect(document.querySelector(".note-comment-thread .ui-comment-body")?.textContent).toBe("Fresh list");
  });

  test("review M1: the panel shows located and orphaned quotes from the editor's located ids, and they follow the text", async () => {
    const one = anchored();
    api({ threads: [one], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} editorMarkdown={"The budget line for travel is closed.\n"} />);
    await openPanel(view);
    await view.waitFor(() => latest?.located?.has(one.id));
    expect(document.querySelector(`[data-thread-id="${one.id}"] button.note-comment-quote`)).not.toBeNull();
    const before = latest!.located;
    // Same ids after another render: the same set object (no state change, no re-render of the screen).
    await view.rerender(<Harness canComment={false} editorMarkdown={"The budget line for travel is closed.\n"} />);
    expect(latest!.located).toBe(before);
  });
});

describe("emoji in the note comment composer (lane EMOJI's shared pieces, docs/plan/EMOJI.md D1423)", () => {
  /** Types at the caret one character at a time, as a keyboard does (the `:` list reads `inputType`). */
  async function typeKeys(view: Rendered, element: HTMLTextAreaElement, text: string) {
    for (const chunk of [...text]) {
      await act(async () => {
        const start = element.selectionStart;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, `${element.value.slice(0, start)}${chunk}${element.value.slice(element.selectionEnd)}`);
        element.setSelectionRange(start + chunk.length, start + chunk.length);
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: chunk }));
      });
    }
    await view.waitFor(() => true);
  }

  test("a commenter types ':smi', the emoji list opens, and choosing one inserts it; the emoji button is there", async () => {
    api({ threads: [], canComment: true, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment />);
    await openPanel(view);
    const box = document.querySelector<HTMLTextAreaElement>(".note-comments-footer textarea")!;
    expect(document.querySelector('.note-comments-footer button[aria-label="Insert emoji"]')).not.toBeNull();
    await act(async () => { box.focus(); });
    await typeKeys(view, box, "Hi :smi");
    const list = await view.waitFor(() => document.querySelector<HTMLElement>(".emoji-suggest"));
    const first = list.querySelector<HTMLElement>("[role=option]")!;
    expect(first.getAttribute("aria-label")).toContain(":smi");
    await key(view, box, { key: "Enter" });
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(box.value.startsWith("Hi ")).toBe(true);
    expect(box.value).not.toContain(":smi");
    expect(box.value.length).toBeGreaterThan("Hi ".length);
    expect(/\p{Extended_Pictographic}/u.test(box.value)).toBe(true);
  });

  test("a viewer has no composer, so no emoji button", async () => {
    api({ threads: [thread()], canComment: false, canResolveAny: false, lastReadAt: null });
    const view = await render(<Harness canComment={false} />);
    await openPanel(view);
    expect(document.querySelector(".note-comments-panel textarea")).toBeNull();
    expect(document.querySelector('.note-comments-panel button[aria-label="Insert emoji"]')).toBeNull();
  });
});
