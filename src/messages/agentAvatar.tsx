import type { CSSProperties } from "react";
import { Bot } from "lucide-react";

/**
 * MSG-E (D1586): an agent's picture: its emoji (or a robot) on a square tile tinted with its colour,
 * square like a bot's so it never reads as a person. Server-derived icon and colour only (T802).
 */
export function AgentAvatar({ icon, color, className = "msg-avatar" }: { icon?: string | null; color?: string | null; className?: string }) {
  return <span className={`${className} msg-agent-avatar`} style={color && /^#[0-9a-f]{6}$/i.test(color) ? { "--agent": color } as CSSProperties : undefined} aria-hidden="true">{icon || <Bot />}</span>;
}
