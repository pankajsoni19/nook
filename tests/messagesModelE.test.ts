import { describe, expect, test } from "bun:test";
import { agentMentionMarkdown, type MentionableAgent, type MessageView } from "../shared/messages";
import { AGENTS_IDLE, agentRows, withAgents, chipPlan, displayMentions, holdsAgent, insertMentionRow, NO_MENTIONS, ONE_AGENT, plainMentions, storedMentions, type MentionToken } from "../src/ui/mentions/mentionTokensModel";
import { applyEvent, forgetAgentReply, initialState, setNotice, trackAgentReply, type MessagesState } from "../src/messages/storeModel";
import { CHANNEL_ID, message, messageId, ME, PRIYA } from "./support/messagesFixtures";

/**
 * Messages MSG-E models (docs/plan/MESSAGES.md §10, D1581–D1588): the @ list's Agents group and the
 * agent token (D1545 map → `@[Name](agent:<id>)`), chips only for recorded agent mentions (D1548),
 * the poster's refusal notice, the thread summary's agent, the views' live copies (D1588), and the
 * preview and cancel helpers of the lazy chunks.
 */

const agent = (n: number, name: string, extra: Partial<MentionableAgent> = {}): MentionableAgent =>
  ({ id: `0a6e0000-0000-4000-8000-${String(n).padStart(12, "0")}`, name, icon: "🔎", color: "#5b5bd6", description: `${name} helps`, ...extra });
const RESEARCH = agent(1, "Research Agent");
const WRITER = agent(2, "Writer");
const SEARCHER = agent(3, "Code Searcher");
const TRANSLATE = agent(4, "Translate");

describe("the @ list's Agents group (D1584)", () => {
  test("typed: matches ranked by where the name matches (start, a word, inside), then by name; others left out", () => {
    const rows = agentRows([TRANSLATE, SEARCHER, RESEARCH, WRITER], "sea");
    expect(rows.map((row) => row.kind === "agent" ? row.agent.name : row.kind)).toEqual(["Code Searcher", "Research Agent"]);
    expect(agentRows([TRANSLATE, RESEARCH], "re").map((row) => row.kind === "agent" ? row.agent.name : row.kind)).toEqual(["Research Agent"]);
  });

  test("nothing typed: the first three and a Show all row; `all` shows every one", () => {
    const rows = agentRows([RESEARCH, WRITER, SEARCHER, TRANSLATE], "");
    expect(rows).toHaveLength(AGENTS_IDLE + 1);
    expect(rows.at(-1)).toEqual({ kind: "more", count: 4 });
    expect(agentRows([RESEARCH, WRITER, SEARCHER, TRANSLATE], "", { all: true }).filter((row) => row.kind === "agent")).toHaveLength(4);
    expect(agentRows([RESEARCH], "")).toEqual([{ kind: "agent", agent: RESEARCH }]);
    expect(agentRows([], "x")).toEqual([]);
  });

  test("the group sits after the people in the conversation (at most four), before @channel and people who are not (QA 1280; MSG-E fixes A3)", () => {
    const member = { kind: "person" as const, person: { ...PRIYA, member: true } };
    const outsider = { kind: "person" as const, person: { ...ME, id: "x", name: "Bare Person", member: false } };
    const agents = agentRows([RESEARCH], "");
    expect(withAgents([member, { kind: "channel" }, outsider], agents).map((row) => row.kind)).toEqual(["person", "agent", "channel", "person"]);
    expect(withAgents([member], agents).map((row) => row.kind)).toEqual(["person", "agent"]);
    expect(withAgents([outsider], agents).map((row) => row.kind)).toEqual(["agent", "person"]);
    expect(withAgents([member], [])).toEqual([member]);
  });

  test("one agent per message: with one in the box every agent row is disabled with the reason", () => {
    const rows = agentRows([RESEARCH, WRITER], "", { taken: true });
    expect(rows.every((row) => row.kind === "agent" && row.disabled === ONE_AGENT)).toBe(true);
    expect(ONE_AGENT).toBe("One agent per message");
  });

  test("a pick writes @Name (never the id) and a token that turns into the agent syntax on send", () => {
    const picked = insertMentionRow("ask @res", { start: 4, query: "res" } as never, 8, { kind: "agent", agent: RESEARCH }, CHANNEL_ID);
    expect(picked.text).toBe("ask @Research Agent ");
    expect(picked.text).not.toContain(RESEARCH.id);
    expect(picked.token).toEqual({ text: "@Research Agent", kind: "agent", id: RESEARCH.id, at: 4 });
    const stored = storedMentions(`${picked.text}what now?`, [picked.token], { channelId: CHANNEL_ID });
    expect(stored).toBe(`ask ${agentMentionMarkdown("Research Agent", RESEARCH.id)} what now?`);
    expect(stored).toBe(`ask @[Research Agent](agent:${RESEARCH.id}) what now?`);
  });

  test("an agent token edited away stays text; holdsAgent follows the box", () => {
    const token: MentionToken = { text: "@Writer", kind: "agent", id: WRITER.id, at: 0 };
    expect(holdsAgent("@Writer hi", [token])).toBe(true);
    expect(holdsAgent("@Writers hi", [token])).toBe(false);
    expect(storedMentions("@Writers hi", [token], { channelId: CHANNEL_ID })).toBe("@Writers hi");
    expect(holdsAgent("@Writer hi", [{ ...token, kind: "user" }])).toBe(false);
    // In code it is left as written.
    expect(storedMentions("`@Writer` hi", [token], { channelId: CHANNEL_ID })).toBe("`@Writer` hi");
  });

  test("a stored agent mention opens in a box as @Name with its token (an edit keeps it as it was)", () => {
    const markdown = `hey ${agentMentionMarkdown("Writer", WRITER.id)} and @[Priya Patel](user:${PRIYA.id})`;
    const opened = displayMentions(markdown, { users: { [PRIYA.id]: "Priya Patel" }, channel: false, me: false, agents: { [WRITER.id]: "Writer" } });
    expect(opened.text).toBe("hey @Writer and @Priya Patel");
    expect(storedMentions(opened.text, opened.tokens, { channelId: CHANNEL_ID })).toBe(markdown);
    expect(plainMentions(markdown, { users: {}, channel: false, me: false, agents: { [WRITER.id]: "Writer 2" } })).toBe("hey @Writer 2 and @Priya Patel");
  });
});

