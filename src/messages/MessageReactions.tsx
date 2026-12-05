import { memo, useRef, type RefObject } from "react";
import { SmilePlus } from "lucide-react";
import type { ReactionAggregate } from "../../shared/reactions";
import { useEmojiCatalog } from "../ui/emojiData";
import { reactionPeople } from "../tasks/reactionsModel";
import { anyNeedsCatalog, chipLabel, reactionGlyphOf, reactionNameOf, reactionShortcode } from "./reactionModel";
import "../ui/reactions.css";

/**
 * A message's reaction chips (D1542): any emoji, the curated 12 drawn from their table and the others
 * from the emoji catalog. The catalog is its own chunk: a row whose chips need it starts loading it,
 * and each glyph sits in a box of fixed width, so a chip never changes size when its glyph arrives
 * (layout shift 0). A tap toggles yours; a second tap on the same chip while its request is in flight is
 * the same gesture. Reuses the shared chip styles (`.task-reactions`).
 */

const TAP_GAP_MS = 500;

export const MessageReactions = memo(function MessageReactions({ reactions, readOnly, addRef, picking, onToggle, onAdd }: {
  reactions: readonly ReactionAggregate<string>[];
  readOnly: boolean;
  addRef: RefObject<HTMLButtonElement | null>;
  picking: boolean;
  onToggle: (key: string) => void;
  onAdd: () => void;
}) {
  const catalog = useEmojiCatalog(anyNeedsCatalog(reactions));
  const lastTap = useRef(new Map<string, number>());
  const toggle = (key: string) => {
    const time = Date.now();
    if (time - (lastTap.current.get(key) ?? -Infinity) < TAP_GAP_MS) return;
    lastTap.current.set(key, time);
    onToggle(key);
  };
  return <div className="msg-reactions">
    <div className={`task-reactions${reactions.length ? "" : " empty"}`} role="group" aria-label="Reactions">
      {reactions.map((item) => {
        const glyph = reactionGlyphOf(item.emoji, catalog);
        const name = reactionNameOf(item.emoji, catalog);
        const people = reactionPeople(item as ReactionAggregate);
        const inner = <>
          <span className="task-reaction-glyph msg-reaction-glyph" aria-hidden="true">{glyph ?? ""}</span><span aria-hidden="true">{item.count}</span>
        </>;
        return readOnly
          ? <span key={item.emoji} className="task-reaction-chip static" role="img" aria-label={chipLabel(item, glyph, name, true, people)} title={`${people} reacted with ${reactionShortcode(item.emoji)}`} data-emoji={item.emoji}>{inner}</span>
          : <button key={item.emoji} type="button" className={`task-reaction-chip${item.reacted ? " reacted" : ""}`} aria-pressed={item.reacted} data-emoji={item.emoji}
            aria-label={chipLabel(item, glyph, name, false, people)} title={`${people} reacted with ${reactionShortcode(item.emoji)}`} onClick={() => toggle(item.emoji)}>{inner}</button>;
      })}
      {!readOnly && <button ref={addRef} type="button" className="icon-button task-reaction-add" aria-label="Add reaction" title="Add reaction"
        aria-haspopup="dialog" aria-expanded={picking} onClick={onAdd}><SmilePlus /></button>}
    </div>
  </div>;
});
