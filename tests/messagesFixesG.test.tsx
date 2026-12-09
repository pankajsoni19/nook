import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { browser, emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { draftOnClose, editIsBackTarget } from "../src/messages/editDraftModel";
import { threadActivityMark } from "../src/messages/viewsModel";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { resetLazyParts } from "../src/messages/lazyPart";
import { setMentionListImportForTests } from "../src/messages/useComposerMentions";
import { setAttachEngineImportForTests } from "../src/messages/ComposerFiles";
import { routeTypedKey, searchToTake, typesIntoSearch } from "../src/messages/pickerSearch";
import { messageUploads } from "../src/messages/attachQueueModel";

/**
 * MSG-G (D1608): the parts moved out of the Messages chunk keep the keystroke rule: the @ list's rows
 * and the upload work load on first use (fetched ahead in the app), and nothing typed, pasted or dropped
 * while they load is lost or lands elsewhere.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();
afterEach(() => { setMentionListImportForTests(null); setAttachEngineImportForTests(null); resetLazyParts(); });

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;

function data(): FakeData {
  return {
    channels: [summary()],
    views: [channelView({}, { canAttach: true })],
    messages: { [CHANNEL_ID]: [message(1, { markdown: "Latest from Priya" }), message(2, { author: ME, markdown: "My own words" })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }], canMentionChannel: false }
  };
}

async function open(options: { phone?: boolean } = {}) {
  emulate(options);
  const server = fakeServer(data());
  const view = await mountMessages({ role: "admin", path: [SEGMENT] });
  await view.waitFor(() => rowWith("My own words"));
  return { view, server };
}

/** An import held back until `release()`. */
function gate<T>(load: () => Promise<T>) {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => { release = resolve; });
  return { load: () => opened.then(load), release: () => act(async () => { release(); await wait(20); }) };
}

describe("the @ list's rows load on first use (D1608)", () => {
  test("@p typed at once: the list stands in with Looking…, the keys stay in the box, the rows arrive and Enter picks", async () => {
    const held = gate(() => import("../src/messages/MentionList"));
    setMentionListImportForTests(held.load);
    resetLazyParts();
    const { view } = await open();
    const box = composer();
    await act(async () => { box.focus(); });
    await typeInto(box, "@p");
    await wait(150);
    expect(box.value).toBe("@p");
    expect(q(".msg-mention-popover")?.textContent).toBe("Looking…");
    expect(q(".msg-mention-popover [role='option']")).toBeNull();
    await held.release();
    await view.waitFor(() => qa(".msg-mention-popover [role='option']").length > 0);
    expect(q(".msg-mention-popover [role='option']")?.textContent).toContain(PRIYA.name);
    await key(box, { key: "Enter" });
    expect(box.value).toBe(`@${PRIYA.name} `);
  });
});

