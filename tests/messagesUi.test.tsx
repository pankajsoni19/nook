import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { captureToasts, installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, useMessagesHarnessCleanup, wait, type FakeData } from "./support/messagesHarness";
import { ACCESS, BOT, CHANNEL_ID, channelView, ME, message, messageId, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import { resetMessagesStoreForTests } from "../src/messages/store";
import type { ChannelYou } from "../shared/messages";

/**
 * Messages UI (docs/plan/MESSAGES.md §5.6): every state of the module and the channel, the composer's
 * keyboard, optimistic sends, access-dependent controls driven by `ChannelView.you`, agent cards with
 * hostile content, and Back over threads and sheets. Happy-dom with an in-memory fake of the API.
 */

installDom("http://nook.test/messages");
useMessagesHarnessCleanup();

const SEGMENT = `engineering-${SHORT_ID}`;

function data(overrides: Partial<FakeData> = {}, you: Partial<ChannelYou> = {}): FakeData {
  return {
    channels: [summary()],
    views: [channelView({}, you)],
    messages: { [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }, { user: BOT, role: "member", joinedAt: "" }] },
    threads: {},
    ...overrides
  };
}

const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const qa = (selector: string) => [...document.querySelectorAll(selector)] as HTMLElement[];
const composer = () => q(".msg-channel-pane > .msg-composer-slot .msg-composer-input") as HTMLTextAreaElement;
const rowWith = (text: string) => qa(".msg-channel-pane .msg-rows > .msg-row").find((row) => row.textContent?.includes(text)) ?? null;

async function openChannel(fake = data(), options: { role?: "admin" | "member" | "viewer" | "guest"; phone?: boolean; touch?: boolean; path?: string[] } = {}) {
  const env = emulate({ phone: options.phone, touch: options.touch });
  const server = fakeServer(fake);
  const view = await mountMessages({ role: options.role ?? "admin", path: options.path ?? [SEGMENT] });
  return { view, server, env };
}

describe("states", () => {
  test("empty module: an admin is offered Create channel; a guest is told someone must add them", async () => {
    emulate();
    fakeServer(data({ channels: [], views: [] }));
    const admin = await mountMessages({ role: "admin" });
    await admin.waitFor(() => q(".msg-state")?.textContent?.includes("Welcome to Messages"));
    expect(admin.button("Create channel")).not.toBeNull();
    expect(admin.button("Browse channels")).not.toBeNull();
    // Regression (QA 1585): the empty list beside the welcome did not repeat its Create channel.
    expect(qa("button").filter((button) => button.textContent?.trim() === "Create channel")).toHaveLength(1);
    expect(q(".msg-channels")?.textContent).toContain("No channels yet");
  });

  test("empty module on a phone: the list is the only pane and offers Create channel", async () => {
    emulate({ phone: true });
    fakeServer(data({ channels: [], views: [] }));
    const view = await mountMessages({ role: "member" });
    await view.waitFor(() => q(".msg-channels")?.textContent?.includes("No channels yet"));
    expect(view.button("Create channel", q(".msg-channels")!)).not.toBeNull();
  });

  test("empty module for a guest: no Create, no Browse", async () => {
    emulate();
    fakeServer(data({ channels: [], views: [] }));
    const guest = await mountMessages({ role: "guest" });
    await guest.waitFor(() => q(".msg-state")?.textContent?.includes("When someone adds you to a channel"));
    expect(guest.button("Create channel")).toBeNull();
    expect(guest.button("Browse channels")).toBeNull();
    expect(q('[aria-label="Create a channel"]')).toBeNull();
  });

  test("a computer at /messages opens the first channel (replace, not a new entry)", async () => {
    const { view } = await openChannel(data(), { path: [] });
    const length = window.history.length;
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    expect(window.history.length).toBe(length);
  });

  test("populated: rows, the intro at the start, the active channel marked, the composer focused", async () => {
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(q(".msg-intro")?.textContent).toContain("This is the very beginning of #engineering");
    expect(q('nav[aria-label="Channels"] a[aria-current="page"]')?.textContent).toContain("engineering");
    expect(q(".msg-list")?.getAttribute("role")).toBe("region");
    expect(document.activeElement).toBe(composer());
    // Grouping: Priya's 1 and the next by another author are full rows; the day band is there once.
    expect(qa(".msg-day").length).toBe(1);
  });

  test("a long channel draws its newest rows first, then all of them (and its intro)", async () => {
    const many = Array.from({ length: 120 }, (_, index) => message(index + 1));
    const { view } = await openChannel(data({ messages: { [CHANNEL_ID]: many } }));
    await view.waitFor(() => rowWith("Message 120"));
    await view.waitFor(() => qa(".msg-channel-pane .msg-rows > .msg-row").length === 50);
    // The fake server's newest page is 50 (all it sent): every one mounted, the intro back above them.
    expect(q(".msg-older")?.textContent ?? "").not.toContain("Loading newer");
  });

  test("empty channel: the intro doubles as the empty state and invites the first message", async () => {
    const { view } = await openChannel(data({ messages: { [CHANNEL_ID]: [] } }));
    await view.waitFor(() => q(".msg-intro")?.textContent?.includes("Welcome to #engineering"));
    expect(q(".msg-intro")?.textContent).toContain("Send the first message below.");
    expect(qa(".msg-row")).toHaveLength(0);
  });

  test("long content renders whole (a 5,000-character unbroken string, a long name)", async () => {
    const long = "x".repeat(5000);
    const fake = data({ messages: { [CHANNEL_ID]: [message(1, { markdown: long })] } });
    fake.views = [channelView({ name: "a-very-long-channel-name-for-testing-truncation-in-every-layout-x", topic: "t".repeat(240) })];
    const { view } = await openChannel(fake);
    await view.waitFor(() => rowWith(long));
    expect(q(".msg-channel-title h1")?.textContent).toContain("a-very-long-channel-name");
    expect(q(".msg-topic")?.getAttribute("title")).toHaveLength(240);
  });

  test("loading: the skeleton only after 150 ms, with the row geometry", async () => {
    const env = emulate();
    const server = fakeServer(data());
    let release: () => void = () => undefined;
    server.override("GET", /\/messages\/channels\/[^/]+\/messages/, () => new Promise((resolve) => { release = () => resolve({ messages: [message(1)], hasMoreBefore: false, hasMoreAfter: false }); }));
    const view = await mountMessages({ path: [SEGMENT] });
    expect(q(".msg-skeleton")).toBeNull();
    await wait(200);
    expect(q(".msg-skeleton")?.getAttribute("aria-label")).toBe("Loading messages");
    expect(qa(".msg-skeleton-avatar").length).toBeGreaterThan(3);
    release();
    await view.waitFor(() => rowWith("Message 1"));
    expect(q(".msg-skeleton")).toBeNull();
    void env;
  });

  test("error: the list fails with Retry; Retry loads it", async () => {
    emulate();
    const server = fakeServer(data());
    let fail = true;
    server.override("GET", /^\/messages\/bootstrap$/, () => fail ? answer(500, {}) : { channels: [summary()], lastEventId: 1 });
    const view = await mountMessages({ path: [] });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("Messages could not load"));
    expect(q(".msg-list-note")?.textContent).toContain("could not load");
    fail = false;
    await view.click(view.button("Retry")!);
    await view.waitFor(() => rowWith("Latest from Priya"));
  });

  test("a channel that fails to load says so with Retry; a missing one is not available", async () => {
    const { view, server } = await openChannel(data(), { path: [SEGMENT] });
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("GET", /\/messages\/channels\/9zzzz00000$/, () => answer(404, { code: "NOT_FOUND" }));
    window.history.pushState(null, "", "/messages/gone-9zzzz00000");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This conversation isn't available any more."));
  });

  test("a channel whose messages fail shows the error and Retry", async () => {
    emulate();
    const server = fakeServer(data());
    let fail = true;
    server.override("GET", /\/messages\/channels\/[^/]+\/messages/, () => fail ? answer(500, {}) : { messages: [message(1)], hasMoreBefore: false, hasMoreAfter: false });
    const view = await mountMessages({ path: [SEGMENT] });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This channel could not load"));
    fail = false;
    await view.click(view.button("Retry")!);
    await view.waitFor(() => rowWith("Message 1"));
  });

  test("the stream: a live message from someone else appears; a reset refetches", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    const { act } = await import("react");
    await view.waitFor(() => FakeEventSource.last);
    await act(async () => { FakeEventSource.last!.emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(4).id, message: message(4, { markdown: "Live one" }) }, 5); });
    await view.waitFor(() => rowWith("Live one"));
    const before = server.callsTo("GET", /bootstrap/).length;
    await act(async () => { FakeEventSource.last!.emit("reset", {}, 9); });
    await view.waitFor(() => server.callsTo("GET", /bootstrap/).length > before);
  });
});

test("regression (QA perf run): leaving the page closes the stream at once; a page restored from the cache reopens it", async () => {
  const { view } = await openChannel();
  await view.waitFor(() => rowWith("Latest from Priya"));
  const first = await view.waitFor(() => FakeEventSource.last);
  const { act } = await import("react");
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  expect(first.readyState).toBe(2);
  await act(async () => {
    const show = new Event("pageshow") as Event & { persisted: boolean };
    Object.defineProperty(show, "persisted", { value: true });
    window.dispatchEvent(show);
  });
  expect(FakeEventSource.last).not.toBe(first);
  expect(FakeEventSource.last!.readyState).toBe(1);
});

