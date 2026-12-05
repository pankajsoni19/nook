import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { captureToasts, installDom } from "./support/dom";
import { answer, browser, emulate, fakeServer, FakeEventSource, key, mountMessages, typeInto, wait, type FakeData } from "./support/messagesHarness";
import { ACCESS, BOT, CHANNEL_ID, channelView, ME, message, PRIYA, SHORT_ID, summary } from "./support/messagesFixtures";
import type { ChannelYou } from "../shared/messages";

/**
 * Messages UI (docs/plan/MESSAGES.md §5.6): every state of the module and the channel, the composer's
 * keyboard, optimistic sends, access-dependent controls driven by `ChannelView.you`, agent cards with
 * hostile content, and Back over threads and sheets. Happy-dom with an in-memory fake of the API.
 */

installDom("http://nook.test/messages");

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
    await view.waitFor(() => q(".msg-state")?.textContent?.includes("This channel is not available"));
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
    expect(toasts.some((toast) => toast.kind === "error" && toast.message.includes("20 seconds"))).toBe(true);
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
    expect(localStorage.getItem(`nook.messages.draft.${CHANNEL_ID}`)).toBe("Half a thought");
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
    expect(await menuLabels(view, rowWith("Latest from Priya")!)).toEqual(["Copy link", "Copy text", "Mark unread", "Delete message…"]);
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
    expect(await menuLabels(view, rowWith("Latest from Priya")!)).toEqual(["Copy link", "Copy text", "Mark unread"]);
    expect(await menuLabels(view, rowWith("My own words")!)).toEqual(["Copy link", "Copy text", "Delete message…"]);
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
    expect(q(".msg-browse-button")).toBeNull();
    expect(q(".msg-create")).toBeNull();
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
    expect(await menuLabels(view, row)).toEqual(["Copy link", "Copy text"]);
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
    await view.waitFor(() => q(".msg-channel-row"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("list");
    // The phone stays on the list at /messages (no automatic channel).
    expect(window.location.pathname).toBe("/messages");
    await view.click(q(".msg-channel-row")!);
    await view.waitFor(() => rowWith("Latest from Priya"));
    expect(q(".msg-app")?.getAttribute("data-pane")).toBe("channel");
    await view.click(rowWith("Latest from Priya")!.querySelector(".msg-row-more")!);
    const sheet = await view.waitFor(() => q(".msg-action-sheet"));
    expect([...sheet.querySelectorAll(".msg-action-list button")].map((button) => button.textContent?.trim())).toEqual(["Reply in thread", "Copy link", "Copy text", "Mark unread", "Delete message…"]);
    expect(sheet.querySelectorAll(".msg-quick-reactions button")).toHaveLength(6);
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
    await view.waitFor(() => q(".msg-channel-row"));
    await view.click(q(".msg-channel-row")!);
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
    expect(localStorage.getItem(`nook.messages.draft.${CHANNEL_ID}`)).toBe("Shipped 🎉");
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

  test("QA 1280: with the overlay thread, the jump pill and the day pill are centred on the visible timeline", () => {
    const block = css.slice(css.indexOf("@media (min-width: 761px) {\n  @container msg-app (max-width: 1099px)"));
    expect(block.length).toBeGreaterThan(0);
    expect(block).toMatch(/\.msg-thread-open \.msg-channel-pane > \.msg-timeline-wrap \.msg-jump \{ left: max\(50% - 200px, 0px\); \}/);
    expect(block).toMatch(/\.msg-thread-open \.msg-channel-pane > \.msg-timeline-wrap \.msg-day \{ padding-right: 400px; \}/);
  });

  test("QA 390: the phone header's topic is one line with a height of its own (not flex-basis 0 in a column)", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(phone).toMatch(/\.msg-topic \{ flex: none;[^}]*\}/);
    expect(css).toMatch(/\.msg-topic \{[^}]*white-space: nowrap;[^}]*\}/);
  });
});
