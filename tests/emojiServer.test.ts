import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";

const { resetSearchRateLimit } = await import("../server/searchRoutes");
const { renderTemplate, TEMPLATES } = await import("../server/mail/registry");
const { fixtureContext } = await import("../server/mail/preview");
const { setMailOriginForTests } = await import("../server/mail/links");

/**
 * Emoji are plain text (docs/plan/EMOJI.md D1400): the server stores and returns them unchanged, search
 * still finds the words around them (T730), and mail shows them as they are (T731). Nothing on the
 * server changed for emoji; these pin that it never has to.
 */

// A ZWJ sequence (family), a toned one (thumbs up, medium), a flag, and one with U+FE0F (red heart).
const EMOJI = "👨‍👩‍👧 👍🏽 🇯🇵 ❤️";

type Json = Record<string, any>;
async function api(session: Session, method: string, path: string, body?: unknown) {
  const response = await request(path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? (method === "GET" ? {} : { body: "{}" }) : { body: JSON.stringify(body) }) }, session);
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json };
}

let owner: Session;
beforeAll(async () => { owner = await createUser("Emoji owner"); });
beforeEach(() => resetSearchRateLimit());

describe("T730 server pass-through", () => {
  test("a comment with emoji is stored and returned unchanged", async () => {
    const goal = await api(owner, "POST", "/goals", { title: "Ship emoji 🚀", keyResults: [{ title: "Done", targetValue: 1 }] });
    expect(goal.status).toBe(201);
    const goalId = goal.body.goal.id as string;
    const body = `Great work ${EMOJI} team`;
    const posted = await api(owner, "POST", `/items/goal/${goalId}/comments`, { body });
    expect(posted.status).toBe(201);
    expect(posted.body.comment.body).toBe(body);
    const listed = await api(owner, "GET", `/items/goal/${goalId}/comments`);
    expect(listed.body.comments.find((comment: Json) => comment.id === posted.body.comment.id)?.body).toBe(body);
    expect(goal.body.goal.title).toBe("Ship emoji 🚀");
  });

  test("a note with emoji keeps its Markdown, and search finds the words around them", async () => {
    const id = (await api(owner, "POST", "/notes", { folderId: null })).body.note.id as string;
    const markdown = `# Launch 🎉 plan\n\nKickoff${EMOJI}tomorrow with zebrafish 🐟 notes.`;
    const current = db.query("SELECT draft_revision FROM notes WHERE id = ?").get(id) as { draft_revision: number | null };
    expect((await api(owner, "PUT", `/notes/${id}/draft`, { markdown, revision: current.draft_revision })).status).toBeLessThan(300);
    expect((await api(owner, "POST", `/notes/${id}/publish`, {})).status).toBeLessThan(300);
    const note = await api(owner, "GET", `/notes/${id}`);
    expect(note.body.note.markdown).toBe(markdown);
    const ids = async (q: string) => ((await api(owner, "GET", `/search?${new URLSearchParams({ q })}`)).body.results as Json[]).map((hit) => hit.id);
    expect(await ids("zebrafish")).toContain(id);
    expect(await ids("kickoff")).toContain(id);
    expect(await ids("tomorrow")).toContain(id);
    expect(await ids("launch plan")).toContain(id);
  });
});

describe("T731 mail", () => {
  beforeAll(() => setMailOriginForTests("https://nook.test"));
  afterAll(() => setMailOriginForTests(null));

  test("a comment notification whose text carries emoji renders them unchanged", () => {
    const fixture = TEMPLATES["tasks.comment"].fixture() as { comments: Array<{ author: string; excerpt: string }>; cardTitle: string };
    const data = { ...fixture, cardTitle: "Launch 🚀", comments: [{ author: "Sam Lee", excerpt: `Shipped ${EMOJI} today` }] };
    const rendered = renderTemplate("tasks.comment", data, fixtureContext("tasks.comment"));
    for (const glyph of ["👍🏽", "🇯🇵", "❤️", "🚀"]) {
      expect(rendered.html).toContain(glyph);
      expect(rendered.text).toContain(glyph);
    }
    expect(rendered.html).toContain("Launch 🚀");
    // Known limit (docs/plan/EMOJI.md §6): mail removes zero-width characters, U+200D included (T222
    // anti-spoofing), so a ZWJ sequence arrives as its parts. Nothing is lost or escaped otherwise.
    expect(rendered.text).toContain("Shipped 👨 👩 👧 👍🏽 🇯🇵 ❤️ today");
  });
});
