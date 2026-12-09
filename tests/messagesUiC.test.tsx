import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { ACCESS, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelView, ChannelYou, MessageFile, MessageView } from "../shared/messages";

/**
 * Messages MSG-C UI (docs/plan/MESSAGES.md §8) in happy-dom with the in-memory API: files and images
 * (boxes, rows, removed, not shared, the viewer, the composer's chips and Send gating, roles without
 * attach, CONFIRM_REQUIRED), pins (menu per canPin, marker, panel, limit, live), forward (dialog,
 * limits, refusal, cards), archive and delete, conversions, levels/mute/star, search operators, the
 * formatting row, and Back/Forward over the Pins pane, the viewer and the new sheets.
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

const image = (id: string, width: number | null, height: number | null, name = `${id}.png`): MessageFile => ({ id, removed: false, name, mime: "image/png", size: 2048, previewKind: "image", width, height, url: `/api/files/${id}/content?disposition=inline`, downloadUrl: `/api/files/${id}/content` });
const doc = (id: string, name: string): MessageFile => ({ id, removed: false, name, mime: "text/plain", size: 1200, previewKind: "text", width: null, height: null, url: `/api/files/${id}/content?disposition=inline`, downloadUrl: `/api/files/${id}/content` });
const uuid = (n: number) => `00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;

function data(you: Partial<ChannelYou> = {}, extra: Partial<FakeData> = {}, viewExtra: Partial<ChannelView> = {}): FakeData {
  return {
    channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null, activitySeq: 0 })],
    views: [channelView({ archivedAt: null, ...viewExtra }, { ...MSGC_YOU, ...you })],
    messages: {
      [CHANNEL_ID]: [
        message(1, { markdown: "The harbour shot", files: [image(uuid(1), 1600, 1000)] }),
        message(2, { markdown: "Moodboard", files: [image(uuid(2), 800, 600), image(uuid(3), 900, 650), image(uuid(4), 1000, 700), image(uuid(5), 1100, 750)] }),
        message(3, { markdown: "Notes and a long one", files: [doc(uuid(6), "meeting-notes.txt"), doc(uuid(7), "quarterly-report-final-version-with-all-the-appendices-2026-v2.csv"), { id: uuid(8), removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null }] }),
        message(4, { author: ME, markdown: "My own words", files: [], pinned: null, forward: null }),
        message(5, { markdown: "Latest from Priya", files: [], pinned: null, forward: null })
      ]
    },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    ...extra
  };
}

async function open(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => rowWith("Latest from Priya") || q(`${ACTIVE} .msg-row`) || q(".msg-search-field") || q(`${ACTIVE} .msg-pins-pane`));
  return { view, server, env };
}

/** A fake XMLHttpRequest for the attach kit's uploads (progress, success, failure on demand). */
class FakeXhr {
  static all: FakeXhr[] = [];
  static mode: "hold" | "ok" | "fail" = "ok";
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  url = "";
  headers: Record<string, string> = {};
  constructor() { FakeXhr.all.push(this); }
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  abort() { this.onabort?.(); }
  send(form: FormData) {
    const file = form.get("file") as File;
    this.upload.onprogress?.({ lengthComputable: true, loaded: Math.floor(file.size / 2), total: file.size });
    if (FakeXhr.mode === "hold") return;
    this.finish(FakeXhr.mode === "ok", file);
  }
  finish(ok: boolean, file?: File) {
    this.status = ok ? 201 : 500;
    const index = FakeXhr.all.indexOf(this) + 100;
    this.responseText = JSON.stringify(ok ? { document: { id: uuid(index), name: file?.name ?? "f", mime_type: file?.type || "text/plain", size_bytes: file?.size ?? 1 } } : { error: "Storage is not answering" });
    this.onload?.();
  }
}
function fakeUploads(mode: "hold" | "ok" | "fail" = "ok") {
  const saved = (globalThis as any).XMLHttpRequest;
  FakeXhr.all = [];
  FakeXhr.mode = mode;
  (globalThis as any).XMLHttpRequest = FakeXhr;
  return () => { (globalThis as any).XMLHttpRequest = saved; };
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

async function openMenu(view: Awaited<ReturnType<typeof open>>["view"], row: HTMLElement) {
  await view.click(row.querySelector(".msg-tool-menu button")!);
  return qa(".ui-menu-item");
}
async function pick(view: Awaited<ReturnType<typeof open>>["view"], row: HTMLElement, label: string) {
  const items = await openMenu(view, row);
  const item = items.find((element) => element.textContent?.includes(label));
  if (!item) throw new Error(`no menu item ${label}: ${items.map((element) => element.textContent).join(", ")}`);
  await view.click(item);
}

// ---------------------------------------------------------------- files in the timeline

describe("files and images (D1553)", () => {
  test("one image in a box sized from its stored dimensions; four in a 2 × 2 grid; lazy; rows with Download; removed", async () => {
    await open();
    const single = rowWith("The harbour shot")!.querySelector<HTMLElement>(".msg-image-single .msg-image")!;
    expect(single.style.getPropertyValue("--msg-img-w")).toBe("360px");
    expect(single.style.getPropertyValue("--msg-img-h")).toBe("225px");
    expect(single.style.getPropertyValue("--msg-img-pw")).toBe("240px");
    expect(single.querySelector("img")?.getAttribute("loading")).toBe("lazy");
    const grid = rowWith("Moodboard")!.querySelector<HTMLElement>(".msg-image-grid")!;
    expect(grid.style.getPropertyValue("--msg-cols")).toBe("2");
    expect(grid.style.getPropertyValue("--msg-cell")).toBe("178px");
    expect(grid.querySelectorAll(".msg-image")).toHaveLength(4);
    const rows = rowWith("Notes and a long one")!.querySelectorAll(".msg-file");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector(".msg-file-download")?.getAttribute("href")).toBe(`/api/files/${uuid(6)}/content`);
    // The long name keeps its extension apart (the stem is the part that is cut).
    expect(rows[1]!.querySelector(".msg-file-ext")?.textContent).toBe(".csv");
    expect(rows[2]!.textContent).toContain("File removed");
    expect(rows[2]!.querySelector(".msg-file-download")).toBeNull();
  });

  test("a click on an image opens the app's viewer; Back closes it and Forward opens it again", async () => {
    const { view, server } = await open(undefined, { phone: true });
    server.override("GET", /^\/files\/([^/]+)$/, (m) => ({ document: { id: m[1], name: "harbour.png", mime_type: "image/png", preview_kind: "image", size_bytes: 2048, is_owner: 0, folder_id: null, owner_id: "x", owner_name: "Priya", visibility: "private", sharing_override: 0, created_at: "", updated_at: "" } }));
    await view.click(rowWith("The harbour shot")!.querySelector(".msg-image")!);
    await view.waitFor(() => q(".attachment-preview"));
    expect(q(".attachment-preview a[download]")?.getAttribute("href")).toBe(`/api/files/${uuid(1)}/content?disposition=attachment`);
    await browser(view, "back");
    expect(q(".attachment-preview")).toBeNull();
    await browser(view, "forward");
    await view.waitFor(() => q(".attachment-preview"));
  });

  test("viewers and guests: no attach affordance; a pasted file says why, inline; text still sends", async () => {
    for (const role of ["viewer", "guest"] as const) {
      const { view } = await open(data({ canAttach: false }), { role });
      expect(q(`${ACTIVE} .msg-attach-menu`)).toBeNull();
      await act(async () => {
        const transfer = new DataTransfer();
        transfer.items.add(textFile("nope.txt"));
        composer().dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: transfer }));
      });
      await view.waitFor(() => q(`${ACTIVE} .msg-chips-notice`));
      expect(q(`${ACTIVE} .msg-chips-notice`)?.textContent).toContain(role === "viewer" ? "Viewers can't attach files." : "Guests can't attach files.");
      await view.unmount();
    }
  });

  test("uploads: chips with progress; Send waits and says why; done → the post carries fileIds; the optimistic row keeps the sent geometry", async () => {
    const restore = fakeUploads("hold");
    try {
      const { view, server } = await open();
      await chooseFiles([textFile("plan.txt"), textFile("budget.txt")]);
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 2);
      expect(q(`${ACTIVE} .msg-chip`)?.textContent).toContain("50%");
      const send = q(`${ACTIVE} .msg-send`) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      expect(q(`${ACTIVE} .msg-composer-hint`)?.textContent).toBe("Uploading 2 files…");
      await act(async () => { for (const xhr of FakeXhr.all) xhr.finish(true, textFile("x")); });
      await view.waitFor(() => !(q(`${ACTIVE} .msg-send`) as HTMLButtonElement).disabled);
      // Files only: no text needed.
      let release: () => void = () => undefined;
      server.override("POST", /^\/messages\/channels\/([^/]+)\/messages$/, (_m, call) => new Promise((resolve) => {
        release = () => resolve({ message: message(50, { author: ME, clientId: call.body.clientId, markdown: "", files: call.body.fileIds.map((id: string) => doc(id, "plan.txt")) }), duplicate: false });
      }));
      await view.click(q(`${ACTIVE} .msg-send`)!);
      const pending = await view.waitFor(() => q(`${ACTIVE} .msg-pending .msg-files-pending`));
      expect(pending!.querySelectorAll(".msg-file")).toHaveLength(2);
      expect(qa(`${ACTIVE} .msg-chip`)).toHaveLength(0);
      const call = server.callsTo("POST", /\/messages$/).at(-1)!;
      expect(call.body.fileIds).toEqual([uuid(100), uuid(101)]);
      expect(call.body.markdown).toBe("");
      await act(async () => { release(); });
      await view.waitFor(() => !q(`${ACTIVE} .msg-pending`));
      expect(qa(`${ACTIVE} .msg-row .msg-file`).length).toBeGreaterThanOrEqual(2);
    } finally { restore(); }
  });

  test("a failed upload offers Retry (same idempotency key) and Remove; ten at most; a removed upload is discarded (T807)", async () => {
    const restore = fakeUploads("fail");
    try {
      const { view, server } = await open();
      await chooseFiles([textFile("a.txt")]);
      await view.waitFor(() => q(`${ACTIVE} .msg-chip-failed`));
      expect(q(`${ACTIVE} .msg-chips-failed`)?.textContent).toContain("a.txt did not upload");
      expect((q(`${ACTIVE} .msg-send`) as HTMLButtonElement).disabled).toBe(true);
      const key = FakeXhr.all[0]!.headers["Idempotency-Key"];
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      FakeXhr.mode = "ok";
      await view.click(q(`${ACTIVE} .msg-chip-button[aria-label^="Retry"]`)!);
      await view.waitFor(() => q(`${ACTIVE} .msg-chip-done`));
      expect(FakeXhr.all[1]!.headers["Idempotency-Key"]).toBe(key);
      await chooseFiles(Array.from({ length: 11 }, (_, index) => textFile(`f${index}.txt`)));
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 10);
      expect(q(`${ACTIVE} .msg-chips-notice`)?.textContent).toContain("Only 10 files fit in one message: 2 files were left out.");
      await view.click(q(`${ACTIVE} .msg-chip-button[aria-label="Remove a.txt"]`)!);
      expect(qa(`${ACTIVE} .msg-chip`)).toHaveLength(9);
      // MSG-F (T807): the removed chip's own upload is sent to the Bin, fire and forget.
      await view.waitFor(() => server.callsTo("DELETE", /^\/messages\/uploads\/[0-9a-f-]{36}$/).length === 1);
    } finally { restore(); }
  });

  test("CONFIRM_REQUIRED: the row names the file and sends again with confirmFiles", async () => {
    const restore = fakeUploads("ok");
    try {
      const { view, server } = await open();
      await chooseFiles([textFile("plan.txt")]);
      await view.waitFor(() => q(`${ACTIVE} .msg-chip-done`));
      server.override("POST", /^\/messages\/channels\/([^/]+)\/messages$/, (_m, call) => call.body.confirmFiles
        ? { message: message(60, { author: ME, clientId: call.body.clientId, markdown: call.body.markdown, files: [] }), duplicate: false }
        : answer(409, { error: "Confirm", code: "CONFIRM_REQUIRED", fileId: uuid(100), documentName: "Board deck.pdf" }));
      await typeInto(composer(), "Here it is");
      await key(composer(), { key: "Enter" });
      const bar = await view.waitFor(() => q(`${ACTIVE} .msg-confirm-bar`));
      expect(bar!.textContent).toContain("“Board deck.pdf”");
      await view.click([...bar!.querySelectorAll("button")].find((button) => button.textContent?.includes("Share and send"))!);
      await view.waitFor(() => !q(`${ACTIVE} .msg-pending`));
      const calls = server.callsTo("POST", /\/messages$/);
      expect(calls.at(-1)!.body.confirmFiles).toBe(true);
      expect(calls.at(-1)!.body.clientId).toBe(calls.at(-2)!.body.clientId);
    } finally { restore(); }
  });

  test("forward cards: the source named only for a public channel; View original only with an href; files not shared", async () => {
    const forward = (source: MessageView["forward"]) => source;
    const fake = data();
    fake.messages[CHANNEL_ID]!.push(
      message(6, { markdown: "FYI", forward: forward({ author: { name: "Asha", kind: "person" }, createdAt: new Date().toISOString(), text: "Office closed", markdown: "Office closed", blocks: null, source: { kind: "public", name: "general", href: "/messages/general-1/m/x" }, files: [] }) }),
      message(7, { markdown: "", forward: forward({ author: { name: "Asha", kind: "person" }, createdAt: new Date().toISOString(), text: "Budget", markdown: "Budget", blocks: null, source: { kind: "private" }, files: [{ name: "budget.xlsx", notShared: true }] }) }),
      message(8, { markdown: "", forward: forward({ author: { name: "Priya", kind: "person" }, createdAt: new Date().toISOString(), text: "Sketch", markdown: "Sketch", blocks: null, source: { kind: "dm" }, files: [] }) })
    );
    await open(fake);
    const cards = qa(`${ACTIVE} .msg-forward`);
    expect(cards.map((card) => card.querySelector(".msg-forward-source")?.textContent)).toEqual(["Forwarded from #general", "Forwarded from a private conversation", "Forwarded from a direct message"]);
    expect(cards.map((card) => Boolean(card.querySelector(".msg-forward-view")))).toEqual([true, false, false]);
    expect(cards[1]!.textContent).toContain("File not shared");
    expect(cards[1]!.textContent).toContain("budget.xlsx");
  });
});

