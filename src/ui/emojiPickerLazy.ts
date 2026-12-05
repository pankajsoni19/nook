import { lazy } from "react";
import { loadEmojiCatalog } from "./emojiData";

// The picker panel for composers (the note editor, comment boxes) loads when first opened, with the
// catalog, so the main chunk carries neither (docs/plan/EMOJI.md D1412).
const loadPanel = () => import("./EmojiPicker").then((module) => ({ default: module.EmojiPickerPanel }));

export const LazyEmojiPickerPanel = lazy(loadPanel);

/** Starts loading the panel and the catalog together (on the button press, before the panel mounts). */
export function preloadEmojiPicker() {
  void loadPanel().catch(() => undefined);
  void loadEmojiCatalog().catch(() => undefined);
}
