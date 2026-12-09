import { afterEach, describe, expect, test } from "bun:test";
import { act, Suspense } from "react";
import { installDom, render } from "./support/dom";
import { emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { lazyPart, resetLazyParts } from "../src/messages/lazyPart";
import { setRowPartsImportForTests } from "../src/messages/MessageRow";

/**
 * The UX review of MSG-F, fixed (D1604): the lazy parts a key opens are there at once and nothing typed
 * while one loads is lost or lands elsewhere (H1, M2).
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();
afterEach(() => setRowPartsImportForTests(null));

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;

function data(): FakeData {
  return {
    channels: [summary()],
    views: [channelView()],
    messages: { [CHANNEL_ID]: [message(1, { markdown: "Latest from Priya" }), message(2, { author: ME, markdown: "My own words" })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }], canMentionChannel: false }
  };
}

async function open(fake = data()) {
  emulate();
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path: [SEGMENT] });
  await view.waitFor(() => rowWith("My own words"));
  return { view, server };
}

/** The row's parts held back until `release()` (the code not there yet on first use). */
async function holdRowParts() {
  const real = await import("../src/messages/RowParts");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  setRowPartsImportForTests(() => gate.then(() => real));
  resetLazyParts();
  return () => act(async () => { release(); await wait(10); });
}

describe("a lazy part (H1)", () => {
  test("one already fetched renders at once, never through its Suspense fallback", async () => {
    const Part = lazyPart("testready", async () => function Loaded() { return <p className="loaded">here</p>; });
    await Part.preload();
    const view = await render(<main><Suspense fallback={<p className="waiting" />}><Part /></Suspense></main>);
    expect(q(".waiting")).toBeNull();
    expect(q(".loaded")?.textContent).toBe("here");
    await view.unmount();
  });

  test("a part with a stand-in shows it while loading (no fallback), then the part", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const Part = lazyPart("testhold", async () => { await gate; return function Loaded({ word }: { word: string }) { return <p className="loaded">{word}</p>; }; }, false, ({ word }) => <p className="standin">{word}…</p>);
    const view = await render(<main><Suspense fallback={<p className="waiting" />}><Part word="hello" /></Suspense></main>);
    expect(q(".standin")?.textContent).toBe("hello…");
    expect(q(".waiting")).toBeNull();
    await act(async () => { release(); await wait(5); });
    await view.waitFor(() => q(".loaded")?.textContent === "hello");
    expect(q(".standin")).toBeNull();
  });
});

describe("the edit box on first use (H1)", () => {
  test("ArrowUp while its code loads: a stand-in takes the focus and the keys; the box takes them over", async () => {
    const { view, server } = await open();
    const release = await holdRowParts();
    composer().focus();
    await key(composer(), { key: "ArrowUp" });
    const standIn = q(".msg-edit-input") as HTMLTextAreaElement;
    expect(standIn).not.toBeNull();
    // The stand-in: the same form, its format row a blank of the same height.
    expect(q(".msg-edit .msg-format-loading")).not.toBeNull();
    expect(document.activeElement).toBe(standIn);
    expect(standIn.value).toBe("My own words");
    await typeInto(standIn, "My own words, typed at once");
    expect(composer().value).toBe("");
    await release();
    await view.waitFor(() => q(".msg-edit") && !q(".msg-edit .msg-format-loading"));
    const box = q(".msg-edit-input") as HTMLTextAreaElement;
    expect(box.value).toBe("My own words, typed at once");
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(box.value.length);
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("PATCH", /\/messages\/messages\//).length === 1);
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body.markdown).toBe("My own words, typed at once");
    expect(composer().value).toBe("");
  });

  test("Escape in the stand-in cancels the edit", async () => {
    await open();
    await holdRowParts();
    composer().focus();
    await key(composer(), { key: "ArrowUp" });
    await key(q(".msg-edit-input")!, { key: "Escape" });
    expect(q(".msg-edit-input")).toBeNull();
    expect(rowWith("My own words")).not.toBeNull();
  });
});

