import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "./support/dom";
import { emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { agentMentionMarkdown, type ChannelYou, type MentionableAgent, type MessageView } from "../shared/messages";

/**
 * MSG-F (docs/plan/MESSAGES.md §11), the screens in happy-dom with the in-memory API: the limit note
 * with the server's wait, the Threads row from the bootstrap's count, the `@` refresh frame, the Pins
 * pane's long pins, the thread URL under another conversation, the formatting row in the inline edit,
 * quick reply on Threads cards, the `@channel` confirm and the public channel's outgoing notice.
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

describe("1a: the limit note says the server's wait", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["the minute window, 30 s left", { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 30 }, "You've just asked agents here twice. Try again in about a minute."],
    ["the minute window, 95 s left", { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 95 }, "You've just asked agents here twice. Try again in about 2 minutes."],
    ["the hour window, 25 minutes left", { refused: "YOUR_LIMIT", window: "hour", retryAfterS: 1500 }, "in the last hour. Try again in about 25 minutes."],
    ["the conversation's minute, 50 s", { refused: "CONVERSATION_LIMIT", window: "minute", retryAfterS: 50 }, "Agents have answered a lot here in the last minute. Try again in about a minute."]
  ];
  for (const [name, refusal, words] of cases) {
    test(name, async () => {
      const fake = data();
      fake.e!.postAgent = () => refusal as never;
      const { view } = await open(fake);
      await typeInto(composer(), `${agentMentionMarkdown("Research Agent", RESEARCH.id)} help`);
      await key(composer(), { key: "Enter" });
      const note = await view.waitFor(() => rowWith("help")?.querySelector(".msg-post-notice") ?? null);
      expect(note.textContent).toContain(words);
    });
  }
});
