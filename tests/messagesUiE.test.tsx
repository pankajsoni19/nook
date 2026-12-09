import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, Component, Suspense, type ReactNode } from "react";
import { installDom, render } from "./support/dom";
import { answer, browser, emulate, openedPaths, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { AGENT_FAILURE_CODES, AGENT_REFUSAL_CODES, AGENT_REFUSAL_TEXT, agentErrorText, agentMentionMarkdown, type ChannelBrief, type ChannelYou, type FollowedThread, type MentionableAgent, type MessageAuthor, type MessagePreview, type MessageView } from "../shared/messages";
import { lazyPart } from "../src/messages/lazyPart";

/**
 * Messages MSG-E UI (docs/plan/MESSAGES.md §10) in happy-dom with the in-memory API: the @ list's
 * Agents group and the agent token, the first-use note, refusals under the poster's message, agent
 * chips only for recorded mentions, the agent's row in each state with Cancel, the thread summary,
 * kept-alive panes and the Threads view following frames, forwards and search, previews of Nook links,
 * the lazy-part notice with Retry, and the chunk boundary.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;
const ACTIVE = '.msg-channel-pane[data-active="true"]';
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(`${ACTIVE} > .msg-composer-slot .msg-composer-input`) as HTMLTextAreaElement;
const rowWith = (text: string) => qa(`${ACTIVE} .msg-rows > .msg-row`).find((row) => row.textContent?.includes(text)) ?? null;
const threadRows = () => qa(".msg-thread-pane .msg-row");

const agent = (n: number, name: string, extra: Partial<MentionableAgent> = {}): MentionableAgent =>
  ({ id: `0a6e0000-0000-4000-8000-${String(n).padStart(12, "0")}`, name, icon: "🔎", color: "#5b5bd6", description: `${name} answers questions`, ...extra });
const RESEARCH = agent(1, "Research Agent");
const WRITER = agent(2, "Writer", { icon: null, color: null });
const SEARCHER = agent(3, "Code Searcher");
const TRANSLATE = agent(4, "Translate");
const AGENTS = [RESEARCH, WRITER, SEARCHER, TRANSLATE];

const agentAuthor = (runBy: MessageAuthor | null = ME, base: MentionableAgent = RESEARCH): MessageAuthor =>
  ({ id: base.id, name: base.name, avatarUrl: null, kind: "agent", icon: base.icon, color: base.color, runBy: runBy ? { id: runBy.id, name: runBy.name } : null });
const ROOT = messageId(1);
const reply = (seq: number, state: "running" | "done" | "failed" | "cancelled", extra: Partial<MessageView> = {}): MessageView => message(seq, {
  threadRootId: ROOT, author: agentAuthor(), markdown: state === "done" ? "**The answer**\n\n- one\n- two" : "", text: state === "done" ? "The answer one two" : "",
  agent: { state, canCancel: state === "running" }, previews: [], ...extra
});

function data(you: Partial<ChannelYou> = {}, messages: MessageView[] = [message(1, { markdown: "Root question", replyCount: 0 })], extra: Partial<FakeData> = {}): FakeData {
  return {
    channels: [summary()],
    views: [channelView({}, { canMentionAgents: true, agentsReason: null, ...you })],
    messages: { [CHANNEL_ID]: messages },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: {},
    b: { mentionable: [{ ...PRIYA, member: true }] },
    e: { agents: AGENTS, filter: true },
    ...extra
  };
}

async function open(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  await view.waitFor(() => q(`${ACTIVE} .msg-row`) || q(".msg-view-pane") || q(".msg-thread-pane"));
  return { view, server, env };
}
const frame = (type: string, payload: unknown) => act(async () => { FakeEventSource.last!.emit(type, payload); });

/** Types at the end of a box the way the browser does (value, caret, input, select). */
async function typeAtEnd(element: HTMLTextAreaElement, text: string) {
  await typeInto(element, `${element.value}${text}`);
  await act(async () => { element.setSelectionRange(element.value.length, element.value.length); element.dispatchEvent(new Event("select", { bubbles: true })); });
  await wait(150);
}
const options = () => qa(".msg-mention-popover .mention-option");
const optionNames = () => options().map((item) => item.querySelector(".mention-option-name")?.textContent ?? "");

// ---------------------------------------------------------------- the @ list

describe("asking an agent: the @ list (D1584, D1545)", () => {
  test("the Agents group after people: icon tile, name, AI badge, description; three with Show all; typed ranks by match", async () => {
    const { view } = await open();
    const box = composer();
    await typeAtEnd(box, "@");
    await view.waitFor(() => options().length === 5);
    expect(optionNames()).toEqual(["Priya Patel", "Research AgentAI", "WriterAI", "Code SearcherAI", "Show all 4 agents"]);
    expect(q(".msg-mention-group")?.textContent).toBe("Agents");
    const research = options()[1]!;
    expect(research.querySelector(".msg-agent-avatar")?.textContent).toBe("🔎");
    expect(research.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(research.querySelector("small")?.textContent).toBe("Research Agent answers questions");
    // MSG-E closing: the option's accessible name says it is an AI agent (the badge itself is hidden from readers).
    expect(research.getAttribute("aria-label")).toBe("Research Agent, AI agent, Research Agent answers questions");
    expect(research.querySelector(".msg-ai-badge")?.getAttribute("aria-hidden")).toBe("true");
    // An agent without an emoji gets the robot (an svg), never a person's initials.
    expect(options()[2]!.querySelector(".msg-agent-avatar svg")).not.toBeNull();
    // Show all expands in place; the list stays open.
    await act(async () => { options()[4]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    await view.waitFor(() => optionNames().includes("TranslateAI"));
    expect(optionNames()).not.toContain("Show all 4 agents");
    await key(box, { key: "Escape" });
    await typeAtEnd(box, " @sea");
    await view.waitFor(() => q(".msg-mention-popover") && optionNames().includes("Code SearcherAI"));
    expect(optionNames().filter((name) => name.endsWith("AI"))).toEqual(["Code SearcherAI", "Research AgentAI"]);
    await key(box, { key: "Escape" });
    await typeAtEnd(box, " @ent");
    // A word of the name matching ranks after a name that starts with it, and before a match inside a word.
    await view.waitFor(() => optionNames().includes("Research AgentAI"));
  });

  test("Enter picks an agent as @Name; Send stores the agent token; a second agent is disabled (one per message)", async () => {
    const fake = data();
    fake.e!.postAgent = () => ({ started: true, messageId: messageId(90) });
    const { view, server } = await open(fake);
    const box = composer();
    await typeAtEnd(box, "@wri");
    await view.waitFor(() => optionNames()[0] === "WriterAI");
    await key(box, { key: "Enter" });
    expect(box.value).toBe("@Writer ");
    expect(box.value).not.toContain(WRITER.id);
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    await typeAtEnd(box, "and @re");
    await view.waitFor(() => optionNames().includes("Research AgentAI"));
    const disabled = options().find((item) => item.textContent?.includes("Research Agent"))!;
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    expect(disabled.querySelector("small")?.textContent).toBe("One agent per message");
    await act(async () => { disabled.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    expect(box.value).toBe("@Writer and @re");
    await key(box, { key: "Escape" });
    await typeInto(box, "@Writer what do you think?");
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/channels\/[^/]+\/messages$/).length === 1);
    expect(server.callsTo("POST", /\/channels\/[^/]+\/messages$/)[0]!.body.markdown).toBe(`${agentMentionMarkdown("Writer", WRITER.id)} what do you think?`);
    // Recorded (it started a run): the agent's chip, never a person's.
    const row = await view.waitFor(() => rowWith("what do you think?")?.querySelector(".msg-agent-chip") ? rowWith("what do you think?") : null);
    expect(row.querySelector(".msg-agent-chip")?.textContent).toBe("@Writer");
    expect(row.querySelector("[data-user-id]")).toBeNull();
  });

  for (const reason of ["off", "dm", "role", "not_set_up"] as const) {
    test(`without canMentionAgents (${reason}) nothing agent-related shows (no teaser, no hint), whatever the server lists`, async () => {
      const { view } = await open(data({ canMentionAgents: false, agentsReason: reason }));
      await typeAtEnd(composer(), "@");
      await view.waitFor(() => optionNames().length === 1);
      expect(optionNames()).toEqual(["Priya Patel"]);
      expect(q(".msg-mention-group")).toBeNull();
      expect(q(".msg-mention-popover")?.textContent).not.toContain("Agent");
    });
  }

  test("the inline edit offers no agents (an edit never starts a run)", async () => {
    const { view } = await open(data({}, [message(1, { author: ME, markdown: "My own words" })]));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement | null);
    await typeAtEnd(edit, " @");
    await view.waitFor(() => options().length === 1);
    expect(optionNames()).toEqual(["Priya Patel"]);
  });

  test("the first-use note: shown on the first pick, does not block Send, gone after Got it for this person on this device", async () => {
    const fake = data();
    fake.e!.postAgent = () => ({ started: true, messageId: messageId(90) });
    const { view, server } = await open(fake);
    const box = composer();
    await typeAtEnd(box, "@res");
    await view.waitFor(() => optionNames()[0] === "Research AgentAI");
    await key(box, { key: "Enter" });
    const note = await view.waitFor(() => q(".msg-agent-first"));
    expect(note.textContent).toContain("Asking an agent sends this thread to its AI model. The answer is posted here for everyone, marked as run by you, and uses your AI budget.");
    // MSG-E fixes (C): a labelled region, shown only while the agent stands in the box.
    expect(note.getAttribute("role")).toBe("region");
    expect(note.getAttribute("aria-label")).toBe("About asking an agent");
    await typeAtEnd(box, "hi");
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/channels\/[^/]+\/messages$/).length === 1);
    // Sent: the box is empty, the note goes (it never stands beside a refusal under the message).
    await view.waitFor(() => !q(".msg-agent-first"));
    await typeAtEnd(box, "@res");
    await view.waitFor(() => optionNames()[0] === "Research AgentAI");
    await key(box, { key: "Enter" });
    await view.waitFor(() => q(".msg-agent-first"));
    // The token removed by hand: the note goes with it.
    await typeInto(box, "");
    await view.waitFor(() => !q(".msg-agent-first"));
    await typeAtEnd(box, "@res");
    await view.waitFor(() => optionNames()[0] === "Research AgentAI");
    await key(box, { key: "Enter" });
    await view.waitFor(() => q(".msg-agent-first"));
    await view.click(view.button("Got it")!);
    await view.waitFor(() => !q(".msg-agent-first"));
    expect(localStorage.getItem(`nook:messages:agent-note:${ME.id}`)).toBe("1");
    await typeInto(box, "");
    await typeAtEnd(box, "@wri");
    await view.waitFor(() => optionNames()[0] === "WriterAI");
    await key(box, { key: "Enter" });
    await wait(50);
    expect(box.value).toContain("@Writer");
    expect(q(".msg-agent-first")).toBeNull();
    // Another person on this device sees it again.
    expect(localStorage.getItem("nook:messages:agent-note:someone-else")).toBeNull();
  }, 20_000);
});

// ---------------------------------------------------------------- refusals

describe("refusals under the poster's message (D1584, D1585)", () => {
  for (const code of AGENT_REFUSAL_CODES) {
    test(`${code}: the plain sentence, dismissible; the mention reads as text`, async () => {
      const fake = data();
      fake.e!.postAgent = () => ({ refused: code });
      const { view } = await open(fake);
      const box = composer();
      await typeAtEnd(box, "@res");
      await view.waitFor(() => optionNames()[0] === "Research AgentAI");
      await key(box, { key: "Enter" });
      await typeAtEnd(box, "help");
      await key(box, { key: "Enter" });
      const notice = await view.waitFor(() => q(".msg-post-notice")?.textContent?.includes(AGENT_REFUSAL_TEXT[code]) ? q(".msg-post-notice") : null);
      const row = rowWith("help")!;
      expect(row.contains(notice)).toBe(true);
      expect(row.querySelector(".msg-agent-chip")).toBeNull();
      expect(row.querySelector(".msg-body")?.textContent).toContain("@Research Agent help");
      await view.click(view.button("Dismiss", notice)!);
      await view.waitFor(() => !q(".msg-post-notice"));
    });
  }

  test("a started run adds nothing under the message: the placeholder arrives as a message", async () => {
    const fake = data();
    fake.e!.postAgent = () => ({ started: true, messageId: messageId(90) });
    const { view } = await open(fake);
    await typeInto(composer(), `${agentMentionMarkdown("Research Agent", RESEARCH.id)} go`);
    await key(composer(), { key: "Enter" });
    await view.waitFor(() => rowWith("go")?.querySelector(".msg-agent-chip"));
    expect(q(".msg-post-notice")).toBeNull();
  });
});

// ---------------------------------------------------------------- chips

describe("agent chips only for recorded mentions (D1548, T802)", () => {
  test("recorded → chip; forged token, unrecorded mention and a plain agent: link → text; a person named like an agent gets no AI badge", async () => {
    const forged = `@[Research Agent](agent:${RESEARCH.id})`;
    const { view } = await open(data({}, [
      message(1, { markdown: `${forged} recorded`, mentions: { users: {}, channel: false, me: false, agents: { [RESEARCH.id]: "Research Agent" } } }),
      message(2, { markdown: `${forged} forged` }),
      message(3, { markdown: `[Research Agent](agent:${RESEARCH.id}) plain link`, mentions: { users: {}, channel: false, me: false, agents: { [RESEARCH.id]: "Research Agent" } } }),
      message(4, { author: { ...PRIYA, name: "Research Agent" }, markdown: "I am a person" })
    ]));
    await view.waitFor(() => rowWith("recorded"));
    expect(rowWith("recorded")!.querySelector(".msg-agent-chip")?.textContent).toBe("@Research Agent");
    expect(rowWith("forged")!.querySelector(".msg-agent-chip")).toBeNull();
    expect(rowWith("forged")!.querySelector(".msg-body")?.textContent).toContain("@Research Agent forged");
    expect(rowWith("plain link")!.querySelector(".msg-agent-chip, a")).toBeNull();
    const person = rowWith("I am a person")!;
    expect(person.querySelector(".msg-ai-badge, .msg-agent-avatar")).toBeNull();
  });
});

// ---------------------------------------------------------------- the agent's row

async function openThread(replies: MessageView[], you: Partial<ChannelYou> = {}, role: "admin" | "member" = "admin") {
  const fake = data(you, [message(1, { markdown: "Root question", replyCount: replies.length })]);
  fake.threads[ROOT] = replies;
  const opened = await open(fake, { role, path: [SEGMENT, "t", ROOT] });
  await opened.view.waitFor(() => threadRows().length >= replies.length + 1);
  return opened;
}
const agentRow = () => threadRows().find((row) => row.querySelector(".msg-ai-badge")) ?? null;

describe("the agent's row (D1586)", () => {
  test("running for the runner: the agent's square tile, AI badge, run by, Thinking… with Cancel; no Edit; Delete is theirs", async () => {
    const { view } = await openThread([reply(2, "running")]);
    const row = await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running") ? agentRow() : null);
    expect(row.querySelector(".msg-author")?.textContent).toBe("Research Agent");
    expect(row.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(row.querySelector(".msg-bot-badge")).toBeNull();
    expect(row.querySelector(".msg-hook-by")?.textContent).toBe(`run by ${ME.name}`);
    expect(row.querySelector(".msg-gutter .msg-agent-avatar")?.textContent).toBe("🔎");
    expect(row.getAttribute("aria-label")).toContain(`AI agent, run by ${ME.name}`);
    expect(row.querySelector(".msg-agent-thinking")?.textContent).toContain("Thinking");
    expect(view.button("Cancel", row)).not.toBeNull();
    expect(row.querySelector("[aria-label='Edit message']")).toBeNull();
  });

  test("running seen by another member: Thinking… without Cancel", async () => {
    const { view } = await openThread([reply(2, "running", { author: agentAuthor(PRIYA), agent: { state: "running", canCancel: false } })], { role: "member", canManage: false } as Partial<ChannelYou>, "member");
    const row = await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running") ? agentRow() : null);
    expect(row.querySelector(".msg-hook-by")?.textContent).toBe(`run by ${PRIYA.name}`);
    expect(view.button("Cancel", row)).toBeNull();
  });

  test("Cancel: the row says Cancelled.; a refusal or a finished run is said inline", async () => {
    const { view, server } = await openThread([reply(2, "running")]);
    let row = await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running") ? agentRow() : null);
    server.override("POST", /\/agent\/cancel$/, () => answer(409, { error: "Not running", code: "NOT_RUNNING" }));
    await view.click(view.button("Cancel", row)!);
    await view.waitFor(() => row.querySelector(".msg-inline-error")?.textContent === "It has already finished.");
    server.clearOverrides();
    server.override("POST", /\/agent\/cancel$/, () => answer(403, { error: "No", code: "NOT_ALLOWED" }));
    await view.click(view.button("Cancel", row)!);
    await view.waitFor(() => row.querySelector(".msg-inline-error")?.textContent === "Only the person who asked and the conversation's managers can cancel it.");
    server.clearOverrides();
    expect(view.button("Cancel", row)!.getAttribute("aria-label")).toBe("Cancel Research Agent's answer");
    view.button("Cancel", row)!.focus();
    await view.click(view.button("Cancel", row)!);
    // MSG-E fixes (B5): the row goes for everyone; you see a quiet note under the message that asked; focus goes to the thread's composer.
    await view.waitFor(() => agentRow() === null);
    expect(server.callsTo("POST", /\/agent\/cancel$/).map((call) => call.path)).toEqual(Array(3).fill(`/messages/messages/${messageId(2)}/agent/cancel`));
    const note = await view.waitFor(() => q(".msg-thread-pane .msg-cancel-note"));
    expect(note.textContent).toBe("Cancelled. Research Agent did not answer.");
    await view.waitFor(() => document.activeElement === q(".msg-thread-pane .msg-composer-input"));
    expect(row.isConnected).toBe(false);
  });

  test("done replaces Thinking… in place (the same row element), as Markdown; mentions in it are text", async () => {
    const { view } = await openThread([reply(2, "running")]);
    const row = await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running") ? agentRow() : null);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done", { markdown: `**Bold** answer for @[Ada](user:${ME.id})\n\n\`\`\`\ncode\n\`\`\`` }) });
    await view.waitFor(() => row.querySelector(".msg-body strong")?.textContent === "Bold");
    expect(agentRow()).toBe(row);
    expect(row.querySelector(".msg-agent-running")).toBeNull();
    expect(row.querySelector("pre")?.textContent).toContain("code");
    expect(row.querySelector("[data-user-id]")).toBeNull();
  });

  for (const code of AGENT_FAILURE_CODES) {
    test(`failed ${code}: one muted sentence, no retry`, async () => {
      const { view } = await openThread([reply(2, "failed", { agent: { state: "failed", error: code, canCancel: false } })]);
      const row = await view.waitFor(() => agentRow()?.querySelector(".msg-agent-note") ? agentRow() : null);
      expect(row.querySelector(".msg-agent-note")?.textContent).toBe(`Couldn't answer: ${agentErrorText(code, ME.name)}`);
      expect(view.button("Retry", row)).toBeNull();
    });
  }

  test("cancelled: “Cancelled.”", async () => {
    const { view } = await openThread([reply(2, "cancelled")]);
    await view.waitFor(() => agentRow()?.querySelector(".msg-agent-note")?.textContent === "Cancelled.");
  });

  test("deleting the mention removes the Thinking… row (its message.deleted frame)", async () => {
    const { view } = await openThread([reply(2, "running")]);
    await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running"));
    await frame("message.deleted", { type: "message.deleted", channelId: CHANNEL_ID, messageId: messageId(2) });
    await view.waitFor(() => !agentRow());
  });

  test("the timeline's thread summary: “Research Agent is thinking…” with its tile, then the normal summary", async () => {
    const { view } = await open(data({}, [message(1, { markdown: "Root question", author: ME })]));
    await view.waitFor(() => rowWith("Root question"));
    await frame("message.created", { type: "message.created", channelId: CHANNEL_ID, message: reply(2, "running") });
    await frame("thread.updated", { type: "thread.updated", channelId: CHANNEL_ID, message: message(1, { markdown: "Root question", author: ME, replyCount: 1, lastReplyAt: new Date().toISOString() }) });
    const summaryButton = await view.waitFor(() => rowWith("Root question")?.querySelector(".msg-thread-thinking") ? rowWith("Root question")!.querySelector(".msg-thread-summary") as HTMLElement : null);
    expect(summaryButton.querySelector(".msg-thread-thinking")?.textContent).toBe("Research Agent is thinking…");
    expect(summaryButton.querySelector(".msg-agent-avatar")).not.toBeNull();
    // Nothing moved focus to the thread (Slack: the poster is not taken there).
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    await view.waitFor(() => !rowWith("Root question")!.querySelector(".msg-thread-thinking"));
    expect(rowWith("Root question")!.querySelector(".msg-thread-count")?.textContent).toBe("1 reply");
    expect(rowWith("Root question")!.querySelector(".msg-thread-summary .msg-agent-avatar")).not.toBeNull();
  });

  test("a kept-alive hidden thread pane follows the answer while another view is open", async () => {
    const fake = data({}, [message(1, { markdown: "Root question", replyCount: 1 })]);
    fake.threads[ROOT] = [reply(2, "running")];
    const { view, server } = await open(fake, { path: [SEGMENT, "t", ROOT] });
    await view.waitFor(() => agentRow()?.querySelector(".msg-agent-running"));
    await view.click(q(".msg-view-row[href='/messages/threads']")!);
    await view.waitFor(() => q(".msg-view-pane") && window.location.pathname === "/messages/threads");
    const loads = server.callsTo("GET", /\/thread(\?|$)/).length;
    fake.threads[ROOT] = [reply(2, "done")];
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    // The hidden pane changed from the frame alone (no new load).
    await view.waitFor(() => agentRow()?.querySelector(".msg-body strong"));
    expect(server.callsTo("GET", /\/thread(\?|$)/).length).toBe(loads);
    await browser(view, "back");
    const row = await view.waitFor(() => agentRow()?.querySelector(".msg-body strong") ? agentRow() : null);
    expect(row.querySelector(".msg-agent-running")).toBeNull();
  });
});

