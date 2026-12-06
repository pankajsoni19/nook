import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject } from "react";
import { SmilePlus, X } from "lucide-react";
import { EMOJI_LOAD_FAILED, loadEmojiCatalog, useEmojiCatalog, type Emoji } from "./emojiData";
import { displayGlyph, EMOJI_CATEGORY_META, EMOJI_MAX_LENGTH, EMOJI_ROW_HEIGHT, emojiGridMove, emojiJumpScrollTop, emojiLabel, emojiSectionStyle, emojiSections, findEmoji, readRecentEmoji, readSkinTone, rememberRecentEmoji, SKIN_TONES, toneGlyph, writeSkinTone, type EmojiSection, type SkinTone } from "./emojiModel";
import { notify } from "./notify";
import { DropdownSurface, useOutsideClose, useSheet, type PopupAnchor, type Presentation } from "./Listbox";
import { POPUP_MAX_HEIGHT } from "./popoverPosition";
import "./emojiPicker.css";

// A reusable emoji picker (D91 family, like ReactionPicker): a button showing the current emoji opens
// a fixed-position popover on desktop and a bottom sheet on phones (≤ 760 px). Both are history
// layers (useHistoryDialogGuard inside DropdownSurface), so browser Back closes only the picker.
// The popover renders in the owner's subtree. The emoji come from the generated catalog (emojiData,
// docs/plan/EMOJI.md D1411), loaded when the picker first opens.

export const EMOJI_COLUMNS = { popup: 8, sheet: 7 } as const;

type EmojiPickerProps = {
  value: string;
  onChange: (glyph: string) => void;
  /** What the emoji is for, in the trigger's name ("Agent emoji"). */
  label?: string;
  /** Shown on the trigger, dimmed, while no emoji is set (what the app falls back to). */
  placeholder?: string;
  presentation?: Presentation;
  disabled?: boolean;
};

export function EmojiPicker({ value, onChange, label = "Emoji", placeholder, presentation = "auto", disabled = false }: EmojiPickerProps) {
  const [open, setOpen] = useState(false);
  const sheet = useSheet(presentation);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  const current = value.trim();
  // The current emoji's name for the trigger (its glyph until the catalog arrives).
  const catalog = useEmojiCatalog(current !== "");
  // Desktop: Tab out of the popover closes it (it is not a focus trap). The phone sheet traps Tab.
  const onBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget as Node | null;
    if (open && !sheet && next && !containerRef.current?.contains(next)) setOpen(false);
  };
  return <span ref={containerRef} className="emoji-picker" onBlur={onBlur}>
    <button ref={triggerRef} type="button" className={`emoji-picker-trigger${current ? "" : " empty"}`} disabled={disabled}
      aria-haspopup="dialog" aria-expanded={open}
      aria-label={`${label}: ${current ? emojiLabel(current, catalog) : "none"}. Choose an emoji`} title="Choose an emoji"
      onClick={() => setOpen(!open)}
      onKeyDown={(event) => { if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); } }}>
      {current ? <span aria-hidden="true">{current}</span> : placeholder ? <span className="emoji-picker-placeholder" aria-hidden="true">{placeholder}</span> : <SmilePlus aria-hidden="true" />}
    </button>
    {open && <EmojiPickerPanel value={current} sheet={sheet} anchorRef={triggerRef} containerRef={containerRef} title={`Choose ${label.toLowerCase()}`}
      maxLength={EMOJI_MAX_LENGTH} onPick={onChange} onClose={() => setOpen(false)} />}
  </span>;
}

type PanelProps = {
  /** The current emoji (shown pressed, with Remove). Ignored in insert mode. */
  value?: string;
  /**
   * Insert mode (a composer's emoji button, `/emoji`, the note toolbar): no current value and no Remove;
   * a pick is the host's to insert (it puts focus back itself), and closing without one calls `returnFocus`.
   */
  insert?: boolean;
  returnFocus?: () => void;
  sheet: boolean;
  /** The trigger, or a box such as the caret's. */
  anchorRef: RefObject<PopupAnchor | null>;
  containerRef: RefObject<HTMLElement | null>;
  title: string;
  /** Offer only glyphs up to this many UTF-16 units (the agent icon's 16). */
  maxLength?: number;
  onPick: (glyph: string) => void;
  onClose: () => void;
  /** The phone sheet's history layer (a key and a reopen, so Forward shows it again; Messages' "More emoji"). */
  history?: { layerKey?: string; reopen?: () => void };
};

