import { describe, expect, test } from "bun:test";
import type { MentionableAgent, MentionablePerson } from "../shared/messages";
import {
  displayMentions, holdsAgent, insertMentionRow, liveTokens, nameMatch, PEOPLE_BEFORE_AGENTS, agentRows, rebaseTokens, storedMentions, textEdit, tokensAfterPick, withAgents,
  type MentionRow, type MentionToken
} from "../src/ui/mentions/mentionTokensModel";
import { applyFormat } from "../src/messages/formatModel";
import { applyEvent, dropChannel, initialState, noteCancelled, removeAgentReply, replaceMessage, summaryTiles, thinkingName, trackAgentReply, applyThreadPage, type MessagesState } from "../src/messages/storeModel";
import { threadLiveKey } from "../src/messages/viewsModel";
import { cardReplies, fresherCopy } from "../src/messages/viewsPageModel";
import { CHANNEL_ID, message, messageId, ME } from "./support/messagesFixtures";

/**
 * MSG-E fixes, the composer's mention model: tokens bound to their place (A2: a person's mention is
 * never sent as an agent's, two people of one name never swap) and where agents stand in the @ list (A3).
 */

const CH = "c0c0c0c0-0000-4000-8000-000000000001";
const AGENT = "a9e00000-0000-4000-8000-000000000001";
const ALEX_A = "a1e00000-0000-4000-8000-00000000000a";
const ALEX_B = "a1e00000-0000-4000-8000-00000000000b";
const agent = (id: string, name: string): MentionableAgent => ({ id, name, icon: null, color: null, description: "" });
const person = (id: string, name: string, member = true): MentionablePerson => ({ id, name, avatarUrl: null, kind: "person", member });

/** A box: its text, its tokens, edited as the browser would (the caret after each edit) or picked from the list. */
class Box {
  text = "";
  tokens: MentionToken[] = [];
  /** Types or pastes `insert` over [start, end) (a selection), the caret after it. */
  edit(start: number, end: number, insert: string) {
    const next = this.text.slice(0, start) + insert + this.text.slice(end);
    this.tokens = rebaseTokens(this.tokens, this.text, next, start + insert.length);
    this.text = next;
    return this;
  }
  type(insert: string) { return this.edit(this.text.length, this.text.length, insert); }
  /** Backspace `count` times at the end. */
  backspace(count = 1) { for (let index = 0; index < count; index += 1) this.edit(this.text.length - 1, this.text.length, ""); return this; }
  /** Opens the list at the "@" just typed at the end and picks `row`. */
  pick(row: MentionRow) {
    const start = this.text.lastIndexOf("@");
    const caret = this.text.length;
    const picked = insertMentionRow(this.text, { start, query: this.text.slice(start + 1, caret) } as never, caret, row, CH);
    this.tokens = tokensAfterPick(this.tokens, this.text, caret, picked);
    this.text = picked.text;
    return this;
  }
  /** A whole-text write without a caret (the format bar, a draft): the longest common start and end. */
  write(next: string) { this.tokens = rebaseTokens(this.tokens, this.text, next); this.text = next; return this; }
  stored(known?: Map<string, string | null>) { return storedMentions(this.text, this.tokens, { channelId: CH, known }); }
}

