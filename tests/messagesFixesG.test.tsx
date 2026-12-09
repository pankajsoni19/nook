import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { resetLazyParts } from "../src/messages/lazyPart";
import { setMentionListImportForTests } from "../src/messages/useComposerMentions";
import { setAttachEngineImportForTests } from "../src/messages/ComposerFiles";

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

async function open() {
  emulate();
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

describe("files given before the upload work is in (D1608)", () => {
  test("two pastes while it loads: both chips appear, in order, once it is there; nothing is refused", async () => {
    const saved = (globalThis as any).XMLHttpRequest;
    // Uploads that never finish: the chips stay in the box.
    (globalThis as any).XMLHttpRequest = class { upload = {}; open() {} setRequestHeader() {} send() {} abort() {} };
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
    } finally { (globalThis as any).XMLHttpRequest = saved; }
  });
});