describe("agent chips only where the server recorded the mention (D1548, T802)", () => {
  const nonce = "nonce1";
  const token = agentMentionMarkdown("Research Agent", RESEARCH.id);
  test("recorded: a chip; not recorded (refused, forged, plain link): text", () => {
    expect(chipPlan(`${token} hi`, { users: {}, channel: false, me: false, agents: { [RESEARCH.id]: "Research Agent" } }, CHANNEL_ID, nonce).chips).toEqual([{ kind: "agent", id: RESEARCH.id, label: "Research Agent" }]);
    expect(chipPlan(`${token} hi`, NO_MENTIONS, CHANNEL_ID, nonce).chips).toEqual([]);
    expect(chipPlan(`${token} hi`, { users: { [RESEARCH.id]: "x" }, channel: false, me: false }, CHANNEL_ID, nonce).chips).toEqual([]);
    expect(chipPlan(`[Research Agent](agent:${RESEARCH.id})`, { users: {}, channel: false, me: false, agents: { [RESEARCH.id]: "R" } }, CHANNEL_ID, nonce).chips).toEqual([]);
  });

  test("only the first agent token can be a chip (one agent per message)", () => {
    const two = `${agentMentionMarkdown("Writer", WRITER.id)} then ${token}`;
    const plan = chipPlan(two, { users: {}, channel: false, me: false, agents: { [RESEARCH.id]: "Research Agent" } }, CHANNEL_ID, nonce);
    expect(plan.chips).toEqual([]);
    expect(plan.markdown).toBe(two);
  });

  test("an unsent row (mentions null) shows an agent token as text (MSG-E fixes C); a person named like an agent stays a person", () => {
    expect(chipPlan(token, null, CHANNEL_ID, nonce).chips).toEqual([]);
    expect(chipPlan(`@[Research Agent](user:${PRIYA.id})`, { users: { [PRIYA.id]: "Research Agent" }, channel: false, me: false }, CHANNEL_ID, nonce).chips[0]!.kind).toBe("user");
  });
});

const agentReply = (seq: number, state: "running" | "done" | "failed" | "cancelled", extra: Partial<MessageView> = {}): MessageView => message(seq, {
  threadRootId: messageId(1), markdown: state === "done" ? "The answer" : "", text: state === "done" ? "The answer" : "",
  author: { id: RESEARCH.id, name: "Research Agent", avatarUrl: null, kind: "agent", icon: "🔎", color: "#5b5bd6", runBy: { id: ME.id, name: ME.name } },
  agent: { state, canCancel: state === "running" }, ...extra
});

