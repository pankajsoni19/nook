import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * Messages MSG-I (D1613–D1617): small visible fixes (the Threads card header at 390, Text vs Document,
 * the pasted @channel confirm, mentions inside link text, the junk thread address, the archived intro,
 * the Download link's name), then the chunk split and the narrow message box.
 */

const css = () => readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");

describe("the Threads card header at 390 (MSG-I 1)", () => {
  test("regression: an agent's \"run by …\" takes its own line in the views' rows at phone width, so the name reads whole", () => {
    const text = css();
    const phone = text.slice(text.indexOf("@media (max-width: 600px) {"));
    const block = phone.slice(0, phone.indexOf("\n}\n"));
    expect(block).toMatch(/\.msg-brief \.msg-meta:has\(> \.msg-via\) \{ flex-wrap: wrap; \}/);
    expect(block).toMatch(/\.msg-brief \.msg-meta > \.msg-via \{ order: 10; flex: 1 0 100%;[^}]*text-overflow: ellipsis; white-space: nowrap;/);
    expect(block).toMatch(/\.msg-brief \.msg-meta:has\(> \.msg-via\) > :is\(\.msg-ai-badge, \.msg-time\) \{ flex: none; \}/);
    // Wide screens keep "run by" inline (no rule for it outside the phone block).
    expect(text.slice(0, text.indexOf("@media (max-width: 600px) {"))).not.toMatch(/\.msg-brief \.msg-meta > \.msg-via/);
  });
});
