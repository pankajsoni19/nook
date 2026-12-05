import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { softImport } from "../chunkReload";
import { EMOJI_LOAD_FAILED, loadEmojiCatalog } from "./emojiData";
import { notify } from "./notify";
import type { EmojiPickerPanel } from "./EmojiPicker";

// The picker panel for composers (the note editor, comment boxes) loads when first opened, with the
// catalog, so the main chunk carries neither (docs/plan/EMOJI.md D1412). Both are soft chunks
// (chunkReload's softImport): when one cannot load (an old tab after a release, or offline), the page
// does not reload and the app does not crash: the picker closes with a notice, and the next open tries
// again (React.lazy keeps a failed load, so a failure makes a fresh lazy component).

type PanelProps = ComponentProps<typeof EmojiPickerPanel>;

const importPanel = () => import("./EmojiPicker");
let panelImport: () => Promise<typeof import("./EmojiPicker")> = importPanel;
const loadPanel = () => softImport("emoji", panelImport).then((module) => ({ default: module.EmojiPickerPanel }));
let LazyPanel = lazy(loadPanel);

/** Test hook: the import used for the panel's chunk (null restores it). */
export function setEmojiPanelImportForTests(load: (() => Promise<typeof import("./EmojiPicker")>) | null) {
  panelImport = load ?? importPanel;
  LazyPanel = lazy(loadPanel);
}

/** Catches the lazy panel's load failure (and only renders its children otherwise). */
class EmojiPanelBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The picker panel, loaded on first open; a failed load closes it with a notice (insert mode hands focus back). */
export function LazyEmojiPickerPanel(props: PanelProps) {
  const Panel = LazyPanel;
  const onFail = () => {
    LazyPanel = lazy(loadPanel);
    notify.warning(EMOJI_LOAD_FAILED, { id: "emoji-load-failed" });
    props.onClose();
    props.returnFocus?.();
  };
  return <EmojiPanelBoundary onFail={onFail}><Suspense fallback={null}><Panel {...props} /></Suspense></EmojiPanelBoundary>;
}

/** Starts loading the panel and the catalog together (on the button press, before the panel mounts). */
export function preloadEmojiPicker() {
  void loadEmojiCatalog().catch(() => undefined);
}
