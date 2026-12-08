/**
 * The device checks shortcut labels and key hints share (D1707, D1711): one place, so the sidebar's
 * ⌘/Ctrl labels, the comment boxes and the card composer agree.
 */

/** Apple systems (macOS, iPhone, iPad): labels say ⌘; elsewhere Ctrl. */
export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

/** A touch screen as the main pointer: no keyboard hints there (the buttons send). */
export const isCoarsePointer = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/** ⌘+Enter on Apple systems, Ctrl+Enter elsewhere (the handlers accept either). */
export const enterKeysLabel = (mac = isMacPlatform()) => mac ? "⌘+Enter" : "Ctrl+Enter";