export function EmojiPickerPanel({ value: rawValue = "", insert = false, returnFocus, sheet, anchorRef, containerRef, title, maxLength = Infinity, onPick, onClose, history }: PanelProps) {
  const value = insert ? "" : rawValue;
  const catalog = useEmojiCatalog();
  const [query, setQuery] = useState("");
  const [tone, setTone] = useState<SkinTone>(() => readSkinTone());
  const [recent, setRecent] = useState<string[]>(() => readRecentEmoji());
  // Recent entries read before the catalog arrived are read again with it (older spellings, junk).
  useEffect(() => { if (catalog) setRecent(readRecentEmoji(undefined, catalog)); }, [catalog]);
  const sections = useMemo(() => catalog ? emojiSections(query, recent, catalog, maxLength) : [], [catalog, query, recent, maxLength]);
  const visible = useMemo(() => sections.filter((section) => section.emoji.length > 0), [sections]);
  const flat = useMemo(() => visible.flatMap((section) => section.emoji), [visible]);
  const sizes = useMemo(() => visible.map((section) => section.emoji.length), [visible]);
  const pressed = catalog && value ? findEmoji(value, catalog) : undefined;
  const [active, setActive] = useState(0);
  const cells = useRef<Array<HTMLButtonElement | null>>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyId = useId();
  const columns = sheet ? EMOJI_COLUMNS.sheet : EMOJI_COLUMNS.popup;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const returnRef = useRef(returnFocus);
  returnRef.current = returnFocus;
  // Escape, a pick, Remove, the sheet's Close, or Back: the picker goes and focus returns: to the
  // trigger, or in insert mode to the composer (which a pick handles itself).
  const close = useRef((picked = false) => {
    closeRef.current();
    if (!insert) (anchorRef.current as HTMLElement | null)?.focus?.();
    else if (!picked) returnRef.current?.();
  }).current;
  // A press outside closes the popover; a press on its own trigger does not (that trigger's click
  // toggles it, and focus goes back to the composer: the note toolbar's Insert emoji, EMOJI QA Q5).
  const insideRef = useRef({
    contains: (node: Node) => Boolean(containerRef.current?.contains(node) || (anchorRef.current instanceof Node && anchorRef.current.contains(node)))
  });
  useOutsideClose(!sheet, insideRef as unknown as RefObject<HTMLElement | null>, onClose);
  // The catalog chunk could not load (an old tab after a release, or offline): close with a notice;
  // the next open tries again (EMOJI review R1).
  useEffect(() => {
    if (catalog) return undefined;
    let live = true;
    loadEmojiCatalog().catch(() => {
      if (!live) return;
      notify.warning(EMOJI_LOAD_FAILED, { id: "emoji-load-failed" });
      close();
    });
    return () => { live = false; };
    // Once, when the picker opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The current emoji is the grid's tab stop once the catalog is here.
  useEffect(() => {
    if (!catalog) return;
    setActive(Math.max(0, flat.findIndex((emoji) => emoji === pressed)));
    // Only when the catalog arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);
  // The popover is hidden until it is placed: focus once it is visible. The phone sheet focuses the
  // current emoji rather than the search box, so the keyboard does not cover the grid.
  const ready = catalog !== null;
  useEffect(() => {
    if (sheet && !ready) return undefined;
    // A timeout rather than a frame: it runs after the popup's placement render even where frames
    // are not painted (a background tab).
    const timer = setTimeout(() => {
      if (sheet) cells.current[Math.max(0, flat.findIndex((emoji) => emoji === pressed))]?.focus();
      else searchRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
    // Only when the picker opens (the sheet: once the emoji are there).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const pick = (glyph: string) => {
    setRecent(rememberRecentEmoji(glyph, undefined, recent, catalog));
    onPick(glyph);
    close(true);
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const onPickCell = useCallback((glyph: string) => pickRef.current(glyph), []);
  const onFocusCell = useCallback((index: number) => setActive(index), []);
  const chooseTone = (next: SkinTone) => setTone(writeSkinTone(next));

  const onEscape = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") return false;
    // A host dialog handles Escape too; this one is the picker's.
    event.preventDefault();
    event.stopPropagation();
    close();
    return true;
  };
  const focusCell = (index: number) => {
    setActive(index);
    cells.current[index]?.focus();
  };
  const glyphAt = (index: number) => displayGlyph(flat[index]!, tone, maxLength);
  const onSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (onEscape(event)) return;
    if (event.key === "Enter") {
      // Never submit the form the picker sits in.
      event.preventDefault();
      if (flat[0]) pick(glyphAt(0));
    } else if (event.key === "ArrowDown" && flat.length > 0) {
      event.preventDefault();
      focusCell(Math.min(active, flat.length - 1));
    }
  };
  const onGridKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (onEscape(event)) return;
    if (event.key === "Enter" && flat[active] && event.target === cells.current[active]) {
      // Picked here rather than by the button's default click, so Enter never reaches the form.
      event.preventDefault();
      pick(glyphAt(active));
      return;
    }
    if (event.key === "ArrowUp" && emojiGridMove(sizes, columns, active, "ArrowUp") === active && !sheet) {
      // Up from the first row returns to the search box.
      event.preventDefault();
      searchRef.current?.focus();
      return;
    }
    const next = emojiGridMove(sizes, columns, active, event.key);
    if (next === null) return;
    event.preventDefault();
    focusCell(next);
  };
  const onToneKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = ((tone + step + SKIN_TONES.length) % SKIN_TONES.length) as SkinTone;
    chooseTone(next);
    (event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next])?.focus();
  };
  // A category jump puts that section's heading at the top of the scrolling body (EMOJI QA Q2). Off-screen
  // sections have estimated heights (content-visibility) until drawn, so it measures again after each
  // scroll until the section stays put.
  const jumpTo = (sectionId: string) => {
    setQuery("");
    let tries = 0;
    const step = () => {
      const section = document.getElementById(`${bodyId}-${sectionId}`)?.closest<HTMLElement>(".emoji-picker-section");
      const body = section?.closest<HTMLElement>(".ui-popup-body, .ui-sheet-body");
      if (!section || !body) return;
      const box = body.getBoundingClientRect();
      const target = emojiJumpScrollTop({ scrollTop: body.scrollTop, top: box.top, clientTop: body.clientTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight }, section.getBoundingClientRect().top);
      if (Math.abs(target - body.scrollTop) < 1) return;
      body.scrollTop = target;
      tries += 1;
      if (tries < 6) setTimeout(step, 32);
    };
    setTimeout(step, 0);
  };

  const search = <div className="emoji-picker-head" onKeyDown={(event) => { onEscape(event); }}>
    <div className="ui-search">
      <input ref={searchRef} type="search" aria-label="Search emoji" placeholder="Search emoji" value={query} autoComplete="off" spellCheck={false} enterKeyHint="done"
        aria-controls={bodyId} onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={onSearchKey} />
    </div>
    <div className="emoji-picker-jump" role="group" aria-label="Categories">
      {EMOJI_CATEGORY_META.map((category) => <button key={category.id} type="button" aria-label={category.label} title={category.label} onClick={() => jumpTo(category.id)}>
        <span aria-hidden="true">{category.icon}</span>
      </button>)}
    </div>
    <div className="emoji-picker-tones" role="radiogroup" aria-label="Skin tone" onKeyDown={onToneKey}>
      <span className="emoji-picker-tones-label" aria-hidden="true">Skin tone</span>
      {SKIN_TONES.map((option) => <button key={option.tone} type="button" role="radio" aria-checked={option.tone === tone} aria-label={option.label} title={option.label}
        tabIndex={option.tone === tone ? 0 : -1} onClick={() => chooseTone(option.tone)}>
        <span aria-hidden="true">{toneGlyph("✋", option.tone)}</span>
      </button>)}
    </div>
  </div>;
  const footer = value ? <div className="emoji-picker-footer" onKeyDown={(event) => { onEscape(event); }}>
    <span className="emoji-picker-current"><span aria-hidden="true">{value}</span> {emojiLabel(value, catalog)}</span>
    <button type="button" className="secondary-button" onClick={() => { onPick(""); close(); }}><X aria-hidden="true" />Remove emoji</button>
  </div> : undefined;

  let start = 0;
  // Its head (search, categories, tones) takes about 120 px: it opens on the side where all of it
  // fits, else on the roomier side, rather than as a strip with one row of emoji (EMOJI QA2).
  return <DropdownSurface sheet={sheet} anchorRef={anchorRef} title={title} onClose={() => close()} search={search} footer={footer} minRoom={POPUP_MAX_HEIGHT} history={sheet ? history : undefined}>
    <div id={bodyId} className="emoji-picker-body" onKeyDown={onGridKey}>
      {!catalog && <p className="emoji-picker-empty" role="status">Loading emoji…</p>}
      {catalog && flat.length === 0 && <p className="emoji-picker-empty" role="status">No emoji match “{query.trim()}”.</p>}
      {visible.map((section) => {
        const from = start;
        start += section.emoji.length;
        return <EmojiGridSection key={section.id} section={section} headingId={`${bodyId}-${section.id}`} start={from}
          active={active >= from && active < start ? active : -1} tone={tone} maxLength={maxLength} pressed={pressed} trackPressed={!insert}
          rowHeight={sheet ? EMOJI_ROW_HEIGHT.sheet : EMOJI_ROW_HEIGHT.popup} columns={columns} cells={cells} onFocusCell={onFocusCell} onPickCell={onPickCell} />;
      })}
    </div>
  </DropdownSurface>;
}

type SectionProps = {
  section: EmojiSection;
  headingId: string;
  /** The index of this section's first cell across the grid. */
  start: number;
  /** The grid's tab stop when it is in this section, else -1. */
  active: number;
  tone: SkinTone;
  maxLength: number;
  pressed: Emoji | undefined;
  trackPressed: boolean;
  rowHeight: number;
  columns: number;
  cells: MutableRefObject<Array<HTMLButtonElement | null>>;
  onFocusCell: (index: number) => void;
  onPickCell: (glyph: string) => void;
};

/**
 * One section of the grid. Memoised, so moving the tab stop redraws only the sections it leaves and
 * enters (about 1,900 cells in all); off-screen sections skip layout and paint (`content-visibility`),
 * with a placeholder size from their row count so the scrollbar and the category jumps stay true.
 */
const EmojiGridSection = memo(function EmojiGridSection({ section, headingId, start, active, tone, maxLength, pressed, trackPressed, rowHeight, columns, cells, onFocusCell, onPickCell }: SectionProps) {
  return <section className="emoji-picker-section" aria-labelledby={headingId} style={emojiSectionStyle(section.emoji.length, columns, rowHeight)}>
    <h5 id={headingId}>{section.label}</h5>
    <div className="emoji-picker-grid" role="group" aria-label={section.label}>
      {section.emoji.map((emoji, offset) => {
        const at = start + offset;
        const glyph = displayGlyph(emoji, tone, maxLength);
        return <button key={emoji.glyph} ref={(node) => { cells.current[at] = node; }} type="button" className="emoji-picker-cell"
          tabIndex={at === active ? 0 : -1} aria-label={emoji.name} title={emoji.name} aria-pressed={trackPressed ? emoji === pressed : undefined}
          onFocus={() => onFocusCell(at)} onClick={() => onPickCell(glyph)}>
          <span aria-hidden="true">{glyph}</span>
        </button>;
      })}
    </div>
  </section>;
});
