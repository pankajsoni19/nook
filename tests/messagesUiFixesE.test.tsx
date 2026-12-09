import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { installDom } from "./support/dom";
import { answer, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { agentMentionMarkdown, type ChannelBrief, type ChannelYou, type FollowedThread, type MentionableAgent, type MessageAuthor, type MessageView } from "../shared/messages";
import { WORK_KIND_ICONS, WORK_KIND_LABELS } from "../shared/workRefs";
import { KIND_ICONS, KIND_LABELS, ICONS, iconOf } from "../src/messages/PreviewCards";
import { previewsHeight } from "../src/messages/MessageRow";
import { ownOriginPath } from "../src/messages/MessageText";

/**
 * MSG-E fixes, the screens in happy-dom with the in-memory API: unfinished agent rows offer no pin,
 * forward or link (B1); thread summaries keep the agent's tile and "is thinking" after a reload (B4);
 * refusals and unsent rows show agent tokens as text (C); the Threads view follows new replies (C);
 * own-origin links stay in the app (C); the DM hint (C); preview cards of a deleted message go (C);
 * the Pins pane draws an agent's answer as the agent's (B1); the preview icon tables match the shared
 * ones (C); the reserved preview height (C).
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = (scope = ACTIVE) => q(`${scope} .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string, scope = ACTIVE) => qa(`${scope} .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const RESEARCH: MentionableAgent = { id: "0a6e0000-0000-4000-8000-000000000001", name: "Research Agent", icon: "🔎", color: "#5b5bd6", description: "Finds things" };
const ROOT = messageId(1);
const agentAuthor = (base: MentionableAgent = RESEARCH): MessageAuthor => ({ id: base.id, name: base.name, avatarUrl: null, kind: "agent", icon: base.icon, color: base.color, runBy: { id: ME.id, name: ME.name } });
const reply = (seq: number, state: "running" | "done" | "failed", extra: Partial<MessageView> = {}): MessageView => message(seq, {
  threadRootId: ROOT, author: agentAuthor(), markdown: state === "done" ? "The answer" : "", text: state === "done" ? "The answer" : "", agent: { state, canCancel: state === "running" }, previews: [], ...extra
});
const brief = (): ChannelBrief => ({ id: CHANNEL_ID, kind: "public", name: "engineering", title: "", people: [], href: `/messages/${SEGMENT}` } as unknown as ChannelBrief);

function data(you: Partial<ChannelYou> = {}, messages: MessageView[] = [message(1, { markdown: "Root question" })], extra: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary()], views: [channelView({}, { canMentionAgents: true, agentsReason: null, ...you })], messages: { [CHANNEL_ID]: messages },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] }, threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }] }, e: { agents: [RESEARCH], filter: true }, ...extra
  };
}
async function open(fake = data(), options: { phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => q(`${ACTIVE} .msg-row`) || q(".msg-view-pane") || q(".msg-thread-pane"));
  return { view, server, env };
}
const frame = (type: string, payload: unknown) => act(async () => { FakeEventSource.last!.emit(type, payload); });
async function typeAtEnd(element: HTMLTextAreaElement, text: string) {
  await typeInto(element, `${element.value}${text}`);
  await act(async () => { element.setSelectionRange(element.value.length, element.value.length); element.dispatchEvent(new Event("select", { bubbles: true })); });
  await wait(150);
}

describe("B1: an unfinished agent row is not pinned, forwarded or linked", () => {
  test("the thread's More menu offers Copy text but no Pin, Forward or Copy link while it thinks; Forward and Copy link once done", async () => {
    const fake = data({}, [message(1, { markdown: "Root question", replyCount: 1 })]);
    fake.threads[ROOT] = [reply(2, "running")];
    const { view } = await open(fake, { path: [SEGMENT, "t", ROOT] });
    const row = await view.waitFor(() => qa(".msg-thread-pane .msg-row").find((item) => item.querySelector(".msg-agent-running")) ?? null);
    await view.click(row.querySelector<HTMLElement>("button[aria-label='More message actions']")!);
    const labels = () => qa("[role='menuitem']").map((item) => item.textContent?.trim() ?? "");
    await view.waitFor(() => labels().includes("Copy text"));
    expect(labels().some((label) => /Pin to conversation|Forward message|Copy link/.test(label))).toBe(false);
    await view.click(row.querySelector<HTMLElement>("button[aria-label='More message actions']")!);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    await view.waitFor(() => row.textContent?.includes("The answer"));
    await view.click(row.querySelector<HTMLElement>("button[aria-label='More message actions']")!);
    await view.waitFor(() => labels().includes("Copy link"));
    expect(labels()).toContain("Forward message…");
  });

  test("the Pins pane draws a pinned answer as the agent's: its tile, AI, run by", async () => {
    const fake = data();
    const pinned = reply(2, "done", { pinned: { by: ME, at: new Date().toISOString() } });
    fake.c = { ...(fake.c ?? {}), pins: { [CHANNEL_ID]: [{ message: pinned, pinnedBy: ME, pinnedAt: new Date().toISOString() }] } } as never;
    const { view } = await open(fake);
    await view.click(q("button[title='Pinned messages']")!);
    const pin = await view.waitFor(() => q(".msg-pin"));
    expect(pin.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(pin.textContent).toContain(`run by ${ME.name}`);
    // The agent's own tile (its icon), never a person's initials.
    expect(pin.querySelector(".msg-pin-head .msg-avatar")?.textContent).toBe("🔎");
  });
});

describe("B4: the thread summary after a reload", () => {
  test("the server's agent tile and agentRunning: '… is thinking…' with no frame seen; the tile stays, nothing shifts, when it answers", async () => {
    const root = message(1, { markdown: "Asked", replyCount: 1, replyUsers: [agentAuthor()], agentRunning: { name: "Research Agent" } });
    const { view } = await open(data({}, [root]));
    const summaryButton = await view.waitFor(() => q(`${ACTIVE} .msg-thread-summary`));
    expect(summaryButton.textContent).toContain("Research Agent is thinking…");
    expect(summaryButton.querySelectorAll(".msg-thread-avatars > *")).toHaveLength(1);
    const tile = summaryButton.querySelector(".msg-thread-avatars > *");
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    await view.waitFor(() => !q(`${ACTIVE} .msg-thread-summary`)?.textContent?.includes("thinking"));
    expect(q(`${ACTIVE} .msg-thread-summary .msg-thread-avatars > *`)).toBe(tile);
  });

  test("two runs in one thread: thinking while ANY runs", async () => {
    const root = message(1, { markdown: "Asked", replyCount: 2 });
    const { view } = await open(data({}, [root]));
    await frame("message.created", { type: "message.created", channelId: CHANNEL_ID, message: reply(2, "running") });
    await frame("message.created", { type: "message.created", channelId: CHANNEL_ID, message: reply(3, "running") });
    await view.waitFor(() => q(`${ACTIVE} .msg-thread-summary`)?.textContent?.includes("is thinking…"));
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(3, "done") });
    await wait(30);
    expect(q(`${ACTIVE} .msg-thread-summary`)?.textContent).toContain("is thinking…");
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    await view.waitFor(() => !q(`${ACTIVE} .msg-thread-summary`)?.textContent?.includes("is thinking…"));
  });
});

describe("C: agent tokens on unsent and refused rows are text", () => {
  test("a refused mention in the thread pane: the token reverts to text (no chip) under the refusal", async () => {
    const fake = data({}, [message(1, { markdown: "Root question", replyCount: 0 })]);
    fake.e!.postAgent = () => ({ refused: "YOUR_LIMIT", window: "minute" } as never);
    const { view } = await open(fake, { path: [SEGMENT, "t", ROOT] });
    const box = await view.waitFor(() => composer(".msg-thread-pane"));
    await typeInto(box, `${agentMentionMarkdown("Research Agent", RESEARCH.id)} help`);
    await key(box, { key: "Enter" });
    const row = await view.waitFor(() => rowWith("help", ".msg-thread-pane")?.querySelector(".msg-post-notice") ? rowWith("help", ".msg-thread-pane") : null);
    expect(row.querySelector(".msg-agent-chip")).toBeNull();
    expect(row.textContent).toContain("@Research Agent help");
    // Without the server's wait (`retryAfterS` absent) the minute window's longest (MSG-F passes it on when sent: messagesUiF).
    expect(row.querySelector(".msg-post-notice")?.textContent).toContain("You've just asked agents here twice. Try again in about 2 minutes.");
  });

  test("a failed send keeps the agent token as plain @Name (it never looks like a started run)", async () => {
    const { view, server } = await open();
    server.override("POST", /\/channels\/[^/]+\/messages$/, () => answer(500, { error: "boom", code: "INTERNAL" }));
    await typeInto(composer(), `${agentMentionMarkdown("Research Agent", RESEARCH.id)} please`);
    await key(composer(), { key: "Enter" });
    const pending = await view.waitFor(() => q(`${ACTIVE} .msg-pending.msg-failed`));
    expect(pending.querySelector(".msg-agent-chip")).toBeNull();
    expect(pending.textContent).toContain("@Research Agent please");
  });
});

describe("C: the Threads view, own-origin links, the DM hint, a deleted message's card", () => {
  test("a Threads card shows a reply that arrived after it loaded (message.created)", async () => {
    const fake = data();
    const root = message(1, { markdown: "Root question", replyCount: 1, following: true, threadUnread: 0 });
    fake.b = { ...fake.b, threads: [{ root, latestReplies: [message(2, { threadRootId: ROOT, markdown: "first reply" })], unread: 0, channel: brief() } as FollowedThread] };
    const { view } = await open(fake, { path: ["threads"] });
    await view.waitFor(() => q(".msg-thread-card")?.textContent?.includes("first reply"));
    await frame("message.created", { type: "message.created", channelId: CHANNEL_ID, message: reply(3, "running") });
    await view.waitFor(() => q(".msg-thread-card")?.textContent?.includes("Thinking…"));
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(3, "done") });
    await view.waitFor(() => q(".msg-thread-card")?.textContent?.includes("The answer"));
  });

  test("a full link to this app's origin is an in-app link: no ↗ host, opened inside the app", async () => {
    const { view } = await open(data({}, [message(1, { markdown: `See ${window.location.origin}/notes/plan-1 and https://example.org/x`, previews: [] })]));
    const row = await view.waitFor(() => rowWith("See"));
    const links = [...row.querySelectorAll<HTMLAnchorElement>("a.chat-md-link")];
    expect(links[0]!.getAttribute("href")).toBe("/notes/plan-1");
    expect(links[0]!.textContent).not.toContain("↗");
    expect(links[1]!.textContent).toContain("↗");
    expect(ownOriginPath("https://evil.example/notes/x", "http://nook.test")).toBeNull();
    expect(ownOriginPath("http://user:pw@nook.test/notes/x", "http://nook.test")).toBeNull();
    expect(ownOriginPath("http://nook.test/notes/x?y=1#z", "http://nook.test")).toBe("/notes/x?y=1#z");
  });

  test("in a DM the @ list says where agents can be asked, once, in the empty state; no request names agents", async () => {
    const fake = data({ canMentionAgents: false, agentsReason: "dm" });
    fake.b = { mentionable: [] };
    const { view } = await open(fake);
    await typeAtEnd(composer(), "@res");
    await view.waitFor(() => q(".msg-mention-popover .msg-mention-hint"));
    expect(qa(".msg-mention-popover .msg-mention-hint").map((item) => item.textContent)).toEqual(["Agents can be asked in channels and in your own notes."]);
    expect(q(".msg-mention-popover")!.textContent).not.toContain("Research Agent");
  });

  test("a preview card for a message deleted while the page is open goes at once", async () => {
    const target = messageId(9);
    const card = { href: `/messages/${SEGMENT}/m/${target}`, kind: "message", title: "Priya Patel: secret plan", subtitle: "in #engineering", icon: "message-square" };
    const { view } = await open(data({}, [message(1, { markdown: "look", previews: [card] })]));
    await view.waitFor(() => rowWith("look")?.querySelector(".msg-preview"));
    await frame("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: target });
    await view.waitFor(() => !rowWith("look")?.querySelector(".msg-preview"));
  });
});

describe("C: preview tables and heights", () => {
  test("the chunk's kind labels and icons equal shared/workRefs (strings only), every icon name draws, unknown falls back", () => {
    for (const [kind, label] of Object.entries(WORK_KIND_LABELS)) expect({ kind, label: KIND_LABELS[kind] }).toEqual({ kind, label });
    for (const [kind, icon] of Object.entries(WORK_KIND_ICONS)) {
      expect({ kind, icon: KIND_ICONS[kind] }).toEqual({ kind, icon });
      expect({ icon, drawn: Boolean(ICONS[icon]) }).toEqual({ icon, drawn: true });
    }
    expect(KIND_LABELS.checkin).toBe("Standup");
    expect(KIND_LABELS.townhall_session).toBe("Townhall");
    expect(KIND_LABELS.card).toBe("Card");
    expect(iconOf({ icon: "no-such-icon", kind: "no-such-kind" })).toBe(iconOf({ icon: undefined, kind: "" }));
    // The chunk never imports the shared tables (they would pull the entry chunk in).
    expect(readFileSync(join(import.meta.dir, "..", "src", "messages", "PreviewCards.tsx"), "utf8")).not.toMatch(/from "\.\.\/\.\.\/shared\/workRefs"/);
  });

  test("the reserved height equals the rendered height at every width: 52 px cards, 6 px gaps, one line each at 390", () => {
    const css = readFileSync(join(import.meta.dir, "..", "src", "messages", "previewCards.css"), "utf8");
    expect(css).toMatch(/\.msg-preview \{ height: 52px;/);
    expect(css).toMatch(/\.msg-previews \{ display: grid; gap: 6px;/);
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(phone).not.toMatch(/height:\s*(?!26px)\d/);
    expect(phone).not.toMatch(/white-space:\s*normal|-webkit-line-clamp/);
    expect([1, 2, 3].map(previewsHeight)).toEqual([52, 110, 168]);
  });
});
