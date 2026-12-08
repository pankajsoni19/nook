import type { MessageAuthor } from "../../shared/messages";
import { Avatar } from "../ui/Avatar";
import { AgentAvatar } from "./agentAvatar";

/**
 * An author as the views and the Pins pane show them (MSG-E fixes B1: one rendering, so a pinned
 * agent's answer looks like the agent's, never a person's): the picture, and the marks after the name.
 */

/** A bot's BOT badge; an agent's AI badge and "run by <name>"; nothing for a person. */
export function AuthorMarks({ author }: { author: MessageAuthor | null }) {
  if (!author || author.kind === "person") return null;
  if (author.kind === "agent") return <><span className="msg-ai-badge">AI</span>{author.runBy && <span className="msg-via">run by {author.runBy.name}</span>}</>;
  return <span className="msg-bot-badge">BOT</span>;
}

/** An author's picture: an agent's tile, else the person's or the bot's avatar. */
export function AuthorAvatar({ author, small = false }: { author: MessageAuthor | null; small?: boolean }) {
  if (author?.kind === "agent") return <AgentAvatar icon={author.icon} color={author.color} className={`msg-avatar${small ? " msg-avatar-sm" : ""}`} />;
  return <Avatar name={author?.name ?? "?"} url={author?.avatarUrl} integration={author?.kind === "integration" || author?.kind === "webhook"} className={`msg-avatar${small ? " msg-avatar-sm" : ""}`} />;
}
