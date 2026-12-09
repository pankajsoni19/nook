import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { emulate, fakeServer, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";

/**
 * MSG-F (D1602): a mention is one unit in Messages' boxes (the composer, the thread box, the inline
 * edit; the quick reply uses the same hook), through the shared ../src/ui/mentions/mentionUnits on the
 * uncontrolled textareas: Backspace/Delete at a mention's edge takes it whole, the caret never rests
 * inside one, typing that breaks one removes it whole, and undo/redo bring it back as a mention.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const DRAFT_KEY = `nook.messages.${ME.id}.draft.${CHANNEL_ID}`;
const STORED = `Hi @[Priya Patel](user:${PRIYA.id}) ok`;

function data(): FakeData {
  return {
    channels: [summary()],
    views: [channelView()],
    messages: { [CHANNEL_ID]: [message(1, { markdown: "Latest from Priya" })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }], canMentionChannel: false }
  };
}

async function open(fake = data(), path: string[] = [SEGMENT]) {
  emulate();
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path });
  await view.waitFor(() => rowWith("Latest from Priya"));
  return { view, server };
}
const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/channels\/[^/]+\/messages$/);

async function keyDown(element: Element, key: string) {
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  await wait(0);
}
/** Moves the caret (or selection) the way a click or an arrow does: the box hears a select event. */
async function select(element: HTMLTextAreaElement, start: number, end = start) {
  await act(async () => { element.focus(); element.setSelectionRange(start, end); element.dispatchEvent(new Event("select", { bubbles: true })); document.dispatchEvent(new Event("selectionchange")); });
  await wait(0);
}
/** The browser changed the text (typing, a word deletion, an undo): value, caret, then an input event of that type. */
async function edit(element: HTMLTextAreaElement, value: string, caret: number, inputType = "insertText") {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.setSelectionRange(caret, caret);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  });
  await wait(0);
}
const send = async (box: HTMLTextAreaElement) => keyDown(box, "Enter");

describe("the composer holds a mention as one unit", () => {
  test("Backspace right after a mention takes it whole; Delete right before one does too", async () => {
    localStorage.setItem(DRAFT_KEY, STORED);
    const { view, server } = await open();
    const box = composer();
    expect(box.value).toBe("Hi @Priya Patel ok");
    await select(box, 15);
    await keyDown(box, "Backspace");
    expect(box.value).toBe("Hi  ok");
    expect(box.selectionStart).toBe(3);
    await send(box);
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe("Hi  ok");
  });

  test("Delete right before a mention takes it whole", async () => {
    localStorage.setItem(DRAFT_KEY, STORED);
    await open();
    const box = composer();
    await select(box, 3);
    await keyDown(box, "Delete");
    expect(box.value).toBe("Hi  ok");
  });

  test("the caret never rests inside a mention: a click goes to the nearer edge, an arrow to the edge it moved towards", async () => {
    localStorage.setItem(DRAFT_KEY, STORED);
    await open();
    const box = composer();
    await select(box, 5);
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 3]);
    await select(box, 4);
    expect([box.selectionStart, box.selectionEnd]).toEqual([15, 15]);
    await select(box, 14);
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 3]);
    // A selection takes the whole mention.
    await select(box, 0);
    await select(box, 10, 17);
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 17]);
  });

  test("an edit that still breaks a mention (a word deletion) removes the rest of it; what was typed stays", async () => {
    localStorage.setItem(DRAFT_KEY, STORED);
    const { view, server } = await open();
    const box = composer();
    // Ctrl+Backspace after "Patel" took that word only.
    await edit(box, "Hi @Priya  ok", 10, "deleteWordBackward");
    expect(box.value).toBe("Hi  ok");
    await edit(box, "Hi x ok", 4);
    await send(box);
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe("Hi x ok");
  });

  test("undo brings the mention back as a mention, redo takes it again", async () => {
    localStorage.setItem(DRAFT_KEY, STORED);
    const { view, server } = await open();
    const box = composer();
    await select(box, 15);
    await keyDown(box, "Backspace");
    expect(box.value).toBe("Hi  ok");
    await edit(box, "Hi @Priya Patel ok", 15, "historyUndo");
    expect(box.value).toBe("Hi @Priya Patel ok");
    await edit(box, "Hi  ok", 3, "historyRedo");
    await edit(box, "Hi @Priya Patel ok", 15, "historyUndo");
    await send(box);
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(STORED);
  });

  test("a picked mention is one unit too: a jump into it from after it lands at its start; undo brings it back", async () => {
    const { view, server } = await open();
    const box = composer();
    await typeInto(box, "cc @pri");
    await act(async () => { box.setSelectionRange(7, 7); box.dispatchEvent(new Event("select", { bubbles: true })); });
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1, 2000);
    await keyDown(box, "Enter");
    expect(box.value).toBe("cc @Priya Patel ");
    await select(box, 8);
    expect(box.selectionStart).toBe(3);
    await select(box, 15);
    await keyDown(box, "Backspace");
    expect(box.value).toBe("cc  ");
    await edit(box, "cc @Priya Patel ", 15, "historyUndo");
    await send(box);
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`cc @[Priya Patel](user:${PRIYA.id})`);
  });
});

describe("the thread box and the inline edit use the same rules", () => {
  test("thread box: Backspace takes a mention whole", async () => {
    const fake = data();
    const root = message(1, { markdown: "Latest from Priya", replyCount: 0 });
    fake.messages[CHANNEL_ID] = [root];
    const { view } = await open(fake, [SEGMENT, "t", root.id]);
    const box = await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-composer-input`) as HTMLTextAreaElement | null);
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-pane .msg-thread-root .msg-row`));
    await typeInto(box, "ok @pri");
    await act(async () => { box.setSelectionRange(7, 7); box.dispatchEvent(new Event("select", { bubbles: true })); });
    await view.waitFor(() => qa(".msg-mention-popover .mention-option").length >= 1, 2000);
    await keyDown(box, "Enter");
    expect(box.value).toBe("ok @Priya Patel ");
    await select(box, 10);
    expect(box.selectionStart).toBe(3);
    await select(box, 15);
    await keyDown(box, "Backspace");
    expect(box.value).toBe("ok  ");
  });

  test("inline edit: a mention opened for editing is one unit; undo brings it back and the save keeps its id", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID] = [message(1, { markdown: "Latest from Priya" }), message(2, { author: ME, markdown: `Ping @[Priya Patel](user:${PRIYA.id}) now`, mentions: { users: { [PRIYA.id]: "Priya Patel" }, channel: false, me: false } })];
    const { view, server } = await open(fake);
    await keyDown(composer(), "ArrowUp");
    const box = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    expect(box.value).toBe("Ping @Priya Patel now");
    await select(box, 8);
    expect(box.selectionStart).toBe(5);
    await keyDown(box, "Delete");
    expect(box.value).toBe("Ping  now");
    await edit(box, "Ping @Priya Patel now", 17, "historyUndo");
    await edit(box, "Ping @Priya Patel right now", 23);
    await keyDown(box, "Enter");
    await view.waitFor(() => server.callsTo("PATCH", /\/messages\/messages\//).length === 1);
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body.markdown).toBe(`Ping @[Priya Patel](user:${PRIYA.id}) right now`);
  });
});