// ---------------------------------------------------------------- views, forwards, search

const brief = (): ChannelBrief => { const view = channelView(); return { id: view.id, shortId: view.shortId, kind: view.kind, name: view.name, title: view.title, href: view.href, people: view.people }; };

describe("Threads view, forwards and search", () => {
  test("the Threads view's copies follow message.updated: a placeholder becomes the answer, a bot's card its update (D1588)", async () => {
    const fake = data();
    const root = message(1, { markdown: "Root question", replyCount: 2, following: true, threadUnread: 0 });
    const card = message(3, { threadRootId: ROOT, author: { id: "b0000000-0000-4000-8000-000000000003", name: "Deploy Bot", avatarUrl: null, kind: "integration" }, markdown: "", text: "Deploying", blocks: [{ type: "section", text: "Deploying v1…" }] as never });
    fake.b = { ...fake.b, threads: [{ root, latestReplies: [reply(2, "running"), card], unread: 0, channel: brief() } as FollowedThread] };
    const { view } = await open(fake, { path: ["threads"] });
    const threadCard = await view.waitFor(() => q(".msg-thread-card"));
    expect(threadCard.textContent).toContain("Thinking…");
    expect(threadCard.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(threadCard.textContent).toContain(`run by ${ME.name}`);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: reply(2, "done") });
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: { ...card, blocks: [{ type: "section", text: "Deployed v1 ✓" }], updatedAt: new Date().toISOString() } });
    await view.waitFor(() => q(".msg-thread-card")?.textContent?.includes("The answer") && q(".msg-thread-card")?.textContent?.includes("Deployed v1 ✓"));
    expect(q(".msg-thread-card")!.textContent).not.toContain("Thinking…");
    expect(q(".msg-thread-card")!.textContent).not.toContain("Deploying v1…");
  });

  test("a forwarded agent answer shows the AI badge and who ran it; no previews in the forward card", async () => {
    const { view } = await open(data({}, [message(6, {
      markdown: "FYI", previews: [], forward: { author: { name: "Research Agent", kind: "agent", runBy: "Asha" }, createdAt: new Date().toISOString(), text: "See /notes/x", markdown: "See [plan](/notes/plan-1)", blocks: null, source: { kind: "public", name: "general" }, files: [], mentions: { users: {}, channel: false, me: false } }
    })]));
    const row = await view.waitFor(() => rowWith("FYI")?.querySelector(".msg-forward") ? rowWith("FYI") : null);
    const forward = row.querySelector(".msg-forward")!;
    expect(forward.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(forward.textContent).toContain("run by Asha");
    expect(row.querySelector(".msg-preview")).toBeNull();
  });

  test("a search hit by an agent: its tile, AI and run by; no previews", async () => {
    const fake = data();
    fake.b = { ...fake.b, hits: [{ message: { id: messageId(2), seq: 2, channelId: CHANNEL_ID, threadRootId: ROOT, author: agentAuthor(), via: null, createdAt: new Date().toISOString(), editedAt: null, href: `/messages/${SEGMENT}/m/${messageId(2)}` }, snippet: "the answer", channel: brief() } as never] };
    const { view } = await open(fake, { path: ["search"] });
    await typeInto(q(".msg-search-field input") as HTMLInputElement, "answer");
    const hit = await view.waitFor(() => q(".msg-search-hit"));
    expect(hit.querySelector(".msg-agent-avatar")).not.toBeNull();
    expect(hit.querySelector(".msg-ai-badge")?.textContent).toBe("AI");
    expect(hit.textContent).toContain(`run by ${ME.name}`);
    expect(hit.querySelector(".msg-preview")).toBeNull();
  });
});

