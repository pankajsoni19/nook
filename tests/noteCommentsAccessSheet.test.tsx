import { describe, expect, test } from "bun:test";
import type { ItemAccess } from "../src/access/accessApi";
import { toPutBody, draftFrom } from "../src/access/accessModel";
import { installDom, render } from "./support/dom";

/**
 * "Can comment" in the Access sheet for a note and a folder (docs/plan/NOTE_COMMENTS.md D1435): for a
 * person or group, and as the level of everyone signed in. The server returns the levels; the sheet
 * offers them with their lines and saves the audience level.
 */

installDom("http://ncomments.test/notes");
const { AccessSheet } = await import("../src/access/AccessSheet");

const owner = { id: "owner-1", displayName: "Olive" };
const access = (kind: "note" | "folder", over: Partial<ItemAccess> = {}): ItemAccess => ({
  etag: "\"e1\"", kind, title: kind === "note" ? "Roadmap" : "Plans", owner, audience: "selected", audienceLevel: "view", audienceLevels: ["view", "comment"],
  people: [{ id: "u-cara", displayName: "Cara", teamRole: "member", kind: "person", level: "comment", via: "direct", blocked: false }],
  groups: [], levels: ["view", "comment", "edit"], yourLevel: "owner", shareWithGuests: true, inheritable: kind === "note", ...over
});

const optionTexts = () => [...document.querySelectorAll('[role="option"]')].map((item) => item.textContent?.trim());

describe("Can comment in the Access sheet", () => {
  for (const kind of ["note", "folder"] as const) {
    test(`a ${kind}: a person at Can comment, and the level list offers it with its line`, async () => {
      const view = await render(<AccessSheet kind={kind} id="x1" title="T" onClose={() => undefined} onSaved={() => undefined} initial={{ access: access(kind), people: [], groups: [] }} />);
      const level = await view.waitFor(() => view.button("Can comment"));
      expect(document.querySelector(".access-list")?.textContent).toContain("Cara");
      await view.click(level);
      await view.waitFor(() => optionTexts().length === 3);
      const texts = optionTexts();
      expect(texts[0]).toContain("Can view");
      expect(texts[1]).toContain("Can comment");
      expect(texts[1]).toContain(kind === "note" ? "Read, comment, and react" : "comment on its notes");
      expect(texts[2]).toContain("Can edit");
    });
  }

  test("everyone signed in can be given Can comment, and it is saved", async () => {
    const shared = access("note", { audience: "all_users", audienceLevel: "comment", people: [] });
    const view = await render(<AccessSheet kind="note" id="x1" title="T" onClose={() => undefined} onSaved={() => undefined} initial={{ access: shared, people: [], groups: [] }} />);
    const select = await view.waitFor(() => view.button("Can comment"));
    expect(select.closest(".access-audience-row")).not.toBeNull();
    expect(toPutBody(draftFrom(shared), shared)).toMatchObject({ audience: "all_users", audienceLevel: "comment" });
  });
});
