import { memo, useMemo } from "react";
import type { MessageMentions } from "../../shared/messages";
import { Markdown, type RenderContext } from "../chat/markdown/render";
import { MentionChip } from "../ui/mentions/Mentions";
import { chipMarkdown, mentionName, mentionTarget } from "./messageMentionsModel";

/**
 * A message's Markdown with its @mentions as chips (D1538): `@[Name](user:<id>)` is the person's chip
 * with their current name (your own highlighted), `@[channel](channel:<this conversation>)` an
 * `@channel` chip (highlighted for everyone it reached); a refused `@channel` or one naming another
 * conversation is plain "@channel" text. Names are text, never Markdown or HTML. The Chat renderer is
 * reused through its `renderLink` hook; nothing else about it changes.
 */
export const MessageMarkdown = memo(function MessageMarkdown({ markdown, mentions, channelId, me, context }: {
  markdown: string;
  /** The message's `mentions` (null for an unsent row: the labels as written show). */
  mentions: MessageMentions | null;
  channelId: string;
  me: string;
  context: RenderContext;
}) {
  const scoped = useMemo<RenderContext>(() => ({
    ...context,
    renderLink: (href, label) => {
      const target = mentionTarget(href);
      if (!target) return null;
      if (target.kind === "channel") {
        const live = target.id === channelId.toLowerCase() && (mentions === null || mentions.channel);
        return live ? <span className="mention-chip msg-mention-channel">@channel</span> : <span>@channel</span>;
      }
      return <span className={`msg-mention${target.id === me.toLowerCase() ? " msg-mention-me" : ""}`}><MentionChip name={mentionName(mentions, target.id, label)} userId={target.id} /></span>;
    }
  }), [context, mentions, channelId, me]);
  return <Markdown text={chipMarkdown(markdown)} context={scoped} />;
});