describe("the full reaction picker on first use (M2)", () => {
  test("keys typed while it loads go into its search field, and nowhere else", async () => {
    const { view } = await open();
    const release = await holdRowParts();
    const row = rowWith("My own words")!;
    await act(async () => { (row.querySelector("button[aria-label='Add reaction']") as HTMLButtonElement).click(); });
    await wait(0);
    const more = await view.waitFor(() => qa("button, [role='menuitem']").find((item) => item.textContent?.includes("More emoji")) ?? null);
    await act(async () => { more.click(); });
    await wait(0);
    expect(q(".msg-emoji-loading")).not.toBeNull();
    for (const letter of "thu") await key(document.activeElement ?? document.body, { key: letter });
    expect(composer().value).toBe("");
    await release();
    const search = await view.waitFor(() => q(".emoji-picker-head input") as HTMLInputElement | null, 4000);
    await view.waitFor(() => search.value === "thu");
  });
});

// ---------------------------------------------------------------- the mention unit (H2, M1)

const DRAFT_KEY = `nook.messages.${ME.id}.draft.${CHANNEL_ID}`;
const PRIYA_STORED = `@[Priya Patel](user:${PRIYA.id})`;
const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/channels\/[^/]+\/messages$/);
/** The browser changed the text (typing, a deletion): value, caret, then an input event of that type. */
async function edit(element: HTMLTextAreaElement, value: string, caret: number, inputType = "insertText") {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.setSelectionRange(caret, caret);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  });
  await wait(0);
}

describe("a mention next to text stays a mention (H2, M1)", () => {
  test("Backspace with the caret just before a mention takes the space only; the mention is sent", async () => {
    localStorage.setItem(DRAFT_KEY, `Hi ${PRIYA_STORED} there`);
    const { view, server } = await open();
    const box = composer();
    expect(box.value).toBe("Hi @Priya Patel there");
    await act(async () => { box.focus(); box.setSelectionRange(3, 3); });
    await key(box, { key: "Backspace" });
    // Not a unit step (the caret is not after a mention): the browser deletes the space.
    expect(box.value).toBe("Hi @Priya Patel there");
    await edit(box, "Hi@Priya Patel there", 2, "deleteContentBackward");
    expect(box.value).toBe("Hi@Priya Patel there");
    await key(box, { key: "Enter" });
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`Hi${PRIYA_STORED} there`);
  });

  test("a letter typed right after a mention keeps it: the mention, then the letter", async () => {
    localStorage.setItem(DRAFT_KEY, `Hi ${PRIYA_STORED}`);
    const { view, server } = await open();
    const box = composer();
    await edit(box, "Hi @Priya Patelx", 16);
    expect(box.value).toBe("Hi @Priya Patelx");
    await key(box, { key: "Enter" });
    await view.waitFor(() => posts(server).length === 1);
    expect(posts(server)[0]!.body.markdown).toBe(`Hi ${PRIYA_STORED}x`);
  });

  test("a caret put inside a mention without a select event (a click in a selected one) goes to an edge", async () => {
    localStorage.setItem(DRAFT_KEY, `Hi ${PRIYA_STORED} there`);
    await open();
    const box = composer();
    await act(async () => { box.focus(); box.setSelectionRange(12, 12); document.dispatchEvent(new Event("selectionchange")); });
    expect([box.selectionStart, box.selectionEnd]).toEqual([15, 15]);
  });
});

// ---------------------------------------------------------------- quick reply drafts and focus (M3, M4)

describe("a Threads card's quick reply (M3, M4)", () => {
  const ROOT = messageId(1);
  const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
  function threadsData(): FakeData {
    const root = message(1, { markdown: "Root question", following: true, threadUnread: 0, replyCount: 1 });
    const replies = [message(2, { threadRootId: ROOT, markdown: "First answer" })];
    const fake = data();
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[ROOT] = replies;
    fake.b = { mentionable: [{ ...PRIYA, member: true }], threads: [{ root, latestReplies: replies, unread: 0, channel: brief }] } as never;
    return fake;
  }
  const box = () => q(".msg-thread-card .msg-quick-reply-input") as HTMLTextAreaElement | null;

  test("the draft is kept per thread: Back and Forward find it, and it is the thread box's draft too", async () => {
    emulate();
    fakeServer(threadsData());
    const view = await mountMessages({ role: "admin", path: ["threads"] });
    const input = await view.waitFor(() => box());
    await typeInto(input, `Half a reply for @Priya Patel`);
    await wait(350);
    // Leave the view (another route), come back: the box holds it.
    await view.click(q(`a[href='/messages/${SEGMENT}']`) ?? q(".msg-view-row[href*='engineering']")!);
    await view.waitFor(() => box() ? null : true);
    await act(async () => { window.history.back(); });
    const again = await view.waitFor(() => box());
    expect(again.value).toBe("Half a reply for @Priya Patel");
    // View thread: the thread's own box shows the same draft.
    await view.click(view.button("View thread")!);
    const threadBox = await view.waitFor(() => q(".msg-thread-pane .msg-composer-input") as HTMLTextAreaElement | null);
    expect(threadBox.value).toBe("Half a reply for @Priya Patel");
  });

  test("Escape leaves the box for the card's View thread (the draft stays), never the page", async () => {
    emulate();
    fakeServer(threadsData());
    const view = await mountMessages({ role: "admin", path: ["threads"] });
    const input = await view.waitFor(() => box());
    input.focus();
    await typeInto(input, "Not yet");
    await key(input, { key: "Escape" });
    expect(document.activeElement).toBe(view.button("View thread"));
    expect(input.value).toBe("Not yet");
  });
});

