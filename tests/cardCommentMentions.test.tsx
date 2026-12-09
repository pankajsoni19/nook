import { expect, test } from "bun:test";
import { useState } from "react";
import { installDom, mockApi, render } from "./support/dom";
import { insertMention } from "../src/ui/mentions/mentionModel";
import { MENTIONABLE_LIMIT_DEFAULT, mentionMarkdown, type MentionCandidate } from "../shared/itemActivity";
import type { BoardColumn, CardDetail, CardView } from "../src/tasks/tasksApi";

/**
 * D1733: the card comment boxes show a picked person as "@Name" (as Messages' composer does), never
 * the stored "@[Name](user:<id>)", and the text the host gets (and posts) is the same stored syntax a
 * pick wrote before, so notifications and rendering are unchanged.
 */
installDom("http://nook.test/tasks");
const { act } = await import("react");
const { MentionTextarea } = await import("../src/ui/mentions/MentionTextarea");

const priya = "9596990f-f752-46a2-a66a-e41305b37ea8";
const omar = "10c07d1b-3296-4e2e-a650-7b4d2d1c7bfe";
const sam1 = "11111111-1111-4111-8111-111111111111";
const sam2 = "22222222-2222-4222-8222-222222222222";
const ann = "33333333-3333-4333-8333-333333333333";
const person = (id: string, displayName: string): MentionCandidate => ({ id, displayName, avatarUrl: null, canRead: true });
const directory: Record<string, MentionCandidate[]> = {
  pri: [person(priya, "Priya Patel")],
  om: [person(omar, "Omar Haddad")],
  sam: [person(sam1, "Sam Lee"), person(sam2, "Sam Lee")],
  ann: [person(ann, "Ann [QA] (ops)")]
};
const peoplePath = (card: string, q: string) => `/people/mentionable?${new URLSearchParams({ kind: "card", id: card, limit: String(MENTIONABLE_LIMIT_DEFAULT), q })}`;
function mockPeople(card: string) {
  return Object.fromEntries(Object.entries(directory).map(([q, people]) => [`GET ${peoplePath(card, q)}`, () => ({ people })]));
}

const setNative = (element: HTMLTextAreaElement, text: string, caret: number) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, text);
  element.setSelectionRange(caret, caret);
  element.dispatchEvent(new Event("input", { bubbles: true }));
};
/** Types `text` at the caret, one character at a time, as a keyboard would. */
async function type(element: HTMLTextAreaElement, text: string) {
  for (const char of text) {
    await act(async () => {
      element.focus();
      const at = element.selectionStart;
      setNative(element, element.value.slice(0, at) + char + element.value.slice(element.selectionEnd), at + char.length);
    });
  }
}
async function backspace(element: HTMLTextAreaElement, times = 1) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      const at = element.selectionStart;
      setNative(element, element.value.slice(0, at - 1) + element.value.slice(at), at - 1);
    });
  }
}
async function paste(element: HTMLTextAreaElement, text: string) {
  await act(async () => {
    const at = element.selectionStart;
    setNative(element, element.value.slice(0, at) + text + element.value.slice(element.selectionEnd), at + text.length);
  });
}
const caretAt = async (element: HTMLTextAreaElement, at: number) => { await act(async () => { element.setSelectionRange(at, at); element.dispatchEvent(new Event("select", { bubbles: true })); }); };
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
/** Waits for the @ list, then picks its `index`th row with the keyboard. */
async function pick(element: HTMLTextAreaElement, index = 0) {
  await wait(200);
  for (let step = 0; step < index; step += 1) await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await wait(30);
}

let stored = "";
function Host({ initial = "", card = "k1" }: { initial?: string; card?: string }) {
  const [value, setValue] = useState(initial);
  stored = value;
  return <>
    <MentionTextarea target={{ kind: "card", id: card }} noun="card" friendlyMentions value={value} onValueChange={setValue} aria-label="Write a comment" />
    <button type="button" onClick={() => setValue("")}>Clear</button>
  </>;
}
const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]')!;