describe("A2: a token is bound to its place and kind, never matched by its text", () => {
  test("pick agent Alex, delete it, pick person Alex: the PERSON is sent (the reviewer's sameName probe)", () => {
    const selectAll = new Box().type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") });
    expect(holdsAgent(selectAll.text, selectAll.tokens)).toBe(true);
    selectAll.edit(0, selectAll.text.length, "").type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") });
    expect(selectAll.stored()).toBe(`@[Alex](user:${ALEX_A}) `);
    expect(holdsAgent(selectAll.text, selectAll.tokens)).toBe(false);
    // Backspacing character by character instead.
    const keys = new Box().type("ask ").type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") });
    keys.backspace(6).type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") });
    expect(keys.stored()).toBe(`ask @[Alex](user:${ALEX_A}) `);
    expect(keys.stored()).not.toContain("agent:");
  });

  test("agent Alex and person Alex both in the box: each by its place; deleting the agent leaves the person", () => {
    const box = new Box().type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") }).type("and ").type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") });
    expect(box.stored()).toBe(`@[Alex](agent:${AGENT}) and @[Alex](user:${ALEX_A}) `);
    // Select "@Alex and " (the agent and the word) and delete it: the caret stays at 0.
    box.edit(0, 10, "");
    expect(box.text).toBe("@Alex ");
    expect(box.stored()).toBe(`@[Alex](user:${ALEX_A}) `);
    expect(holdsAgent(box.text, box.tokens)).toBe(false);
  });

  test("two people named Alex: deleting the first never hands the second's place to the first", () => {
    const box = new Box().type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") }).type("@").pick({ kind: "person", person: person(ALEX_B, "Alex") });
    expect(box.stored()).toBe(`@[Alex](user:${ALEX_A}) @[Alex](user:${ALEX_B}) `);
    box.edit(0, 6, "");
    expect(box.stored()).toBe(`@[Alex](user:${ALEX_B}) `);
  });

  test("deleted and retyped by hand: plain text, no token (a typed name converts only through `known`, never to an agent)", () => {
    const box = new Box().type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") });
    box.backspace(2).type("x ");
    expect(box.text).toBe("@Alex ");
    expect(box.tokens).toEqual([]);
    expect(box.stored()).toBe("@Alex ");
    expect(holdsAgent(box.text, box.tokens)).toBe(false);
    expect(box.stored(new Map([["Alex", ALEX_A]]))).toBe(`@[Alex](user:${ALEX_A}) `);
  });

  test("a paste: pasted @Name is text; a paste over a token drops it", () => {
    const pasted = new Box().edit(0, 0, "@Alex hi");
    expect(pasted.stored()).toBe("@Alex hi");
    const over = new Box().type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") });
    over.edit(0, 5, "@Alan");
    expect(over.tokens).toEqual([]);
    expect(over.stored()).toBe("@Alan ");
  });

  test("undo of a delete restores the text, not the token (plain text, never the wrong one)", () => {
    const box = new Box().type("@").pick({ kind: "agent", agent: agent(AGENT, "Alex") });
    box.edit(0, box.text.length, "");
    box.edit(0, 0, "@Alex ");
    expect(box.stored()).toBe("@Alex ");
  });

  test("edits before, inside and after a token", () => {
    const box = new Box().type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") }).type("hi");
    box.edit(0, 0, "hey ");
    expect(box.tokens.map((token) => token.at)).toEqual([4]);
    expect(box.stored()).toBe(`hey @[Alex](user:${ALEX_A}) hi`);
    box.type(" there");
    expect(box.stored()).toBe(`hey @[Alex](user:${ALEX_A}) hi there`);
    // Inside the name: no longer the one picked.
    box.edit(7, 7, "e");
    expect(box.text).toBe("hey @Aleex hi there");
    expect(box.tokens).toEqual([]);
    expect(box.stored()).toBe("hey @Aleex hi there");
  });

  test("formatting around a token moves it (wrap and unwrap); formatting over part of it drops it", () => {
    const box = new Box().type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") }).type("hi");
    const bold = applyFormat({ text: box.text, start: 0, end: 5 }, "bold");
    box.write(bold.text);
    expect(box.text).toBe("**@Alex** hi");
    expect(box.stored()).toBe(`**@[Alex](user:${ALEX_A})** hi`);
    box.write("@Alex hi");
    expect(box.stored()).toBe(`@[Alex](user:${ALEX_A}) hi`);
    const quote = applyFormat({ text: box.text, start: 0, end: 0 }, "quote");
    box.write(quote.text);
    expect(box.stored()).toContain(`user:${ALEX_A}`);
    const half = new Box().type("@").pick({ kind: "person", person: person(ALEX_A, "Alex") });
    half.write("@**Al**ex ");
    expect(half.tokens).toEqual([]);
  });

  test("a draft restores each token at its place (agent and person of one name round-trip)", () => {
    const markdown = `@[Alex](agent:${AGENT}) asks @[Alex](user:${ALEX_A})`;
    const opened = displayMentions(markdown, null);
    expect(opened.text).toBe("@Alex asks @Alex");
    expect(opened.tokens.map((token) => [token.kind, token.at])).toEqual([["agent", 0], ["user", 11]]);
    expect(storedMentions(opened.text, opened.tokens, { channelId: CH })).toBe(markdown);
    // An edit before both moves both.
    const moved = rebaseTokens(opened.tokens, opened.text, `Q: ${opened.text}`, 3);
    expect(storedMentions(`Q: ${opened.text}`, moved, { channelId: CH })).toBe(`Q: ${markdown}`);
  });

  test("textEdit uses the caret to tell equal text apart; liveTokens wants the whole name at its place", () => {
    expect(textEdit("@Alex @Alex", "@Alex", 0)).toEqual({ start: 0, oldEnd: 6, newEnd: 0 });
    expect(textEdit("@Alex @Alex", "@Alex", 5)).toEqual({ start: 5, oldEnd: 11, newEnd: 5 });
    expect(textEdit("same", "same", 2)).toBeNull();
    const token: MentionToken = { text: "@Alex", kind: "agent", id: AGENT, at: 0 };
    expect(liveTokens("@Alexa", [token]).size).toBe(0);
    expect(liveTokens("`@Alex`", [{ ...token, at: 1 }]).size).toBe(0);
    expect(liveTokens("@Alex.", [token]).size).toBe(1);
  });
});

