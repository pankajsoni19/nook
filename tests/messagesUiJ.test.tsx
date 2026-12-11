import { describe, expect, test } from "bun:test";
import { installDom } from "./support/dom";
import { emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou, MessageFile, MessageView } from "../shared/messages";

/**
 * Messages MSG-J (D1619, D1620): the forward note's @channel question, files on Threads cards and in
 * Mentions (T815), the failed edit box and `@` list notices, and (if built) the stalled card hold and
 * the keyboard-opened loading menu.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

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
});
