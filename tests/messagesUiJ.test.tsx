import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou, MessageFile, MessageView } from "../shared/messages";
import { resetLazyParts } from "../src/messages/lazyPart";
import { setRowPartsImportForTests } from "../src/messages/MessageRow";
import { setMentionListImportForTests } from "../src/messages/useComposerMentions";

/**
 * Messages MSG-J (D1619, D1620): the forward note's @channel question, files on Threads cards and in
 * Mentions (T815), the failed edit box and `@` list notices, and (if built) the stalled card hold and
 * the keyboard-opened loading menu.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();
// The import knobs go back to the real modules after every test (and the parts' state with them).
afterEach(() => { setRowPartsImportForTests(null); setMentionListImportForTests(null); resetLazyParts(); });

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const YOU: Partial<ChannelYou> = { notify: "mentions", notifyIsDefault: true, muted: false, starred: false, canAttach: true, canPin: true, canArchive: true, canDelete: true, canConvertTo: ["private"] };

function data(messages: MessageView[] = [], extra: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 })],
    views: [channelView({ archivedAt: null }, YOU)],
    messages: { [CHANNEL_ID]: [...messages, message(50, { markdown: "Latest from Priya", files: [], pinned: null, forward: null })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    ...extra
  };
}

async function open(fake: FakeData, options: { path?: string[] } = {}) {
  emulate({});
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => rowWith("Latest from Priya") || q(".msg-view-pane"));
  return { view, server };
}

async function pick(view: Awaited<ReturnType<typeof open>>["view"], row: HTMLElement, label: string) {
  await view.click(row.querySelector<HTMLElement>(".msg-tool-menu button")!);
  const item = await view.waitFor(() => qa(".ui-menu-item").find((element) => element.textContent?.includes(label)) ?? null);
  await view.click(item);
}

// ---------------------------------------------------------------- A: the forward note's @channel

describe("a forward's note asks before @channel reaches a large conversation (MSG-J A)", () => {
  const big = (memberCount = 36) => {
    const fake = data();
    fake.views[0] = { ...fake.views[0]!, memberCount, you: { ...fake.views[0]!.you, canMentionChannel: true } };
    return fake;
  };
  const dialog = () => q(".app-confirm-layer [role='dialog']");
  const forwards = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/forward$/);
  const stored = `@[channel](channel:${CHANNEL_ID}) read this`;
  const start = async (fake: FakeData, note: string) => {
    const { view, server } = await open(fake);
    await pick(view, rowWith("Latest from Priya")!, "Forward message");
    await view.waitFor(() => q(".msg-forward-dialog"));
    const search = q(".msg-forward-search input") as HTMLInputElement;
    await typeInto(search, "engineering");
    await key(search, { key: "Enter" });
    await view.waitFor(() => q(".msg-target-chip"));
    await typeInto(q(".msg-forward-comment") as HTMLTextAreaElement, note);
    await view.click(q(".msg-forward-dialog button[type=submit]")!);
    return { view, server };
  };

  test("the target's stored @channel asks; Cancel keeps the dialog and the note; Send forwards it", async () => {
    const { view, server } = await start(big(), stored);
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify all 35 people in #engineering?");
    expect(forwards(server).length).toBe(0);
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect(q(".msg-forward-dialog")).not.toBeNull();
    expect((q(".msg-forward-comment") as HTMLTextAreaElement).value).toBe(stored);
    expect(forwards(server).length).toBe(0);
    await view.click(q(".msg-forward-dialog button[type=submit]")!);
    const again = await view.waitFor(() => dialog());
    await view.click([...again.querySelectorAll("button")].find((button) => button.textContent === "Send")!);
    await view.waitFor(() => forwards(server).length === 1 ? true : null);
    expect(forwards(server)[0]!.body).toMatchObject({ targets: [CHANNEL_ID], comment: stored });
    await view.waitFor(() => q(".msg-forward-dialog") ? null : true);
  });

  test("a plain @channel (text on the server), a small conversation, or another id forwards without a question", async () => {
    for (const [fake, note] of [[big(), "@channel read this"], [big(5), stored], [big(), "@[channel](channel:0c0c0c0c-0000-4000-8000-000000000002) x"]] as const) {
      const { view, server } = await start(fake, note);
      await view.waitFor(() => forwards(server).length === 1 ? true : null);
      expect(dialog()).toBeNull();
      expect(forwards(server)[0]!.body.comment).toBe(note);
      view.unmount();
    }
  });

  test("review (D1621): a target whose view cannot load asks with no count; Cancel sends nothing and keeps the note", async () => {
    const DESIGN = "0d0d0d0d-0000-4000-8000-000000000003";
    const fake = big();
    fake.channels.push(summary({ id: DESIGN, shortId: "designabcd", name: "design", notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 }));
    const { view, server } = await open(fake);
    server.override("GET", new RegExp(`^/messages/channels/${DESIGN}$`), () => answer(500, { error: "Down" }));
    await pick(view, rowWith("Latest from Priya")!, "Forward message");
    await view.waitFor(() => q(".msg-forward-dialog"));
    const search = q(".msg-forward-search input") as HTMLInputElement;
    await typeInto(search, "design");
    await key(search, { key: "Enter" });
    await view.waitFor(() => q(".msg-target-chip"));
    const note = `@[channel](Channel:${DESIGN}) look`;
    await typeInto(q(".msg-forward-comment") as HTMLTextAreaElement, note);
    await view.click(q(".msg-forward-dialog button[type=submit]")!);
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify everyone in #design?");
    expect(server.callsTo("GET", new RegExp(`/messages/channels/${DESIGN}$`)).length).toBeGreaterThan(0);
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect(q(".msg-forward-dialog")).not.toBeNull();
    expect((q(".msg-forward-comment") as HTMLTextAreaElement).value).toBe(note);
    expect(forwards(server).length).toBe(0);
  });
});

describe("the Threads quick reply when the conversation's view cannot load (review D1621)", () => {
  const ROOT = messageId(1);
  const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
  const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/);
  const dialog = () => q(".app-confirm-layer [role='dialog']");
  const box = () => q(".msg-thread-card .msg-quick-reply-input") as HTMLTextAreaElement | null;
  const start = async () => {
    const root = message(1, { markdown: "Root question", following: true, threadUnread: 1, replyCount: 1 });
    const replies = [message(2, { threadRootId: ROOT, markdown: "First answer" })];
    const fake = data([root], { b: { mentionable: [{ ...PRIYA, member: true }], threads: [{ root, latestReplies: replies, unread: 1, channel: brief }] } });
    fake.threads[ROOT] = replies;
    emulate({});
    const server = fakeServer(fake);
    server.override("GET", new RegExp(`^/messages/channels/(${CHANNEL_ID}|${SHORT_ID})$`), () => answer(500, { error: "Down" }));
    const view = await mountMessages({ role: "admin", path: ["threads"] });
    return { view, server, input: await view.waitFor(() => box()) };
  };

  test("an @channel for the conversation asks with no count; Cancel sends nothing and keeps the text", async () => {
    const { view, server, input } = await start();
    const stored = `@[channel](Channel:${CHANNEL_ID}) heads up`;
    await typeInto(input, stored);
    await key(input, { key: "Enter" });
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify everyone in #engineering?");
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect(posts(server).length).toBe(0);
    expect(box()!.value).toBe(stored);
  });

  test("a reply without @channel still sends with no question", async () => {
    const { view, server, input } = await start();
    await typeInto(input, "plain words");
    await key(input, { key: "Enter" });
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(dialog()).toBeNull();
  });
});

// ---------------------------------------------------------------- B: files on Threads cards and in Mentions (T815)

describe("files on Threads cards and in Mentions (MSG-J B, T815)", () => {
  const uuid = (n: number) => `00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
  const file = (n: number, name: string, mime: string): MessageFile =>
    ({ id: uuid(n), removed: false, name, mime, size: 2048, previewKind: "none", width: null, height: null, url: `/api/files/${uuid(n)}/content?disposition=inline`, downloadUrl: `/api/files/${uuid(n)}/content` });
  const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
  const ROOT = messageId(1);
  const line = (element: Element | null | undefined) => element?.querySelector<HTMLElement>(".msg-brief-files") ?? null;

  test("a file-only root and a file-only reply show the line alone; text + 3 files reads \"+2 more\"; the icon is named", async () => {
    const root = message(1, { markdown: "", files: [file(1, "plan.pdf", "application/pdf")], following: true, threadUnread: 1, replyCount: 2 });
    const replies = [
      message(2, { threadRootId: ROOT, markdown: "", files: [file(2, "data.csv", "text/csv")] }),
      message(3, { threadRootId: ROOT, markdown: "Three for you", files: [file(3, "a.txt", "text/plain"), file(4, "b.png", "image/png"), file(5, "c.zip", "application/zip")] })
    ];
    const fake = data([root], { b: { threads: [{ root, latestReplies: replies, unread: 1, channel: brief }] } });
    fake.threads[ROOT] = replies;
    const { view } = await open(fake, { path: ["threads"] });
    const card = await view.waitFor(() => q(".msg-thread-card"));
    const briefs = [...card.querySelectorAll(".msg-brief")];
    expect(briefs.length).toBe(3);
    // The root: no empty text block, the line alone, the kind named.
    expect(briefs[0]!.querySelector(".msg-body")).toBeNull();
    expect(line(briefs[0])?.textContent).toBe("plan.pdf");
    expect(line(briefs[0])?.querySelector("svg")?.getAttribute("aria-label")).toBe("PDF");
    expect(line(briefs[0])?.querySelector("svg")?.getAttribute("role")).toBe("img");
    expect(line(briefs[1])?.textContent).toBe("data.csv");
    expect(line(briefs[1])?.querySelector("svg")?.getAttribute("aria-label")).toBe("Spreadsheet");
    // Text first, then the line.
    expect(briefs[2]!.querySelector(".msg-body")?.textContent).toContain("Three for you");
    expect(line(briefs[2])?.textContent).toBe("a.txt +2 more");
    expect(line(briefs[2])?.getAttribute("title")).toBe("a.txt, b.png, c.zip");
    const main = briefs[2]!.querySelector(".msg-brief-main")!;
    expect([...main.children].indexOf(main.querySelector(".msg-body")!)).toBeLessThan([...main.children].indexOf(line(briefs[2])!));
  });

  test("a removed file and a file that was not shared read as in the timeline, with no name", async () => {
    const removed: MessageFile = { id: uuid(9), removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null };
    const forward = { author: { name: "Asha", kind: "person" as const }, createdAt: new Date().toISOString(), text: "", markdown: "", blocks: null, source: { kind: "private" as const }, files: [{ name: "secret.pdf", notShared: true as const }], mentions: { users: {}, channel: false, me: false } };
    const hits = [
      { message: message(5, { markdown: "", files: [removed], mentions: { users: {}, channel: false, me: true } }), channel: brief },
      { message: message(6, { markdown: "for you", files: [], forward, mentions: { users: {}, channel: false, me: true } }), channel: brief }
    ];
    const { view } = await open(data([], { b: { mentions: hits } }), { path: ["mentions"] });
    await view.waitFor(() => qa(".msg-brief").length === 2 ? true : null);
    const rows = qa(".msg-brief");
    expect(line(rows[0])?.textContent).toBe("File removed");
    expect(line(rows[0])?.querySelector("svg")?.getAttribute("aria-label")).toBe("File");
    expect(line(rows[1])?.textContent).toBe("File not shared");
    expect(rows[1]!.textContent).not.toContain("secret.pdf");
  });

  test("a row without files has no line", async () => {
    const hits = [{ message: message(7, { markdown: "just words", files: [], mentions: { users: {}, channel: false, me: true } }), channel: brief }];
    const { view } = await open(data([], { b: { mentions: hits } }), { path: ["mentions"] });
    const row = await view.waitFor(() => q(".msg-brief"));
    expect(line(row)).toBeNull();
  });

  test("review (D1621): a long first name keeps \"+3 more\" in its own span; a one-file line has no count span", async () => {
    const long = `${"quarterly-report-final-".repeat(8)}‮fdp.exe`;
    const hits = [
      { message: message(8, { markdown: "", files: [file(10, long, "application/pdf"), file(11, "b.png", "image/png"), file(12, "c.zip", "application/zip"), file(13, "d.txt", "text/plain")], mentions: { users: {}, channel: false, me: true } }), channel: brief },
      { message: message(9, { markdown: "", files: [file(14, "one.pdf", "application/pdf")], mentions: { users: {}, channel: false, me: true } }), channel: brief }
    ];
    const { view } = await open(data([], { b: { mentions: hits } }), { path: ["mentions"] });
    await view.waitFor(() => qa(".msg-brief").length === 2 ? true : null);
    const [many, one] = qa(".msg-brief").map((row) => line(row)!);
    expect(many.querySelector(".msg-files-text > .msg-files-name")?.textContent).toBe(long);
    expect(many.querySelector(".msg-files-text > .msg-files-more")?.textContent).toBe(" +3 more");
    expect(many.querySelector(".msg-files-name .msg-files-more")).toBeNull();
    expect(one.querySelector(".msg-files-name")?.textContent).toBe("one.pdf");
    expect(one.querySelector(".msg-files-more")).toBeNull();
    // The CSS: the name truncates and is isolated; the count never shrinks or truncates.
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".msg-hit-files .msg-files-name")).toContain("text-overflow: ellipsis");
    expect(rule(".msg-hit-files .msg-files-name")).toContain("unicode-bidi: isolate");
    expect(rule(".msg-hit-files .msg-files-name")).toContain("min-width: 0");
    expect(rule(".msg-hit-files .msg-files-more")).toContain("flex: none");
    expect(rule(".msg-hit-files .msg-files-more")).not.toContain("ellipsis");
    expect(css).not.toMatch(/\.msg-hit-files span \{/);
  });
});

// ---------------------------------------------------------------- C: failed lazy parts

describe("the edit box whose code cannot load (MSG-J C1)", () => {
  const own = () => data([message(2, { author: ME, markdown: "My own words" })]);
  const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
  const patches = (server: ReturnType<typeof fakeServer>) => server.callsTo("PATCH", /\/messages\/messages\//);
  const failEdit = async () => {
    let failing = true;
    setRowPartsImportForTests(() => failing ? Promise.reject(new TypeError("Failed to fetch")) : import("../src/messages/RowParts"));
    resetLazyParts();
    const opened = await open(own());
    await act(async () => { composer().focus(); });
    await key(composer(), { key: "ArrowUp" });
    const retry = await opened.view.waitFor(() => q(".msg-edit-failed .msg-part-failed button"));
    return { ...opened, retry, heal: () => { failing = false; } };
  };

  test("the notice sits in the edit box (its place kept), focus goes to Retry, Save is off", async () => {
    const { retry } = await failEdit();
    expect(document.activeElement).toBe(retry);
    expect(retry.textContent).toBe("Retry");
    const form = q(".msg-edit-failed")!;
    expect((form.querySelector(".msg-edit-input") as HTMLTextAreaElement).value).toBe("My own words");
    expect(form.querySelector(".msg-part-failed")?.textContent).toContain("This part couldn't load.");
    expect((form.querySelector("button[type=submit]") as HTMLButtonElement).disabled).toBe(true);
    expect(composer().value).toBe("");
  });

  test("Escape on Retry closes the edit and keeps no draft (D1607)", async () => {
    const { view, retry, server } = await failEdit();
    await key(retry, { key: "Escape" });
    await view.waitFor(() => q(".msg-edit") ? null : true);
    expect(rowWith("My own words")).not.toBeNull();
    expect(patches(server).length).toBe(0);
    // Opening the edit again starts from the message (nothing typed was kept).
    await act(async () => { composer().focus(); });
    await key(composer(), { key: "ArrowUp" });
    const again = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    expect(again.value).toBe("My own words");
  });

  test("a Retry that loads puts focus in the edit box with what was typed", async () => {
    const { view, heal, server } = await failEdit();
    await typeInto(q(".msg-edit-failed .msg-edit-input") as HTMLTextAreaElement, "My own words, typed meanwhile");
    heal();
    await act(async () => { (q(".msg-edit-failed .msg-part-failed button") as HTMLButtonElement).click(); await wait(30); });
    const box = await view.waitFor(() => q(".msg-edit:not(.msg-edit-failed) .msg-format-bar") && !q(".msg-format-loading") ? q(".msg-edit-input") as HTMLTextAreaElement : null);
    expect(box.value).toBe("My own words, typed meanwhile");
    expect(document.activeElement).toBe(box);
    await key(box, { key: "Enter" });
    await view.waitFor(() => patches(server).length === 1 ? true : null);
    expect(patches(server)[0]!.body.markdown).toBe("My own words, typed meanwhile");
  });
});

describe("the @ list's failure notice sits directly above the message box (MSG-J C2)", () => {
  test("in the flow, in the box's column, before the box; Retry still works there", async () => {
    let failing = true;
    setMentionListImportForTests(() => failing ? Promise.reject(new TypeError("Failed to fetch")) : import("../src/messages/MentionList"));
    resetLazyParts();
    const fake = data();
    fake.b = { mentionable: [{ ...PRIYA, member: true }] };
    const { view } = await open(fake);
    const box = q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
    await act(async () => { box.focus(); });
    await wait(30);
    await typeInto(box, "@p");
    const notice = await view.waitFor(() => q(".msg-mention-failed"));
    // Not a floating popover: inside the composer, in the slot just before the box.
    expect(notice.classList.contains("mention-popover")).toBe(false);
    const slot = notice.parentElement!;
    expect(slot.classList.contains("msg-composer-above")).toBe(true);
    expect(slot.parentElement?.classList.contains("msg-composer")).toBe(true);
    expect(slot.nextElementSibling?.classList.contains("msg-composer-box") || slot.parentElement!.querySelector(":scope > .msg-composer-box") !== null).toBe(true);
    expect([...slot.parentElement!.children].indexOf(slot)).toBeLessThan([...slot.parentElement!.children].indexOf(slot.parentElement!.querySelector(":scope > .msg-composer-box")!));
    expect(document.activeElement).toBe(box);
    failing = false;
    await act(async () => { (notice.querySelector("button") as HTMLButtonElement).click(); await wait(30); });
    await view.waitFor(() => qa(".msg-mention-popover [role='option']").length > 0 ? true : null);
    expect(q(".msg-mention-failed")).toBeNull();
    // Nothing is left in the slot (it takes no room again).
    expect(q(`${ACTIVE} .msg-composer-above`)?.childElementCount).toBe(0);
  });

  test("the CSS: the empty slot takes no room; the notice keeps its border there", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    expect(css).toContain(".msg-composer-above:empty { display: none; }");
    expect(css).toMatch(/\.msg-mention-failed-inline \.msg-part-failed \{ margin: 0 0 6px; border: 1px solid #4a2a30; \}/);
  });

  test("regression (seen at 390): in the narrow box the attach menu opens from attach's left edge, on the screen", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    const narrow = css.slice(css.indexOf("@container msg-composer (max-width: 479px) {"));
    expect(narrow.slice(0, narrow.indexOf("\n}\n"))).toContain(".msg-attach-menu > .ui-menu { right: auto; left: 0; }");
  });
});

// ---------------------------------------------------------------- D1: a stalled card fetch ends the first-paint hold

describe("the first-paint hold for card code ends after about 1.5 s (MSG-J D1)", () => {
  test("a card import that never settles: no rows before the hold ends, rows after it, the card when its code comes", async () => {
    const { setBlocksImportForTests, CARD_HOLD_MS } = await import("../src/messages/cardHost");
    expect(CARD_HOLD_MS).toBe(1500);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setBlocksImportForTests(() => gate.then(() => import("../src/messages/Blocks")));
    resetLazyParts();
    try {
      const blocks = [{ type: "header", text: "Deploy v1 to production?" }];
      const fake = data([message(1, { author: PRIYA, markdown: "", text: "Deploy v1?", blocks, updatedAt: null } as Partial<MessageView>)]);
      emulate({});
      fakeServer(fake);
      const view = await mountMessages({ role: "admin", path: [SEGMENT] });
      await wait(400);
      expect(rowWith("Latest from Priya")).toBeNull();
      const started = Date.now();
      await view.waitFor(() => rowWith("Latest from Priya"), 3000);
      expect(Date.now() - started).toBeLessThan(1600);
      expect(q(`${ACTIVE} .msg-card`)).toBeNull();
      await act(async () => { release(); await wait(30); });
      await view.waitFor(() => q(`${ACTIVE} .msg-card .msg-card-header`));
    } finally {
      setBlocksImportForTests(null);
    }
  });
});

// ---------------------------------------------------------------- D2: a menu opened by keyboard before its list arrived

describe("a menu opened by keyboard while its list loads (MSG-J D2)", () => {
  test("one Loading… row in the box aria-controls names; Escape closes it and focus returns; the list then takes focus on its first item", async () => {
    const { render } = await import("./support/dom");
    const { Menu, setMenuListImportForTests } = await import("../src/messages/Menu");
    const { Paperclip } = await import("lucide-react");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setMenuListImportForTests(() => gate.then(() => import("../src/messages/MenuList")));
    resetLazyParts();
    try {
      const view = await render(<Menu label="Attach files" icon={Paperclip} items={[{ id: "a", label: "Upload", onSelect: () => undefined }, { id: "b", label: "From Files", onSelect: () => undefined }]} />);
      const button = view.container.querySelector<HTMLButtonElement>("button[aria-label='Attach files']")!;
      await act(async () => { button.focus(); });
      await key(button, { key: "ArrowDown" });
      const menu = await view.waitFor(() => view.container.querySelector<HTMLElement>("[role='menu']"));
      expect(menu.id).toBe(button.getAttribute("aria-controls")!);
      expect(menu.getAttribute("aria-busy")).toBe("true");
      expect(menu.querySelectorAll("[role='menuitem']").length).toBe(1);
      expect(menu.textContent).toBe("Loading…");
      expect(document.activeElement).toBe(menu);
      await key(menu, { key: "Escape" });
      expect(view.container.querySelector("[role='menu']")).toBeNull();
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-expanded")).toBe("false");
      // Open again; the list arrives: focus on its first item.
      await key(button, { key: "ArrowDown" });
      await view.waitFor(() => view.container.querySelector(".msg-menu-loading"));
      await act(async () => { release(); await wait(20); });
      const first = await view.waitFor(() => view.container.querySelector<HTMLElement>("[role='menu']:not(.msg-menu-loading) [role^='menuitem']"));
      await view.waitFor(() => document.activeElement === first ? true : null);
      expect(first.textContent).toContain("Upload");
      await view.unmount();
    } finally {
      setMenuListImportForTests(null);
    }
  });
});
