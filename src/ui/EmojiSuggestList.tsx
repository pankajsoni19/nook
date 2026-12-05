import type { ShortcodeMatch } from "./emojiModel";
import { emojiOptionId } from "./emojiTrigger";
import "./emojiSuggest.css";

/**
 * The `:shortcode` list (docs/plan/EMOJI.md D1406, D1414), drawn by the textarea hook
 * (emojiTextarea.tsx) and the rich editor (src/editor/emoji.tsx), which own the state. A `listbox` of
 * `option`s named "name, :shortcode:" (the glyph is decoration); the field keeps focus and points at
 * the active row with `aria-activedescendant`.
 */

/** A row: the match and the glyph to show and insert (in the person's skin tone). */
export type EmojiSuggestRow = ShortcodeMatch & { glyph: string };

export function EmojiSuggestList({ id, rows, active, onPick, onActive }: {
  id: string;
  rows: readonly EmojiSuggestRow[];
  active: number;
  onPick: (row: EmojiSuggestRow) => void;
  onActive: (index: number) => void;
}) {
  return <div className="emoji-suggest" id={id} role="listbox" aria-label="Emoji">
    {rows.map((row, index) => <div key={row.emoji.glyph} id={emojiOptionId(id, index)} role="option" aria-selected={index === active}
      aria-label={`${row.emoji.name}, :${row.shortcode}:`}
      className={`emoji-suggest-option${index === active ? " is-active" : ""}`}
      // mousedown, not click: the field keeps its focus and caret.
      onMouseDown={(event) => { event.preventDefault(); onPick(row); }}
      onMouseMove={() => { if (index !== active) onActive(index); }}>
      <span className="emoji-suggest-glyph" aria-hidden="true">{row.glyph}</span>
      <span className="emoji-suggest-code" aria-hidden="true">:{row.shortcode}:</span>
    </div>)}
  </div>;
}