// ---------------------------------------------------------------- previews

const preview = (kind: string, title: string, extra: Partial<MessagePreview> = {}): MessagePreview => ({ href: `/${kind}s/${title.toLowerCase().replace(/\W+/g, "-")}`, kind, title, ...extra });
const PREVIEWS: MessagePreview[] = [
  preview("note", "Launch plan", { subtitle: "Updated by Priya", icon: "file-text" }),
  preview("card", "MYT-12 Fix the build", { href: "/tasks/MYT-12", subtitle: "In progress", icon: "square-check" }),
  { href: `/messages/${SEGMENT}/m/${messageId(9)}`, kind: "message", title: "Priya Patel: we ship Friday", subtitle: "in #engineering", icon: "message-square" }
];

describe("previews of Nook links (D1587)", () => {
  test("one card per entry: kind icon, kind label, title, subtitle; each card is one link; none for a message without previews", async () => {
    const { view } = await open(data({}, [message(1, { markdown: "Read these", previews: PREVIEWS }), message(2, { markdown: "Nothing here https://example.com", previews: [] })]));
    const row = await view.waitFor(() => rowWith("Read these")?.querySelector(".msg-preview") ? rowWith("Read these") : null);
    const cards = [...row.querySelectorAll<HTMLAnchorElement>(".msg-preview")];
    expect(cards.map((card) => card.getAttribute("href"))).toEqual(PREVIEWS.map((item) => item.href));
    expect(cards.map((card) => card.querySelector(".msg-preview-kind")?.textContent)).toEqual(["Note", "Card", "Message"]);
    expect(cards.map((card) => card.querySelector(".msg-preview-title")?.textContent)).toEqual(["Launch plan", "MYT-12 Fix the build", "Priya Patel: we ship Friday"]);
    expect(cards[2]!.querySelector(".msg-preview-sub")?.textContent).toBe("in #engineering");
    expect(cards.every((card) => card.tagName === "A" && card.querySelector("a, button") === null && card.querySelector(".msg-preview-icon svg") !== null)).toBe(true);
    // After the files line and before the reactions.
    expect(row.querySelector(".msg-previews")!.compareDocumentPosition(row.querySelector(".msg-body")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(rowWith("Nothing here")!.querySelector(".msg-preview, .msg-previews, .msg-previews-wait")).toBeNull();
  });

  test("a click opens the target inside the app (the renderer's Nook-link path), never a page load", async () => {
    const { view } = await open(data({}, [message(1, { markdown: "Read these", previews: PREVIEWS })]));
    const card = await view.waitFor(() => rowWith("Read these")?.querySelectorAll(".msg-preview")[1] as HTMLElement | undefined);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => { card.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(openedPaths).toEqual(["/tasks/MYT-12"]);
    // A new tab (⌘/Ctrl-click) is the browser's.
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true });
    await act(async () => { card.dispatchEvent(modified); });
    expect(modified.defaultPrevented).toBe(false);
    expect(openedPaths).toHaveLength(1);
  });

  test("hostile titles are text; a preview whose href is not a relative app path draws nothing", async () => {
    const hostile = "<img src=x onerror=alert(1)> **bold**";
    const { view } = await open(data({}, [message(1, { markdown: "Hostile", previews: [
      preview("note", "Safe", { title: hostile, subtitle: "<script>x</script>" }),
      { href: "https://evil.example/notes/x", kind: "note", title: "Outside" },
      { href: "//evil.example/x", kind: "note", title: "Protocol relative" },
      { href: "javascript:alert(1)", kind: "note", title: "Script" }
    ] })]));
    const row = await view.waitFor(() => rowWith("Hostile")?.querySelector(".msg-preview") ? rowWith("Hostile") : null);
    expect(row.querySelectorAll(".msg-preview")).toHaveLength(1);
    expect(row.querySelector(".msg-preview-title")?.textContent).toBe(hostile);
    expect(row.querySelector(".msg-preview img, .msg-preview script, .msg-preview strong")).toBeNull();
    expect(row.textContent).not.toContain("Outside");
  });

  test("an edit's frame brings the new previews (the cards follow message.updated)", async () => {
    const { view } = await open(data({}, [message(1, { markdown: "Edit me", previews: [PREVIEWS[0]!] })]));
    await view.waitFor(() => rowWith("Edit me")?.querySelectorAll(".msg-preview").length === 1);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: message(1, { markdown: "Edit me again", editedAt: new Date().toISOString(), previews: [PREVIEWS[1]!, PREVIEWS[2]!] }) });
    await view.waitFor(() => rowWith("Edit me again")?.querySelectorAll(".msg-preview").length === 2);
    await frame("message.updated", { type: "message.updated", channelId: CHANNEL_ID, message: message(1, { markdown: "No links", editedAt: new Date().toISOString(), previews: [] }) });
    await view.waitFor(() => rowWith("No links") && !rowWith("No links")!.querySelector(".msg-preview"));
  });

  test("the sender's pending row has none; the ack adds them under the same row element, the last row, growing downward", async () => {
    const fake = data();
    const { view, server } = await open(fake);
    let release: () => void = () => undefined;
    server.override("POST", /\/channels\/[^/]+\/messages$/, async (_m, call) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { message: message(77, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId, previews: [PREVIEWS[0]!] }), duplicate: false };
    });
    await typeInto(composer(), "See [plan](/notes/launch-plan)");
    await key(composer(), { key: "Enter" });
    const pending = await view.waitFor(() => q(`${ACTIVE} .msg-pending`));
    expect(pending.querySelector(".msg-preview, .msg-previews-wait")).toBeNull();
    const key0 = pending.getAttribute("data-key");
    const rowsBefore = qa(`${ACTIVE} .msg-rows > li`);
    await act(async () => { release(); });
    const acked = await view.waitFor(() => q(`${ACTIVE} .msg-rows > li[data-key='${key0}'] .msg-preview`) ? q(`${ACTIVE} .msg-rows > li[data-key='${key0}']`) : null);
    // Same key, the last row; nothing above it changed.
    expect(qa(`${ACTIVE} .msg-rows > li`).at(-1)).toBe(acked);
    expect(qa(`${ACTIVE} .msg-rows > li`).slice(0, -1)).toEqual(rowsBefore.slice(0, -1));
  });
});