describe("the composer", () => {
  test("Enter sends; the optimistic row is swapped for the acknowledged one with no duplicate", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    let release: () => void = () => undefined;
    const original = server.data.messages;
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, (_m, call) => new Promise((resolve) => { release = () => resolve({ message: message(4, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false }); }));
    await typeInto(composer(), "Hello team");
    await key(composer(), { key: "Enter" });
    expect(composer().value).toBe("");
    // Regression (QA 390): an empty box rests at its CSS height (no measured height from a wrapped placeholder).
    expect(composer().style.height).toBe("");
    const pending = await view.waitFor(() => q(".msg-pending"));
    expect(pending.textContent).toContain("Hello team");
    const post = server.callsTo("POST", /\/messages$/)[0]!;
    expect(post.body).toMatchObject({ markdown: "Hello team" });
    expect(post.body.clientId).toMatch(/^w-/);
    release();
    await view.waitFor(() => !q(".msg-pending") && rowWith("Hello team"));
    expect(qa(".msg-channel-pane .msg-row").filter((row) => row.textContent?.includes("Hello team"))).toHaveLength(1);
    // The stream's copy of the same message changes nothing.
    const { act } = await import("react");
    await act(async () => { FakeEventSource.last?.emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(4).id, message: message(4, { author: ME, markdown: "Hello team", clientId: post.body.clientId }) }, 6); });
    expect(qa(".msg-channel-pane .msg-row").filter((row) => row.textContent?.includes("Hello team"))).toHaveLength(1);
    void original;
  });

  test("Shift+Enter, IME composition and an empty box never send", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await key(composer(), { key: "Enter" });
    await typeInto(composer(), "こんにちは");
    await key(composer(), { key: "Enter", isComposing: true });
    await key(composer(), { key: "Enter", keyCode: 229 });
    await key(composer(), { key: "Enter", shiftKey: true });
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    expect((q(".msg-send") as HTMLButtonElement).disabled).toBe(false);
  });

  test("on touch Enter is a new line and Send sends", async () => {
    const { view, server } = await openChannel(data(), { touch: true });
    await view.waitFor(() => rowWith("Latest from Priya"));
    const box = q(".msg-composer-input") as HTMLTextAreaElement;
    await typeInto(box, "From my phone");
    await key(box, { key: "Enter" });
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    await view.click(q('[aria-label="Send message"]')!);
    await view.waitFor(() => server.callsTo("POST", /\/messages$/).length === 1);
  });

  test("a failed send is an alert with Retry (same clientId) and Delete", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    let fail = true;
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, (_m, call) => fail ? answer(503, { error: "Down" }) : { message: message(4, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false });
    await typeInto(composer(), "Will fail once");
    await key(composer(), { key: "Enter" });
    const alert = await view.waitFor(() => q('.msg-failed [role="alert"]'));
    expect(alert.textContent).toContain("Not sent");
    // Regression (QA 390): the reason, then Retry and Delete kept together.
    expect([...alert.querySelectorAll(".msg-failed-actions > button")].map((button) => button.textContent?.trim())).toEqual(["Retry", "Delete"]);
    fail = false;
    await view.click(view.button("Retry")!);
    await view.waitFor(() => !q(".msg-failed") && rowWith("Will fail once"));
    const posts = server.callsTo("POST", /\/messages$/);
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body.clientId).toBe(posts[0]!.body.clientId);
    // Delete drops a failed one without posting.
    fail = true;
    await typeInto(composer(), "Drop me");
    await key(composer(), { key: "Enter" });
    await view.waitFor(() => q(".msg-failed"));
    await view.click(view.button("Delete")!);
    expect(q(".msg-failed")).toBeNull();
  });

  test("Up in an empty composer edits your last message; Escape cancels; Enter saves", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    expect(edit.value).toBe("My own words");
    await key(edit, { key: "Escape" });
    expect(q(".msg-edit")).toBeNull();
    await key(composer(), { key: "ArrowUp" });
    const again = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    await typeInto(again, "My better words");
    await key(again, { key: "Enter" });
    await view.waitFor(() => rowWith("My better words"));
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body).toEqual({ markdown: "My better words" });
    expect(rowWith("My better words")!.textContent).toContain("(edited)");
  });

  test("an edit refused with 429 reopens with the words typed and says how long to wait", async () => {
    const toasts = captureToasts();
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("PATCH", /\/messages\/messages\//, () => answer(429, { error: "Slow down a little.", code: "RATE_LIMITED", retryAfter: 20 }));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    await typeInto(edit, "Edited too fast");
    await key(edit, { key: "Enter" });
    const reopened = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    expect(reopened.value).toBe("Edited too fast");
    // Said in the edit box itself (MSG-A review C: no toast over the composer).
    expect(q(".msg-edit-error")?.textContent).toContain("20 seconds");
    expect(toasts.some((toast) => toast.kind === "error")).toBe(false);
    // Cancelled: the message is as the server has it.
    await key(reopened, { key: "Escape" });
    expect(rowWith("My own words")).not.toBeNull();
  });

  test("regression (QA trace): typing never rewrites the textarea's child text (a whole-page restyle per key)", async () => {
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await typeInto(composer(), "Hello there");
    expect(composer().value).toBe("Hello there");
    expect(composer().textContent).toBe("");
    expect((q(".msg-send") as HTMLButtonElement).disabled).toBe(false);
    await typeInto(composer(), "");
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    const before = edit.textContent;
    await typeInto(edit, "Changed words");
    expect(edit.textContent).toBe(before);
  });

  test("drafts stay per channel on this device", async () => {
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await typeInto(composer(), "Half a thought");
    await wait(300);
    expect(localStorage.getItem(`nook.messages.${ME.id}.draft.${CHANNEL_ID}`)).toBe("Half a thought");
  });
});

describe("access follows ChannelView.you", () => {
  const toolbarLabels = (row: HTMLElement) => [...row.querySelectorAll(".msg-toolbar > button")].map((button) => button.getAttribute("aria-label"));
  const menuLabels = async (view: Awaited<ReturnType<typeof openChannel>>["view"], row: HTMLElement) => {
    await view.click(row.querySelector(".msg-tool-menu button")!);
    const labels = qa(".ui-menu-item").map((item) => item.textContent?.trim());
    await key(document.activeElement ?? document.body, { key: "Escape" });
    return labels;
  };

  test("owner: react, reply, edit own; delete anyone's; rename, roles, add people, remove", async () => {
    const { view } = await openChannel(data({}, ACCESS.owner));
    const own = await view.waitFor(() => rowWith("My own words"));
    expect(toolbarLabels(own)).toEqual(["Add reaction", "Reply in thread", "Edit message"]);
    expect(toolbarLabels(rowWith("Latest from Priya")!)).toEqual(["Add reaction", "Reply in thread"]);
    expect(await menuLabels(view, rowWith("Latest from Priya")!)).toEqual(["Follow thread", "Forward message…", "Copy link", "Copy text", "Mark unread", "Delete message…"]);
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => qa(".msg-member").length === 3);
    expect(q('.msg-details input[id$="-name"]')).not.toBeNull();
    expect(qa('.msg-details [aria-label^="Role of"]').length).toBe(2);
    expect(view.button("Add people")).not.toBeNull();
    expect(qa('.msg-details [aria-label^="Remove "]').length).toBe(2);
    expect(view.button("Leave channel")).not.toBeNull();
  });

  test("manager: deletes others' messages, renames, adds and removes, but changes no roles", async () => {
    const { view } = await openChannel(data({}, ACCESS.manager));
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(await menuLabels(view, rowWith("Latest from Priya")!)).toContain("Delete message…");
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => qa(".msg-member").length === 3);
    expect(qa('.msg-details [aria-label^="Role of"]')).toHaveLength(0);
    expect(qa('.msg-details [aria-label^="Remove "]').length).toBe(2);
    expect(q('.msg-details input[id$="-name"]')).not.toBeNull();
  });

  test("member: posts, edits and deletes only their own; no rename, no remove", async () => {
    const { view } = await openChannel(data({}, ACCESS.member));
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(await menuLabels(view, rowWith("Latest from Priya")!)).toEqual(["Follow thread", "Forward message…", "Copy link", "Copy text", "Mark unread"]);
    expect(await menuLabels(view, rowWith("My own words")!)).toEqual(["Follow thread", "Forward message…", "Copy link", "Copy text", "Mark unread", "Delete message…"]);
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => qa(".msg-member").length === 3);
    expect(q('.msg-details input[id$="-name"]')).toBeNull();
    expect(q(".msg-about")?.textContent).toContain("Builds and deploys");
    expect(qa('.msg-details [aria-label^="Remove "]')).toHaveLength(0);
    expect(view.button("Add people")).not.toBeNull();
  });

  test("viewer or guest member: posts and reacts, never adds people; a guest has no Browse", async () => {
    const { view } = await openChannel(data({}, ACCESS.guestMember), { role: "guest" });
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(composer()).not.toBeNull();
    expect(view.button("Browse channels")).toBeNull();
    expect(q('[aria-label="Create a channel"]')).toBeNull();
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => qa(".msg-member").length === 3);
    expect(view.button("Add people")).toBeNull();
  });

  test("non-member of a public channel: the join bar, no composer, no toolbar actions but copy; Join turns it into a member", async () => {
    const { view, server } = await openChannel(data({ channels: [] }, ACCESS.nonMember), { role: "viewer" });
    await view.waitFor(() => q(".msg-join-bar"));
    expect(composer()).toBeNull();
    const row = rowWith("Latest from Priya")!;
    expect(toolbarLabels(row)).toEqual([]);
    // In no conversation of their own: nowhere to forward to, so no Forward (review C).
    expect(await menuLabels(view, row)).toEqual(["Follow thread", "Copy link", "Copy text"]);
    // Reactions read-only: no Add reaction on a chip row.
    await view.click(view.button("Join channel")!);
    await view.waitFor(() => composer());
    expect(server.callsTo("POST", /\/join$/)).toHaveLength(1);
  });

  test("a reader who may not post or join sees the read-only notice", async () => {
    const { view } = await openChannel(data({}, { ...ACCESS.nonMember, canJoin: false }), { role: "viewer" });
    await view.waitFor(() => q(".msg-read-only"));
    expect(q(".msg-read-only")?.getAttribute("role")).toBe("note");
    expect(composer()).toBeNull();
  });
});