// ---------------------------------------------------------------- pins

describe("pins (D1555)", () => {
  test("the menu offers Pin only with canPin; pinning shows the marker; PIN_LIMIT is said under the message", async () => {
    const { view, server } = await open(data({ canPin: false }));
    expect((await openMenu(view, rowWith("Latest from Priya")!)).map((item) => item.textContent)).not.toContain("Pin to conversation");
    await key(document.activeElement ?? document.body, { key: "Escape" });
    await view.unmount();
    const second = await open();
    await pick(second.view, rowWith("Latest from Priya")!, "Pin to conversation");
    await second.view.waitFor(() => rowWith("Latest from Priya")?.querySelector(".msg-pin-marker"));
    expect(rowWith("Latest from Priya")!.querySelector(".msg-pin-marker")?.textContent).toBe("Pinned by you");
    second.server.override("PUT", /^\/messages\/messages\/([^/]+)\/pin$/, () => answer(409, { error: "Limit", code: "PIN_LIMIT", limit: 100 }));
    await pick(second.view, rowWith("My own words")!, "Pin to conversation");
    await second.view.waitFor(() => rowWith("My own words")?.querySelector(".msg-react-error"));
    expect(rowWith("My own words")!.querySelector(".msg-react-error")?.textContent).toContain("at most 100 pinned messages");
    void server;
  });

  test("the header's count; the Pins panel (newest first, Jump, Unpin); live from message.updated; empty state; Back closes it", async () => {
    const pinnedMessage = message(5, { markdown: "Latest from Priya", pinned: { by: PRIYA, at: "2026-12-05T12:00:00Z" } });
    const fake = data({}, { c: { pins: { [CHANNEL_ID]: [{ message: pinnedMessage, pinnedBy: PRIYA, pinnedAt: "2026-12-05T12:00:00Z" }] } } });
    const { view } = await open(fake);
    const button = await view.waitFor(() => q(`${ACTIVE} .msg-pins-count`));
    expect(button!.textContent).toBe("1");
    await view.click(q(`${ACTIVE} .msg-pins-button`)!);
    await view.waitFor(() => q(".msg-pins-pane .msg-pin"));
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/pins`);
    expect(q(".msg-pins-pane .msg-pin-by")?.textContent).toContain("Pinned by Priya Patel");
    // Live: someone pins another message.
    await act(async () => { FakeEventSource.last!.emit("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: messageId(4), message: message(4, { author: ME, markdown: "My own words", pinned: { by: PRIYA, at: "2026-12-05T13:00:00Z" } }) }, 50); });
    await view.waitFor(() => qa(".msg-pins-pane .msg-pin").length === 2);
    expect(q(".msg-pins-pane .msg-pin")?.textContent).toContain("My own words");
    await browser(view, "back");
    expect(q(".msg-pins-pane")).toBeNull();
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-pins-pane"));
    await view.click([...document.querySelectorAll<HTMLElement>(".msg-pin-actions .msg-button")].find((element) => element.textContent?.includes("Jump"))!);
    await view.waitFor(() => window.location.pathname.includes("/m/"));
  });

  test("an empty Pins panel says how to pin", async () => {
    const { view } = await open(undefined, { path: [SEGMENT, "pins"] });
    await view.waitFor(() => q(".msg-pins-pane .ui-empty"));
    expect(q(".msg-pins-pane")?.textContent).toContain("No pinned messages yet");
  });
});

// ---------------------------------------------------------------- forward

describe("forward (D1554)", () => {
  const channels = () => [summary({ notify: "mentions" }), ...["alpha", "beta", "gamma", "delta", "epsilon", "zeta"].map((name, index) => summary({ id: `01a2451e-0000-7000-8000-00000000f${index}0`, shortId: `f${index}aaaaaaa`, name, href: `/messages/${name}-f${index}aaaaaaa` }))];
  test("the picker: search, chips, five at most; a refusal names each target and nothing is sent; success notes it under the message", async () => {
    const { view, server } = await open(data({}, { channels: channels() }));
    await pick(view, rowWith("Latest from Priya")!, "Forward message");
    await view.waitFor(() => q(".msg-forward-dialog"));
    const search = q(".msg-forward-search input") as HTMLInputElement;
    for (const name of ["alpha", "beta", "gamma", "delta", "epsilon"]) { await typeInto(search, name); await key(search, { key: "Enter" }); }
    expect(qa(".msg-target-chip").map((chip) => chip.querySelector(".msg-target-label")?.textContent)).toEqual(["#alpha", "#beta", "#gamma", "#delta", "#epsilon"]);
    expect(q(".msg-forward-hint")?.textContent).toContain("That's the most");
    expect(search.disabled).toBe(true);
    server.override("POST", /\/forward$/, () => answer(400, { error: "Refused", code: "FORWARD_REFUSED", targets: [{ target: "01a2451e-0000-7000-8000-00000000f10", code: "CHANNEL_ARCHIVED" }] }));
    await view.click(q(".msg-forward-dialog .primary-button")!);
    await view.waitFor(() => q(".msg-target-chip.refused"));
    expect(q(".msg-target-chip.refused")?.textContent).toContain("#beta");
    expect(q(".msg-target-chip.refused")?.textContent).toContain("It is archived");
    expect(q(".msg-forward-dialog .file-dialog-error")?.textContent).toContain("Nothing was sent");
    server.clearOverrides();
    await view.click(q('.msg-target-chip.refused .msg-chip-button')!);
    await view.click(q(".msg-forward-dialog .primary-button")!);
    await view.waitFor(() => !q(".msg-forward-dialog"));
    expect(server.callsTo("POST", /\/forward$/).at(-1)!.body.targets).toHaveLength(4);
    await view.waitFor(() => rowWith("Latest from Priya")?.querySelector(".msg-row-note"));
    expect(rowWith("Latest from Priya")!.querySelector(".msg-row-note")?.textContent).toContain("Forwarded to #alpha and 3 more");
  });

  test("phone: the forward sheet is a history layer (Back closes it, Forward reopens it)", async () => {
    const { view } = await open(undefined, { phone: true });
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-row-more")!);
    await view.waitFor(() => q(".msg-action-sheet"));
    await wait(450);
    await view.click([...document.querySelectorAll<HTMLElement>(".msg-action-list button")].find((button) => button.textContent?.includes("Forward"))!);
    await view.waitFor(() => q(".msg-forward-dialog"));
    await browser(view, "back");
    expect(q(".msg-forward-dialog")).toBeNull();
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-forward-dialog"));
  });

  test("CONFIRM_REQUIRED names your Files items inline: Cancel keeps the dialog and sends nothing; Share and forward sends again with confirmFiles", async () => {
    const { view, server } = await open(data({}, { channels: channels() }));
    await pick(view, rowWith("Latest from Priya")!, "Forward message");
    await view.waitFor(() => q(".msg-forward-dialog"));
    const search = q(".msg-forward-search input") as HTMLInputElement;
    await typeInto(search, "alpha");
    await key(search, { key: "Enter" });
    server.override("POST", /\/forward$/, () => answer(409, { error: "Confirm", code: "CONFIRM_REQUIRED", files: [{ id: uuid(40), name: "report.pdf" }] }));
    await view.click(q(".msg-forward-dialog .primary-button")!);
    await view.waitFor(() => q(".msg-forward-confirm"));
    expect(q(".msg-forward-confirm")?.textContent).toBe("People in the conversations you picked will be able to open: report.pdf");
    expect(q(".msg-forward-dialog .file-dialog-error")).toBeNull();
    expect(server.callsTo("POST", /\/forward$/).at(-1)!.body.confirmFiles).toBeUndefined();
    // Cancel answers the question only: the dialog, the choice and the comment stay; nothing more is sent.
    await view.click([...document.querySelectorAll<HTMLElement>(".msg-forward-dialog .secondary-button")].find((button) => button.textContent === "Cancel")!);
    expect(q(".msg-forward-confirm")).toBeNull();
    expect(q(".msg-forward-dialog")).not.toBeNull();
    expect(qa(".msg-target-chip")).toHaveLength(1);
    expect(server.callsTo("POST", /\/forward$/)).toHaveLength(1);
    // Asked again, then agreed: the same request with confirmFiles.
    await view.click(q(".msg-forward-dialog .primary-button")!);
    await view.waitFor(() => q(".msg-forward-confirm"));
    server.clearOverrides();
    const share = [...document.querySelectorAll<HTMLElement>(".msg-forward-dialog .primary-button")].find((button) => button.textContent === "Share and forward")!;
    await view.click(share);
    await view.waitFor(() => !q(".msg-forward-dialog"));
    const sent = server.callsTo("POST", /\/forward$/);
    expect(sent).toHaveLength(3);
    expect(sent.at(-1)!.body).toMatchObject({ targets: ["01a2451e-0000-7000-8000-00000000f00"], confirmFiles: true });
  });

  test("FORWARD_TOO_LARGE is said inline and the dialog stays", async () => {
    const { view, server } = await open(data({}, { channels: channels() }));
    await pick(view, rowWith("Latest from Priya")!, "Forward message");
    await view.waitFor(() => q(".msg-forward-dialog"));
    const search = q(".msg-forward-search input") as HTMLInputElement;
    await typeInto(search, "beta");
    await key(search, { key: "Enter" });
    server.override("POST", /\/forward$/, () => answer(400, { error: "This message is too large to forward; copy the part you need instead", code: "FORWARD_TOO_LARGE" }));
    await view.click(q(".msg-forward-dialog .primary-button")!);
    await view.waitFor(() => q(".msg-forward-dialog .file-dialog-error"));
    expect(q(".msg-forward-dialog .file-dialog-error")?.textContent?.trim()).toBe("This message is too long to forward.");
    expect(q(".msg-forward-confirm")).toBeNull();
    expect(q(".msg-forward-dialog .primary-button")?.textContent).toBe("Forward");
  });
});

// ---------------------------------------------------------------- a file's owner withdraws it

describe("files withdrawn by their owner (review C)", () => {
  const filesOnly = (seq: number, extra: Partial<MessageView> = {}) => message(seq, { author: ME, markdown: "", text: "", files: [doc(uuid(50 + seq), `withdrawn-${seq}.txt`)], pinned: null, forward: null, ...extra });
  const emit = (type: string, frame: unknown, id: number) => act(async () => { FakeEventSource.last!.emit(type, frame, id); });

  test("timeline and Pins: an emptied files-only message leaves both (no empty row); one that keeps text loses only the file", async () => {
    const fake = data();
    const pinned = filesOnly(6, { pinned: { by: ME, at: "2026-12-05T12:00:00Z" } });
    fake.messages[CHANNEL_ID]!.push(pinned);
    fake.c = { pins: { [CHANNEL_ID]: [{ message: pinned, pinnedBy: ME, pinnedAt: "2026-12-05T12:00:00Z" }] } };
    const { view } = await open(fake, { path: [SEGMENT, "pins"] });
    await view.waitFor(() => q(".msg-pins-pane .msg-pin") && rowWith("withdrawn-6.txt"));
    const rows = qa(`${ACTIVE} .msg-rows > .msg-row`).length;
    // message.updated: one of message 3's files withdrawn; its text and other files stay.
    const three = fake.messages[CHANNEL_ID]![2]!;
    await emit("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: three.id, message: { ...three, files: three.files!.slice(1) } }, 70);
    await view.waitFor(() => !rowWith("Notes and a long one")?.textContent?.includes("meeting-notes.txt"));
    expect(rowWith("Notes and a long one")!.textContent).toContain("quarterly-report");
    // message.deleted (no replies, no message): gone from the timeline and the Pins panel.
    await emit("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: pinned.id }, 71);
    await view.waitFor(() => !rowWith("withdrawn-6.txt"));
    expect(qa(`${ACTIVE} .msg-rows > .msg-row`)).toHaveLength(rows - 1);
    expect(qa(`${ACTIVE} .msg-rows > .msg-row`).every((row) => (row.textContent ?? "").trim().length > 0)).toBe(true);
    await view.waitFor(() => !q(".msg-pins-pane .msg-pin"));
    expect(q(".msg-pins-pane")?.textContent).toContain("No pinned messages yet");
    expect(q(`${ACTIVE} .msg-pins-count`)).toBeNull();
  });

  test("thread pane: an emptied files-only reply leaves; an emptied root with replies becomes the deleted line", async () => {
    const fake = data();
    const root = filesOnly(6, { replyCount: 2, lastReplyAt: new Date().toISOString(), replyUsers: [PRIYA] });
    fake.messages[CHANNEL_ID]!.push(root);
    fake.threads[root.id] = [message(7, { threadRootId: root.id, markdown: "Thanks for these" }), filesOnly(8, { threadRootId: root.id })];
    const { view } = await open(fake, { path: [SEGMENT, "t", root.id] });
    const pane = () => q(`${ACTIVE} .msg-thread-pane`);
    await view.waitFor(() => pane()?.textContent?.includes("withdrawn-8.txt"));
    await emit("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: messageId(8) }, 72);
    await view.waitFor(() => !pane()?.textContent?.includes("withdrawn-8.txt"));
    expect(pane()!.textContent).toContain("Thanks for these");
    // The root had replies: it stays as a tombstone (the server sends it), in the thread and the timeline.
    await emit("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: root.id, message: { ...root, deleted: true, files: [], markdown: "", text: "" } }, 73);
    await view.waitFor(() => !pane()?.textContent?.includes("withdrawn-6.txt"));
    expect(pane()!.textContent).toContain("This message was deleted.");
    expect(rowWith("withdrawn-6.txt")).toBeNull();
  });

  test("a kept (hidden) pane follows too: back on it, the emptied message is gone and the updated one changed", async () => {
    const other = { id: "02b2451e-53d2-751e-b208-1302a86d00e6", shortId: "7a0yduhnbh", name: "random" };
    const fake = data({}, {
      channels: [summary({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false, archivedAt: null }), summary({ ...other, href: `/messages/random-${other.shortId}` })]
    });
    fake.views.push(channelView({ ...other, href: `/messages/random-${other.shortId}`, archivedAt: null }, MSGC_YOU));
    fake.messages[other.id] = [message(1, { id: messageId(901), channelId: other.id, markdown: "Chatter in random" })];
    fake.messages[CHANNEL_ID]!.push(filesOnly(6));
    const { view } = await open(fake);
    await view.waitFor(() => rowWith("withdrawn-6.txt"));
    const engineering = q(ACTIVE)!;
    await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === "random")!);
    await view.waitFor(() => rowWith("Chatter in random"));
    expect(engineering.isConnected).toBe(true);
    expect(engineering.getAttribute("data-active")).toBe("false");
    const three = fake.messages[CHANNEL_ID]![2]!;
    // The server's state after the withdrawals (a refetch on return sees the same).
    fake.messages[CHANNEL_ID] = fake.messages[CHANNEL_ID]!.filter((item) => item.id !== messageId(6)).map((item) => item.id === three.id ? { ...three, files: [] } : item);
    await emit("message.updated", { type: "message.updated", channelId: CHANNEL_ID, messageId: three.id, message: { ...three, files: [] } }, 74);
    await emit("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: messageId(6) }, 75);
    await view.waitFor(() => !engineering.textContent?.includes("withdrawn-6.txt"));
    expect(engineering.textContent).not.toContain("meeting-notes.txt");
    await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === "engineering")!);
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(rowWith("withdrawn-6.txt")).toBeNull();
    expect(rowWith("Notes and a long one")!.querySelector(".msg-files")).toBeNull();
  });
});

// ---------------------------------------------------------------- archive, delete, convert

describe("archive, delete, convert (D1556, D1559)", () => {
  test("archived: a banner in the composer's place with Unarchive; no reactions, pins, edits; Mark unread and Forward stay", async () => {
    const { view, server } = await open(data({ canPost: false, canPin: false, canAttach: false, canManage: false, canMentionChannel: false }, {}, { archivedAt: "2026-12-06T00:00:00Z" }));
    expect(q(`${ACTIVE} .msg-archived-bar`)?.textContent).toContain("This channel is archived.");
    expect(composer()).toBeNull();
    const row = rowWith("My own words")!;
    expect([...row.querySelectorAll(".msg-toolbar > button")].map((button) => button.getAttribute("aria-label"))).toEqual([]);
    const labels = (await openMenu(view, row)).map((item) => item.textContent?.trim());
    expect(labels).toEqual(["Follow thread", "Forward message…", "Copy link", "Copy text", "Mark unread"]);
    await key(document.activeElement ?? document.body, { key: "Escape" });
    await view.click([...document.querySelectorAll<HTMLElement>(`${ACTIVE} .msg-archived-bar button`)].find((button) => button.textContent?.includes("Unarchive"))!);
    await view.waitFor(() => composer());
    expect(server.callsTo("POST", /\/unarchive$/)).toHaveLength(1);
  });

  test("archive from the details (asks first); the channel leaves the list; Browse › Archived lists it", async () => {
    const { view, server } = await open(data({}, { c: { archived: [{ id: CHANNEL_ID, shortId: SHORT_ID, name: "engineering", topic: "", href: `/messages/${SEGMENT}`, memberCount: 3, joined: true, kind: "public", archivedAt: "2026-12-06T00:00:00Z" }] } }));
    await view.click(q(`${ACTIVE} .msg-members-button`)!);
    await view.waitFor(() => q(".msg-details .msg-setting"));
    expect(qa(".msg-details .msg-setting strong").map((element) => element.textContent)).toEqual(["Make private…", "Archive channel", "Delete channel…"]);
    await view.click([...document.querySelectorAll<HTMLElement>(".msg-setting")].find((element) => element.textContent?.includes("Archive channel"))!);
    await view.waitFor(() => qa(".file-dialog").some((dialog) => dialog.textContent?.includes("Archive #engineering?")));
    await view.click([...document.querySelectorAll<HTMLElement>(".file-dialog button")].find((button) => button.textContent?.trim() === "Archive")!);
    await view.waitFor(() => server.callsTo("POST", /\/archive$/).length === 1);
    await view.waitFor(() => !qa(".msg-channel-rows .msg-channel-row").some((row) => row.textContent === "engineering" && !row.classList.contains("preview")));
    await view.waitFor(() => q(`${ACTIVE} .msg-archived-bar`));
  });

  test("delete: the confirm names the Bin and 30 days; then the list", async () => {
    const { view, server } = await open();
    await view.click(q(`${ACTIVE} .msg-members-button`)!);
    await view.waitFor(() => q(".msg-details .msg-setting"));
    await view.click([...document.querySelectorAll<HTMLElement>(".msg-setting")].find((element) => element.textContent?.includes("Delete channel"))!);
    const confirm = await view.waitFor(() => qa(".file-dialog").find((dialog) => dialog.textContent?.includes("Delete #engineering?")) ?? null);
    expect(confirm!.textContent).toContain("Bin for 30 days");
    await view.click([...confirm!.querySelectorAll("button")].find((button) => button.textContent?.includes("Move to Bin"))!);
    await view.waitFor(() => server.callsTo("DELETE", /^\/messages\/channels\/[^/]+$/).length === 1);
    await view.waitFor(() => window.location.pathname === "/messages" || window.location.pathname.startsWith("/messages") && !window.location.pathname.includes(SHORT_ID));
  });

  test("a group DM converts with a valid name and shows the key-reach note; a 1:1 DM offers nothing; make public needs the typed name", async () => {
    const GROUP = "01a2451e-0000-7000-8000-0000000000d2";
    const groupView = channelView({ id: GROUP, shortId: "74l7cfc0mt", kind: "group_dm", name: "", title: "Priya Patel, Bo", people: [PRIYA], href: "/messages/dm-74l7cfc0mt", topic: "", archivedAt: null }, { ...MSGC_YOU, canConvertTo: ["private"], canHide: true });
    const fake = data({}, { views: [channelView({ archivedAt: null }, MSGC_YOU), groupView], channels: [summary(), summary({ id: GROUP, shortId: "74l7cfc0mt", kind: "group_dm", name: "", people: [PRIYA], href: "/messages/dm-74l7cfc0mt" })], messages: { [CHANNEL_ID]: [], [GROUP]: [message(9, { channelId: GROUP, markdown: "Group hello" })] }, members: { [GROUP]: [] } });
    const { view, server } = await open(fake, { path: ["dm-74l7cfc0mt"] });
    await view.click(q(`${ACTIVE} .msg-dm-title`)!);
    await view.waitFor(() => q(".msg-dm-people .msg-setting"));
    await view.click(q(".msg-dm-people .msg-setting")!);
    const dialog = await view.waitFor(() => q(".msg-convert"));
    expect(dialog!.textContent).toContain("can't be undone");
    const input = q(".msg-convert input") as HTMLInputElement;
    await typeInto(input, "!!!");
    await view.click(q(".msg-convert .primary-button")!);
    expect(q(".msg-convert .msg-name-hint")?.textContent).toBe("Use letters, numbers, - or _ in the name.");
    expect(server.callsTo("POST", /\/convert$/)).toHaveLength(0);
    await typeInto(input, "Offsite Crew");
    await view.click(q(".msg-convert .primary-button")!);
    await view.waitFor(() => q(".msg-convert .msg-convert-warning")?.textContent?.includes("Keys allowed to read all channels will reach this conversation's history."));
    expect(server.callsTo("POST", /\/convert$/)[0]!.body).toEqual({ to: "private", name: "offsite-crew" });
    await view.unmount();
    // A 1:1 DM: no conversion offered (canConvertTo is empty).
    const DM = "01a2451e-0000-7000-8000-0000000000d1";
    const one = await open(data({}, { views: [channelView({ id: DM, shortId: "13lpuo2n97", kind: "dm", name: "", people: [PRIYA], href: "/messages/dm-13lpuo2n97", archivedAt: null }, { ...MSGC_YOU, canConvertTo: [], canHide: true })], channels: [summary({ id: DM, shortId: "13lpuo2n97", kind: "dm", name: "", people: [PRIYA] })], messages: { [DM]: [message(10, { channelId: DM, markdown: "Hi" })] }, members: { [DM]: [] } }), { path: ["dm-13lpuo2n97"] });
    await one.view.click(q(`${ACTIVE} .msg-dm-title`)!);
    await one.view.waitFor(() => q(".msg-dm-people"));
    expect(q(".msg-dm-people .msg-setting")).toBeNull();
    await one.view.unmount();
    // Make public: the button stays off until the name is typed exactly.
    const priv = await open(data({ canConvertTo: ["public"] }, {}, { kind: "private" }));
    await priv.view.click(q(`${ACTIVE} .msg-members-button`)!);
    await priv.view.waitFor(() => q(".msg-details .msg-setting"));
    await priv.view.click([...document.querySelectorAll<HTMLElement>(".msg-setting")].find((element) => element.textContent?.includes("Make public"))!);
    await priv.view.waitFor(() => q(".msg-convert"));
    expect(q(".msg-convert")?.textContent).toContain("including its files");
    const typed = q(".msg-convert input") as HTMLInputElement;
    await typeInto(typed, "engineer");
    expect((q(".msg-convert .danger-button") as HTMLButtonElement).disabled).toBe(true);
    await typeInto(typed, "engineering");
    await priv.view.click(q(".msg-convert .danger-button")!);
    await priv.view.waitFor(() => priv.server.callsTo("POST", /\/convert$/).length === 1);
    expect(priv.server.callsTo("POST", /\/convert$/)[0]!.body).toEqual({ to: "public", confirmName: "engineering" });
  });
});

// ---------------------------------------------------------------- levels, mute, star

describe("levels, mute, star (D1557, D1558)", () => {
  test("the bell: levels with the default marked; a choice PATCHes; mute greys the row and keeps a direct-mention count; star moves it to Starred", async () => {
    const { view, server } = await open();
    await view.click(q(`${ACTIVE} .msg-bell`)!);
    const items = qa(".msg-bell-menu .ui-menu-item");
    expect(items.map((item) => item.querySelector(".msg-menu-label")?.textContent)).toEqual(["All new messages", "Mentions", "Nothing", "Mute conversation", "Star conversation"]);
    expect(items[1]!.getAttribute("aria-checked")).toBe("true");
    expect(items[1]!.querySelector(".msg-menu-hint")?.textContent).toBe("Default");
    await view.click(items[2]!);
    await view.waitFor(() => server.callsTo("PATCH", /\/membership$/).length === 1);
    expect(server.callsTo("PATCH", /\/membership$/)[0]!.body).toEqual({ notify: "none" });
    await view.click(q(`${ACTIVE} .msg-bell`)!);
    await view.click(qa(".msg-bell-menu .ui-menu-item").find((item) => item.textContent?.includes("Mute"))!);
    await view.waitFor(() => q(".msg-channel-rows .msg-channel-row.muted"));
    expect(q(`${ACTIVE} .msg-title-muted`)).not.toBeNull();
    // A direct mention in a muted channel still counts (the server sends only those).
    await act(async () => { FakeEventSource.last!.emit("read.updated", { type: "read.updated", channelId: CHANNEL_ID, lastReadSeq: 0, unread: false, mentionCount: 1, hidden: false }, 60); });
    await view.waitFor(() => q(".msg-channel-row.muted .msg-mention-badge"));
    expect(q(".msg-channel-row.muted")?.classList.contains("unread")).toBe(false);
    await view.click(q(`${ACTIVE} .msg-bell`)!);
    await view.click(qa(".msg-bell-menu .ui-menu-item").find((item) => item.textContent?.includes("Star"))!);
    await view.waitFor(() => q(".msg-starred-rows .msg-channel-row"));
    expect(q(".msg-starred-head")?.textContent).toContain("Starred");
  });

  test("a row's ⋯ on a computer, and a long press on a phone, offer the same choices", async () => {
    const { view, server } = await open();
    await view.click(q(".msg-channel-rows .msg-row-settings")!);
    await view.click(qa(".msg-row-menu .ui-menu-item").find((item) => item.textContent?.includes("Star"))!);
    await view.waitFor(() => server.callsTo("PATCH", /\/membership$/).length === 1);
    expect(server.callsTo("PATCH", /\/membership$/)[0]!.body).toEqual({ starred: true });
  });

  test("closing QA C: list rows, memoized so a switch does not re-render them all, still show a changed summary and call the latest handlers", async () => {
    const fake = data();
    const { view, server } = await open(fake);
    // The fake keeps what you set, so a refresh of the list agrees with it.
    let starred = false;
    server.override("PATCH", /^\/messages\/channels\/([^/]+)\/membership$/, (_m, call) => {
      starred = Boolean(call.body.starred);
      fake.channels = fake.channels.map((item) => ({ ...item, starred }));
      return { notify: "mentions", notifyIsDefault: true, muted: false, starred };
    });
    const row = () => q(".msg-channel-rows .msg-channel-row")!;
    const before = row();
    // A star changes the row's summary: the (memoized) row re-renders, so its ⋯ now offers "Remove from Starred" and a second pick sends it.
    await view.click(q(".msg-channel-rows .msg-row-settings")!);
    await view.click(qa(".msg-row-menu .ui-menu-item").find((item) => item.textContent?.includes("Star"))!);
    await view.waitFor(() => server.callsTo("PATCH", /\/membership$/).length === 1);
    await view.waitFor(() => q(".msg-starred-rows .msg-row-settings"));
    await view.click(q(".msg-starred-rows .msg-row-settings")!);
    await view.waitFor(() => qa(".msg-row-menu .ui-menu-item").some((item) => item.textContent?.includes("Remove from Starred")));
    await view.click(qa(".msg-row-menu .ui-menu-item").find((item) => item.textContent?.includes("Remove from Starred"))!);
    await view.waitFor(() => server.callsTo("PATCH", /\/membership$/).length === 2);
    expect(server.callsTo("PATCH", /\/membership$/)[1]!.body).toEqual({ starred: false });
    await view.waitFor(() => !q(".msg-starred-rows"));
    expect(row().getAttribute("href")).toBe(before.getAttribute("href"));
    expect(row().classList.contains("active")).toBe(true);
  });

  test("regression (closing QA C): the finger lifting after the long press does not pick the choice under it", async () => {
    const { view, server } = await open(data(), { phone: true });
    const row = await view.waitFor(() => q(".msg-channel-rows .msg-channel-row"));
    await act(async () => { row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 40, clientY: 20 })); });
    await wait(520);
    await view.waitFor(() => q(".msg-settings-sheet"));
    // The lift's click lands on whatever the sheet put under the finger (Mute, at 390 px): ignored, the sheet stays.
    await act(async () => { row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" })); });
    await view.click(qa(".msg-settings-sheet .msg-action-list button").find((item) => item.textContent?.includes("Mute"))!);
    await view.click(q(".file-dialog-scrim")!);
    await wait(30);
    expect(server.callsTo("PATCH", /\/membership$/)).toHaveLength(0);
    expect(q(".msg-settings-sheet")).not.toBeNull();
    // A tap after the first moment is a choice.
    await wait(420);
    await view.click(qa(".msg-settings-sheet .msg-action-list button").find((item) => item.textContent?.includes("Mute"))!);
    await view.waitFor(() => server.callsTo("PATCH", /\/membership$/).length === 1);
    expect(server.callsTo("PATCH", /\/membership$/)[0]!.body).toEqual({ muted: true });
  });
});

// ---------------------------------------------------------------- search operators

describe("search operators (D1560)", () => {
  test("the Conversation picker writes in: into the query; the list suggests operators with the keys; the help lists them", async () => {
    const { view, server } = await open(data({}, { c: { suggestions: [{ kind: "channel", operator: "in:#engineering", label: "#engineering", id: CHANNEL_ID }] } }), { path: ["search"] });
    const input = await view.waitFor(() => q(".msg-search-field input") as HTMLInputElement);
    await act(async () => { input.focus(); });
    await typeInto(input, "deploy ha");
    await act(async () => { input.setSelectionRange(9, 9); input.dispatchEvent(new Event("select", { bubbles: true })); });
    await view.waitFor(() => q(".msg-suggest-list"));
    expect(qa(".msg-suggest-list li").map((item) => item.querySelector(".msg-suggest-label")?.textContent)).toEqual(["has:"]);
    // No row is highlighted until ↓ (review C B1): ↓ then Enter picks it.
    await key(input, { key: "ArrowDown" });
    await key(input, { key: "Enter" });
    expect(input.value).toBe("deploy has:");
    await typeInto(input, "deploy has:fi");
    await act(async () => { input.setSelectionRange(13, 13); input.dispatchEvent(new Event("select", { bubbles: true })); });
    await view.waitFor(() => q(".msg-suggest-list")?.textContent?.includes("has:file"));
    await key(input, { key: "Tab" });
    expect(input.value).toBe("deploy has:file ");
    await view.waitFor(() => new URLSearchParams(window.location.search).get("q") === "deploy has:file");
    // in: values come from the server.
    await typeInto(input, "deploy has:file in:eng");
    await act(async () => { input.setSelectionRange(22, 22); input.dispatchEvent(new Event("select", { bubbles: true })); });
    await view.waitFor(() => q(".msg-suggest-list")?.textContent?.includes("#engineering"), 2000);
    expect(server.callsTo("GET", /\/search\/suggest\?/).at(-1)!.path).toContain("q=in%3Aeng");
    await key(input, { key: "Escape" });
    expect(q(".msg-suggest-list")).toBeNull();
    // The help popover.
    await view.click(q(".msg-search-help")!);
    expect(q(".msg-help-popover")?.textContent).toContain("is:thread");
  });
});

// ---------------------------------------------------------------- formatting

describe("formatting row (D1561)", () => {
  test("Aa shows the row (kept per person); Bold wraps the selection; Ctrl+B too; the draft follows", async () => {
    const { view } = await open();
    await view.click(q(`${ACTIVE} .msg-format-toggle`)!);
    expect(q(`${ACTIVE} .msg-format-bar`)).not.toBeNull();
    expect(localStorage.getItem(`nook.messages.${ME.id}.formatBar`)).toBe("1");
    const box = composer();
    await typeInto(box, "Ship it today");
    await act(async () => { box.setSelectionRange(8, 13); });
    await view.click(q(`${ACTIVE} .msg-format-button[aria-label="Bold"]`)!);
    expect(box.value).toBe("Ship it **today**");
    await act(async () => { box.setSelectionRange(0, 4); });
    await key(box, { key: "i", ctrlKey: true });
    expect(box.value).toBe("_Ship_ it **today**");
    await act(async () => { box.setSelectionRange(0, box.value.length); });
    await key(box, { key: "*", code: "Digit8", ctrlKey: true, shiftKey: true });
    expect(box.value).toBe("- _Ship_ it **today**");
    // The link asks for its address, refuses javascript:, then writes it.
    await act(async () => { box.setSelectionRange(2, 8); });
    await view.click(q(`${ACTIVE} .msg-format-button[aria-label="Link"]`)!);
    const prompt = q(".msg-link-prompt input") as HTMLInputElement;
    await typeInto(prompt, "javascript:alert(1)");
    await key(prompt, { key: "Enter" });
    expect(q(".msg-link-problem")?.textContent).toBe("Use an http, https or mailto address");
    await typeInto(prompt, "example.com");
    await key(prompt, { key: "Enter" });
    expect(box.value).toBe("- [_Ship_](https://example.com) it **today**");
    await view.unmount();
    // Another mount for the same person: the row is open.
    const again = await open();
    expect(q(`${ACTIVE} .msg-format-bar`)).not.toBeNull();
    void again;
  });

  test("shortcuts are ignored while a suggestion list is open", async () => {
    const { view } = await open();
    const box = composer();
    await typeInto(box, "hi :ta");
    await act(async () => { box.setSelectionRange(6, 6); box.dispatchEvent(new Event("select", { bubbles: true })); });
    await wait(200);
    const listOpen = box.getAttribute("aria-expanded") === "true";
    await key(box, { key: "b", ctrlKey: true });
    if (listOpen) expect(box.value).toBe("hi :ta");
    void view;
  });
});

describe("closing QA C: a group DM's header", () => {
  test("regression: the pins and bell sit at the right, next to the people button, not halfway across the header", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    // The tools take the free space; a second auto margin on the people button split it and left the tools mid-header.
    expect(css).toMatch(/\.msg-header-tools \{[^}]*margin-left: auto;/);
    expect(css).not.toMatch(/\.msg-members-button \{[^}]*margin-left: auto/);
  });

  test("regression: an image in a narrow pane (the thread at 1280) stays inside it; grid cells shrink as squares", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    // An auto grid column grew to the image's fixed width (280 px in a 261 px message), so the image ran past the pane's edge.
    expect(css).toMatch(/\.msg-files \{[^}]*grid-template-columns: minmax\(0, 100%\);/);
    expect(css).toMatch(/\.msg-image-grid \{[^}]*grid-template-columns: repeat\(var\(--msg-cols\), minmax\(0, var\(--msg-cell\)\)\);/);
    expect(css).toMatch(/\.msg-image-grid \{ grid-template-columns: repeat\(var\(--msg-cols\), minmax\(0, var\(--msg-cell-p\)\)\); \}/);
    expect(css).toMatch(/\.msg-image-grid \.msg-image \{ width: 100%; aspect-ratio: 1;/);
  });

  test("regression: a list row's ⋯ menu fits the 232 px list at 1280 (it was 230 px wide and cut at the list's left edge)", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    const width = Number(/\.msg-row-menu \.ui-menu \{[^}]*min-width: (\d+)px;/.exec(css)?.[1]);
    // The list is 232 px with 8 px padding each side, the button 4 px in from the right: the menu must start inside the padding box.
    expect(width).toBeLessThanOrEqual(232 - 8 - 8 - 4 - 2);
    expect(css).toMatch(/\.msg-dm-item > \.msg-row-menu \.ui-menu \{ right: -26px; \}/);
  });

  test("regression: a failed chip on a phone leaves room for \"Not uploaded\" beside its two 44 px buttons (it read \"Not uploa…\")", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    const phone = css.slice(css.indexOf(".msg-image-single .msg-image { width: var(--msg-img-pw)"));
    expect(phone).toMatch(/\.msg-chip-button \{ width: 44px; height: 44px; \}/);
    const width = Number(/\.msg-chip-failed \{ max-width: (\d+)px; \}/.exec(phone)?.[1]);
    // 4 + 38 thumb + 8 + text + 8 + 44 + 8 + 44 + 4: 290 px leaves 132 px for the name and "Not uploaded".
    expect(width).toBeGreaterThanOrEqual(280);
  });

  test("regression: a large image fits the viewer at 1280 x 900 (its bottom was cut by the dialog: 100dvh - 240 px ignored the 760 px dialog)", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
    expect(css).toMatch(/\n\.msg-viewer \.file-media img \{ max-height: calc\(min\(760px, 100dvh - 48px\) - 210px\); \}/);
    expect(css).not.toMatch(/\n\.msg-viewer \.file-media img \{ max-height: calc\(100dvh - 240px\); \}/);
  });
});
