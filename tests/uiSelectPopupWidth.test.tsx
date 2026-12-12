import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installDom, render } from "./support/dom";

/**
 * BL-7: a Select popup opened from a trigger near the viewport's right edge measured its natural width
 * where it last stood, so a long option hint (the Access sheet's "Can edit" line) was cut; and a hint
 * never wrapped, so a phone sheet cut it too.
 */

installDom("http://select.test/notes");
const { Select } = await import("../src/ui/Select");

test("the popup is measured at the viewport's left edge with the whole viewport's width allowed", async () => {
  const seen: Array<{ left: string; maxWidth: string }> = [];
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains("ui-popup")) seen.push({ left: this.style.left, maxWidth: this.style.maxWidth });
      return 0;
    }
  });
  try {
    const options = [{ value: "edit", label: "Can edit", description: "Write the draft and publish; never share, move, or delete" }, { value: "view", label: "Can view" }];
    await render(<Select value="edit" onChange={() => undefined} options={options} label="Level" presentation="popup" defaultOpen />);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toEqual({ left: "0px", maxWidth: `${window.innerWidth - 16}px` });
  } finally {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, "offsetWidth", descriptor);
  }
});

test("an option's hint wraps to two lines instead of being cut", () => {
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  expect(css).toContain(".ui-option-copy small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; }");
});