describe("removing a file chip (M4)", () => {
  async function chips(names: string[]) {
    const { FileChips } = await import("../src/messages/ComposerParts");
    const { chipHelpers } = await import("../src/messages/ComposerFiles");
    const { useState } = await import("react");
    const item = (name: string) => ({ key: name, name, size: 10, mime: "text/plain", status: "done" as const, progress: 1, documentId: name, error: null, previewUrl: null, width: null, height: null });
    function Host() {
      const [queue, setQueue] = useState(() => names.map(item));
      const files = { queue, notice: null, remove: (key: string) => setQueue((current) => current.filter((entry) => entry.key !== key)), retry: () => undefined, setNotice: () => undefined } as never;
      return <div className="msg-composer-box"><FileChips files={files} helpers={chipHelpers} /><textarea className="msg-composer-input" /></div>;
    }
    return render(<Host />);
  }
  const remove = (name: string) => q(`button[aria-label='Remove ${name}']`) as HTMLButtonElement;
  const click = async (button: HTMLButtonElement, detail: number) => { await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); }); await wait(5); };

  test("by keyboard with chips left: the next chip's ×, the one before for the last; then the message box", async () => {
    await chips(["a.txt", "b.txt", "c.txt"]);
    await click(remove("a.txt"), 0);
    expect(document.activeElement).toBe(remove("b.txt"));
    await click(remove("c.txt"), 0);
    expect(document.activeElement).toBe(remove("b.txt"));
    await click(remove("b.txt"), 0);
    expect(document.activeElement).toBe(q(".msg-composer-input"));
  });

  test("by pointer: the message box", async () => {
    await chips(["a.txt", "b.txt"]);
    await click(remove("a.txt"), 1);
    expect(document.activeElement).toBe(q(".msg-composer-input"));
  });
});

// ---------------------------------------------------------------- the small ones

describe("small fixes (review F, low)", () => {
  test("the link sheet opens with focus on Open (never the icon-only ×)", async () => {
    const { ExternalLinkSheet } = await import("../src/messages/Sheets");
    await render(<ExternalLinkSheet href="https://example.com/a/b" onClose={() => undefined} onCopy={() => undefined} />);
    await wait(0);
    expect(document.activeElement?.textContent).toBe("Open");
    expect(document.activeElement?.classList.contains("msg-link-open")).toBe(true);
  });

  test("an agent's model error reads the same on a Threads card as in the thread pane (the owner named when known)", async () => {
    const ROOT = messageId(1);
    const agent = { id: "0a6e0000-0000-4000-8000-000000000001", name: "Research Agent", avatarUrl: null, kind: "agent", icon: "🔎", color: "#5b5bd6", runBy: { id: ME.id, name: ME.name } } as never;
    const failed = message(2, { threadRootId: ROOT, author: agent, markdown: "", agent: { state: "failed", error: "MODEL_ERROR", owner: "Ada Admin", canCancel: false } });
    const root = message(1, { markdown: "Root question", following: true, replyCount: 1 });
    const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
    const fake = data();
    fake.messages[CHANNEL_ID] = [root];
    fake.threads[ROOT] = [failed];
    fake.b = { mentionable: [], threads: [{ root, latestReplies: [failed], unread: 0, channel: brief }] } as never;
    emulate();
    fakeServer(fake);
    const view = await mountMessages({ role: "admin", path: ["threads"] });
    const line = await view.waitFor(() => q(".msg-thread-card .msg-brief-agent"));
    expect(line.textContent).toBe("Couldn't answer: the AI model returned an error. Ask again; if it keeps failing, tell the agent's owner (Ada Admin).");
  });
});
