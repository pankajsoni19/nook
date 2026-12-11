import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom, render } from "./support/dom";
import { emulate, fakeServer, mountMessages, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou, MessageFile, MessageView } from "../shared/messages";
import { FILE_KINDS } from "../shared/fileKinds";
import { FileKindIcon } from "../src/ui/FileKindIcon";

/**
 * Messages MSG-H (D1610, D1611): images keep showing the image; every other file shows its kind's icon,
 * named for screen readers (kind, then the file name once): timeline rows, composer chips, search hits,
 * forwarded files; "File not shared" keeps its own look.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const YOU: Partial<ChannelYou> = { notify: "mentions", notifyIsDefault: true, muted: false, starred: false, canAttach: true, canPin: true, canArchive: true, canDelete: true, canConvertTo: ["private"] };
const uuid = (n: number) => `00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
const file = (n: number, name: string, mime: string, previewKind: MessageFile["previewKind"] = "none", size = 2048): MessageFile =>
  ({ id: uuid(n), removed: false, name, mime, size, previewKind, width: previewKind === "image" ? 800 : null, height: previewKind === "image" ? 600 : null, url: `/api/files/${uuid(n)}/content?disposition=inline`, downloadUrl: `/api/files/${uuid(n)}/content` });

/** The accessible names a file row's icon gives (kind), in order. */
const iconNames = (scope: ParentNode) => [...scope.querySelectorAll(".msg-file .msg-file-icon svg")].map((svg) => svg.getAttribute("aria-label"));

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

async function open(fake: FakeData, options: { path?: string[]; search?: string } = {}) {
  emulate({});
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path: options.path ?? [SEGMENT], search: options.search });
  await view.waitFor(() => rowWith("Latest from Priya") || q(".msg-search-field"));
  return { view, server };
}

describe("FileKindIcon (D1611)", () => {
  test("each kind is named; an unknown kind draws the generic file, read as File", async () => {
    const view = await render(<div>{[...FILE_KINDS, "made-up"].map((kind) => <FileKindIcon key={kind} kind={kind} />)}</div>);
    const svgs = [...view.container.querySelectorAll("svg")];
    expect(svgs.map((svg) => svg.getAttribute("aria-label"))).toEqual(["PDF", "Document", "Text", "Spreadsheet", "Presentation", "Archive", "Audio", "Video", "Code", "Image", "File", "File"]);
    expect(svgs.every((svg) => svg.getAttribute("role") === "img" && svg.getAttribute("aria-hidden") !== "true")).toBe(true);
    expect(svgs.at(-1)!.getAttribute("data-file-kind")).toBe("other");
    // One icon per kind (other and the unknown share the generic one).
    expect(new Set(svgs.slice(0, 11).map((svg) => svg.getAttribute("class"))).size).toBe(11);
    expect(svgs.at(-1)!.getAttribute("class")).toBe(svgs.at(-2)!.getAttribute("class"));
  });
});

describe("files in the timeline (MSG-H)", () => {
  test("an image stays an image; each other file shows its kind's named icon, then its name once", async () => {
    await open(data([message(1, { markdown: "Everything for the review", files: [
      file(1, "harbour.png", "image/png", "image"),
      file(2, "q3-report.pdf", "application/pdf", "pdf"),
      file(3, "proposal.docx", "application/octet-stream"),
      file(4, "budget.csv", "text/plain; charset=utf-8", "text"),
      file(5, "deck.pptx", "application/octet-stream"),
      file(6, "export.zip", "application/octet-stream"),
      file(7, "theme.mp3", "audio/mpeg", "audio"),
      file(8, "demo.mp4", "video/mp4", "video"),
      file(9, "server.ts", "application/octet-stream"),
      file(10, "invoice.pdf.exe", "application/octet-stream"),
      file(11, "README", "application/octet-stream")
    ] })]));
    const row = rowWith("Everything for the review")!;
    expect(row.querySelectorAll(".msg-image img")).toHaveLength(1);
    expect(row.querySelector(".msg-image")?.getAttribute("aria-label")).toBe("Open harbour.png, 2 KB");
    expect(iconNames(row)).toEqual(["PDF", "Document", "Spreadsheet", "Presentation", "Archive", "Audio", "Video", "Code", "File", "File"]);
    // The icon's box is the one the generic icon had (no aria-hidden now: the svg carries the kind).
    const first = row.querySelector(".msg-file")!;
    expect(first.querySelector(".msg-file-icon")!.children).toHaveLength(1);
    expect(first.querySelector(".msg-file-icon")!.hasAttribute("aria-hidden")).toBe(false);
    // Kind, then the name, once: the name is only in the row's text, not in the icon's label.
    const sr = [...first.querySelectorAll("svg[aria-label], .msg-file-name")].map((element) => element.getAttribute("aria-label") ?? element.textContent);
    expect(sr).toEqual(["PDF", "q3-report.pdf"]);
    expect(row.querySelector(".msg-file-download")?.getAttribute("href")).toBe(`/api/files/${uuid(2)}/content`);
  });

  test("a removed file keeps its own look; a forwarded message's files show kinds, File not shared keeps its own", async () => {
    await open(data([
      message(2, { markdown: "Gone", files: [{ id: uuid(20), removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null }] }),
      message(3, { markdown: "", forward: { author: { name: "Asha", kind: "person" }, createdAt: new Date().toISOString(), text: "Budget", markdown: "Budget", blocks: null, source: { kind: "private" }, files: [{ name: "budget.xlsx", notShared: true }] } }),
      message(4, { markdown: "", files: [file(30, "plan.xlsx", "application/octet-stream")], forward: { author: { name: "Asha", kind: "person" }, createdAt: new Date().toISOString(), text: "Plan", markdown: "Plan", blocks: null, source: { kind: "public", name: "general", href: "/messages/general-1/m/x" }, files: [] } })
    ]));
    const removed = rowWith("File removed")!;
    expect(removed.querySelector(".msg-file-removed .msg-file-icon")?.getAttribute("aria-hidden")).toBe("true");
    expect(iconNames(removed)).toEqual([null]);
    const notShared = rowWith("File not shared")!;
    const entry = notShared.querySelector(".msg-file-removed")!;
    expect(entry.querySelector(".msg-file-icon")?.getAttribute("aria-hidden")).toBe("true");
    expect(entry.querySelector("svg[role='img']")).toBeNull();
    expect(entry.textContent).toContain("budget.xlsx");
    expect(iconNames(rowWith("Plan")!)).toEqual(["Spreadsheet"]);
  });
});

