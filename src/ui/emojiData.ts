// The emoji set (docs/plan/EMOJI.md, D1401, D1412): one catalog for the picker, the `:shortcode` list,
// and the `:name:` conversion. It is generated from emojibase-data by scripts/buildEmojiCatalog.ts into
// emojiCatalog.json and loaded, with the code that works on it (emojiRuntime.ts), as its own chunk: the
// first time a ":" could start a shortcode or a picker opens, never at page load. Until it arrives,
// callers get null and simply show nothing. This file is all of it that the main chunk carries.
import { useEffect, useSyncExternalStore } from "react";
import { softImport } from "../chunkReload";

export type EmojiCategoryId = "smileys" | "people" | "nature" | "food" | "activities" | "travel" | "objects" | "symbols" | "flags";

export type Emoji = {
  /** The default (yellow) glyph, fully qualified. */
  glyph: string;
  name: string;
  /** Without colons, GitHub's names first (D1403); each belongs to one emoji only. */
  shortcodes: readonly string[];
  /** Extra search words (space-separated). */
  keywords: string;
  /** Takes the five skin tones by the simple rule (D1405). */
  toned: boolean;
};
export type EmojiCategory = { id: EmojiCategoryId; label: string; icon: string; emoji: Emoji[] };

export type EmojiCatalog = {
  categories: readonly EmojiCategory[];
  /** Every emoji once, in picker order. */
  all: readonly Emoji[];
  /** By glyph without any U+FE0F (`emojiKey`), so "❤" and "❤️" find the same entry. */
  byKey: ReadonlyMap<string, Emoji>;
  byShortcode: ReadonlyMap<string, Emoji>;
};

/** The lookup key of a glyph: without U+FE0F (variation selector 16). */
export const emojiKey = (glyph: string) => glyph.replace(/️/g, "");

export type EmojiRuntime = typeof import("./emojiRuntime");

let loaded: EmojiRuntime | null = null;
let pending: Promise<EmojiRuntime> | null = null;
let failedAt = 0;
const listeners = new Set<() => void>();
/** After a failed load, typing (a `passive` load) waits this long before asking again; a picker asks at once. */
export const EMOJI_RETRY_MS = 10_000;
/** The notice when the emoji chunk could not be loaded (an old tab after a release, or offline). */
export const EMOJI_LOAD_FAILED = "Emoji couldn't load. Try again in a moment.";

const importRuntime = () => import("./emojiRuntime");
let runtimeImport: () => Promise<EmojiRuntime> = importRuntime;
/** Test hook: the import used for the chunk (null restores it), and the loader's state reset. */
export function setEmojiRuntimeImportForTests(load: (() => Promise<EmojiRuntime>) | null) {
  runtimeImport = load ?? importRuntime;
  loaded = null;
  pending = null;
  failedAt = 0;
}

/**
 * Loads the catalog chunk once; every caller gets the same promise. It is a soft chunk (chunkReload's
 * `softImport`): a failure never reloads the page, and is not kept, so the next attempt loads again.
 * A `passive` load (a ":" typed) is refused for EMOJI_RETRY_MS after a failure, so a person typing
 * offline does not ask on every key.
 */
export function loadEmojiRuntime({ passive = false }: { passive?: boolean } = {}): Promise<EmojiRuntime> {
  if (loaded) return Promise.resolve(loaded);
  if (!pending && passive && failedAt && Date.now() - failedAt < EMOJI_RETRY_MS) return Promise.reject(new Error("retry"));
  pending ??= softImport("emoji", runtimeImport).then((module) => {
    loaded = module;
    failedAt = 0;
    for (const listener of listeners) listener();
    return module;
  }, (reason: unknown) => {
    pending = null;
    failedAt = Date.now();
    throw reason;
  });
  return pending;
}

export const loadEmojiCatalog = () => loadEmojiRuntime().then((runtime) => runtime.catalog);

/** The loaded chunk, else null (synchronous: the trigger and the input rule never wait). */
export const emojiRuntimeIfLoaded = () => loaded;
export const emojiCatalogIfLoaded = (): EmojiCatalog | null => loaded?.catalog ?? null;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The loaded chunk (null before), starting the load when `load` is true. */
export function useEmojiRuntime(load = true): EmojiRuntime | null {
  const runtime = useSyncExternalStore(subscribe, emojiRuntimeIfLoaded, emojiRuntimeIfLoaded);
  useEffect(() => {
    if (load && !runtime) loadEmojiRuntime().catch(() => undefined);
  }, [load, runtime]);
  return runtime;
}

/** The catalog once loaded (null before), starting the load when `load` is true. */
export const useEmojiCatalog = (load = true): EmojiCatalog | null => useEmojiRuntime(load)?.catalog ?? null;