// ---------------------------------------------------------------- lazy parts

describe("a part that fails to load (D1588)", () => {
  test("says so in its place with Retry; Retry imports it again; never the app's error boundary", async () => {
    let attempts = 0;
    const Part = lazyPart("testpart", async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module: /assets/TestPart-x.js");
      return function Loaded({ word }: { word: string }) { return <p className="loaded">{word}</p>; };
    });
    const view = await render(<main><Suspense fallback={<p className="waiting" />}><Part word="Hello" /></Suspense><p className="sibling">still here</p></main>);
    const notice = await view.waitFor(() => q(".msg-part-failed"));
    expect(notice.textContent).toContain("This part couldn't load.");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(q(".sibling")?.textContent).toBe("still here");
    expect(view.button("Close", notice)).toBeNull();
    await view.click(view.button("Retry", notice)!);
    await view.waitFor(() => q(".loaded")?.textContent === "Hello");
    expect(attempts).toBe(2);
    expect(q(".msg-part-failed")).toBeNull();
  });

  test("one notice per failed part on screen (MSG-E fixes A4); Retry in it tries every place the part failed", async () => {
    let attempts = 0;
    const Part = lazyPart("testmany", async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module: /assets/TestMany-x.js");
      return function Loaded({ word }: { word: string }) { return <p className="loaded">{word}</p>; };
    });
    const view = await render(<main><Suspense fallback={null}><Part word="one" /></Suspense><Suspense fallback={null}><Part word="two" /></Suspense><Suspense fallback={null}><Part word="three" /></Suspense></main>);
    await view.waitFor(() => qa(".msg-part-failed").length === 1);
    await wait(20);
    expect(qa(".msg-part-failed")).toHaveLength(1);
    expect(qa("[role='alert']")).toHaveLength(1);
    await view.click(view.button("Retry", q(".msg-part-failed")!)!);
    await view.waitFor(() => qa(".loaded").map((item) => item.textContent).join() === "one,two,three");
    expect(qa(".msg-part-failed")).toHaveLength(0);
  });

  test("a second failure offers Reload, not Retry (a browser may keep the failed module)", async () => {
    const Part = lazyPart("testtwice", async () => { throw new TypeError("Failed to fetch dynamically imported module: /assets/TestTwice-x.js"); });
    const view = await render(<main><Suspense fallback={null}><Part /></Suspense></main>);
    const first = await view.waitFor(() => q(".msg-part-failed"));
    await view.click(view.button("Retry", first)!);
    const second = await view.waitFor(() => q(".msg-part-failed")?.textContent?.includes("still") ? q(".msg-part-failed") : null);
    expect(view.button("Retry", second)).toBeNull();
    expect(view.button("Reload", second)).not.toBeNull();
  });

  test("a quiet part (previews) shows nothing when its code fails, and the next mount tries again", async () => {
    let attempts = 0;
    const Part = lazyPart("testquiet", async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module: /assets/TestQuiet-x.js");
      return function Loaded() { return <p className="loaded">card</p>; };
    }, { quiet: true });
    const view = await render(<main><Suspense fallback={null}><Part /></Suspense><Suspense fallback={null}><Part /></Suspense></main>);
    await wait(30);
    expect(qa(".msg-part-failed")).toHaveLength(0);
    expect(qa("[role='alert']")).toHaveLength(0);
    expect(qa(".loaded")).toHaveLength(0);
    await view.unmount();
    const again = await render(<main><Suspense fallback={null}><Part /></Suspense></main>);
    await again.waitFor(() => qa(".loaded").length === 1);
    expect(attempts).toBe(2);
  });

  test("a real render error in a loaded part is not swallowed: it reaches the boundary above", async () => {
    const Part = lazyPart("testbug", async () => function Broken(): ReactNode { throw new Error("render bug"); });
    const caught: unknown[] = [];
    class Outer extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch(error: unknown) { caught.push(error); }
      render() { return this.state.failed ? <p className="outer-caught">caught</p> : this.props.children; }
    }
    const quietError = console.error;
    console.error = () => undefined;
    try {
      const view = await render(<Outer><Suspense fallback={null}><Part /></Suspense></Outer>);
      await view.waitFor(() => q(".outer-caught"));
    } finally {
      console.error = quietError;
    }
    expect((caught[0] as Error).message).toBe("render bug");
    expect(q(".msg-part-failed")).toBeNull();
  });

  test("a soft preload that fails never throws or reloads", async () => {
    const { preloadPart } = await import("../src/messages/lazyPart");
    let called = 0;
    preloadPart("testpreload", async () => { called += 1; throw new TypeError("offline"); });
    await wait(10);
    expect(called).toBe(1);
  });

  test("a dialog's notice floats with Close", async () => {
    let closed = 0;
    const Dialog = lazyPart("testdialog", async () => { throw new TypeError("Importing a module script failed."); }, true);
    const view = await render(<Suspense fallback={null}><Dialog onClose={() => { closed += 1; }} /></Suspense>);
    // MSG-E fixes (A4): a small panel centred where the sheet would be, never over the composer.
    const notice = await view.waitFor(() => q(".msg-part-floating > .msg-part-failed.msg-part-panel"));
    expect(view.button("Retry", notice)).not.toBeNull();
    await view.click(view.button("Close", notice)!);
    expect(closed).toBe(1);
  });
});

