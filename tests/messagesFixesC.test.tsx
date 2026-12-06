import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelView, ChannelYou } from "../shared/messages";
import { messageUploads, resetLocalPreviewsForTests } from "../src/messages/attachModel";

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

void answer; void key; void typeInto; void FakeEventSource;