describe("agent cards", () => {
  test("BOT badge, via key, fields, a table, code; hostile strings stay inert text", async () => {
    const card = message(4, {
      author: BOT, markdown: "", text: "fallback",
      blocks: [
        { type: "header", text: "<script>alert(1)</script> Deploy" },
        { type: "section", text: "See [notes](javascript:alert(1)) and [ok](https://example.com)", fields: [{ label: "<b>Commit</b>", value: "a1b2" }] },
        { type: "table", columns: ["Service", "Health"], rows: [["api", "ok"], ["<img src=x onerror=alert(1)>", null]] },
        { type: "code", language: "sh", text: "echo '<script>'" },
        { type: "status", tone: "success", label: "Succeeded" }
      ] as never
    });
    const viaKey = message(5, { author: PRIYA, via: "ci-key", markdown: "Posted by a script" });
    const { view } = await openChannel(data({ messages: { [CHANNEL_ID]: [card, viaKey] } }));
    const row = await view.waitFor(() => rowWith("Deploy"));
    expect(row.querySelector(".msg-bot-badge")?.textContent).toBe("BOT");
    expect(rowWith("Posted by a script")!.querySelector(".msg-via")?.textContent).toBe("via ci-key");
    expect(document.querySelector(".msg-channel-pane script")).toBeNull();
    expect(document.querySelector(".msg-channel-pane img")).toBeNull();
    expect(row.querySelector(".msg-card-header")?.textContent).toContain("<script>alert(1)</script>");
    const hrefs = [...row.querySelectorAll("a")].map((link) => link.getAttribute("href") ?? "");
    expect(hrefs.some((href) => href.toLowerCase().startsWith("javascript:"))).toBe(false);
    expect(row.querySelector(".msg-card-field dt")?.textContent).toBe("<b>Commit</b>");
    expect(row.querySelectorAll(".msg-card-table td")).toHaveLength(4);
    expect(row.querySelector(".msg-card-code code")?.textContent).toBe("echo '<script>'");
    expect(row.querySelector(".msg-tone-success")?.textContent).toContain("Succeeded");
    // A card is not editable (people do not author blocks).
    expect([...row.querySelectorAll(".msg-toolbar > button")].map((button) => button.getAttribute("aria-label"))).not.toContain("Edit message");
  });
});

