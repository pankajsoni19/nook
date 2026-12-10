import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelView, ChannelYou } from "../shared/messages";
import { resetLocalPreviewsForTests } from "../src/messages/attachModel";
import { messageUploads } from "../src/messages/attachQueueModel";
import { notify } from "../src/ui/notify";

/**
 * Messages review C fixes in happy-dom with the in-memory API (docs/plan/MESSAGES.md §8): the upload
 * line (A1), forward cards' mentions (A2), the search field's Enter (B1), a previewed channel that went
 * private (B2), `@channel` notes (B3), files on search hits (B4), drops where files cannot go (B8), and
 * the smaller C items.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const MSGC_YOU: Partial<ChannelYou> = { notify: "mentions", notifyIsDefault: true, muted: false, starred: false, canAttach: true, canPin: true, canArchive: true, canDelete: true, canConvertTo: ["private"] };

function data(you: Partial<ChannelYou> = {}, extra: Partial<FakeData> = {}, viewExtra: Partial<ChannelView> = {}): FakeData {
  return {
    channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 })],
    views: [channelView({ archivedAt: null, ...viewExtra }, { ...MSGC_YOU, ...you })],
    messages: { [CHANNEL_ID]: [message(4, { author: ME, markdown: "My own words", files: [], pinned: null, forward: null }), message(5, { markdown: "Latest from Priya", files: [], pinned: null, forward: null })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    ...extra
  };
}

async function open(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; path?: string[]; search?: string } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT], search: options.search });
  await view.waitFor(() => rowWith("Latest from Priya") || q(`${ACTIVE} .msg-row`) || q(".msg-search-field") || q(`${ACTIVE} .msg-state`));
  return { view, server, env };
}

/** A fake XMLHttpRequest for the attach kit's uploads, settled by the test. */
class FakeXhr {
  static all: FakeXhr[] = [];
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  headers: Record<string, string> = {};
  file: File | null = null;
  done = false;
  constructor() { FakeXhr.all.push(this); }
  open() { /* the URL is the attach kit's */ }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  abort() { this.done = true; this.onabort?.(); }
  send(form: FormData) { this.file = form.get("file") as File; }
  answer(status: number, body: unknown) {
    this.done = true;
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
  ok() { this.answer(201, { document: { id: `00000000-0000-4000-d000-${String(FakeXhr.all.indexOf(this) + 1).padStart(12, "0")}`, name: this.file?.name ?? "f", mime_type: "text/plain", size_bytes: this.file?.size ?? 1 } }); }
}
const inFlight = () => FakeXhr.all.filter((xhr) => !xhr.done && xhr.file);
function fakeUploads() {
  const saved = (globalThis as any).XMLHttpRequest;
  FakeXhr.all = [];
  (globalThis as any).XMLHttpRequest = FakeXhr;
  return () => { (globalThis as any).XMLHttpRequest = saved; for (const xhr of FakeXhr.all) if (!xhr.done) xhr.abort(); };
}
async function chooseFiles(files: File[]) {
  const input = q(`${ACTIVE} > .msg-composer-slot input.msg-file-input`) as HTMLInputElement;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait(20);
}
const textFile = (name: string, size = 40) => new File(["x".repeat(size)], name, { type: "text/plain" });
const chipText = () => qa(`${ACTIVE} .msg-chip`).map((chip) => chip.querySelector(".msg-chip-meta")?.textContent ?? "");

describe("the upload line (review C A1)", () => {
  test("ten files: three upload at once, the rest wait; each finish starts the next; Send waits for all", async () => {
    const restore = fakeUploads();
    try {
      resetLocalPreviewsForTests();
      const { view, server } = await open();
      await chooseFiles(Array.from({ length: 10 }, (_, index) => textFile(`f${index}.txt`)));
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 10);
      expect(inFlight()).toHaveLength(3);
      expect(chipText().filter((text) => text === "Waiting…")).toHaveLength(7);
      expect(q(`${ACTIVE} .msg-composer-hint`)?.textContent).toBe("Uploading 10 files…");
      expect(inFlight().map((xhr) => xhr.file!.name)).toEqual(["f0.txt", "f1.txt", "f2.txt"]);
      for (let round = 0; round < 10; round += 1) {
        await act(async () => { inFlight()[0]!.ok(); });
        await wait(5);
        expect(inFlight().length).toBeLessThanOrEqual(3);
      }
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip-done`).length === 10);
      expect(FakeXhr.all.map((xhr) => xhr.file!.name)).toEqual(Array.from({ length: 10 }, (_, index) => `f${index}.txt`));
      expect((q(`${ACTIVE} .msg-send`) as HTMLButtonElement).disabled).toBe(false);
      await view.click(q(`${ACTIVE} .msg-send`)!);
      await view.waitFor(() => server.callsTo("POST", /\/messages$/).length === 1);
      expect(server.callsTo("POST", /\/messages$/)[0]!.body.fileIds).toHaveLength(10);
    } finally { restore(); }
  });

  test("a busy answer (429) is retried by itself, not shown as a failure; a waiting chip removed never uploads", async () => {
    const restore = fakeUploads();
    try {
      const { view } = await open();
      await chooseFiles([textFile("a.txt"), textFile("b.txt"), textFile("c.txt"), textFile("d.txt")]);
      await view.waitFor(() => inFlight().length === 3);
      // d waits; remove it: it never starts.
      await view.click(q(`${ACTIVE} .msg-chip-button[aria-label="Remove d.txt"]`)!);
      await act(async () => { inFlight()[0]!.answer(429, { error: "Too many uploads in progress. Wait for one to finish.", code: "TOO_MANY_UPLOADS" }); });
      await wait(10);
      expect(q(`${ACTIVE} .msg-chip-failed`)).toBeNull();
      expect(q(`${ACTIVE} .msg-chips-failed`)).toBeNull();
      expect(chipText()[0]).toBe("Waiting…");
      expect((q(`${ACTIVE} .msg-send`) as HTMLButtonElement).disabled).toBe(true);
      // After the first wait (1 s) it goes again, with the same idempotency key.
      await wait(1100);
      const again = FakeXhr.all.filter((xhr) => xhr.file?.name === "a.txt");
      expect(again).toHaveLength(2);
      expect(again[1]!.headers["Idempotency-Key"]).toBe(again[0]!.headers["Idempotency-Key"]);
      await act(async () => { for (const xhr of inFlight()) xhr.ok(); });
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip-done`).length === 3);
      expect(FakeXhr.all.some((xhr) => xhr.file?.name === "d.txt")).toBe(false);
      expect(messageUploads.running()).toEqual([]);
    } finally { restore(); }
  });

  test("a late success after Remove is ignored; the same file chosen twice gives two chips that both upload", async () => {
    const restore = fakeUploads();
    try {
      const { view } = await open();
      const same = textFile("same.txt");
      await chooseFiles([same, same]);
      await view.waitFor(() => inFlight().length === 2);
      // The first request's answer is already on its way: the abort does not stop it.
      const first = FakeXhr.all[0]!;
      first.abort = () => undefined;
      await view.click(q(`${ACTIVE} .msg-chip-button[aria-label="Remove same.txt"]`)!);
      expect(qa(`${ACTIVE} .msg-chip`)).toHaveLength(1);
      await act(async () => { first.ok(); });
      await act(async () => { FakeXhr.all[1]!.ok(); });
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip-done`).length === 1);
      expect(qa(`${ACTIVE} .msg-chip`)).toHaveLength(1);
    } finally { restore(); }
  });

  test("a file over the server's limit is refused before upload, naming the limit, with Remove only; the reason is said once", async () => {
    const restore = fakeUploads();
    try {
      const fake = data();
      const { view, server } = await open(fake);
      server.override("GET", /^\/messages\/bootstrap$/, () => ({ channels: fake.channels, lastEventId: 1, uploadLimitBytes: 1024 * 1024 }));
      // The limit arrives with the list (a reconnect refetches it).
      const { messagesStoreFor } = await import("../src/messages/store");
      await act(async () => { await messagesStoreFor(ME).bootstrap(); });
      await chooseFiles([new File([new Uint8Array(2 * 1024 * 1024)], "huge.bin", { type: "application/octet-stream" })]);
      await view.waitFor(() => q(`${ACTIVE} .msg-chip-failed`));
      expect(FakeXhr.all).toHaveLength(0);
      expect(q(`${ACTIVE} .msg-chips-failed`)?.textContent).toContain("Larger than the 1 MB limit. Remove it to send the rest.");
      expect(q(`${ACTIVE} .msg-chip-button[aria-label^="Retry"]`)).toBeNull();
      expect(q(`${ACTIVE} .msg-chip-button[aria-label="Remove huge.bin"]`)).not.toBeNull();
      expect(q(`${ACTIVE} .msg-composer-hint`)?.textContent ?? "").not.toContain("did not upload");
    } finally { restore(); }
  });
});

describe("drops where files cannot go (review C B8)", () => {
  const dragEvent = (type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [textFile("x.txt")], dropEffect: "none" } });
    return event;
  };
  for (const [name, setup, text] of [
    ["archived", { archivedAt: "2026-12-01T00:00:00.000Z" }, "This channel is archived"],
    ["previewing a public channel", { you: { canPost: false, canJoin: true, level: "read", role: null } }, "Join the channel to share files in it."]
  ] as const) {
    test(`${name}: the drag is caught (no navigation) and the overlay says why; nothing is queued`, async () => {
      const base = data();
      const viewExtra = "archivedAt" in setup ? { archivedAt: setup.archivedAt } : {};
      const you = "you" in setup ? setup.you as Partial<ChannelYou> : {};
      const fake = { ...base, views: [channelView({ archivedAt: null, ...viewExtra }, { ...MSGC_YOU, ...you })] };
      const { view } = await open(fake);
      const pane = q(ACTIVE)!;
      const over = dragEvent("dragenter");
      await act(async () => { pane.dispatchEvent(over); });
      expect(over.defaultPrevented).toBe(true);
      expect(q(`${ACTIVE} .msg-drop-overlay`)?.textContent).toContain(text);
      const drop = dragEvent("drop");
      await act(async () => { pane.dispatchEvent(drop); });
      expect(drop.defaultPrevented).toBe(true);
      expect(qa(`${ACTIVE} .msg-chip`)).toHaveLength(0);
      await view.unmount();
    });
  }
  test("a drop on the channel list is caught too", async () => {
    await open();
    const drop = dragEvent("drop");
    await act(async () => { q(".msg-list-pane")!.dispatchEvent(drop); });
    expect(drop.defaultPrevented).toBe(true);
    const plain = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(plain, "dataTransfer", { value: { types: ["text/plain"], files: [] } });
    await act(async () => { q(".msg-list-pane")!.dispatchEvent(plain); });
    expect(plain.defaultPrevented).toBe(false);
  });
});

void answer;

async function typeAtEnd(element: HTMLTextAreaElement | HTMLInputElement, text: string) {
  await typeInto(element, `${element.value}${text}`);
  await act(async () => { element.setSelectionRange(element.value.length, element.value.length); element.dispatchEvent(new Event("select", { bubbles: true })); });
  await wait(150);
}
const UID = "11111111-2222-4333-8444-555555555555";
const emit = (type: string, frame: unknown, id: number) => act(async () => { FakeEventSource.last!.emit(type, frame, id); });

describe("forward cards (review C A2)", () => {
  test("a token the source did not record is plain text: no chip, no avatar; a recorded one is a chip", async () => {
    const fake = data();
    const forward = { author: { name: "Asha", kind: "person" as const }, createdAt: new Date().toISOString(), text: "", blocks: null, source: { kind: "public" as const, name: "general" }, files: [] };
    fake.messages[CHANNEL_ID]!.push(
      message(6, { markdown: "fyi", forward: { ...forward, markdown: `ask @[The CEO](user:${UID}) and @[channel](channel:${CHANNEL_ID})`, mentions: { users: {}, channel: false, me: false } } }),
      message(7, { markdown: "also", forward: { ...forward, markdown: `ask @[Priya](user:${PRIYA.id})`, mentions: { users: { [PRIYA.id]: "Priya Patel" }, channel: false, me: false } } }),
      // A snapshot stored before mentions were kept: everything is text.
      message(8, { markdown: "old", forward: { ...forward, markdown: `ask @[Priya](user:${PRIYA.id})` } as never })
    );
    await open(fake);
    const cards = qa(`${ACTIVE} .msg-forward`);
    expect(cards).toHaveLength(3);
    expect(cards[0]!.querySelector(".mention-chip")).toBeNull();
    expect(cards[0]!.textContent).toContain("@The CEO");
    expect(cards[0]!.textContent).toContain("@channel");
    expect(cards[1]!.querySelectorAll(".mention-chip")).toHaveLength(1);
    expect(cards[2]!.querySelector(".mention-chip")).toBeNull();
  });
});

describe("search: Enter searches what was typed (review C B1)", () => {
  test("from:me + Enter keeps from:me (no row picked); ↓ + Enter picks; a partly typed in: is no filter pill and says Nothing matches", async () => {
    const fake = data({}, { c: { suggestions: [{ kind: "person", operator: 'from:"@Bartholomew Montgomery"', label: "Bartholomew Montgomery", id: UID }] } });
    const { view } = await open(fake, { path: ["search"] });
    const input = await view.waitFor(() => q(".msg-search-field input") as HTMLInputElement);
    await act(async () => { input.focus(); });
    await typeAtEnd(input, "from:me");
    await view.waitFor(() => q(".msg-suggest-list"), 2000);
    expect(q(".msg-suggest-list li.active")).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    await act(async () => { (input.closest("form") as HTMLFormElement).requestSubmit(); });
    await view.waitFor(() => new URLSearchParams(window.location.search).get("q") === "from:me");
    expect(input.value).toBe("from:me");
    // A partly typed in: searched as typed: no pill named "fi", and a quiet "Nothing matches".
    await typeInto(input, "in:fi");
    await act(async () => { (input.closest("form") as HTMLFormElement).requestSubmit(); });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("Nothing matches in:fi"), 2000);
    expect(qa(".msg-search-filter").map((element) => element.textContent).join(" ")).not.toContain("fi");
    await typeInto(input, "deploy before:banana");
    await act(async () => { (input.closest("form") as HTMLFormElement).requestSubmit(); });
    await view.waitFor(() => q(".msg-search-note")?.textContent?.includes("before: needs a date like 2026-12-01"), 2000);
  });
});

describe("a previewed channel that changes (review C B2)", () => {
  test("made private while previewed: back on the tab, the pane says it is not available at once", async () => {
    const fake = data({ canPost: false, canJoin: true, level: "read", role: null, lastReadSeq: null } as Partial<ChannelYou>);
    fake.channels = [];
    const { view, server } = await open(fake, { role: "viewer" });
    await view.waitFor(() => q(".msg-join-bar"));
    // Asha made it private: the viewer cannot read it any more (404), and no stream event says so.
    server.override("GET", /^\/messages\/channels\/([^/?]+)(\/messages.*)?$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await view.waitFor(() => q(`${ACTIVE}.msg-state-pane, .msg-state-pane[data-active="true"]`)?.textContent?.includes("This conversation isn't available any more."), 2000);
    expect(rowWith("Latest from Priya")).toBeNull();
    expect(q(".msg-join-bar")).toBeNull();
  });
  test("archived while previewed: the archived bar replaces Join", async () => {
    const fake = data({ canPost: false, canJoin: true, level: "read", role: null, lastReadSeq: null } as Partial<ChannelYou>);
    fake.channels = [];
    const { view } = await open(fake, { role: "viewer" });
    await view.waitFor(() => q(".msg-join-bar"));
    fake.views = fake.views.map((item) => ({ ...item, archivedAt: "2026-12-05T12:00:00.000Z", you: { ...item.you, canJoin: false } }));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await view.waitFor(() => q(".msg-archived-bar"), 2000);
  });
  test("binned while open, then restored: one neutral line, then the pane loads by itself", async () => {
    const fake = data();
    const { view, server } = await open(fake);
    server.override("GET", /^\/messages\/channels\/([^/?]+)(\/messages.*)?$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    await emit("member.changed", { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true }, 90);
    await view.waitFor(() => q('.msg-state-pane[data-active="true"]')?.textContent?.includes("This conversation isn't available any more."), 2000);
    expect(q('.msg-state-pane[data-active="true"]')!.textContent).not.toContain("renamed");
    server.clearOverrides();
    await emit("member.changed", { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, channel: fake.channels[0] }, 91);
    await view.waitFor(() => rowWith("Latest from Priya"), 2000);
  });
});

describe("@channel where it can't be used (review C B3)", () => {
  test("the list shows it disabled with the reason; the composer notes it before sending", async () => {
    const fake = data({ canMentionChannel: false }, { b: { mentionable: [{ ...PRIYA, member: true }], canMentionChannel: false } }, { memberCount: 34 });
    const { view } = await open(fake);
    const box = composer();
    await typeAtEnd(box, "@cha");
    const row = await view.waitFor(() => qa(".msg-mention-popover .mention-option").find((option) => option.textContent?.includes("@channel")) ?? null, 2000);
    expect(row!.getAttribute("aria-disabled")).toBe("true");
    expect(row!.textContent).toContain("Only managers can use @channel in conversations over 30 people");
    expect(q(".msg-mention-popover")!.textContent).not.toContain("No one matches");
    await key(box, { key: "Enter" });
    expect(box.value).toBe("@cha");
    await key(box, { key: "Escape" });
    await typeInto(box, "standup moved @channel");
    await view.waitFor(() => q(`${ACTIVE} .msg-composer-note`));
    expect(q(`${ACTIVE} .msg-composer-note`)!.textContent).toBe("@channel won't notify anyone here: only managers can use @channel in conversations over 30 people.");
  });
  test("a manager in a large channel sees how many it tells; a 1:1 DM never offers it", async () => {
    const fake = data({ canMentionChannel: true }, {}, { memberCount: 34 });
    const { view } = await open(fake);
    await typeInto(composer(), "heads up @channel");
    await view.waitFor(() => q(`${ACTIVE} .msg-composer-note`));
    expect(q(`${ACTIVE} .msg-composer-note`)!.textContent).toBe("@channel will notify the 33 other people here.");
  });
});

describe("the live @ list (MSG-F, T809)", () => {
  test("a mentionables.changed frame drops the cached list: the next @ asks the server again", async () => {
    const fake = data({}, { b: { mentionable: [{ ...PRIYA, member: true }] } });
    const { view, server } = await open(fake);
    const box = composer();
    const asked = () => server.callsTo("GET", /\/mentionable/).length;
    await typeAtEnd(box, "@pri");
    await view.waitFor(() => q(".msg-mention-popover .mention-option"), 2000);
    const first = asked();
    expect(first).toBeGreaterThan(0);
    await key(box, { key: "Escape" });
    await typeAtEnd(box, " @pri");
    await view.waitFor(() => q(".msg-mention-popover .mention-option"), 2000);
    expect(asked()).toBe(first);
    await key(box, { key: "Escape" });
    await emit("mentionables.changed", {});
    await typeAtEnd(box, " @pri");
    await view.waitFor(() => asked() > first, 2000);
  });
});

describe("search hits show their files (review C B4)", () => {
  test("a file-only hit draws its first file and +N more", async () => {
    const fake = data({}, { b: { hits: [{ message: { id: UID, seq: 9, channelId: CHANNEL_ID, threadRootId: null, author: PRIYA, via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/${SEGMENT}/m/${UID}` },
      snippet: "", channel: { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", href: `/messages/${SEGMENT}`, people: [] },
      files: { items: [{ name: "q3-report.pdf", previewKind: "pdf" }, { name: "b.txt", previewKind: "text" }], count: 3 } }] } });
    const { view } = await open(fake, { path: ["search"], search: "?q=has%3Afile" });
    const line = await view.waitFor(() => q(".msg-hit-files"), 2000);
    expect(line!.textContent).toBe("q3-report.pdf +2 more");
    expect(q(".msg-search-hit .msg-hit-snippet")).toBeNull();
  });
});