describe("the store: refusals, the thread's agent, live copies", () => {
  const base = (): MessagesState => initialState(ME.id);

  test("a refusal is a notice of its own (dismissed like the others); none when the post said nothing", () => {
    const state = setNotice(base(), "m1", { notInChannel: [], warnings: [], agent: "AGENTS_OFF" });
    expect(state.notices.m1?.agent).toBe("AGENTS_OFF");
    expect(setNotice(base(), "m1", { notInChannel: [], warnings: [], agent: null }).notices.m1).toBeUndefined();
    expect(setNotice(state, "m1", null).notices.m1).toBeUndefined();
  });

  test("the placeholder's frame marks its thread as thinking; the answer's frame ends it; a delete forgets it", () => {
    let state = applyEvent(base(), { type: "message.created", channelId: CHANNEL_ID, message: agentReply(5, "running") } as never);
    expect(state.agentThreads?.[messageId(1)]).toMatchObject({ id: messageId(5), running: true });
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, message: agentReply(5, "done") } as never);
    expect(state.agentThreads?.[messageId(1)]?.running).toBe(false);
    expect(state.live?.[messageId(5)]?.markdown).toBe("The answer");
    state = applyEvent(state, { type: "message.deleted", channelId: CHANNEL_ID, messageId: messageId(5) } as never);
    // MSG-E fixes (B4): the entry stays as "seen, gone" (an older root's agentRunning cannot bring it back), not thinking, no avatar.
    expect(state.agentThreads?.[messageId(1)]).toMatchObject({ running: false, gone: true });
  });

  test("a person's reply or a top-level agent row is not tracked; an older reply's update never hides a newer run", () => {
    expect(trackAgentReply(base(), message(2, { threadRootId: messageId(1) }))).toEqual(base());
    expect(trackAgentReply(base(), agentReply(2, "running", { threadRootId: null }))).toEqual(base());
    let state = trackAgentReply(base(), agentReply(6, "running"));
    state = trackAgentReply(state, agentReply(5, "done"));
    expect(state.agentThreads?.[messageId(1)]?.id).toBe(messageId(6));
    expect(forgetAgentReply(state, "nope")).toBe(state);
  });

  test("live copies keep the newest frame per message and stay bounded", () => {
    let state = base();
    for (let seq = 1; seq <= 205; seq += 1) state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, message: message(seq) } as never);
    expect(Object.keys(state.live ?? {})).toHaveLength(200);
    expect(state.live?.[messageId(1)]).toBeUndefined();
    expect(state.live?.[messageId(205)]).toBeTruthy();
    // A reaction frame is not a copy.
    expect(applyEvent(base(), { type: "reaction.changed", channelId: CHANNEL_ID, messageId: messageId(1), reactions: [] } as never).live).toBeUndefined();
  });
});

describe("the lazy chunks' helpers", () => {
  test("previews: only relative app paths are drawn, at most three", async () => {
    const { safePreviews } = await import("../src/messages/MessageRow");
    const ok = { href: "/notes/plan-abc", kind: "note", title: "Plan" };
    expect(safePreviews([ok, { ...ok, href: "https://evil.example/x" }, { ...ok, href: "//evil.example/x" }, { ...ok, href: "/\\evil" }, { ...ok, href: "javascript:alert(1)" }, { ...ok, href: "/a b" }])).toEqual([ok]);
    expect(safePreviews([ok, ok, ok, ok])).toHaveLength(3);
    expect(safePreviews(undefined)).toEqual([]);
  });

  test("kind labels and icons: known kinds, a module's kind as a word, unknown icon names draw a link", async () => {
    const { kindLabel, iconOf } = await import("../src/messages/PreviewCards");
    expect(["note", "card", "document", "channel", "message", "goal", "time_entry", ""].map(kindLabel)).toEqual(["Note", "Card", "File", "Channel", "Message", "Goal", "Time entry", "Link"]);
    const { Hash, Link2, FileText } = await import("lucide-react");
    expect(iconOf({ kind: "channel", icon: "hash" })).toBe(Hash);
    expect(iconOf({ kind: "note" })).toBe(FileText);
    expect(iconOf({ kind: "weird", icon: "<script>" })).toBe(Link2);
  });

  test("Cancel's errors in plain words", async () => {
    const { cancelErrorText } = await import("../src/messages/AgentParts");
    const { ApiError } = await import("../src/api");
    expect(cancelErrorText(new ApiError("x", 403, { code: "NOT_ALLOWED" }))).toBe("Only the person who asked and the conversation's managers can cancel it.");
    expect(cancelErrorText(new ApiError("x", 409, { code: "NOT_RUNNING" }))).toBe("It has already finished.");
    expect(cancelErrorText(new ApiError("x", 404, { code: "NOT_FOUND" }))).toBe("This is no longer available.");
    expect(cancelErrorText(new TypeError("fetch failed"))).toBe("Could not reach Nook. Try again in a moment.");
    expect(cancelErrorText(new ApiError("x", 500, {}))).toBe("Could not cancel. Try again in a moment.");
  });
});