describe("the phone emoji picker takes typed keys into its search (D1608)", () => {
  test("typesIntoSearch: one character without Ctrl/⌘/Alt; not Space, arrows, Enter, Escape, or mid-IME", () => {
    const k = (key: string, extra: Partial<KeyboardEvent> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, defaultPrevented: false, ...extra });
    expect(typesIntoSearch(k("s"))).toBe(true);
    expect(typesIntoSearch(k("S"))).toBe(true);
    expect(typesIntoSearch(k("é"))).toBe(true);
    expect(typesIntoSearch(k("1"))).toBe(true);
    for (const key of [" ", "ArrowDown", "Enter", "Escape", "Tab", "Backspace", "Dead"]) expect(typesIntoSearch(k(key))).toBe(false);
    expect(typesIntoSearch(k("s", { ctrlKey: true }))).toBe(false);
    expect(typesIntoSearch(k("s", { metaKey: true }))).toBe(false);
    expect(typesIntoSearch(k("s", { altKey: true }))).toBe(false);
    expect(typesIntoSearch(k("s", { isComposing: true }))).toBe(false);
    expect(typesIntoSearch(k("s", { defaultPrevented: true }))).toBe(false);
  });

  test("at 390 the sheet opens on an emoji (no keyboard); typed letters go to the search; arrows still move in the grid", async () => {
    const { view } = await open({ phone: true });
    await view.click(q(`${ACTIVE} button[aria-label='Insert emoji']`)!);
    const search = await view.waitFor(() => q(".ui-sheet .emoji-picker-head input") as HTMLInputElement | null, 4000);
    const cell = await view.waitFor(() => document.activeElement?.classList.contains("emoji-picker-cell") ? document.activeElement as HTMLElement : null, 4000);
    expect(document.activeElement).not.toBe(search);
    await key(cell, { key: "ArrowRight" });
    const moved = document.activeElement as HTMLElement;
    expect(moved.classList.contains("emoji-picker-cell")).toBe(true);
    expect(moved).not.toBe(cell);
    await key(document.activeElement!, { key: "s" });
    expect(search.value).toBe("s");
    expect(document.activeElement).toBe(search);
    // From here the field itself takes the keys (the browser types them; nothing of ours runs).
    await key(search, { key: "m" });
    expect(search.value).toBe("s");
    await typeInto(search, "smi");
    expect(search.value).toBe("smi");
    expect(composer().value).toBe("");
  });

  test("searchToTake: only inside a picker sheet, never the search field itself", () => {
    document.body.insertAdjacentHTML("beforeend", `<div class="ui-sheet" id="g-sheet"><div class="emoji-picker-head"><input id="g-search"></div><button id="g-cell"></button></div><button id="g-outside"></button>`);
    try {
      expect(searchToTake(document.getElementById("g-cell"))?.id).toBe("g-search");
      expect(searchToTake(document.getElementById("g-search"))).toBeNull();
      expect(searchToTake(document.getElementById("g-outside"))).toBeNull();
      expect(searchToTake(null)).toBeNull();
    } finally { for (const id of ["g-sheet", "g-outside"]) document.getElementById(id)?.remove(); }
  });

  test("routeTypedKey: the open sheet's search from outside it; wait while no sheet search exists; never the search itself", () => {
    document.body.insertAdjacentHTML("beforeend", `<button id="g-outside"></button>`);
    const outside = document.getElementById("g-outside");
    try {
      expect(routeTypedKey(outside, document)).toBe("wait");
      expect(routeTypedKey(null, document)).toBe("wait");
      document.body.insertAdjacentHTML("beforeend", `<div class="ui-sheet" id="g-sheet"><div class="emoji-picker-head"><input id="g-search"></div><button id="g-cell"></button></div>`);
      const search = document.getElementById("g-search");
      expect(routeTypedKey(outside, document)).toBe(search as HTMLInputElement);
      expect(routeTypedKey(document.body, document)).toBe(search as HTMLInputElement);
      expect(routeTypedKey(document.getElementById("g-cell"), document)).toBe(search as HTMLInputElement);
      expect(routeTypedKey(search, document)).toBeNull();
      search!.remove();
      expect(routeTypedKey(document.getElementById("g-cell"), document)).toBeNull();
    } finally { for (const id of ["g-sheet", "g-outside"]) document.getElementById(id)?.remove(); }
  });

  test("letters typed before the sheet's search exists (focus still in the composer) are held and typed in, in order (QA: a key at 100 ms was lost)", async () => {
    const { createRoot } = await import("react-dom/client");
    const { useTypeToSearch } = await import("../src/messages/pickerSearch");
    function Opening() { useTypeToSearch(true); return null; }
    document.body.insertAdjacentHTML("beforeend", `<textarea id="g-composer"></textarea><div id="g-root"></div>`);
    const field = document.getElementById("g-composer") as HTMLTextAreaElement;
    const root = createRoot(document.getElementById("g-root")!);
    try {
      await act(async () => { root.render(<Opening />); });
      field.focus();
      await key(field, { key: "s" });
      await key(field, { key: "m" });
      document.body.insertAdjacentHTML("beforeend", `<div class="ui-sheet" id="g-sheet"><div class="emoji-picker-head"><input id="g-search"></div><button id="g-cell"></button></div>`);
      (document.getElementById("g-cell") as HTMLElement).focus();
      await wait(60);
      const search = document.getElementById("g-search") as HTMLInputElement;
      expect(search.value).toBe("sm");
      expect(document.activeElement).toBe(search);
      expect(field.value).toBe("");
      // The sheet is up: a key from the composer (focus moved back) goes straight in too.
      field.focus();
      await key(field, { key: "i" });
      expect(search.value).toBe("smi");
    } finally {
      await act(async () => { root.unmount(); });
      for (const id of ["g-sheet", "g-composer", "g-root"]) document.getElementById(id)?.remove();
    }
  });

  test("wide popover (openingOnly): keys typed before its search exists go there, not the composer; once up, its search takes keys itself", async () => {
    const { createRoot } = await import("react-dom/client");
    const { useTypeToSearch } = await import("../src/messages/pickerSearch");
    function Opening() { useTypeToSearch(true, true); return null; }
    document.body.insertAdjacentHTML("beforeend", `<textarea id="g-composer"></textarea><div id="g-root"></div>`);
    const field = document.getElementById("g-composer") as HTMLTextAreaElement;
    const root = createRoot(document.getElementById("g-root")!);
    try {
      await act(async () => { root.render(<Opening />); });
      field.focus();
      await key(field, { key: "s" });
      document.body.insertAdjacentHTML("beforeend", `<div class="emoji-picker-popover" id="g-pop"><div class="emoji-picker-head"><input id="g-search"></div></div>`);
      const search = document.getElementById("g-search") as HTMLInputElement;
      search.focus();
      await wait(60);
      expect(search.value).toBe("s");
      const later = new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true });
      search.dispatchEvent(later);
      expect(later.defaultPrevented).toBe(false);
      expect(search.value).toBe("s");
      expect(field.value).toBe("");
    } finally {
      await act(async () => { root.unmount(); });
      for (const id of ["g-pop", "g-composer", "g-root"]) document.getElementById(id)?.remove();
    }
  });
});