describe("composer chips (MSG-H)", () => {
  test("an image chip keeps its picture; other chips show their kind while uploading", async () => {
    const saved = (globalThis as any).XMLHttpRequest;
    // Uploads that do not finish while the test looks: the chips stay "uploading". Aborted at the end so the
    // app-wide upload line is free for the next file's tests.
    const held: Array<{ abort: () => void }> = [];
    (globalThis as any).XMLHttpRequest = class {
      upload = { onprogress: null }; onabort: (() => void) | null = null; done = false;
      constructor() { held.push(this); }
      open() {} setRequestHeader() {} send() {}
      abort() { if (this.done) return; this.done = true; this.onabort?.(); }
    };
    try {
      const { view } = await open(data());
      const input = q(`${ACTIVE} > .msg-composer-slot input.msg-file-input`) as HTMLInputElement;
      const files = [
        new File(["%PDF-"], "brief.pdf", { type: "application/pdf" }),
        new File(["a,b"], "numbers.csv", { type: "text/csv" }),
        new File(["PK"], "slides.pptx", { type: "" }),
        new File(["PK"], "bundle.zip", { type: "application/zip" }),
        new File(["x"], "app.ts", { type: "video/mp2t" }),
        new File(["\x89PNG"], "photo.png", { type: "image/png" })
      ];
      await act(async () => {
        Object.defineProperty(input, "files", { configurable: true, value: files });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await wait(20);
      await view.waitFor(() => qa(`${ACTIVE} .msg-chip`).length === 6, 2000);
      const chips = qa(`${ACTIVE} .msg-chip`);
      const named = chips.map((chip) => chip.querySelector(".msg-chip-thumb svg[role='img']")?.getAttribute("aria-label") ?? null);
      // `.ts` declared by the browser as an MPEG transport stream: ambiguous, the TypeScript extension makes it Code,
      // the same kind its sent row shows from the stored type (D1612).
      expect(named).toEqual(["PDF", "Spreadsheet", "Presentation", "Archive", "Code", null]);
      const image = chips[5]!.querySelector(".msg-chip-thumb")!;
      expect(image.getAttribute("aria-hidden")).toBe("true");
      expect(image.querySelector("img, svg")).not.toBeNull();
      // Each chip's box is the same element as before (one child: the icon or the thumbnail).
      expect(chips.every((chip) => chip.querySelectorAll(".msg-chip-thumb").length === 1 && chip.querySelector(".msg-chip-thumb")!.children.length === 1)).toBe(true);
    } finally {
      (globalThis as any).XMLHttpRequest = saved;
      await act(async () => { for (const xhr of held) xhr.abort(); });
    }
  });
});

describe("search hits (MSG-H)", () => {
  test("the hit's file line shows the first file's kind, named", async () => {
    const hit = (n: number, items: Array<{ name: string; previewKind: MessageFile["previewKind"] }>) => ({
      message: { id: uuid(100 + n), seq: n, channelId: CHANNEL_ID, threadRootId: null, author: PRIYA, via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/${SEGMENT}/m/${uuid(100 + n)}` },
      snippet: "", channel: { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public" as const, name: "engineering", title: "engineering", href: `/messages/${SEGMENT}`, people: [] },
      files: { items, count: items.length }
    });
    const { view } = await open(data([], { b: { hits: [
      hit(1, [{ name: "budget.csv", previewKind: "text" }, { name: "b.txt", previewKind: "text" }]),
      hit(2, [{ name: "q3.pdf", previewKind: "pdf" }]),
      hit(3, [{ name: "setup.pdf.exe", previewKind: "none" }])
    ] } }), { path: ["search"], search: "?q=has%3Afile" });
    await view.waitFor(() => qa(".msg-hit-files").length === 3, 2000);
    expect(qa(".msg-hit-files").map((line) => [line.querySelector("svg")?.getAttribute("aria-label"), line.textContent])).toEqual([["Spreadsheet", "budget.csv +1 more"], ["PDF", "q3.pdf"], ["File", "setup.pdf.exe"]]);
  });
});
