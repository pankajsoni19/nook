import { expect, test } from "bun:test";
import { installDom, mockApi, render, reply } from "./support/dom";
import { MENTIONABLE_LIMIT_DEFAULT, mentionMarkdown } from "../shared/itemActivity";
import { clearCommentDrafts, readCommentDraft, writeCommentDraft } from "../src/tasks/commentDrafts";
import type { BoardColumn, CardDetail, CardView, UploadedAttachment } from "../src/tasks/tasksApi";

/**
 * D1745: a comment typed on a card but not posted is kept for that card (this tab, this person) and
 * is back, its mentions live, when the card opens again; posting or emptying the box forgets it, and
 * so do signing out and another person signing in.
 */
installDom("http://nook.test/tasks");
const { act } = await import("react");

const priya = "9596990f-f752-46a2-a66a-e41305b37ea8";
const file = { id: "f1", name: "plan.txt", mime_type: "text/plain", preview_kind: "text", size_bytes: 4 } as unknown as UploadedAttachment;

test("drafts are kept per person and card, forgotten when emptied, on sign-out, and when someone else signs in", () => {
  clearCommentDrafts();
  writeCommentDraft("u1", "k1", `Hi ${mentionMarkdown("Priya", priya)}`, []);
  writeCommentDraft("u1", "k2", "", [file]);
  expect(readCommentDraft("u1", "k1")).toEqual({ text: `Hi ${mentionMarkdown("Priya", priya)}`, files: [] });
  expect(readCommentDraft("u1", "k2")).toEqual({ text: "", files: [file] });
  expect(readCommentDraft("u1", "k3")).toBeNull();
  // Emptied (spaces only, no files): forgotten.
  writeCommentDraft("u1", "k1", "  ", []);
  expect(readCommentDraft("u1", "k1")).toBeNull();
  // Another person on the same tab never sees them, and they are gone for the first one too.
  expect(readCommentDraft("u2", "k2")).toBeNull();
  expect(readCommentDraft("u1", "k2")).toBeNull();
  writeCommentDraft("u1", "k1", "later", []);
  clearCommentDrafts();
  expect(readCommentDraft("u1", "k1")).toBeNull();
});

const stamp = "2026-01-01T00:00:00Z";
const columns: BoardColumn[] = [{ id: "c1", board_id: "b1", name: "To do", position: 1024, is_done: 0, created_at: stamp, updated_at: stamp } as BoardColumn];
const card = { id: "k2", board_id: "b1", column_id: "c1", position: 1024, title: "Launch", has_description: 0, revision: 1, created_by: "u1", creator_name: "Ann",
  due_on: null, comment_count: 0, attachment_count: 0, created_at: stamp, updated_at: stamp, description: "", assignees: [], tag_ids: [], flags: [], key: "LAP-1" } as unknown as CardDetail;
const view: CardView = { card, comments: [], hasMoreComments: false, attachments: [], relations: [] };
const peoplePath = (q: string) => `/people/mentionable?${new URLSearchParams({ kind: "card", id: "k2", limit: String(MENTIONABLE_LIMIT_DEFAULT), q })}`;

const setNative = (element: HTMLTextAreaElement, text: string, caret: number) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, text);
  element.setSelectionRange(caret, caret);
  element.dispatchEvent(new Event("input", { bubbles: true }));
};
async function type(element: HTMLTextAreaElement, text: string) {
  for (const char of text) await act(async () => { element.focus(); const at = element.selectionStart; setNative(element, element.value.slice(0, at) + char + element.value.slice(element.selectionEnd), at + 1); });
}
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test("a comment typed but not posted is back, its mention live, when the card opens again; posting forgets it", async () => {
  clearCommentDrafts();
  const posted: unknown[] = [];
  mockApi({
    [`GET ${peoplePath("pri")}`]: () => ({ people: [{ id: priya, displayName: "Priya Patel", avatarUrl: null, canRead: true }] }),
    "GET /tasks/cards/k2": () => view,
    "POST /tasks/cards/k2/comments": (call) => { posted.push(call.body); return { comment: { id: "m1", card_id: "k2", author_id: "u1", author_name: "Ann", body: (call.body as { body: string }).body, created_at: stamp, updated_at: stamp } }; }
  });
  const { CardDialog } = await import("../src/tasks/CardDialog");
  const dialog = () => <CardDialog userId="u1" cardId="k2" boardId="b1" columns={columns} boardOwner onClose={() => undefined} onMissing={() => undefined} onElsewhere={() => undefined}
    onChanged={() => undefined} onMove={() => undefined} onDelete={async () => undefined} notify={() => undefined} tags={[]} />;
  const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]');
  const first = await render(dialog());
  let element = await first.waitFor(box);
  await type(element, "@pri");
  await wait(200);
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await wait(30);
  await type(element, "please check");
  expect(element.value).toBe("@Priya Patel please check");
  // Closed (Back, Escape, ×: the dialog unmounts) without posting.
  await first.unmount();
  const second = await render(dialog());
  element = await second.waitFor(box);
  expect(element.value).toBe("@Priya Patel please check");
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });
  await second.waitFor(() => posted.length === 1);
  // The mention went out live, with its id.
  expect(posted[0]).toMatchObject({ body: `${mentionMarkdown("Priya Patel", priya)} please check` });
  await second.waitFor(() => element.value === "");
  await second.unmount();
  const third = await render(dialog());
  expect((await third.waitFor(box)).value).toBe("");
});