describe("an open edit is a Back target at phone width (D1607)", () => {
  test("editIsBackTarget: phone, the pane on screen, an edit open", () => {
    expect(editIsBackTarget({ phone: true, active: true, editingId: "m1" })).toBe(true);
    expect(editIsBackTarget({ phone: false, active: true, editingId: "m1" })).toBe(false);
    expect(editIsBackTarget({ phone: true, active: false, editingId: "m1" })).toBe(false);
    expect(editIsBackTarget({ phone: true, active: true, editingId: null })).toBe(false);
  });

  test("draftOnClose: Save or Cancel keep nothing; unchanged keeps nothing; changed words or a file marked keep the stored words", () => {
    const stored = () => "Hi @[Priya](user:p)";
    expect(draftOnClose({ finished: true, original: "Hi", current: "Hi there", stored, removeFileIds: [] })).toBeNull();
    expect(draftOnClose({ finished: false, original: "Hi", current: "Hi", stored, removeFileIds: [] })).toBeNull();
    expect(draftOnClose({ finished: false, original: "Hi", current: "Hi @Priya", stored, removeFileIds: [] })).toEqual({ markdown: "Hi @[Priya](user:p)", error: null, removeFileIds: [] });
    expect(draftOnClose({ finished: false, original: "Hi", current: "Hi", stored: () => "Hi", removeFileIds: ["f1"] })).toEqual({ markdown: "Hi", error: null, removeFileIds: ["f1"] });
  });

  async function editFromSheet(view: Awaited<ReturnType<typeof open>>["view"]) {
    await view.click(rowWith("My own words")!.querySelector<HTMLElement>(".msg-row-more")!);
    const sheet = await view.waitFor(() => q(".msg-action-sheet"));
    await view.click([...sheet.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent?.includes("Edit message"))!);
    await view.waitFor(() => !q(".msg-action-sheet"));
    return await view.waitFor(() => q(`${ACTIVE} .msg-edit-input`) as HTMLTextAreaElement | null);
  }

  test("sheet → Edit → type → Back closes it and keeps the conversation; Forward does not reopen; Edit again shows the words; Cancel clears them", async () => {
    const { view } = await open({ phone: true });
    const path = window.location.pathname;
    const length = window.history.length;
    const box = await editFromSheet(view);
    await typeInto(box, "My own words, changed");
    await browser(view, "back");
    await view.waitFor(() => !q(`${ACTIVE} .msg-edit-input`));
    expect(window.location.pathname).toBe(path);
    expect(rowWith("My own words")).not.toBeNull();
    await browser(view, "forward");
    await wait(30);
    expect(q(`${ACTIVE} .msg-edit-input`)).toBeNull();
    expect(window.location.pathname).toBe(path);
    const again = await editFromSheet(view);
    expect(again.value).toBe("My own words, changed");
    await view.click([...document.querySelectorAll<HTMLElement>(`${ACTIVE} .msg-edit-actions button`)].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => !q(`${ACTIVE} .msg-edit-input`));
    expect(window.location.pathname).toBe(path);
    expect(window.history.length).toBeLessThanOrEqual(length + 1);
    const third = await editFromSheet(view);
    expect(third.value).toBe("My own words");
  });

  test("Save clears the draft and leaves no entry: Back after it goes where it went before the edit", async () => {
    emulate({ phone: true });
    const server = fakeServer(data());
    const view = await mountMessages({ role: "admin", path: [] });
    const link = await view.waitFor(() => qa("a.msg-channel-row").find((row) => row.getAttribute("href")?.includes(SEGMENT)) ?? null);
    await view.click(link);
    await view.waitFor(() => rowWith("My own words"));
    const box = await editFromSheet(view);
    await typeInto(box, "Saved words");
    await browser(view, "back");
    const again = await editFromSheet(view);
    expect(again.value).toBe("Saved words");
    await view.click(q(`${ACTIVE} .msg-edit-actions button[type='submit']`)!);
    await view.waitFor(() => !q(`${ACTIVE} .msg-edit-input`));
    expect(server.calls.some((call) => call.method === "PATCH")).toBe(true);
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await browser(view, "back");
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "list");
    expect(window.location.pathname).toBe("/messages");
  });
});

