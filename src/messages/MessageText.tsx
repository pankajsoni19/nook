import { memo, useMemo, useState } from "react";
import { Bot } from "lucide-react";
import type { MessageMentions } from "../../shared/messages";
import { Markdown, type RenderContext } from "../chat/markdown/render";
import { MentionChip } from "../ui/mentions/Mentions";
import { chipPlan, mentionName, mentionTarget } from "./messageMentionsModel";

/**
 * A message's Markdown with its @mentions as chips (D1538): `@[Name](user:<id>)` is the person's chip
 * with their current name (your own highlighted when the message mentions you), `@[channel](channel:<this
 * conversation>)` an `@channel` chip (highlighted for everyone it reached). Only mentions the server
 * recorded are chips (MSG-B review B1, `chipPlan`): a refused `@channel`, one naming another
 * conversation, a mention of someone it did not record, or a plain `[Name](user:<id>)` link is plain
 * text, with no avatar, no profile button and no highlight. Names are text, never Markdown or HTML.
 * The Chat renderer is reused through its `renderLink` hook; nothing else about it changes.
 */
export const MessageMarkdown = memo(function MessageMarkdown({ markdown, mentions, channelId, me, context }: {
  markdown: string;
  /** The message's `mentions` (null for an unsent row: the labels as written show). */
  mentions: MessageMentions | null;
  channelId: string;
  me: string;
  context: RenderContext;
}) {
  // Per mount and unguessable: text in a message cannot name a chip link.
  const [nonce] = useState(() => `nookchip${Math.random().toString(36).slice(2, 12)}`);
  const plan = useMemo(() => chipPlan(markdown, mentions, channelId, nonce), [markdown, mentions, channelId, nonce]);
  const scoped = useMemo<RenderContext>(() => ({
    ...context,
    renderLink: (href, label) => {
      const at = href.startsWith(`${nonce}:`) ? Number(href.slice(nonce.length + 1)) : -1;
      const chip = at >= 0 ? plan.chips[at] : undefined;
      if (chip) {
        if (chip.kind === "channel") return <span className="mention-chip msg-mention-channel">@channel</span>;
        // MSG-E (D1548, D1586): a recorded agent mention (it started a run): the agent's chip, never a person's.
        if (chip.kind === "agent") return <span className="mention-chip msg-agent-chip" title="AI agent"><Bot aria-hidden="true" />@{mentionName(mentions, chip.id, chip.label, "agent")}</span>;
        const mine = chip.id === me.toLowerCase() && Boolean(mentions?.me);
        return <span className={`msg-mention${mine ? " msg-mention-me" : ""}`}><MentionChip name={mentionName(mentions, chip.id, chip.label)} userId={chip.id} /></span>;
      }
      // Any other `user:` / `channel:` / `agent:` link: its label as plain text (an "@" written before it stays).
      return mentionTarget(href) || /^agent:/i.test(href.trim()) ? <span>{label}</span> : null;
    }
  }), [context, mentions, me, nonce, plan]);
  return <Markdown text={plan.markdown} context={scoped} />;
});