test("two picks show names; the stored text is exactly what a pick wrote before; text around them can be edited", async () => {
  mockApi(mockPeople("k1"));
  await render(<Host />);
  const element = box();
  await type(element, "Hi @pri");
  await pick(element);
  await type(element, "and @om");
  await pick(element);
  await type(element, "please review.");
  expect(element.value).toBe("Hi @Priya Patel and @Omar Haddad please review.");
  // What a pick wrote before (insertMention), mention for mention.
  const before = `Hi ${mentionMarkdown("Priya Patel", priya)} and ${mentionMarkdown("Omar Haddad", omar)} please review.`;
  expect(stored).toBe(before);
  expect(insertMention("Hi @pri", { start: 3, query: "pri" }, 7, person(priya, "Priya Patel")).text).toBe(`Hi ${mentionMarkdown("Priya Patel", priya)} `);
  // Typing before a mention moves it; the ids stay.
  await caretAt(element, 0);
  await type(element, "Ok. ");
  expect(element.value).toBe("Ok. Hi @Priya Patel and @Omar Haddad please review.");
  expect(stored).toBe(`Ok. ${before}`);
  // Pasting text between the two keeps both.
  await caretAt(element, "Ok. Hi @Priya Patel".length);
  await paste(element, " (lead)");
  expect(stored).toBe(`Ok. Hi ${mentionMarkdown("Priya Patel", priya)} (lead) and ${mentionMarkdown("Omar Haddad", omar)} please review.`);
  // The host clears the box (after posting): empty, and nothing comes back.
  await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent === "Clear")!.click(); });
  expect(element.value).toBe("");
  expect(stored).toBe("");
});

test("Backspace removes a mention a character at a time, as in Messages: what is left is plain text", async () => {
  mockApi(mockPeople("k1"));
  await render(<Host />);
  const element = box();
  await type(element, "@pri");
  await pick(element);
  await type(element, "and @om");
  await pick(element);
  // The caret is after "@Omar Haddad " : one Backspace takes the space, the next a letter of the name.
  await backspace(element, 2);
  expect(element.value).toBe("@Priya Patel and @Omar Hadda");
  expect(stored).toBe(`${mentionMarkdown("Priya Patel", priya)} and @Omar Hadda`);
  // Typing the letter back does not bring the mention back (it is a new "@query" to pick from).
  await type(element, "d");
  expect(stored).toBe(`${mentionMarkdown("Priya Patel", priya)} and @Omar Haddad`);
});

test("two people with the same name keep their own ids, by place; a name with brackets and parentheses is stored as before", async () => {
  mockApi(mockPeople("k1"));
  await render(<Host />);
  const element = box();
  await type(element, "@sam");
  await pick(element, 0);
  await type(element, "and @sam");
  await pick(element, 1);
  expect(element.value).toBe("@Sam Lee and @Sam Lee ");
  expect(stored).toBe(`${mentionMarkdown("Sam Lee", sam1)} and ${mentionMarkdown("Sam Lee", sam2)} `);
  // Deleting a letter of the first leaves the second (the same text) with its own id.
  await caretAt(element, "@Sam Lee".length);
  await backspace(element);
  expect(stored).toBe(`@Sam Le and ${mentionMarkdown("Sam Lee", sam2)} `);
  await caretAt(element, element.value.length);
  await type(element, "cc @ann");
  await pick(element);
  expect(element.value).toBe("@Sam Le and @Sam Lee cc @Ann [QA] (ops) ");
  expect(stored.endsWith(`cc ${mentionMarkdown("Ann [QA] (ops)", ann)} `)).toBe(true);
  expect(stored.endsWith(`cc ${insertMention("@ann", { start: 0, query: "ann" }, 4, person(ann, "Ann [QA] (ops)")).text}`)).toBe(true);
});

