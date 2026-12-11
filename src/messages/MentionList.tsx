import { Fragment, type RefObject } from "react";
import { Megaphone } from "lucide-react";
import { AgentAvatar } from "./agentAvatar";
import { Avatar } from "../ui/Avatar";
import type { MentionRow } from "../ui/mentions/mentionTokensModel";

/**
 * MSG-G (D1608, the chunk budget): the @ list's rows, loaded outside the Messages chunk and fetched at
 * idle and when a composer takes focus. The keys never come here: the box keeps them (useComposerSuggest
 * moves, picks and closes), so a list still loading loses nothing; until it is in, `MentionListFrame`
 * stands in with "Looking…" in the same place and size.
 */
export type MentionListProps = {
  listRef: RefObject<HTMLDivElement | null>;
  listId: string;
  place: { left: number; top: number; width: number } | null;
  rows: MentionRow[];
  active: number;
  /** The rows answer the query typed now. */
  fresh: boolean;
  status: "loading" | "ready" | "error" | "limited";
  emptyHint: string | null;
  userId: string;
  optionId: (index: number) => string;
  onPick: (row: MentionRow) => void;
  onHover: (index: number) => void;
  /** MSG-J: the box the list belongs to (where a failure notice goes: directly above a message box). */
  anchorRef?: RefObject<HTMLTextAreaElement | null>;
};

export function MentionList({ listRef, listId, place, rows, active, fresh, status, emptyHint, userId, optionId, onPick, onHover }: MentionListProps) {
  return <div ref={listRef} className="mention-popover msg-mention-popover" style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden" }}>
    <div className="mention-list" id={listId} role="listbox" aria-label="People to mention">
      {rows.map((row, index) => {
        const selected = index === Math.min(active, rows.length - 1);
        const common = {
          id: optionId(index), role: "option", "aria-selected": selected,
          // mousedown, not click: the textarea keeps its focus and caret.
          onMouseDown: (event: React.MouseEvent) => { event.preventDefault(); onPick(row); },
          onMouseMove: () => { if (!selected) onHover(index); }
        } as const;
        if (row.kind === "more") return <div key="@more" {...common} className={`mention-option msg-mention-option msg-mention-more${selected ? " is-active" : ""}`}><span className="mention-option-name">Show all {row.count} agents</span></div>;
        if (row.kind === "agent") {
          const agent = row.agent;
          return <Fragment key={`agent:${agent.id}`}>{index === 0 || rows[index - 1]!.kind !== "agent" ? <p className="msg-mention-group" aria-hidden="true">Agents</p> : null}
          <div {...common} aria-label={`${agent.name}, AI agent${row.disabled ? `, ${row.disabled}` : agent.description ? `, ${agent.description}` : ""}`} aria-disabled={row.disabled ? true : undefined} className={`mention-option msg-mention-option msg-mention-agent${selected ? " is-active" : ""}${row.disabled ? " msg-mention-disabled" : ""}`}>
            <AgentAvatar icon={agent.icon} color={agent.color} className="mention-avatar" />
            <span className="mention-option-text"><span className="mention-option-name msg-agent-name"><span>{agent.name}</span><span className="msg-ai-badge" aria-hidden="true">AI</span></span><small>{row.disabled ?? agent.description}</small></span>
          </div></Fragment>;
        }
        if (row.kind === "channel") return <div key="@channel" {...common} aria-disabled={row.disabled ? true : undefined} className={`mention-option msg-mention-option${selected ? " is-active" : ""}${row.disabled ? " msg-mention-disabled" : ""}`}>
          <span className="mention-avatar msg-mention-channel-icon" aria-hidden="true"><Megaphone /></span>
          <span className="mention-option-text"><span className="mention-option-name">@channel</span><small>{row.disabled ?? "Notify everyone here"}</small></span>
        </div>;
        const person = row.person;
        return <div key={person.id} {...common} className={`mention-option msg-mention-option${selected ? " is-active" : ""}${person.member ? "" : " msg-not-member"}`}
          title={person.member ? undefined : `${person.name} is not in this channel: they will not be notified.`}>
          <Avatar className="mention-avatar" name={person.name} url={person.avatarUrl} />
          <span className="mention-option-text">
            <span className="mention-option-name">{person.name}{person.id === userId ? " (you)" : ""}</span>
            {!person.member && <small>Not in this channel</small>}
          </span>
        </div>;
      })}
      {!rows.length && <p className="mention-empty" role="status">{!fresh || status === "loading" ? "Looking…" : status === "limited" ? "Slow down a little, then type again." : status === "error" ? "Couldn't load people." : "No one matches"}</p>}
      {!rows.length && fresh && status === "ready" && emptyHint && <p className="mention-empty msg-mention-hint">{emptyHint}</p>}
    </div>
  </div>;
}