describe("posting ends while the pane is open (review C)", () => {
  test("an open inline edit closes when the channel is archived; pending files go with a note", async () => {
    const restore = fakeUploads();
    const savedWarning = notify.warning;
    try {
      const fake = data();
      const { view } = await open(fake);
      const warnings: string[] = [];
      notify.warning = ((text: string) => { warnings.push(text); return undefined; }) as typeof notify.warning;
      // Edit the own message (Up in the empty composer), then add a file to the composer.
      await key(composer(), { key: "ArrowUp" });
      await view.waitFor(() => q(`${ACTIVE} .msg-edit`));
      await chooseFiles([textFile("draft.txt")]);
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 1);
      const archived = { ...fake.views[0]!, archivedAt: "2026-12-05T12:00:00.000Z", you: { ...fake.views[0]!.you, canPost: false, canAttach: false, canPin: false } };
      fake.views = [archived];
      await emit("channel.updated", { type: "channel.updated", channelId: CHANNEL_ID, channel: { ...fake.channels[0]!, archivedAt: archived.archivedAt } }, 95);
      await view.waitFor(() => q(`${ACTIVE} .msg-archived-bar`), 2000);
      expect(q(`${ACTIVE} .msg-edit`)).toBeNull();
      await view.waitFor(() => warnings.includes("Your file was not sent: you can't post here any more."), 2000);
    } finally { restore(); notify.warning = savedWarning; }
  });
});