const notifier = Object.assign(() => undefined, { success: () => undefined, info: () => undefined, warning: () => undefined, error: () => undefined });

test("a comment posted while the card closes is forgotten when the post succeeds; a failed post keeps it", async () => {
  clearCommentDrafts();
  let release: (answer: unknown) => void = () => undefined;
  mockApi({
    "GET /tasks/cards/k2": () => view,
    "POST /tasks/cards/k2/comments": () => new Promise((resolve) => { release = resolve; })
  });
  const { CardDialog } = await import("../src/tasks/CardDialog");
  const dialog = () => <CardDialog userId="u1" cardId="k2" boardId="b1" columns={columns} boardOwner onClose={() => undefined} onMissing={() => undefined} onElsewhere={() => undefined}
    onChanged={() => undefined} onMove={() => undefined} onDelete={async () => undefined} notify={notifier as never} tags={[]} />;
  const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]');
  const send = () => act(async () => { box()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });

  // Posted, and the card closed (Back) before the server answered.
  const first = await render(dialog());
  await type(await first.waitFor(box), "shipped");
  await send();
  await first.unmount();
  await act(async () => { release({ comment: { id: "m1", card_id: "k2", author_id: "u1", author_name: "Ann", body: "shipped", created_at: stamp, updated_at: stamp } }); });
  await wait(20);
  expect(readCommentDraft("u1", "k2")).toBeNull();
  const second = await render(dialog());
  expect((await second.waitFor(box)).value).toBe("");

  // The post fails after the card closed: the text is still there to send again.
  await type(box()!, "retry me");
  await send();
  await second.unmount();
  await act(async () => { release(reply(500, { error: "Server error" })); });
  await wait(20);
  const third = await render(dialog());
  expect((await third.waitFor(box)).value).toBe("retry me");
  await third.unmount();
});

test("a restored draft's file from Files comes back unconfirmed, and posting asks again before sharing it", async () => {
  clearCommentDrafts();
  const picked = { ...file, id: "f9", fromFiles: true, confirmed: true } as UploadedAttachment;
  writeCommentDraft("u1", "k2", "see this", [picked]);
  expect(readCommentDraft("u1", "k2")!.files[0]).toEqual({ ...file, id: "f9", fromFiles: true });
  const posted: Array<{ confirmed?: boolean }> = [];
  mockApi({
    "GET /tasks/cards/k2": () => view,
    "POST /tasks/cards/k2/comments": (call) => {
      const body = call.body as { body: string; confirmed?: boolean };
      posted.push(body);
      if (!body.confirmed) return reply(409, { error: "People who can open this card will be able to open plan.txt", code: "CONFIRM_REQUIRED" });
      return { comment: { id: "m2", card_id: "k2", author_id: "u1", author_name: "Ann", body: body.body, created_at: stamp, updated_at: stamp } };
    }
  });
  const { CardDialog } = await import("../src/tasks/CardDialog");
  const shown = await render(<CardDialog userId="u1" cardId="k2" boardId="b1" columns={columns} boardOwner onClose={() => undefined} onMissing={() => undefined} onElsewhere={() => undefined}
    onChanged={() => undefined} onMove={() => undefined} onDelete={async () => undefined} notify={notifier as never} tags={[]} />);
  const element = await shown.waitFor(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]'));
  expect(element.value).toBe("see this");
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });
  const confirm = await shown.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Post") ?? null);
  expect(document.body.textContent).toContain("Share this file?");
  expect(posted[0]!.confirmed).toBeUndefined();
  await act(async () => { confirm.click(); });
  await shown.waitFor(() => posted.length === 2);
  expect(posted[1]!.confirmed).toBe(true);
  await shown.waitFor(() => element.value === "");
  expect(readCommentDraft("u1", "k2")).toBeNull();
  await shown.unmount();
});
