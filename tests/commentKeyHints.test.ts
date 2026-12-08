/**
 * D1711: one key-hint wording and one platform check for the comment boxes (the shared box, the card's)
 * and the quick card composer; the sidebar's ⌘/Ctrl labels read the same check (ui/platform).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { commentPlaceholder, commentPlaceholderHere } from "../src/ui/activity/commentPlaceholder";
import { enterKeysLabel, isCoarsePointer, isMacPlatform } from "../src/ui/platform";
import { isMacPlatform as sidebarIsMac, paletteShortcutLabel } from "../src/shell/AppSidebar";

const root = new URL("..", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), "utf8");
const g = globalThis as { navigator?: unknown; window?: unknown };
const saved = { navigator: g.navigator, window: g.window };
afterEach(() => {
  Object.defineProperty(globalThis, "navigator", { value: saved.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: saved.window, configurable: true, writable: true });
});
function device(platform: string, coarse: boolean) {
  Object.defineProperty(globalThis, "navigator", { value: { platform, userAgent: "" }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: { matchMedia: (query: string) => ({ matches: coarse && query === "(pointer: coarse)" }) }, configurable: true, writable: true });
}

describe("the shared check and wording", () => {
  test("Apple systems say ⌘+Enter, others Ctrl+Enter; a touch screen gets no keys", () => {
    device("MacIntel", false);
    expect(isMacPlatform()).toBe(true);
    expect(enterKeysLabel()).toBe("⌘+Enter");
    expect(commentPlaceholderHere()).toBe("Comment… @ to mention · ⌘+Enter sends");
    device("Linux x86_64", false);
    expect(isMacPlatform()).toBe(false);
    expect(commentPlaceholderHere()).toBe("Comment… @ to mention · Ctrl+Enter sends");
    device("iPhone", true);
    expect(isCoarsePointer()).toBe(true);
    expect(commentPlaceholderHere()).toBe("Comment… @ to mention");
  });

  test("the sidebar's labels read the same check", () => {
    expect(sidebarIsMac).toBe(isMacPlatform);
    device("MacIntel", false);
    expect(paletteShortcutLabel()).toBe("⌘K");
    device("Win32", false);
    expect(paletteShortcutLabel()).toBe("Ctrl+K");
  });

  test("the keyboard wording fits one line of the note comments panel at 1280 (295 px inside, about 6.7 px a character)", () => {
    // Measured in the browser: the old 49-character text took 330 px there.
    for (const mac of [true, false]) expect(commentPlaceholder({ coarse: false, mac }).length * 6.75).toBeLessThan(295);
  });
});

describe("where it is used", () => {
  test("the card's comment box uses the shared placeholder (files pending keep their own)", () => {
    const source = read("src/tasks/CardDialog.tsx");
    expect(source).toContain("useState(commentPlaceholderHere)");
    expect(source).toContain('placeholder={pendingFiles.length ? "Add a comment, or post the files alone" : composerPlaceholder}');
    expect(source).not.toContain("Type @ to mention someone");
  });

  test("the quick card composer names the platform's keys from the shared check and shows none on a touch screen", () => {
    const source = read("src/tasks/CardComposer.tsx");
    expect(source).toContain("useState(() => isCoarsePointer() ? null : `${enterKeysLabel()} creates`)");
    expect(source).toContain('{keysHint && <span className="task-composer-hint">{keysHint}</span>}');
  });

  test("no copy of the Apple check outside ui/platform (Messages keeps its own)", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(root, dir))) {
        const path = `${dir}/${name}`;
        if (path === "src/messages") continue;
        if (statSync(join(root, path)).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && path !== "src/ui/platform.ts" && read(path).includes("/Mac|iPhone|iPad/")) hits.push(path);
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
