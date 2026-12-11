import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installDom } from "./support/dom";
import { emulate, fakeServer, mountMessages, useMessagesHarnessCleanup, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou, MessageFile, MessageView } from "../shared/messages";

/**
 * Messages MSG-I (D1613–D1617): small visible fixes (the Threads card header at 390, Text vs Document,
 * the pasted @channel confirm, mentions inside link text, the junk thread address, the archived intro,
 * the Download link's name), then the chunk split and the narrow message box.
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
  ({ id: uuid(n), removed: false, name, mime, size, previewKind, width: null, height: null, url: `/api/files/${uuid(n)}/content?disposition=inline`, downloadUrl: `/api/files/${uuid(n)}/content` });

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

const css = () => readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");

describe("the Threads card header at 390 (MSG-I 1)", () => {
  test("regression: an agent's \"run by …\" takes its own line in the views' rows at phone width, so the name reads whole", () => {
    const text = css();
    const phone = text.slice(text.indexOf("@media (max-width: 600px) {"));
    const block = phone.slice(0, phone.indexOf("\n}\n"));
    expect(block).toMatch(/\.msg-brief \.msg-meta:has\(> \.msg-via\) \{ flex-wrap: wrap; \}/);
    expect(block).toMatch(/\.msg-brief \.msg-meta > \.msg-via \{ order: 10; flex: 1 0 100%;[^}]*text-overflow: ellipsis; white-space: nowrap;/);
    expect(block).toMatch(/\.msg-brief \.msg-meta:has\(> \.msg-via\) > :is\(\.msg-ai-badge, \.msg-time\) \{ flex: none; \}/);
    // Wide screens keep "run by" inline (no rule for it outside the phone block).
    expect(text.slice(0, text.indexOf("@media (max-width: 600px) {"))).not.toMatch(/\.msg-brief \.msg-meta > \.msg-via/);
  });
});

describe("Text and Document look different (MSG-I 2, D1614)", () => {
  test("a .txt, .md and .log read as Text with the lines icon; a .docx and .odt as Document with a different icon", async () => {
    await open(data([message(1, { markdown: "Notes and the proposal", files: [
      file(1, "notes.txt", "text/plain; charset=utf-8", "text"),
      file(2, "README.md", "text/plain; charset=utf-8", "text"),
      file(3, "server.log", "text/plain; charset=utf-8", "text"),
      file(4, "letter.rtf", "application/octet-stream"),
      file(5, "proposal.docx", "application/octet-stream"),
      file(6, "minutes.odt", "application/octet-stream")
    ] })]));
    const row = rowWith("Notes and the proposal")!;
    const svgs = [...row.querySelectorAll(".msg-file .msg-file-icon svg")];
    expect(svgs.map((svg) => svg.getAttribute("aria-label"))).toEqual(["Text", "Text", "Text", "Text", "Document", "Document"]);
    expect(svgs.map((svg) => svg.getAttribute("data-file-kind"))).toEqual(["text", "text", "text", "text", "document", "document"]);
    // Two looks: every text file shares one icon, every document another.
    expect(new Set(svgs.slice(0, 4).map((svg) => svg.getAttribute("class"))).size).toBe(1);
    expect(svgs[0]!.getAttribute("class")).not.toBe(svgs[4]!.getAttribute("class"));
    expect(svgs[4]!.getAttribute("class")).toBe(svgs[5]!.getAttribute("class"));
  });
});
