import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installDom } from "./support/dom";
import { browser, emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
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

describe("a pasted @channel asks too (MSG-I 3, T811)", () => {
  const big = (messages: MessageView[] = []) => {
    const fake = data(messages);
    fake.views[0] = { ...fake.views[0]!, memberCount: 36, you: { ...fake.views[0]!.you, canMentionChannel: true } };
    return fake;
  };
  const composer = () => q(`${ACTIVE} .msg-composer-input`) as HTMLTextAreaElement;
  const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/);
  const dialog = () => q(".app-confirm-layer [role='dialog']");

  test("the stored syntax of this conversation asks before sending (and the note says so); Send in the dialog sends it", async () => {
    const { view, server } = await open(big());
    const box = composer();
    await typeInto(box, `@[channel](channel:${CHANNEL_ID}) the build is green`);
    await view.waitFor(() => q(`${ACTIVE} .msg-composer`)?.textContent?.includes("@channel will notify the 35 other people here.") ? true : null);
    await key(box, { key: "Enter" });
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify all 35 people in #engineering?");
    expect(posts(server).length).toBe(0);
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Send")!);
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(String(posts(server)[0]!.body.markdown)).toBe(`@[channel](channel:${CHANNEL_ID}) the build is green`);
  });

  test("another conversation's id or the syntax inside code sends without a question", async () => {
    const { view, server } = await open(big());
    const box = composer();
    await typeInto(box, "@[channel](channel:0c0c0c0c-0000-4000-8000-000000000002) and `@[channel](channel:" + CHANNEL_ID + ")`");
    await key(box, { key: "Enter" });
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(dialog()).toBeNull();
  });

  test("an edit that pastes the stored syntax asks", async () => {
    const fake = big([message(2, { author: ME, markdown: "plain words" })]);
    const { view, server } = await open(fake);
    const patches = () => server.callsTo("PATCH", /\/messages\/messages\//);
    const row = await view.waitFor(() => rowWith("plain words"));
    await view.click(row.querySelector<HTMLElement>("button[aria-label='Edit message']") ?? [...row.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === "Edit")!);
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    await typeInto(edit, `plain words @[channel](channel:${CHANNEL_ID})`);
    await wait(300);
    await view.click(q(".msg-edit button[type=submit]")!);
    const asked = await view.waitFor(() => dialog());
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect(patches().length).toBe(0);
  });
});

describe("the quick reply on a Threads card asks before @channel (MSG-I review, D1618)", () => {
  const ROOT = messageId(1);
  const brief = { id: CHANNEL_ID, shortId: SHORT_ID, kind: "public", name: "engineering", title: "engineering", people: [], href: `/messages/${SEGMENT}` } as never;
  const threadsData = (memberCount: number) => {
    const root = message(1, { markdown: "Root question", following: true, threadUnread: 1, replyCount: 1 });
    const replies = [message(2, { threadRootId: ROOT, markdown: "First answer" })];
    const fake = data([root], { b: { mentionable: [{ ...PRIYA, member: true }], threads: [{ root, latestReplies: replies, unread: 1, channel: brief }] } });
    fake.threads[ROOT] = replies;
    fake.views[0] = { ...fake.views[0]!, memberCount, you: { ...fake.views[0]!.you, canMentionChannel: true } };
    return fake;
  };
  const posts = (server: ReturnType<typeof fakeServer>) => server.callsTo("POST", /\/messages\/channels\/[^/]+\/messages$/);
  const dialog = () => q(".app-confirm-layer [role='dialog']");
  const box = () => q(".msg-thread-card .msg-quick-reply-input") as HTMLTextAreaElement | null;
  const stored = `@[channel](channel:${CHANNEL_ID}) heads up`;
  const openThreads = async (fake: FakeData) => {
    emulate({});
    const server = fakeServer(fake);
    const view = await mountMessages({ role: "admin", path: ["threads"] });
    return { view, server, input: await view.waitFor(() => box()) };
  };

  test("in a large conversation it asks; Cancel keeps the text; Send sends it", async () => {
    const { view, server, input } = await openThreads(threadsData(36));
    await typeInto(input, stored);
    await key(input, { key: "Enter" });
    const asked = await view.waitFor(() => dialog());
    expect(asked.querySelector("h2")?.textContent).toBe("Notify all 35 people in #engineering?");
    expect(posts(server).length).toBe(0);
    await view.click([...asked.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!);
    await view.waitFor(() => dialog() ? null : true);
    expect(posts(server).length).toBe(0);
    expect(box()!.value).toBe(stored);
    await key(box()!, { key: "Enter" });
    const again = await view.waitFor(() => dialog());
    await view.click([...again.querySelectorAll("button")].find((button) => button.textContent === "Send")!);
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(posts(server)[0]!.body).toMatchObject({ markdown: stored, threadRootId: ROOT });
  });

  test("in a small conversation it sends without a question", async () => {
    const { view, server, input } = await openThreads(threadsData(5));
    await typeInto(input, stored);
    await key(input, { key: "Enter" });
    await view.waitFor(() => posts(server).length === 1 ? true : null);
    expect(dialog()).toBeNull();
  });
});

describe("a mention inside a link's text is not a mention (MSG-I 4, D1617)", () => {
  test("no chip inside the link (an older message the server recorded included); a mention beside it is a chip", async () => {
    const recorded = { users: { [PRIYA.id]: "Priya Patel" }, channel: false, me: false };
    await open(data([
      message(1, { markdown: `[see @[Priya](user:${PRIYA.id})](https://example.test/doc)`, mentions: recorded }),
      message(2, { markdown: `@[Priya](user:${PRIYA.id}) has [the doc](https://example.test/doc)`, mentions: recorded })
    ]));
    const inLink = rowWith("see")!;
    expect(inLink.querySelector(".msg-mention, .mention-chip")).toBeNull();
    // The link reads as its plain text, "see @Priya" (the label as written), and still goes to its address.
    const link = inLink.querySelector<HTMLAnchorElement>("a[href='https://example.test/doc']")!;
    expect(link.firstChild?.textContent).toBe("see @");
    expect(link.textContent?.replace(link.querySelector(".chat-md-link-host")?.textContent ?? "", "")).toBe("see @Priya");
    const beside = rowWith("has")!;
    expect(beside.querySelectorAll(".msg-mention")).toHaveLength(1);
    expect(beside.querySelector("a[href='https://example.test/doc']")).not.toBeNull();
  });
});

describe("a junk thread segment says so (MSG-I 5, D1617)", () => {
  test("opened directly: \"This thread is not available\", no request for it, the address stays", async () => {
    const { view, server } = await open(data(), { path: [SEGMENT, "t", "not-an-id"] });
    const pane = await view.waitFor(() => q(".msg-thread-pane"));
    await view.waitFor(() => pane.textContent?.includes("This thread is not available") ? true : null);
    expect(pane.querySelector(".msg-composer-input")).toBeNull();
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/t/not-an-id`);
    expect(server.callsTo("GET", /\/messages\/[^/]+\/thread/).length).toBe(0);
  });

  test("reached from the channel, Back returns to it and Forward shows the same state", async () => {
    const { view, server } = await open(data());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const { act } = await import("react");
    await act(async () => {
      window.history.pushState({}, "", `/messages/${SEGMENT}/t/12345`);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("This thread is not available") ? true : null);
    await browser(view, "back");
    await view.waitFor(() => q(".msg-thread-pane") ? null : true);
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("This thread is not available") ? true : null);
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/t/12345`);
    expect(server.callsTo("GET", /\/messages\/[^/]+\/thread/).length).toBe(0);
  });
});

describe("the Download link is named once (MSG-I 7)", () => {
  test("named \"Download\", described by the row's name element (distinct per row); the name is not repeated in its name", async () => {
    await open(data([message(1, { markdown: "Two files", files: [file(1, "q3-report.pdf", "application/pdf", "pdf"), file(2, "notes.txt", "text/plain; charset=utf-8", "text")] })]));
    const row = rowWith("Two files")!;
    const links = [...row.querySelectorAll<HTMLAnchorElement>("a.msg-file-download")];
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual(["Download", "Download"]);
    const described = links.map((link) => document.getElementById(link.getAttribute("aria-describedby") ?? "")?.textContent);
    expect(described).toEqual(["q3-report.pdf", "notes.txt"]);
    expect(new Set(links.map((link) => link.getAttribute("aria-describedby"))).size).toBe(2);
    expect(links.every((link) => !link.getAttribute("aria-label")!.includes(".pdf") && !link.getAttribute("aria-label")!.includes(".txt"))).toBe(true);
    // The row reads: kind, name, size, then the link: the file name once.
    const first = row.querySelector(".msg-file")!;
    const spoken = [...first.querySelectorAll("svg[aria-label], .msg-file-name, .msg-file-meta, a[aria-label]")].map((element) => element.getAttribute("aria-label") ?? element.textContent);
    expect(spoken).toEqual(["PDF", "q3-report.pdf", "2 KB", "Download"]);
    expect(links[0]!.getAttribute("href")).toBe(`/api/files/${uuid(1)}/content`);
  });
});

describe("an archived channel's intro (MSG-I 6)", () => {
  test("no # box and no invitation to post; an open channel keeps its box", async () => {
    const { render } = await import("./support/dom");
    const { ChannelIntro } = await import("../src/messages/Timeline");
    const archivedAt = new Date().toISOString();
    const view = await render(<div>
      <div id="open"><ChannelIntro channel={channelView({ archivedAt: null, topic: "" }, YOU)} empty /></div>
      <div id="archived"><ChannelIntro channel={channelView({ archivedAt, topic: "" }, { ...YOU, canPost: false })} empty={false} /></div>
      <div id="archived-empty"><ChannelIntro channel={channelView({ archivedAt, topic: "" }, YOU)} empty /></div>
      <div id="archived-topic"><ChannelIntro channel={channelView({ archivedAt, topic: "Builds" }, YOU)} empty /></div>
    </div>);
    const part = (id: string) => view.container.querySelector(`#${id} .msg-intro`)!;
    expect(part("open").querySelector(".msg-intro-icon")).not.toBeNull();
    expect(part("open").textContent).toContain("Welcome to #engineering");
    for (const id of ["archived", "archived-empty", "archived-topic"]) {
      expect(part(id).querySelector(".msg-intro-icon")).toBeNull();
      expect(part(id).classList.contains("msg-intro-archived")).toBe(true);
      expect(part(id).textContent).not.toContain("Send the first message");
      expect(part(id).textContent).not.toContain("Welcome");
    }
    expect(part("archived").querySelector("h3")?.textContent).toBe("This is the very beginning of #engineering");
    expect(part("archived").querySelector("p")?.textContent).toBe("An archived channel: it can be read and searched, but not changed.");
    expect(part("archived-empty").querySelector("h3")?.textContent).toBe("Nothing was posted in #engineering");
    expect(part("archived-topic").querySelector("p")?.textContent).toBe("Builds");
  });
});

describe("cards load as a part, still on first paint (MSG-I 8, D1617)", () => {
  test("a first page with a card shows its rows only once the card is drawn (never rows without it)", async () => {
    const blocks = [{ type: "header", text: "Deploy v1 to production?" }, { type: "actions", elements: [{ type: "button", text: "Approve", actionId: "approve", value: "v1", style: "primary" }] }];
    const fake = data([message(1, { author: BOT, markdown: "", text: "Deploy v1?", blocks, updatedAt: null } as Partial<MessageView>)]);
    let rowsWithoutCard = 0;
    const observer = new MutationObserver(() => {
      const row = qa(`${ACTIVE} .msg-rows > .msg-row`).find((item) => item.textContent?.includes("Latest from Priya"));
      if (row && !q(`${ACTIVE} .msg-card`)) rowsWithoutCard += 1;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await open(fake);
      await wait(50);
    } finally {
      observer.disconnect();
    }
    expect(q(`${ACTIVE} .msg-card .msg-card-header`)?.textContent).toBe("Deploy v1 to production?");
    expect(rowsWithoutCard).toBe(0);
  });

  test("the card code and the menu list import nothing of the Messages chunk (the bundler keeps that chunk whole)", () => {
    for (const file of ["Blocks.tsx", "MenuList.tsx"]) {
      const source = readFileSync(new URL(`../src/messages/${file}`, import.meta.url), "utf8");
      expect({ file, imports: source.match(/^import (?!type )[^;]*from "\.\/[^"]+"/m)?.[0] ?? null }).toEqual({ file, imports: null });
    }
  });

  test("a menu's list loads on first use: the button opens it, keys move, Escape closes it and focus returns", async () => {
    const { render } = await import("./support/dom");
    const { Menu } = await import("../src/messages/Menu");
    const { Paperclip } = await import("lucide-react");
    const picked: string[] = [];
    const view = await render(<Menu label="Attach files" icon={Paperclip} items={[{ id: "a", label: "Upload", onSelect: () => picked.push("a") }, { id: "b", label: "From Files", onSelect: () => picked.push("b") }]} />);
    const button = view.container.querySelector<HTMLButtonElement>("button[aria-label='Attach files']")!;
    await view.click(button);
    const list = await view.waitFor(() => view.container.querySelector("[role='menu']"));
    await view.waitFor(() => document.activeElement?.textContent === "Upload" ? true : null);
    await key(list, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("From Files");
    await key(list, { key: "Escape" });
    expect(view.container.querySelector("[role='menu']")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(picked).toEqual([]);
  });
});

describe("the message box at narrow widths (MSG-I 9, D1615)", () => {
  test("a container rule on the box's own width puts the tools on a row under the text; wide boxes keep their rules", () => {
    const text = css();
    expect(text).toMatch(/\n\.msg-composer \{ container: msg-composer \/ inline-size; \}/);
    const at = text.indexOf("@container msg-composer (max-width: 479px) {");
    expect(at).toBeGreaterThan(0);
    const block = text.slice(at, text.indexOf("\n}", at));
    expect(block).toMatch(/\.msg-composer-box \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(block).toMatch(/\.msg-composer-tools \{ justify-content: flex-start;/);
    expect(block).toMatch(/\.msg-composer-tools > \.msg-send \{ margin-left: auto; \}/);
    // After the phone block, so it wins there too (the phone keeps its 44 px targets).
    expect(at).toBeGreaterThan(text.lastIndexOf(".msg-composer-tool { width: 44px; height: 44px; }"));
    // The wide layout is untouched.
    expect(text).toMatch(/\n\.msg-composer-box \{ display: grid; grid-template-columns: minmax\(0, 1fr\) auto; align-items: end;/);
    // The Threads quick reply is not a .msg-composer.
    expect(text).not.toMatch(/@container msg-composer[^{]*\{[^@]*msg-quick-reply/);
  });

  test("Tab order in the box: text, attach, Aa, emoji, Send (the DOM order the narrow row keeps)", async () => {
    await open(data());
    const box = q(`${ACTIVE} .msg-composer-box`)!;
    const order = [...box.querySelectorAll<HTMLElement>("textarea, button")].filter((element) => !element.closest(".msg-chips-wrap, .msg-format-wrap"))
      .map((element) => element.tagName === "TEXTAREA" ? "text" : element.getAttribute("aria-label"));
    expect(order).toEqual(["text", "Attach files", "Formatting", "Insert emoji", "Send message"]);
    const tools = box.querySelector(".msg-composer-tools")!;
    expect(tools.previousElementSibling?.matches("textarea, .msg-mention-popover") || tools.parentElement === box).toBe(true);
    expect(tools.lastElementChild?.classList.contains("msg-send")).toBe(true);
  });
});