test("an existing comment opens with names, and saving it keeps the same mentions; pasted stored syntax is left as written", async () => {
  mockApi(mockPeople("k1"));
  const body = `Thanks ${mentionMarkdown("Priya Patel", priya)}, see ${mentionMarkdown("Omar Haddad", omar)}.`;
  await render(<Host initial={body} />);
  const element = box();
  expect(element.value).toBe("Thanks @Priya Patel, see @Omar Haddad.");
  await caretAt(element, element.value.length - 1);
  await type(element, " today");
  expect(stored).toBe(`Thanks ${mentionMarkdown("Priya Patel", priya)}, see ${mentionMarkdown("Omar Haddad", omar)} today.`);
  // The caret right after a picked name is not a new "@query": no list opens.
  await caretAt(element, "Thanks @Priya Patel".length);
  await wait(200);
  expect(document.querySelector(".mention-popover")).toBeNull();
  await caretAt(element, element.value.length);
  await paste(element, ` ${mentionMarkdown("Sam Lee", sam1)}`);
  expect(stored.endsWith(`today. ${mentionMarkdown("Sam Lee", sam1)}`)).toBe(true);
});

test("the card dialog's comment box shows names and posts the stored syntax", async () => {
  const stamp = "2026-01-01T00:00:00Z";
  const columns: BoardColumn[] = [{ id: "c1", board_id: "b1", name: "To do", position: 1024, is_done: 0, created_at: stamp, updated_at: stamp } as BoardColumn];
  const card = { id: "k2", board_id: "b1", column_id: "c1", position: 1024, title: "Launch", has_description: 0, revision: 1, created_by: "u1", creator_name: "Ann",
    due_on: null, comment_count: 0, attachment_count: 0, created_at: stamp, updated_at: stamp, description: "", assignees: [], tag_ids: [], flags: [], key: "LAP-1" } as unknown as CardDetail;
  const view: CardView = { card, comments: [], hasMoreComments: false, attachments: [], relations: [] };
  const posted: unknown[] = [];
  mockApi({
    ...mockPeople("k2"),
    "GET /tasks/cards/k2": () => view,
    "POST /tasks/cards/k2/comments": (call) => { posted.push(call.body); return { comment: { id: "m1", card_id: "k2", author_id: "u1", author_name: "Ann", body: (call.body as { body: string }).body, created_at: stamp, updated_at: stamp } }; }
  });
  const { CardDialog } = await import("../src/tasks/CardDialog");
  const rendered = await render(<CardDialog userId="u1" cardId="k2" boardId="b1" columns={columns} boardOwner onClose={() => undefined} onMissing={() => undefined} onElsewhere={() => undefined}
    onChanged={() => undefined} onMove={() => undefined} onDelete={async () => undefined} notify={() => undefined} tags={[]} />);
  const element = await rendered.waitFor(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]'));
  // D1729: the eyebrow reads "In To do · LAP-1"; "In" is its own element (phones leave it out) and the separator too.
  const eyebrow = document.querySelector(".task-card-eyebrow")!;
  expect(eyebrow.textContent).toBe("In To do · LAP-1");
  expect(eyebrow.querySelector(".task-card-eyebrow-in")!.textContent).toBe("In ");
  expect(eyebrow.querySelector(".task-card-eyebrow-text")!.textContent).toBe("In To do");
  await type(element, "@pri");
  await pick(element);
  await type(element, "and @om");
  await pick(element);
  await type(element, "go");
  expect(element.value).toBe("@Priya Patel and @Omar Haddad go");
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });
  await rendered.waitFor(() => posted.length === 1);
  expect(posted[0]).toMatchObject({ body: `${mentionMarkdown("Priya Patel", priya)} and ${mentionMarkdown("Omar Haddad", omar)} go` });
  // The box is empty again for the next comment.
  await rendered.waitFor(() => element.value === "");
  // The editor of a posted comment uses the same box (source check: both card boxes opt in).
  const source = await Bun.file(new URL("../src/tasks/CardDialog.tsx", import.meta.url)).text();
  expect(source.match(/<MentionTextarea[^>]*friendlyMentions/g)).toHaveLength(2);
});