describe("the chunk boundary", () => {
  test("the new UI (agent parts, previews, sheets) is never imported statically by the Messages chunk", () => {
    const dir = join(import.meta.dir, "..", "src", "messages");
    // MSG-F (the chunk budget): the row's after-a-click parts and the composer's chips joined them.
    const lazyOnly = ["AgentParts", "PreviewCards", "Sheets", "Views", "DetailsSheet", "ChannelDialogs", "DmPicker", "CardActions", "RowParts", "ComposerParts"];
    for (const file of readdirSync(dir).filter((name) => /\.tsx?$/.test(name))) {
      const source = readFileSync(join(dir, file), "utf8");
      for (const target of lazyOnly) {
        if (file.startsWith(`${target}.`)) continue;
        // `import type` is erased; anything else naming the module statically would pull it into the chunk.
        expect({ file, target, imports: new RegExp(`^import (?!type )[^;]*from "\\./${target}"`, "m").test(source) }).toEqual({ file, target, imports: false });
        // MSG-E fixes (C): a re-export (`export … from`) pulls the module in just the same.
        expect({ file, target, reexports: new RegExp(`^export (?!type )[^;]*from "\\./${target}"`, "m").test(source) }).toEqual({ file, target, reexports: false });
      }
    }
    // The lazy chunks import nothing of the Messages chunk's state (the bundler would split it).
    for (const file of ["AgentParts.tsx", "PreviewCards.tsx", "ComposerParts.tsx"]) expect(readFileSync(join(dir, file), "utf8")).not.toMatch(/from "\.\/(store|storeModel|api|MessageRow|MessagesApp)"/);
    // MSG-E closing (the 60 KB budget): the Pins pane rides in the views' chunk; it reads no store value itself (its host does).
    expect(readFileSync(join(dir, "MessagesApp.tsx"), "utf8")).not.toMatch(/^import (?!type )[^;]*from "\.\/PinsPane"/m);
    expect(readFileSync(join(dir, "PinsPane.tsx"), "utf8")).not.toMatch(/^import (?!type )[^;]*from "\.\/(store|storeModel|MessagesApp|MessageRow)"/m);
  });

  test("MSG-F: the pages' model and the after-a-click parts stay out of the Messages chunk", () => {
    const dir = join(import.meta.dir, "..", "src", "messages");
    // Only the lazy views (and the details' Integrations) read the pages' model.
    const readers = readdirSync(dir).filter((name) => /\.tsx?$/.test(name) && /from "\.\/viewsPageModel"/.test(readFileSync(join(dir, name), "utf8")));
    expect(readers.sort()).toEqual(["Integrations.tsx", "PinsPane.tsx", "Views.tsx"]);
    // The row keeps the message on screen while the edit box's code loads (no blank row, nothing moves first).
    const row = readFileSync(join(dir, "MessageRow.tsx"), "utf8");
    expect(row).toMatch(/<Suspense fallback=\{shown\}><EditBox message=\{message\} \/><\/Suspense>/);
    expect(row).not.toMatch(/function EditForm|function FullReactionPicker|function PostNoticeBar/);
    // The composer's chips get the attach helpers handed in (ComposerParts imports nothing of the chunk but types).
    expect(readFileSync(join(dir, "ComposerParts.tsx"), "utf8")).not.toMatch(/^import (?!type )[^;]*from "\.\/(?!\.)/m);
  });
});
