// The emoji set (docs/plan/EMOJI.md, D1401, D1412): one catalog for the picker, the `:shortcode` list,
// and the `:name:` conversion. It is generated from emojibase-data by scripts/buildEmojiCatalog.ts into
// emojiCatalog.json and loaded, with the code that works on it (emojiRuntime.ts), as its own chunk: the
// first time a ":" could start a shortcode or a picker opens, never at page load. Until it arrives,
// callers get null and simply show nothing. This file is all of it that the main chunk carries.
import { useEffect, useSyncExternalStore } from "react";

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
const listeners = new Set<() => void>();

/** Loads the catalog chunk once; every caller gets the same promise. A failed load (offline) may be retried. */
export function loadEmojiRuntime(): Promise<EmojiRuntime> {
  if (loaded) return Promise.resolve(loaded);
  pending ??= import("./emojiRuntime").then((module) => {
    loaded = module;
    for (const listener of listeners) listener();
    return module;
  }, (reason: unknown) => {
    pending = null;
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
