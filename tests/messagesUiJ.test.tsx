import { describe, expect, test } from "bun:test";
import { installDom } from "./support/dom";
import { emulate, fakeServer, key, mountMessages, typeInto, useMessagesHarnessCleanup, type FakeData } from "./support/messagesHarness";
import { CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou, MessageView } from "../shared/messages";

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
  await view.waitFor(() => rowWith("Latest from Priya") || q(".msg-views"));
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