describe("A3: where agents stand in the @ list", () => {
  const people = (count: number, member = true) => Array.from({ length: count }, (_, index): MentionRow => ({ kind: "person", person: person(`p0000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `Person ${index + 1}`, member) }));
  const label = (row: MentionRow) => row.kind === "person" ? row.person.name : row.kind === "agent" ? `A:${row.agent.name}` : row.kind;
  const agents = [agent("a1", "Research Agent"), agent("a2", "Writer"), agent("a3", "Translate"), agent("a4", "Code Researcher")];

  test("nothing typed: the first 4 people, then up to 3 agents and Show all, then @channel and the other people", () => {
    const rows = [...people(3), { kind: "channel" } as MentionRow, ...people(30).slice(3)];
    const listed = withAgents(rows, agentRows(agents, ""), "");
    // `@channel` (after the best three) moves after the agents, so they start at row five.
    expect(listed.slice(0, 10).map(label)).toEqual(["Person 1", "Person 2", "Person 3", "Person 4", "A:Research Agent", "A:Writer", "A:Translate", "more", "channel", "Person 5"]);
    expect(listed).toHaveLength(rows.length + 4);
    expect(PEOPLE_BEFORE_AGENTS).toBe(4);
    // A small conversation: after everyone in it, before people outside it.
    expect(withAgents([...people(2), ...people(1, false)], agentRows(agents.slice(0, 1), ""), "").map(label)).toEqual(["Person 1", "Person 2", "A:Research Agent", "Person 1"]);
  });

  test("typed: an agent whose name starts with the query goes above people who only contain it", () => {
    const rows: MentionRow[] = [
      { kind: "person", person: person("p1", "Resa Kim") },
      { kind: "person", person: person("p2", "Mo Rest") },
      { kind: "person", person: person("p3", "Theresa Lin") },
      { kind: "person", person: person("p4", "Andres Out", false) }
    ];
    const listed = withAgents(rows, agentRows(agents, "res"), "res");
    expect(listed.map(label)).toEqual(["Resa Kim", "A:Research Agent", "Mo Rest", "A:Code Researcher", "Theresa Lin", "Andres Out"]);
    expect(nameMatch("Research Agent", "res")).toBe(0);
    expect(nameMatch("Code Researcher", "res")).toBe(1);
    expect(nameMatch("Theresa", "res")).toBe(2);
    // An agent that only contains the query: after the people who match better, before people outside.
    expect(withAgents(rows.slice(2), agentRows([agent("a9", "Fresh Docs")], "res"), "res").map(label)).toEqual(["Theresa Lin", "A:Fresh Docs", "Andres Out"]);
  });
});

describe("B3/B4/B5: the store's agent threads, live copies and cancel notes", () => {
  const ROOT = messageId(1);
  const author = { id: AGENT, name: "Research Agent", avatarUrl: null, kind: "agent" as const, icon: "🔎", color: "#5b5bd6", runBy: { id: ME.id, name: ME.name } };
  const reply = (seq: number, state: "running" | "done" | "failed", extra: Record<string, unknown> = {}) => message(seq, { threadRootId: ROOT, author, markdown: state === "done" ? "The answer" : "", agent: { state, canCancel: state === "running" }, ...extra });
  const base = (): MessagesState => initialState(ME.id);

  test("dropChannel purges the conversation's live copies and its threads' agents (B3, the reviewer's liveDrop probe)", () => {
    let state = applyEvent(base(), { type: "message.created", channelId: CHANNEL_ID, message: reply(5, "running") } as never);
    state = applyEvent(state, { type: "message.updated", channelId: CHANNEL_ID, message: reply(5, "done") } as never);
    const other = "c1c1c1c1-0000-4000-8000-000000000009";
    state = applyEvent(state, { type: "message.updated", channelId: other, message: message(7, { channelId: other, markdown: "elsewhere" }) } as never);
    expect(Object.keys(state.live ?? {})).toHaveLength(2);
    expect(state.agentThreads?.[ROOT]).toBeDefined();
    const dropped = dropChannel(state, CHANNEL_ID);
    expect(Object.keys(dropped.live ?? {})).toEqual([message(7).id]);
    expect(dropped.agentThreads?.[ROOT]).toBeUndefined();
  });

  test("a view prefers the newer copy: by updatedAt ?? editedAt ?? createdAt, a settled answer over a same-stamp placeholder", () => {
    const loaded = reply(5, "done");
    const staleFrame = reply(5, "running");
    expect(fresherCopy(staleFrame, loaded)).toBe(loaded);
    expect(fresherCopy(reply(5, "done", { markdown: "edited", editedAt: "2099-01-01T00:00:00.000Z" }), loaded).markdown).toBe("edited");
    expect(fresherCopy(loaded, reply(5, "done", { updatedAt: "2099-01-01T00:00:00.000Z", markdown: "refetched" })).markdown).toBe("refetched");
    expect(fresherCopy(null, loaded)).toBe(loaded);
  });

  test("two runs in one thread: thinking while ANY runs; replaceMessage and thread pages track too; reset forgets", () => {
    let state = trackAgentReply(base(), reply(5, "running"));
    state = trackAgentReply(state, reply(6, "running"));
    state = replaceMessage(state, reply(6, "done"));
    expect(thinkingName(state.agentThreads?.[ROOT], { agentRunning: null })).toBe("Research Agent");
    state = applyThreadPage(state, ROOT, { root: message(1), replies: [reply(5, "done"), reply(6, "done")], hasMore: false });
    expect(thinkingName(state.agentThreads?.[ROOT], { agentRunning: { name: "Research Agent" } })).toBeNull();
    // A reload: nothing tracked, the root's own flag speaks.
    expect(thinkingName(undefined, { agentRunning: { name: "Writer" } })).toBe("Writer");
    expect(base().agentThreads).toBeUndefined();
  });

  test("the summary's tiles: the server's agent entry (slot kept from Thinking on), a frame's agent first when the root lacks it, at most 3", () => {
    const person = { id: "p1", name: "Priya", avatarUrl: null, kind: "person" as const };
    expect(summaryTiles([author, person], undefined).map((tile) => tile.kind)).toEqual(["agent", "person"]);
    const state = trackAgentReply(base(), reply(5, "running"));
    expect(summaryTiles([person], state.agentThreads?.[ROOT]).map((tile) => tile.kind)).toEqual(["agent", "person"]);
    expect(summaryTiles([author, person], state.agentThreads?.[ROOT])).toHaveLength(2);
    expect(summaryTiles([person, person, person, person], state.agentThreads?.[ROOT])).toHaveLength(3);
  });

  test("a cancel removes the reply everywhere and notes it under the message that asked (B5)", () => {
    const asked = message(1, { author: ME, markdown: "@[Research Agent](agent:x) go", mentions: { users: {}, channel: false, me: false, agents: { [AGENT]: "Research Agent" } } });
    let state = applyThreadPage(base(), ROOT, { root: asked, replies: [reply(5, "running")], hasMore: false });
    state = removeAgentReply(noteCancelled(state, reply(5, "running")), { id: messageId(5), channelId: CHANNEL_ID });
    expect(state.threads[ROOT]!.replies).toEqual([]);
    expect(state.cancelNotes?.[ROOT]).toBe("Cancelled. Research Agent did not answer.");
    expect(thinkingName(state.agentThreads?.[ROOT], { agentRunning: { name: "Research Agent" } })).toBeNull();
  });

  test("a Threads card takes replies that arrived since it loaded, newest last, as many as it shows", () => {
    const first = message(2, { threadRootId: ROOT, markdown: "first" });
    const later = reply(9, "running");
    expect(cardReplies([first], [later], 1).map((item) => item.id)).toEqual([later.id]);
    expect(cardReplies([first], [first], 1)).toEqual([first]);
    expect(threadLiveKey({ [later.id]: later, [first.id]: first }, ROOT)).toBe(`${first.id} ${later.id}`);
  });
});