describe("a thread read says the activity mark drawn (review L2)", () => {
  test("threadActivityMark: the highest of each reply's seq and its agent's activitySeq; null without replies", () => {
    expect(threadActivityMark([])).toBeNull();
    expect(threadActivityMark([{ seq: 4, agent: null }, { seq: 7 }])).toBe(7);
    expect(threadActivityMark([{ seq: 4, agent: { state: "done", canCancel: false, activitySeq: 12 } }, { seq: 7 }])).toBe(12);
    expect(threadActivityMark([{ seq: 9, agent: { state: "running", canCancel: false, activitySeq: 9 } }])).toBe(9);
    // An older server sends no activitySeq: the reply's seq.
    expect(threadActivityMark([{ seq: 9, agent: { state: "done", canCancel: false } }])).toBe(9);
  });

  test("the thread pane's read sends the last reply's seq and the highest mark on screen", async () => {
    emulate();
    const fake = data();
    fake.channels = [summary({ mentionCount: 1 })];
    const root = message(3, { markdown: "Root", replyCount: 2, following: false, threadUnread: 0 });
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[root.id] = [
      message(4, { threadRootId: root.id, markdown: `@[Ada](user:${ME.id}) can you?`, mentions: { users: { [ME.id]: ME.name }, channel: false, me: true } }),
      message(5, { threadRootId: root.id, markdown: "An answer", agent: { state: "done", canCancel: false, activitySeq: 11 } })
    ];
    const server = fakeServer(fake);
    const view = await mountMessages({ role: "admin", path: [SEGMENT, "t", root.id] });
    await view.waitFor(() => q(`.msg-thread-pane`)?.textContent?.includes("can you?") ? true : null);
    await wait(1400);
    expect(server.callsTo("POST", /\/thread\/read$/).map((call) => call.body)).toEqual([{ seq: 5, activity: 11 }]);
  });
});

describe("files given before the upload work is in (D1608)", () => {
  test("two pastes while it loads: both chips appear, in order, once it is there; nothing is refused", async () => {
    const saved = (globalThis as any).XMLHttpRequest;
    // Uploads that never finish (the chips stay in the box) until the box goes: an abort frees the tab's upload line for the next file.
    (globalThis as any).XMLHttpRequest = class { upload = {}; onabort: (() => void) | null = null; open() {} setRequestHeader() {} send() {} abort() { this.onabort?.(); } };
    try {
      const held = gate(() => import("../src/messages/attachEngine"));
      setAttachEngineImportForTests(held.load);
      const { view } = await open();
      const paste = (name: string) => act(async () => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(["x".repeat(40)], name, { type: "text/plain" }));
        composer().dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: transfer }));
      });
      await paste("first.txt");
      await paste("second.txt");
      await wait(30);
      expect(qa(`${ACTIVE} .msg-chip`).length).toBe(0);
      await held.release();
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 2);
      expect(qa(`${ACTIVE} .msg-chip`).map((chip) => chip.textContent?.includes("first") ? "first" : chip.textContent?.includes("second") ? "second" : "?")).toEqual(["first", "second"]);
      expect(q(`${ACTIVE} .msg-chips-notice`)).toBeNull();
      // The box goes: its uploads are aborted, so the tab's line is free for the next test file.
      await view.unmount();
      expect(messageUploads.running()).toEqual([]);
    } finally { (globalThis as any).XMLHttpRequest = saved; }
  });
});