describe("threads, sheets and Back", () => {
  test("Reply in thread opens the pane at /t/<id>; it sends with Also send to #channel; Escape goes Back", async () => {
    const fake = data();
    const root = fake.messages[CHANNEL_ID]![2]!;
    fake.messages[CHANNEL_ID]![2] = { ...root, replyCount: 1, lastReplyAt: root.createdAt, replyUsers: [PRIYA] };
    fake.threads[root.id] = [message(9, { threadRootId: root.id, markdown: "First reply" })];
    const { view, server } = await openChannel(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-thread-summary")!);
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("First reply"));
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}/t/${root.id}`);
    expect(q(".msg-replies-divider")?.textContent).toBe("1 reply");
    const box = q(".msg-thread-pane .msg-composer-input") as HTMLTextAreaElement;
    // Regression (QA 1585): the thread composer's hint was clipped beside the checkbox; it is not shown there.
    expect(q(".msg-thread-pane .msg-composer-hint")).toBeNull();
    expect(q(".msg-thread-pane .msg-broadcast")?.textContent).toBe("Also send to #engineering");
    await view.click(q(".msg-thread-pane .msg-broadcast input")!);
    await typeInto(box, "Reply and broadcast");
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/messages$/).length === 1);
    expect(server.callsTo("POST", /\/messages$/)[0]!.body).toMatchObject({ threadRootId: root.id, broadcast: true });
    await key(box, { key: "Escape" });
    await view.waitFor(() => !q(".msg-thread-pane"));
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
  });

  test("the channel hint is shown in the channel composer (one line, Enter to send)", async () => {
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(q(".msg-channel-pane > .msg-composer-slot .msg-composer-hint")?.textContent).toContain("Enter to send");
    // The tools sit beside the text (one-line resting composer): both are children of the bordered box.
    expect([...q(".msg-composer-box")!.children].map((child) => child.className)).toEqual(["msg-composer-input", "msg-composer-tools"]);
  });

  test("details sheet: Back closes it, not the channel", async () => {
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => q(".msg-details"));
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-details"));
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    expect(rowWith("Latest from Priya")).not.toBeNull();
  });

  test("phone: one pane at a time; the row's ⋯ opens the action sheet; Back closes it", async () => {
    const { view } = await openChannel(data(), { phone: true, path: [] });
    await view.waitFor(() => q(".msg-channel-rows .msg-channel-row"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("list");
    // The phone stays on the list at /messages (no automatic channel).
    expect(window.location.pathname).toBe("/messages");
    await view.click(q(".msg-channel-rows .msg-channel-row")!);
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("channel");
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-row-more")!);
    const sheet = await view.waitFor(() => q(".msg-action-sheet"));
    expect([...sheet.querySelectorAll(".msg-action-list button")].map((button) => button.textContent?.trim())).toEqual(["Reply in thread", "Follow thread", "Forward message…", "Copy link", "Copy text", "Mark unread", "Delete message…"]);
    expect(sheet.querySelectorAll(".msg-quick-reactions button")).toHaveLength(7);
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-action-sheet"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("channel");
    // Back once more: the list.
    await browser(view, "back");
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "list");
  });

  test("regression (QA 390 trace): Forward after Back reopens the action sheet and the details sheet", async () => {
    const { view } = await openChannel(data(), { phone: true });
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-row-more")!);
    await view.waitFor(() => q(".msg-action-sheet"));
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-action-sheet"));
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-action-sheet"));
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-action-sheet"));
    await view.click(q(".msg-members-button")!);
    await view.waitFor(() => q(".msg-details"));
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-details"));
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-details"));
  });

  test("regression (QA 390 trace): Back past a closed action sheet, then Forward all the way, opens it again", async () => {
    const { view } = await openChannel(data(), { phone: true, path: [] });
    await view.waitFor(() => q(".msg-channel-rows .msg-channel-row"));
    await view.click(q(".msg-channel-rows .msg-channel-row")!);
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-row-more")!);
    await view.waitFor(() => q(".msg-action-sheet"));
    await wait(50);
    await browser(view, "back");
    await view.waitFor(() => !q(".msg-action-sheet"));
    await browser(view, "back");
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "list");
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-app")?.getAttribute("data-pane") === "channel" && rowWith("Latest from Priya"));
    await browser(view, "forward");
    await view.waitFor(() => q(".msg-action-sheet"));
    expect(q(".msg-action-sheet h2")?.textContent).toBe("Priya Patel");
  });

  test("delete asks first, then removes the message", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("My own words"));
    await view.click(rowWith("My own words")!.querySelector(".msg-tool-menu button")!);
    await view.click(qa(".ui-menu-item").find((item) => item.textContent?.includes("Delete"))!);
    await view.waitFor(() => document.body.textContent?.includes("Delete this message?"));
    expect(server.callsTo("DELETE", /\/messages\/messages\//)).toHaveLength(0);
    const confirm = qa(".file-dialog button").find((button) => button.textContent?.trim() === "Delete")!;
    await view.click(confirm);
    await view.waitFor(() => !rowWith("My own words"));
    expect(server.callsTo("DELETE", /\/messages\/messages\//)).toHaveLength(1);
  });

  test("Copy link copies the message's absolute address", async () => {
    const { view, env } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-tool-menu button")!);
    await view.click(qa(".ui-menu-item").find((item) => item.textContent?.includes("Copy link"))!);
    await view.waitFor(() => env.copied.length === 1);
    expect(env.copied[0]).toMatch(/^http:\/\/nook\.test\/messages\/engineering-.*\/m\//);
  });

  test("create channel: the name is normalised as you type and the new channel opens", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("POST", /^\/messages\/channels$/, (_m, call) => {
      const created = channelView({ id: "01a2451e-0000-7000-8000-000000000001", shortId: "1newchan00", name: call.body.name, href: "/messages/plan-budget-1newchan00" });
      server.data.views.push(created);
      server.data.channels.push(summary({ id: created.id, shortId: created.shortId, name: created.name, href: created.href }));
      server.data.messages[created.id] = [];
      return { channel: created };
    });
    await view.click(q('[aria-label="Create a channel"]')!);
    const input = await view.waitFor(() => q('.msg-dialog input[placeholder="e.g. plan-budget"]') as HTMLInputElement);
    await typeInto(input, "Plan Budget");
    expect(q(".msg-dialog .file-dialog-hint")?.textContent).toBe("Will be #plan-budget");
    await view.click(view.button("Create channel")!);
    await view.waitFor(() => window.location.pathname === "/messages/plan-budget-1newchan00");
    expect(server.callsTo("POST", /^\/messages\/channels$/)[0]!.body).toMatchObject({ name: "plan-budget", kind: "public" });
  });

  test("browse: lists public channels with Join for the ones you are not in", async () => {
    const fake = data();
    fake.views.push(channelView({ id: "01a2451e-0000-7000-8000-000000000002", shortId: "2random000", name: "random", href: "/messages/random-2random000" }, ACCESS.nonMember));
    const { view } = await openChannel(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(q(".msg-browse-button")!);
    await view.waitFor(() => qa(".msg-browse-row").length === 2);
    const random = qa(".msg-browse-row").find((row) => row.textContent?.includes("random"))!;
    expect(view.button("Join", random)).not.toBeNull();
    const engineering = qa(".msg-browse-row").find((row) => row.textContent?.includes("engineering"))!;
    expect(view.button("Join", engineering)).toBeNull();
  });
});

// ---------------------------------------------------------------- emoji (lane EMOJI's shared pieces)

/*
 * Emoji in Messages on lane EMOJI's shared pieces (docs/plan/EMOJI.md "Reusing emoji in a new composer"):
 * the `:shortcode` list in the channel composer, the thread composer and the inline edit, the typed
 * `:name:` conversion, the picker in insert mode at the caret, and the key order (the list takes Enter,
 * Tab and Escape before the composer, the edit and the thread). The textareas stay uncontrolled.
 * (In this file, not a file of its own: the harness registers its cleanup in the first file importing it.)
 */

const { act: emojiAct } = await import("react");
await (await import("../src/ui/emojiData")).loadEmojiCatalog();
// Drafts are kept per channel in localStorage: each emoji test starts with an empty composer.
afterEach(() => { window.localStorage.clear(); });

function emojiFixture(): FakeData {
  const root = message(3, { markdown: "Latest from Priya", replyCount: 1, lastReplyAt: new Date().toISOString(), replyUsers: [PRIYA] });
  return {
    channels: [summary()],
    views: [channelView()],
    messages: { [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), root] },
    members: { [CHANNEL_ID]: [{ user: ME, role: "owner", joinedAt: "" }, { user: PRIYA, role: "member", joinedAt: "" }] },
    threads: { [root.id]: [message(9, { threadRootId: root.id, markdown: "First reply" })] }
  };
}

const threadBox = () => q(".msg-thread-pane .msg-composer-input") as HTMLTextAreaElement;
const emojiList = () => q(".emoji-suggest");
const cell = (name: string) => document.querySelector<HTMLButtonElement>(`.emoji-picker-cell[aria-label="${name}"]`);
const setValue = (element: HTMLTextAreaElement, value: string) => Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);

/** Types at the caret one character at a time, as a keyboard does. */
async function typeKeys(element: HTMLTextAreaElement, text: string) {
  for (const chunk of [...text]) {
    await emojiAct(async () => {
      const start = element.selectionStart;
      setValue(element, `${element.value.slice(0, start)}${chunk}${element.value.slice(element.selectionEnd)}`);
      element.setSelectionRange(start + chunk.length, start + chunk.length);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: chunk }));
    });
  }
  await wait(0);
}

async function openForEmoji(path = [SEGMENT]) {
  emulate();
  const server = fakeServer(emojiFixture());
  const view = await mountMessages({ role: "admin", path });
  await view.waitFor(() => rowWith("Latest from Priya"));
  return { view, server };
}

describe("emoji: the channel composer", () => {
  test("':ta' opens the list; Enter picks the emoji and does not send; Enter then sends", async () => {
    const { view, server } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "Ship it :t");
    expect(emojiList()).toBeNull();
    await typeKeys(box, "a");
    await view.waitFor(() => emojiList());
    expect(box.getAttribute("aria-controls")).toBe(emojiList()!.id);
    expect(box.getAttribute("aria-activedescendant")).toBeTruthy();
    const first = emojiList()!.querySelector("[role=option]")!.getAttribute("aria-label")!;
    await key(box, { key: "Enter" });
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    expect(emojiList()).toBeNull();
    expect(box.value.startsWith("Ship it ")).toBe(true);
    expect(box.value).not.toContain(":ta");
    expect(first).toContain(":ta");
    // Still uncontrolled: React never wrote the textarea's child text (the :has() restyle per key).
    expect(box.textContent).toBe("");
    expect((q(".msg-send") as HTMLButtonElement).disabled).toBe(false);
    const written = box.value;
    await key(box, { key: "Enter" });
    await view.waitFor(() => server.callsTo("POST", /\/messages$/).length === 1);
    expect(server.callsTo("POST", /\/messages$/)[0]!.body.markdown).toBe(written.trimEnd());
  });

  test("Tab picks too; the caret lands after the emoji with the rest of the text kept", async () => {
    const { view, server } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "go  now");
    await emojiAct(async () => { box.setSelectionRange(3, 3); });
    await typeKeys(box, ":tada");
    await view.waitFor(() => emojiList());
    await key(box, { key: "Tab" });
    expect(box.value).toBe("go 🎉 now");
    expect(box.selectionStart).toBe(5);
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
  });

  test("a typed closing colon converts :tada: (and the draft mirror follows)", async () => {
    const { view } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "Shipped :tada:");
    expect(box.value).toBe("Shipped 🎉");
    await wait(300);
    expect(localStorage.getItem(`nook.messages.${ME.id}.draft.${CHANNEL_ID}`)).toBe("Shipped 🎉");
    void view;
  });

  test("Escape closes only the list, and that \":\" stays dismissed", async () => {
    const { view } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, ":ta");
    await view.waitFor(() => emojiList());
    await key(box, { key: "Escape" });
    expect(emojiList()).toBeNull();
    expect(box.value).toBe(":ta");
    // That ":" stays dismissed until a new one is typed.
    await typeKeys(box, "d");
    expect(emojiList()).toBeNull();
  });

  test("the picker inserts at the caret (insert mode) and gives the textarea its focus and caret back", async () => {
    const { view, server } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "abcdef");
    await emojiAct(async () => { box.setSelectionRange(3, 3); });
    const button = q('.msg-channel-pane button[aria-label="Insert emoji"]') as HTMLButtonElement;
    await view.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await view.waitFor(() => cell("rocket"));
    // Insert mode: no "Remove emoji" footer.
    expect(q(".emoji-picker-footer")).toBeNull();
    await view.click(cell("rocket")!);
    await view.waitFor(() => document.activeElement === box);
    expect(box.value).toBe("abc🚀def");
    expect(box.selectionStart).toBe(5);
    expect(cell("rocket")).toBeNull();
    expect(box.textContent).toBe("");
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
  });
});

describe("emoji: the thread composer", () => {
  test("the list works there; Escape closes the list first, then the thread", async () => {
    const root = emojiFixture().messages[CHANNEL_ID]![2]!;
    const { view, server } = await openForEmoji([SEGMENT, "t", root.id]);
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("First reply"));
    const box = threadBox();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "Nice :ta");
    await view.waitFor(() => emojiList());
    await key(box, { key: "Escape" });
    expect(emojiList()).toBeNull();
    expect(q(".msg-thread-pane")).not.toBeNull();
    await typeKeys(box, " :rock");
    await view.waitFor(() => emojiList());
    await key(box, { key: "Enter" });
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
    expect(box.value).not.toContain(":rock");
    expect(q(".msg-thread-pane")).not.toBeNull();
    await key(box, { key: "Escape" });
    await view.waitFor(() => !q(".msg-thread-pane"));
    // Closing the thread gives focus back to its row a moment later (closeThread): let it land in this test, not the next.
    await wait(100);
  });
});

describe("emoji: the inline edit", () => {
  test("the list works in the edit box; Enter picks (no save); Escape closes the list, then the edit", async () => {
    const { view, server } = await openForEmoji();
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    const before = edit.textContent;
    await typeKeys(edit, " :ta");
    await view.waitFor(() => emojiList());
    await key(edit, { key: "Enter" });
    expect(server.callsTo("PATCH", /\/messages\/messages\//)).toHaveLength(0);
    expect(q(".msg-edit")).not.toBeNull();
    expect(edit.value.startsWith("My own words ")).toBe(true);
    expect(edit.value).not.toContain(":ta");
    expect(edit.textContent).toBe(before);
    await typeKeys(edit, " :ta");
    await view.waitFor(() => emojiList());
    await key(edit, { key: "Escape" });
    expect(emojiList()).toBeNull();
    expect(q(".msg-edit")).not.toBeNull();
    await key(edit, { key: "Escape" });
    expect(q(".msg-edit")).toBeNull();
    expect(server.callsTo("PATCH", /\/messages\/messages\//)).toHaveLength(0);
  });

  test("Enter saves the edit with the picked emoji once the list is closed", async () => {
    const { view, server } = await openForEmoji();
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    await typeKeys(edit, " :tada:");
    expect(edit.value).toBe("My own words 🎉");
    await key(edit, { key: "Enter" });
    await view.waitFor(() => server.callsTo("PATCH", /\/messages\/messages\//).length === 1);
    expect(server.callsTo("PATCH", /\/messages\/messages\//)[0]!.body).toEqual({ markdown: "My own words 🎉" });
  });
});

describe("emoji and layout: layout regressions (CSS)", () => {
  const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");

  test("D1535 (replaces the QA 1280 overlay): step 2 collapses the channel column, step 3 hides the channel under the thread", () => {
    const step2 = css.slice(css.indexOf("@container msg-app (max-width: 1011px)"));
    expect(step2).toMatch(/\.msg-thread-open > \.msg-layout > \.msg-list-pane \{ display: none; \}/);
    expect(step2).toMatch(/\.msg-thread-open \.msg-channel-pane\[data-active="true"\] \.msg-show-channels \{[^}]*display: inline-flex;/);
    // Touch sizes: the Channels button is a 44 px target.
    expect(css).toMatch(/@media \(pointer: coarse\) \{\n  \.msg-thread-open \.msg-channel-pane\[data-active="true"\] \.msg-show-channels \{ min-height: 44px; \}/);
    // Hidden kept panes are skipped by rendering and take no pointer.
    expect(css).toMatch(/\.msg-channel-pane\[data-active="false"\] \{ visibility: hidden; content-visibility: hidden; pointer-events: none; \}/);
  });

  test("regression (QA 800): the thread's Back and Close are switched by rules stronger than .msg-icon-button's display", () => {
    // `.msg-thread-back { display: none }` lost to `.msg-icon-button { display: grid }` (later, same weight): both showed.
    expect(css).toContain(".msg-thread-header > .msg-thread-back { display: none; }");
    const step3 = css.slice(css.indexOf("@container msg-app (max-width: 779px)"));
    expect(step3).toContain(".msg-thread-header > .msg-thread-back { display: grid; }");
    expect(step3).toContain(".msg-thread-header > .msg-thread-close { display: none; }");
    expect(css).not.toMatch(/^\.msg-thread-(back|close) \{/m);
  });

  test("regression (MSG-B trace): the jump pill stays mounted and is hidden by its attribute (no page relayout when it comes and goes)", () => {
    expect(css).toMatch(/\.msg-jump\[data-shown="false"\] \{ visibility: hidden;/);
  });

  test("QA 390: the phone header's topic is one line with a height of its own (not flex-basis 0 in a column)", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(phone).toMatch(/\.msg-topic \{ flex: none;[^}]*\}/);
    expect(css).toMatch(/\.msg-topic \{[^}]*white-space: nowrap;[^}]*\}/);
  });
});

// ---------------------------------------------------------------- MSG-A review fixes (A1–A9, B1–B5, C)

describe("MSG-A review fixes", () => {
  const emit = async (type: string, payload: unknown, id = 50) => { await emojiAct(async () => { FakeEventSource.last!.emit(type, payload, id); }); };
  const PRIVATE = () => data({ channels: [summary({ kind: "private" })], views: [channelView({ kind: "private" })] });
  const RANDOM_ID = "02b2451e-53d2-751e-b208-1302a86d00e6";
  const RANDOM_SHORT = "7a0yduhnbh";
  const twoChannels = () => data({
    channels: [summary({ lastReadSeq: 3 }), summary({ id: RANDOM_ID, shortId: RANDOM_SHORT, name: "random", href: `/messages/random-${RANDOM_SHORT}` })],
    views: [channelView({}, { lastReadSeq: 3 }), channelView({ id: RANDOM_ID, shortId: RANDOM_SHORT, name: "random", href: `/messages/random-${RANDOM_SHORT}` })],
    messages: { [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })], [RANDOM_ID]: [message(1, { id: messageId(901), channelId: RANDOM_ID, markdown: "Random chatter" })] }
  });
  const chipOrder = (row: HTMLElement) => [...row.querySelectorAll(".task-reaction-chip")].map((chip) => chip.getAttribute("aria-label")?.split(" ")[0]);

  test("A1: another person's draft on this browser is never shown, and their (and old un-keyed) keys are purged", async () => {
    localStorage.setItem(`nook.messages.someone-else.draft.${CHANNEL_ID}`, "Their unsent words");
    localStorage.setItem(`nook.messages.draft.${CHANNEL_ID}`, "An old build's draft");
    localStorage.setItem("nook.messages.last", "zzzz");
    const { view } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(composer().value).toBe("");
    expect(localStorage.getItem(`nook.messages.someone-else.draft.${CHANNEL_ID}`)).toBeNull();
    expect(localStorage.getItem(`nook.messages.draft.${CHANNEL_ID}`)).toBeNull();
    expect(localStorage.getItem("nook.messages.last")).toBeNull();
    await typeInto(composer(), "Mine only");
    await wait(300);
    expect(localStorage.getItem(`nook.messages.${ME.id}.draft.${CHANNEL_ID}`)).toBe("Mine only");
    expect(localStorage.getItem(`nook.messages.${ME.id}.last`)).toBe(SHORT_ID);
  });

  test("A2: removed from the open private channel (and its open thread): not available, nothing of it stays on screen", async () => {
    const fake = PRIVATE();
    const root = fake.messages[CHANNEL_ID]![2]!;
    fake.messages[CHANNEL_ID]![2] = { ...root, replyCount: 1 };
    fake.threads[root.id] = [message(9, { threadRootId: root.id, markdown: "Secret reply" })];
    const { view, server } = await openChannel(fake, { path: [SEGMENT, "t", root.id] });
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("Secret reply"));
    server.override("GET", /^\/messages\/channels\/[^/?]+$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    await emit("member.changed", { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This conversation isn't available any more."));
    expect(q(".msg-thread-pane")).toBeNull();
    expect(document.body.textContent).not.toContain("Secret reply");
    expect(document.body.textContent).not.toContain("Latest from Priya");
  });

  test("A2: a reset after a removal missed while the stream was down: the open channel now 404s and says not available", async () => {
    const { view, server } = await openChannel(PRIVATE());
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("GET", /^\/messages\/bootstrap$/, () => ({ channels: [], lastEventId: 60 }));
    server.override("GET", /^\/messages\/channels\/[^/?]+$/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    server.override("GET", /^\/messages\/channels\/[^/]+\/messages/, () => answer(404, { error: "Not found", code: "NOT_FOUND" }));
    await emit("reset", {}, 60);
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This conversation isn't available any more."));
    expect(rowWith("Latest from Priya")).toBeNull();
    expect(q(".msg-channel-rows .msg-channel-row")).toBeNull();
  });

  test("A2/A3/A7 (store): a late page after removal is ignored; a send from a permalink window loads the newest page first; stale reaction answers are ignored", async () => {
    emulate();
    const fake = data({ messages: { [CHANNEL_ID]: Array.from({ length: 60 }, (_, index) => message(index + 1)) } });
    const server = fakeServer(fake);
    const { MessagesStore } = await import("../src/messages/store");
    const { applyTimelinePage } = await import("../src/messages/storeModel");
    const store = new MessagesStore(ME);
    // A3: a window around seq 10 that does not reach the newest messages.
    store.update((state) => applyTimelinePage(state, CHANNEL_ID, { messages: fake.messages[CHANNEL_ID]!.slice(4, 15), hasMoreBefore: true, hasMoreAfter: true }, "around"));
    store.send(CHANNEL_ID, "From the old window");
    await Bun.sleep(30);
    const order = server.calls.filter((call) => /\/messages(\?|$)/.test(call.path)).map((call) => `${call.method} ${call.path.includes("?") ? "page" : "post"}`);
    expect(order[0]).toBe("GET page");
    expect(order).toContain("POST post");
    const cache = store.state.caches[CHANNEL_ID]!;
    expect(cache.hasMoreAfter).toBe(false);
    expect(cache.messages.at(-1)!.markdown).toBe("From the old window");
    const seqs = cache.messages.slice(0, -1).map((item) => item.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, index) => seqs[0]! + index));
    // A2: loadOlder in flight, then removed: the page arrives and changes nothing.
    let release: () => void = () => undefined;
    server.override("GET", /\/messages\?before=/, () => new Promise((resolve) => { release = () => resolve({ messages: [message(1)], hasMoreBefore: false, hasMoreAfter: true }); }));
    const older = store.loadOlder(CHANNEL_ID);
    await Bun.sleep(5);
    store.applyEvent({ type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true });
    release();
    await older;
    expect(store.state.caches[CHANNEL_ID]).toBeUndefined();
    // A7: a reaction answer from before a later reaction.changed frame does not overwrite it.
    store.update((state) => applyTimelinePage(state, CHANNEL_ID, { messages: [message(70)], hasMoreBefore: false, hasMoreAfter: false }, "latest"));
    let answerNow: () => void = () => undefined;
    server.override("PUT", /^\/reactions\/message\//, () => new Promise((resolve) => { answerNow = () => resolve({ reactions: [{ emoji: "heart", count: 1, reacted: true, names: [], more: 0 }] }); }));
    const reacting = store.react(message(70), "heart" as never, true, [{ emoji: "heart", count: 1, reacted: true, names: [], more: 0 }] as never);
    await Bun.sleep(5);
    store.applyEvent({ type: "reaction.changed", channelId: CHANNEL_ID, messageId: message(70).id, reactions: [{ emoji: "heart", count: 2, reacted: true, names: ["Priya Patel"], more: 0 }] as never }, 80);
    answerNow();
    await reacting;
    expect(store.state.caches[CHANNEL_ID]!.messages[0]!.reactions[0]!.count).toBe(2);
  });

  test("A5: your own role changes: the channel is fetched again and the manage controls follow", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    const labels = async () => {
      await view.click(rowWith("Latest from Priya")!.querySelector(".msg-tool-menu button")!);
      const found = qa(".ui-menu-item").map((item) => item.textContent?.trim());
      await key(document.activeElement ?? document.body, { key: "Escape" });
      return found;
    };
    expect(await labels()).toContain("Delete message…");
    server.data.views = [channelView({}, ACCESS.member)];
    const before = server.callsTo("GET", /^\/messages\/channels\/[^/?]+$/).length;
    await emit("member.changed", { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, memberCount: 3, channel: summary({ role: "member" }) });
    await view.waitFor(() => server.callsTo("GET", /^\/messages\/channels\/[^/?]+$/).length > before);
    await wait(10);
    expect(await labels()).not.toContain("Delete message…");
  });

  test("A6: Alt+↓ in the inline edit does not switch channel (the edit is kept)", async () => {
    const { view } = await openChannel(twoChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    await key(edit, { key: "ArrowDown", altKey: true });
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    expect(q(".msg-edit-input")).not.toBeNull();
    // From a row (not a field) it still switches.
    await key(rowWith("Latest from Priya")!, { key: "ArrowDown", altKey: true });
    await view.waitFor(() => window.location.pathname === `/messages/random-${RANDOM_SHORT}`);
  });

  test("A7: a failed edit fetches the message again (a reaction that arrived meanwhile stays) and says why in the box", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("PATCH", /\/messages\/messages\//, () => answer(500, { error: "Boom" }));
    server.override("GET", /^\/messages\/messages\/([^/]+)$/, (m) => ({ message: { ...server.data.messages[CHANNEL_ID]!.find((item) => item.id === m[1])!, reactions: [{ emoji: "heart", count: 1, reacted: false, names: ["Priya Patel"], more: 0 }] } }));
    await key(composer(), { key: "ArrowUp" });
    const edit = await view.waitFor(() => q(".msg-edit-input") as HTMLTextAreaElement);
    await typeInto(edit, "Rewritten");
    await key(edit, { key: "Enter" });
    await view.waitFor(() => q(".msg-edit-error"));
    expect(q(".msg-edit-error")!.textContent).toContain("server did not answer");
    await key(q(".msg-edit-input")!, { key: "Escape" });
    const row = await view.waitFor(() => rowWith("My own words"));
    expect(row.querySelectorAll(".task-reaction-chip")).toHaveLength(1);
  });

  test("A9: a card made only of unknown block types shows the message's text", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID]!.push(message(4, { author: BOT, markdown: "", text: "Fallback words for old clients", blocks: [{ type: "carousel", items: [] }] as never }));
    const { view } = await openChannel(fake);
    const row = await view.waitFor(() => rowWith("Fallback words for old clients"));
    expect(row.querySelector(".msg-card")).toBeNull();
  });

  test("the stream's echo of your send arriving BEFORE the POST answer: one row, swapped in place", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    let release: () => void = () => undefined;
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, (_m, call) => new Promise((resolve) => { release = () => resolve({ message: message(4, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false }); }));
    await typeInto(composer(), "Echo first");
    await key(composer(), { key: "Enter" });
    await view.waitFor(() => q(".msg-pending"));
    const clientId = server.callsTo("POST", /\/messages$/)[0]!.body.clientId;
    await emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(4).id, message: message(4, { author: ME, markdown: "Echo first", clientId }) }, 6);
    await view.waitFor(() => !q(".msg-pending"));
    expect(qa(".msg-channel-pane .msg-row").filter((row) => row.textContent?.includes("Echo first"))).toHaveLength(1);
    release();
    await wait(10);
    expect(qa(".msg-channel-pane .msg-row").filter((row) => row.textContent?.includes("Echo first"))).toHaveLength(1);
  });

  test("mark read never fires while the tab is hidden; it does once the tab is visible again", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    const descriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      const { view, server } = await openChannel(data({ channels: [summary({ unread: true, lastReadSeq: 1 })] }, { lastReadSeq: 1 }));
      await view.waitFor(() => rowWith("Latest from Priya"));
      await wait(1300);
      expect(server.callsTo("POST", /\/read$/)).toHaveLength(0);
      visibility = "visible";
      await emojiAct(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await wait(1300);
      expect(server.callsTo("POST", /\/read$/).length).toBeGreaterThan(0);
    } finally {
      if (descriptor) Object.defineProperty(document, "visibilityState", descriptor);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  test("B2: back in a channel where messages arrived meanwhile: it opens at the New line at once (from memory)", async () => {
    const { view, server } = await openChannel(twoChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(qa(".msg-channel-row").find((row) => row.textContent?.includes("random"))!);
    await view.waitFor(() => qa(".msg-row").some((row) => row.textContent?.includes("Random chatter")));
    await emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(5).id, message: message(5, { markdown: "Arrived while away" }) }, 7);
    await view.waitFor(() => qa(".msg-channel-rows .msg-channel-row.unread").length === 1);
    // The revalidation hangs: the New line must come from the cached rows.
    server.override("GET", /\/messages\/channels\/[^/]+\/messages/, () => new Promise(() => undefined));
    await view.click(qa(".msg-channel-row").find((row) => row.textContent?.includes("engineering"))!);
    await view.waitFor(() => rowWith("Arrived while away"));
    const line = await view.waitFor(() => q(".msg-new-line"));
    expect(line.nextElementSibling?.textContent).toContain("Arrived while away");
  });

  test("B3: a reaction.changed frame in another order does not move the chips", async () => {
    const fake = data();
    fake.messages[CHANNEL_ID]![2] = { ...fake.messages[CHANNEL_ID]![2]!, reactions: [{ emoji: "heart", count: 1, reacted: false, names: [], more: 0 }, { emoji: "tada", count: 1, reacted: false, names: [], more: 0 }] as never };
    const { view } = await openChannel(fake);
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    const before = chipOrder(row);
    expect(before).toHaveLength(2);
    await emit("reaction.changed", { type: "reaction.changed", channelId: CHANNEL_ID, messageId: message(3).id, reactions: [{ emoji: "tada", count: 2, reacted: false, names: [], more: 0 }, { emoji: "heart", count: 1, reacted: false, names: [], more: 0 }] });
    await view.waitFor(() => [...rowWith("Latest from Priya")!.querySelectorAll(".task-reaction-chip")].some((chip) => chip.textContent?.includes("2")));
    expect(chipOrder(rowWith("Latest from Priya")!)).toEqual(before);
  });

  test("B4: a thread that fails to load says so with Retry (no endless skeleton); Retry loads it", async () => {
    const fake = data();
    const root = fake.messages[CHANNEL_ID]![2]!;
    fake.messages[CHANNEL_ID]![2] = { ...root, replyCount: 1 };
    fake.threads[root.id] = [message(9, { threadRootId: root.id, markdown: "First reply" })];
    emulate();
    const server = fakeServer(fake);
    let fail = true;
    server.override("GET", /\/thread(\?.*)?$/, () => fail ? answer(500, { error: "Down" }) : { root: fake.messages[CHANNEL_ID]![2], replies: fake.threads[root.id], hasMore: false });
    const view = await mountMessages({ path: [SEGMENT, "t", root.id] });
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("This thread could not load"));
    expect(q(".msg-thread-pane .msg-skeleton")).toBeNull();
    fail = false;
    await view.click(view.button("Retry", q(".msg-thread-pane")!)!);
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("First reply"));
  });

  test("B5: the finger lifting after a long press does not close the action sheet (scrim and actions ignore the first moment)", async () => {
    const { view } = await openChannel(data(), { phone: true });
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    await emojiAct(async () => { row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 20, clientY: 20 })); });
    await wait(520);
    await view.waitFor(() => q(".msg-action-sheet"));
    // The compatibility click lands on the fresh scrim, and on an action: both swallowed.
    await emojiAct(async () => { row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" })); });
    await view.click(q(".file-dialog-scrim")!);
    await view.click(q(".msg-action-list button")!);
    expect(q(".msg-action-sheet")).not.toBeNull();
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    // It says which message it acts on.
    expect(q(".msg-sheet-preview")?.textContent).toBe("Message 3");

    await wait(450);
    await view.click(q(".file-dialog-scrim")!);
    await view.waitFor(() => !q(".msg-action-sheet"));
  });

  test("C: Also send to #channel unticks after each send; Replied to a thread opens the thread", async () => {
    const fake = data();
    const root = fake.messages[CHANNEL_ID]![2]!;
    fake.messages[CHANNEL_ID]![2] = { ...root, replyCount: 1 };
    fake.threads[root.id] = [message(9, { threadRootId: root.id, markdown: "First reply" })];
    fake.messages[CHANNEL_ID]!.push(message(10, { threadRootId: root.id, broadcast: true, markdown: "Broadcast reply" }));
    const { view } = await openChannel(fake);
    const broadcast = await view.waitFor(() => rowWith("Broadcast reply"));
    await view.click(broadcast.querySelector(".msg-broadcast-link")!);
    await view.waitFor(() => window.location.pathname === `/messages/${SEGMENT}/t/${root.id}`);
    const tick = await view.waitFor(() => q(".msg-thread-pane .msg-broadcast input") as HTMLInputElement);
    await view.click(tick);
    expect(tick.checked).toBe(true);
    const box = q(".msg-thread-pane .msg-composer-input") as HTMLTextAreaElement;
    await typeInto(box, "Once to the channel");
    await key(box, { key: "Enter" });
    expect((q(".msg-thread-pane .msg-broadcast input") as HTMLInputElement).checked).toBe(false);
  });

  test("C: a send that failed because Nook was unreachable goes again by itself when the stream is back", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    let down = true;
    server.override("POST", /\/messages\/channels\/[^/]+\/messages$/, (_m, call) => { if (down) throw new TypeError("Failed to fetch"); return { message: message(4, { author: ME, markdown: call.body.markdown, clientId: call.body.clientId }), duplicate: false }; });
    await typeInto(composer(), "Sent while down");
    await key(composer(), { key: "Enter" });
    const alert = await view.waitFor(() => q('.msg-failed [role="alert"]'));
    expect(alert.textContent).toMatch(/Couldn't reach Nook|offline/);
    expect(alert.textContent).toContain("goes again");
    down = false;
    await emit("open", {});
    await view.waitFor(() => !q(".msg-failed") && rowWith("Sent while down"));
  });

  test("C: a failed reaction says so in words (not \"Request failed (500)\")", async () => {
    const toasts = captureToasts();
    const fake = data();
    fake.messages[CHANNEL_ID]![2] = { ...fake.messages[CHANNEL_ID]![2]!, reactions: [{ emoji: "heart", count: 1, reacted: false, names: [], more: 0 }] as never };
    const { view, server } = await openChannel(fake);
    const row = await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("PUT", /^\/reactions\/message\//, () => answer(500, {}));
    await view.click(row.querySelector(".task-reaction-chip")!);
    // MSG-B: a reaction's failure is said inline under the message (no toast over the composer).
    const error = await view.waitFor(() => rowWith("Latest from Priya")?.querySelector(".msg-react-error"));
    const text = error.textContent ?? "";
    expect(text).not.toContain("Request failed");
    expect(text).toContain("server did not answer");
    expect(toasts.filter((toast) => toast.kind === "error")).toHaveLength(0);
  });

  test("C: Mark unread (also on your own message) shows no toast: the New line is the feedback", async () => {
    const toasts = captureToasts();
    const { view } = await openChannel();
    const row = await view.waitFor(() => rowWith("My own words"));
    await view.click(row.querySelector(".msg-tool-menu button")!);
    await view.click(qa(".ui-menu-item").find((item) => item.textContent?.includes("Mark unread"))!);
    await view.waitFor(() => q(".msg-new-line"));
    expect(toasts.filter((toast) => toast.kind === "success")).toHaveLength(0);
  });

  test("C: Ctrl+Enter while the shortcode list is open does not send", async () => {
    const { view, server } = await openForEmoji();
    const box = composer();
    await emojiAct(async () => { box.focus(); });
    await typeKeys(box, "Ship :ta");
    await view.waitFor(() => emojiList());
    await key(box, { key: "Enter", ctrlKey: true });
    expect(server.callsTo("POST", /\/messages$/)).toHaveLength(0);
  });

  test("C: create channel: a taken name is said under the Name field, which is marked invalid", async () => {
    const { view, server } = await openChannel();
    await view.waitFor(() => rowWith("Latest from Priya"));
    server.override("POST", /^\/messages\/channels$/, () => answer(409, { error: "That name is taken.", code: "NAME_TAKEN" }));
    await view.click(q('[aria-label="Create a channel"]')!);
    const input = await view.waitFor(() => q('.msg-dialog input[placeholder="e.g. plan-budget"]') as HTMLInputElement);
    await typeInto(input, "engineering");
    await view.click(view.button("Create channel")!);
    await view.waitFor(() => input.getAttribute("aria-invalid") === "true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("That name is taken.");
    expect(qa(".msg-dialog .file-dialog-error").filter((item) => !item.classList.contains("msg-name-hint"))).toHaveLength(0);
  });

  test("C: a previewed public channel has a temporary, active row in the list", async () => {
    const PUB = "03c2451e-53d2-751e-b208-1302a86d00e7";
    const fake = data({ views: [channelView(), channelView({ id: PUB, shortId: "8b0yduhnbh", name: "lobby", href: "/messages/lobby-8b0yduhnbh" }, ACCESS.nonMember)], messages: { [CHANNEL_ID]: [message(1)], [PUB]: [message(1, { id: messageId(950), channelId: PUB, markdown: "Lobby talk" })] } });
    const { view } = await openChannel(fake, { path: ["lobby-8b0yduhnbh"] });
    await view.waitFor(() => qa(".msg-row").some((row) => row.textContent?.includes("Lobby talk")));
    const row = await view.waitFor(() => q(".msg-channel-row.preview"));
    expect(row.classList.contains("active")).toBe(true);
    expect(row.textContent).toContain("lobby");
  });

  test("C: a channel that fails to load keeps its header (the name from your list)", async () => {
    emulate();
    const server = fakeServer(data());
    server.override("GET", /\/messages\/channels\/[^/]+\/messages/, () => answer(500, {}));
    const view = await mountMessages({ path: [SEGMENT] });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This channel could not load"));
    expect(q(".msg-channel-header h1")?.textContent).toBe("engineering");
  });

  test("C: the empty module on a computer shows one empty state (the page), with a quiet list", async () => {
    emulate();
    fakeServer(data({ channels: [], views: [] }));
    const view = await mountMessages({ role: "admin" });
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("Welcome to Messages"));
    expect(q(".msg-channels .ui-empty")).toBeNull();
    expect(qa(".ui-empty")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- MSG-B: open items of MSG-A (§7.1)

describe("MSG-B: keep-alive panes, the thread ladder, the badge, the ownership claim, ⌘K", () => {
  const emit = async (type: string, payload: unknown, id = 60) => { await emojiAct(async () => { FakeEventSource.last!.emit(type, payload, id); }); };
  /** Four channels: engineering (the fixtures') and three more, each with one message of its own. */
  const MORE = [
    { id: "02b2451e-53d2-751e-b208-1302a86d00e6", shortId: "7a0yduhnbh", name: "random" },
    { id: "03b2451e-53d2-751e-b208-1302a86d00e7", shortId: "7b0yduhnbh", name: "design" },
    { id: "04b2451e-53d2-751e-b208-1302a86d00e8", shortId: "7c0yduhnbh", name: "support" }
  ];
  const fourChannels = () => data({
    channels: [summary({ lastReadSeq: 3 }), ...MORE.map((item) => summary({ ...item, href: `/messages/${item.name}-${item.shortId}`, lastReadSeq: 1 }))],
    views: [channelView({}, { lastReadSeq: 3 }), ...MORE.map((item) => channelView({ ...item, href: `/messages/${item.name}-${item.shortId}` }, { lastReadSeq: 1 }))],
    messages: {
      [CHANNEL_ID]: [message(1), message(2, { author: ME, markdown: "My own words" }), message(3, { markdown: "Latest from Priya" })],
      ...Object.fromEntries(MORE.map((item, index) => [item.id, [message(1, { id: messageId(900 + index), channelId: item.id, markdown: `Chatter in ${item.name}` })]]))
    }
  });
  const pane = (name: string) => qa(".msg-channel-pane").find((element) => element.getAttribute("aria-label") === `#${name}`) ?? null;
  const go = async (view: Awaited<ReturnType<typeof openChannel>>["view"], name: string) => {
    await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === name)!);
    return view.waitFor(() => pane(name)?.getAttribute("data-active") === "true" && pane(name)!.querySelector(".msg-row") ? pane(name) : null);
  };

  test("D1534: a channel left stays mounted, hidden and inert; switching back is the same pane at once (no refetch flash)", async () => {
    const { view, server } = await openChannel(fourChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const engineering = pane("engineering")!;
    await go(view, "random");
    // Still there, hidden: not focusable, not read out, inert.
    expect(engineering.isConnected).toBe(true);
    expect(engineering.getAttribute("data-active")).toBe("false");
    expect(engineering.hasAttribute("inert")).toBe(true);
    expect(engineering.getAttribute("aria-hidden")).toBe("true");
    expect(qa('.msg-channel-pane[data-active="true"]')).toHaveLength(1);
    // Back: the very same element, its rows drawn in the click's own render; only a revalidation goes out.
    const pages = server.callsTo("GET", new RegExp(`/messages/channels/${CHANNEL_ID}/messages`)).length;
    await view.click(qa(".msg-channel-row").find((row) => row.querySelector(".msg-channel-name")?.textContent === "engineering")!);
    expect(pane("engineering")).toBe(engineering);
    expect(engineering.getAttribute("data-active")).toBe("true");
    expect(engineering.querySelector(".msg-skeleton")).toBeNull();
    expect(engineering.textContent).toContain("Latest from Priya");
    await view.waitFor(() => server.callsTo("GET", new RegExp(`/messages/channels/${CHANNEL_ID}/messages`)).length > pages);
    expect(server.callsTo("GET", new RegExp(`/messages/channels/${CHANNEL_ID}/messages`)).slice(pages).every((call) => call.path.includes("after="))).toBe(true);
  });

  test("D1534: a hidden pane never marks read, and keeps its scroll offset exactly", async () => {
    const { view, server } = await openChannel(fourChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    const scroller = pane("engineering")!.querySelector<HTMLElement>(".msg-scroller")!;
    await go(view, "random");
    scroller.scrollTop = 123;
    const reads = server.callsTo("POST", new RegExp(`/messages/channels/${CHANNEL_ID}/read`)).length;
    // A message for the hidden channel: it turns unread, and stays so (no read mark from the hidden pane).
    await emit("message.created", { type: "message.created", channelId: CHANNEL_ID, messageId: message(9).id, message: message(9, { markdown: "While you were away" }) }, 61);
    await view.waitFor(() => q(".msg-channel-rows .msg-channel-row.unread")?.textContent?.includes("engineering"));
    await wait(1300);
    expect(server.callsTo("POST", new RegExp(`/messages/channels/${CHANNEL_ID}/read`)).length).toBe(reads);
    expect(pane("engineering")!.textContent).toContain("While you were away");
    expect(scroller.scrollTop).toBe(123);
    // A pane hidden with nothing new comes back exactly where it was (nothing is measured).
    await go(view, "design");
    await go(view, "random");
    const randomScroller = pane("random")!.querySelector<HTMLElement>(".msg-scroller")!;
    await go(view, "design");
    randomScroller.scrollTop = 77;
    await go(view, "random");
    expect(randomScroller.scrollTop).toBe(77);
  });

  test("D1534 (MSG-E fixes: four kept): four channels in turn stay mounted, only one on screen; eviction is keepPane's (model test)", async () => {
    const { view } = await openChannel(fourChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await go(view, "random");
    await go(view, "design");
    expect(qa(".msg-layout > .msg-channel-pane")).toHaveLength(3);
    await go(view, "support");
    expect(qa(".msg-layout > .msg-channel-pane")).toHaveLength(4);
    expect(pane("engineering")?.getAttribute("data-active")).toBe("false");
    expect(pane("random")?.getAttribute("data-active")).toBe("false");
    expect(qa(".msg-layout > .msg-channel-pane[data-active='true']")).toHaveLength(1);
  });

  test("D1534: a hidden pane is dropped when your access to its channel ends (A2)", async () => {
    const { view } = await openChannel(fourChannels());
    await view.waitFor(() => rowWith("Latest from Priya"));
    await go(view, "random");
    expect(pane("engineering")).not.toBeNull();
    await emit("member.changed", { type: "member.changed", channelId: CHANNEL_ID, userId: ME.id, removed: true }, 62);
    await view.waitFor(() => pane("engineering") === null);
    expect(qa(".msg-channel-row").some((row) => row.textContent?.includes("engineering"))).toBe(false);
    expect(document.body.textContent).not.toContain("Latest from Priya");
  });

  test("D1534: only the pane on screen takes keys: Escape closes the visible thread, not a hidden one", async () => {
    const fake = fourChannels();
    const { view } = await openChannel(fake, { path: [SEGMENT, "t", messageId(3)] });
    await view.waitFor(() => q(".msg-thread-pane"));
    await go(view, "random");
    const hiddenThread = pane("engineering")!.querySelector(".msg-thread-pane");
    expect(hiddenThread).not.toBeNull();
    const path = window.location.pathname;
    await key(document.body, { key: "Escape" });
    expect(window.location.pathname).toBe(path);
  });

  test("D1535: with a thread open the header offers Channels (closing the thread); the thread has Back and Close for the ladder's steps", async () => {
    const fake = data();
    const root = fake.messages[CHANNEL_ID]![2]!;
    fake.messages[CHANNEL_ID]![2] = { ...root, replyCount: 1, lastReplyAt: root.createdAt, replyUsers: [PRIYA] };
    fake.threads[root.id] = [message(9, { threadRootId: root.id, markdown: "First reply" })];
    const { view } = await openChannel(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-thread-summary")!);
    await view.waitFor(() => q(".msg-thread-pane")?.textContent?.includes("First reply"));
    expect(q(".msg-app")!.classList.contains("msg-thread-open")).toBe(true);
    expect(q(".msg-channel-pane")!.classList.contains("msg-has-thread")).toBe(true);
    // Never an overlay: the thread is a grid column of the channel pane (CSS decides the step).
    expect(q(".msg-thread-pane")!.parentElement).toBe(q(".msg-channel-pane"));
    expect(q('[aria-label="Back to #engineering"]')).not.toBeNull();
    expect(q('[aria-label="Close thread"]')).not.toBeNull();
    const channels = q(".msg-show-channels")!;
    expect(channels.textContent).toBe("Channels");
    expect(channels.getAttribute("title")).toContain("closes the thread");
    await view.click(channels);
    await view.waitFor(() => q(".msg-thread-pane") === null);
    expect(window.location.pathname).toBe(`/messages/${SEGMENT}`);
    expect(q(".msg-show-channels")).toBeNull();
  });

  test("D1543: the one eligible person sees “This channel has no owner.” and becomes owner; a failure says why in place", async () => {
    const fake = data({}, { ...ACCESS.manager, canClaimOwnership: true });
    const { view, server } = await openChannel(fake);
    await view.waitFor(() => rowWith("Latest from Priya"));
    await view.click(q(".msg-members-button")!);
    const notice = await view.waitFor(() => q(".msg-claim"));
    expect(notice.textContent).toContain("This channel has no owner.");
    server.override("PATCH", /\/members\//, () => answer(403, { error: "Only the channel's owners can do this", code: "NOT_OWNER" }));
    await view.click(view.button("Become owner")!);
    await view.waitFor(() => q(".msg-claim [role=alert]"));
    expect(q(".msg-claim [role=alert]")!.textContent).toContain("Only the channel's owners can do this");
    server.clearOverrides();
    server.override("PATCH", /\/members\//, () => {
      fake.views = [channelView({}, ACCESS.owner)];
      return { member: { user: ME, role: "owner", joinedAt: "" } };
    });
    await view.click(view.button("Become owner")!);
    await view.waitFor(() => q(".msg-claim") === null);
    expect(server.callsTo("PATCH", new RegExp(`/messages/channels/${CHANNEL_ID}/members/${ME.id}$`)).at(-1)!.body).toEqual({ role: "owner" });
    // The details now follow the owner's access (roles can be changed).
    await view.waitFor(() => q(`[aria-label="Role of ${PRIYA.name}"]`));
  });

  test("D1543: nobody else sees the notice (owner, manager, member, viewer)", async () => {
    for (const access of [ACCESS.owner, ACCESS.manager, ACCESS.member, ACCESS.viewerMember]) {
      const { view } = await openChannel(data({}, access));
      await view.waitFor(() => rowWith("Latest from Priya"));
      await view.click(q(".msg-members-button")!);
      await view.waitFor(() => q(".msg-details"));
      expect(q(".msg-claim")).toBeNull();
      expect(view.button("Become owner")).toBeNull();
      await view.unmount();
      resetMessagesStoreForTests();
    }
  });

  test("D1536: inside Messages the badge follows the live store; elsewhere it polls the counts endpoint (never the stream)", async () => {
    const { messagesBadge } = await import("../src/messages/badgeModel");
    const { useMessagesSidebarBadge, resetSidebarBadgeForTests, UNREAD_POLL_MS } = await import("../src/messages/sidebarBadge");
    resetSidebarBadgeForTests();
    expect(UNREAD_POLL_MS).toBe(15_000);
    emulate();
    const server = fakeServer(fourChannels());
    server.override("GET", /^\/messages\/unread$/, () => ({ unreadChannels: 0, mentions: 4 }));
    const { render } = await import("./support/dom");
    let shown: ReturnType<typeof messagesBadge> = null;
    function Probe() { shown = useMessagesSidebarBadge({ current: false }); return null; }
    const probe = await render(<Probe />);
    await probe.waitFor(() => shown?.kind === "count");
    expect(shown).toEqual({ kind: "count", count: 4, label: "4 mentions" });
    expect(FakeEventSource.last).toBeNull();
    // Focus and the tab coming back poll again.
    const polls = server.callsTo("GET", /^\/messages\/unread$/).length;
    await emojiAct(async () => { window.dispatchEvent(new Event("focus")); });
    await probe.waitFor(() => server.callsTo("GET", /^\/messages\/unread$/).length > polls);
    // Messages on screen: the store's list decides (one unread channel, no mentions: a dot); no more polls.
    server.data.channels = server.data.channels.map((item) => item.id === MORE[0]!.id ? { ...item, unread: true } : item);
    const app = await mountMessages({ path: [SEGMENT] });
    await app.waitFor(() => shown?.kind === "dot");
    expect(shown).toEqual({ kind: "dot", label: "unread messages" });
    const during = server.callsTo("GET", /^\/messages\/unread$/).length;
    await emojiAct(async () => { window.dispatchEvent(new Event("focus")); });
    await wait(20);
    expect(server.callsTo("GET", /^\/messages\/unread$/).length).toBe(during);
    // Leaving Messages: the last counts at once, then polling again.
    await app.unmount();
    await probe.waitFor(() => server.callsTo("GET", /^\/messages\/unread$/).length > during);
    await probe.unmount();
    resetSidebarBadgeForTests();
  }, 20_000);

  test("D1536: the sidebar draws a module's badge with its own badge class and names it; rows without one are unchanged", async () => {
    await import("../src/workspaceModules");
    const { registerWorkspaceClientModule, workspaceModule } = await import("../src/workspaceModules/registry");
    const { AppSidebar } = await import("../src/shell/AppSidebar");
    const { buildNavTree } = await import("../src/shell/navModel");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const messages = workspaceModule("messages")!;
    const tree = buildNavTree({ disabledModules: [], features: { vault: true, agents: true, reports: true, time: true, crm: true, bookings: true }, role: "member", active: "tasks" });
    const props = { tree, displayName: "Ada", inboxCount: 0, unreadCount: 0, onNavigate: () => undefined, onSearch: () => undefined, onAccount: () => undefined, onSignOut: () => undefined, onToggle: () => undefined };
    const draw = (badge: ReturnType<NonNullable<typeof messages.sidebarBadge>>, mode: "expanded" | "rail" | "drawer" = "expanded") => {
      registerWorkspaceClientModule({ ...messages, sidebarBadge: () => badge });
      const host = document.createElement("div");
      host.innerHTML = renderToStaticMarkup(<AppSidebar {...props} mode={mode} />);
      return host.querySelector<HTMLAnchorElement>('a[href="/messages"]')!;
    };
    try {
      const plain = draw(null);
      expect(plain.getAttribute("aria-label")).toBeNull();
      expect(plain.querySelector(".app-sidebar-badge")).toBeNull();
      for (const mode of ["expanded", "rail", "drawer"] as const) {
        const dot = draw({ kind: "dot", label: "unread messages" }, mode);
        expect(dot.getAttribute("aria-label")).toBe("Messages, unread messages");
        expect(dot.querySelector(".app-sidebar-badge.app-sidebar-badge-dot")?.getAttribute("aria-hidden")).toBe("true");
        const count = draw({ kind: "count", count: 140, label: "100 or more mentions" }, mode);
        expect(count.getAttribute("aria-label")).toBe("Messages, 100 or more mentions");
        expect(count.querySelector(".app-sidebar-badge")?.textContent).toBe("99+");
      }
      // Other apps' rows have no badge at all.
      const host = document.createElement("div");
      host.innerHTML = renderToStaticMarkup(<AppSidebar {...props} mode="expanded" />);
      expect(host.querySelector('a[href="/tasks"] .app-sidebar-badge')).toBeNull();
    } finally {
      registerWorkspaceClientModule(messages);
    }
  });

  test("⌘K: the Channels group draws a channel row (title, topic, its link) and keeps only in-app links", async () => {
    const { module } = await import("../src/messages/module");
    const { moduleResultRenderer, resultGroups } = await import("../src/shell/paletteSearch");
    const renderer = moduleResultRenderer("messages", module.searchRenderer!);
    expect(renderer.row({ id: CHANNEL_ID, title: "#engineering", snippet: "Builds and deploys", href: `/messages/engineering-${SHORT_ID}` })).toEqual({ key: CHANNEL_ID, title: "#engineering", meta: "Builds and deploys", href: `/messages/engineering-${SHORT_ID}` });
    expect(renderer.row({ id: CHANNEL_ID, title: "#quiet", snippet: "", href: "/messages/quiet-1" })?.meta).toBe("Channel");
    expect(renderer.row({ id: CHANNEL_ID, title: "#x", href: "https://elsewhere.test/" })).toBeNull();
    // Regression (MSG-B, ⌘K in a browser): the group was headed "Messages" (the app), not "Channels" (the scope).
    const apps = new Map([["messages", { label: "Messages", icon: module.icon }]]);
    const groups = resultGroups([{ scope: "channels", label: "Channels", results: [{ id: CHANNEL_ID, title: "#engineering", snippet: "", href: `/messages/engineering-${SHORT_ID}` }], truncated: false }] as never, [renderer], apps);
    expect(groups.map((group) => group.label)).toEqual(["Channels"]);
    expect(groups[0]!.entries[0]).toMatchObject({ label: "#engineering", action: { kind: "path", href: `/messages/engineering-${SHORT_ID}` } });
  });
});
