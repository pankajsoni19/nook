import { enterKeysLabel, isCoarsePointer, isMacPlatform } from "../platform";

/**
 * The comment boxes' placeholder (D1707, D1711: the shared box in ItemTimeline and the card's): the
 * send keys as this platform writes them (⌘+Enter on Apple systems, Ctrl+Enter elsewhere; both send),
 * one line in the note comments panel, and no key hint on a touch screen, which sends with the button.
 */
export function commentPlaceholder({ coarse, mac }: { coarse: boolean; mac: boolean }) {
  return coarse ? "Comment… @ to mention" : `Comment… @ to mention · ${enterKeysLabel(mac)} sends`;
}

/** The placeholder for this device, read once per box. */
export const commentPlaceholderHere = () => commentPlaceholder({ coarse: isCoarsePointer(), mac: isMacPlatform() });