describe("links from the keyboard (review C)", () => {
  test("Ctrl+Shift+U with the formatting row closed asks for the address; a bare domain gets https", async () => {
    const { view } = await open();
    const box = composer();
    await typeInto(box, "see the site");
    await act(async () => { box.setSelectionRange(8, 12); });
    await key(box, { key: "U", ctrlKey: true, shiftKey: true });
    const prompt = await view.waitFor(() => q(".msg-link-prompt input") as HTMLInputElement | null, 2000);
    await typeInto(prompt!, "example.com");
    await key(prompt!, { key: "Enter" });
    await view.waitFor(() => box.value === "see the [site](https://example.com)", 2000);
  });
});

describe("the header's pin count (review C)", () => {
  test("drawn from the channel at once; an unpin on another device lowers it", async () => {
    const fake = data({}, { c: { pins: { [CHANNEL_ID]: [] } } }, { pinCount: 2 });
    const pinned = message(5, { markdown: "Latest from Priya", pinned: { by: PRIYA, at: "2026-12-05T13:00:00Z" } });
    fake.messages[CHANNEL_ID] = [message(4, { author: ME, markdown: "My own words", pinned: { by: PRIYA, at: "2026-12-05T12:00:00Z" } }), pinned];
    fake.c!.pins![CHANNEL_ID] = fake.messages[CHANNEL_ID]!.map((item) => ({ message: item, pinnedBy: PRIYA, pinnedAt: item.pinned!.at }));
    const { view } = await open(fake);
    // Before the pins load (400 ms after paint), the count is already there.
    expect(q(`${ACTIVE} .msg-pins-count`)?.textContent).toBe("2");
    await view.waitFor(() => q(`${ACTIVE} .msg-pins-count`) && document.querySelector(`${ACTIVE} .msg-pins-button`)?.getAttribute("aria-label") === "2 pinned messages");
    await wait(450);
    await emit("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: pinned.id, message: { ...pinned, pinned: null } }, 99);
    await view.waitFor(() => q(`${ACTIVE} .msg-pins-count`)?.textContent === "1", 2000);
  });
});

describe("the image viewer (review C)", () => {
  test("previous and next within a message's images, by buttons and arrow keys, with who sent it; focus goes back to the thumbnail", async () => {
    const img = (n: number) => ({ id: `00000000-0000-4000-e000-${String(n).padStart(12, "0")}`, removed: false, name: `pic${n}.png`, mime: "image/png", size: 10, previewKind: "image" as const, width: 800, height: 600, url: `/api/files/x${n}/content`, downloadUrl: null });
    const fake = data();
    fake.messages[CHANNEL_ID]!.push(message(6, { markdown: "Three pictures", files: [img(1), img(2), img(3)] }));
    const { view, server } = await open(fake);
    server.override("GET", /^\/files\/([^/]+)$/, (m) => ({ document: { id: m[1], name: `doc ${m[1]!.slice(-1)}.png`, mime_type: "image/png", preview_kind: "image", size_bytes: 10, is_owner: 0, folder_id: null, owner_id: "x", owner_name: "Priya", visibility: "private", sharing_override: 0, created_at: "", updated_at: "" } }));
    const thumbs = qa(`${ACTIVE} .msg-image-grid .msg-image`);
    await view.click(thumbs[1]!);
    await view.waitFor(() => q(".attachment-preview .attachment-preview-position")?.textContent === "2 of 3");
    expect(q(".attachment-preview-caption")?.textContent).toContain("Priya Patel");
    expect(document.body.classList.contains("msg-viewing")).toBe(true);
    await key(document.body, { key: "ArrowRight" });
    await view.waitFor(() => q(".attachment-preview-position")?.textContent === "3 of 3");
    expect((q('.attachment-preview button[aria-label="Next image"]') as HTMLButtonElement).disabled).toBe(true);
    await view.click(q('.attachment-preview button[aria-label="Previous image"]')!);
    await view.waitFor(() => q(".attachment-preview-position")?.textContent === "2 of 3");
    await view.click(q('.attachment-preview button[aria-label="Close"]')!);
    await wait(20);
    expect(q(".attachment-preview")).toBeNull();
    expect(document.body.classList.contains("msg-viewing")).toBe(false);
    expect(document.activeElement).toBe(thumbs[1]!);
  });
});
