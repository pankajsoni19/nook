import { useState } from "react";
import { Info } from "lucide-react";
import { AGENT_REFUSAL_TEXT, agentErrorText, agentRefusalText, type AgentLimitWindow, type AgentRefusalCode, type MessageView } from "../../shared/messages";
import { ApiError } from "../api";
import "./agentParts.css";

/**
 * MSG-E (D1584–D1586): the pieces of "ask an agent" that load on first use (kept out of the Messages
 * chunk): an agent reply's "Thinking…" block with Cancel, its failure or cancel line, the refusal told
 * to the poster under their message, and the composer's first-use note. It imports nothing of the
 * Messages chunk (the row hands it the Cancel request), so the bundler keeps that chunk whole.
 */

/**
 * The words for a refused mention (the server's code; an unknown one reads as "not available"), worded for
 * the limit's window (MSG-E fixes B7) and, since MSG-F, with the wait the server computed (`retryAfterS`).
 */
export function AgentRefusal({ code, window = null, retryAfterS = null }: { code: AgentRefusalCode; window?: AgentLimitWindow | null; retryAfterS?: number | null }) {
  return <p>{AGENT_REFUSAL_TEXT[code] ? agentRefusalText(code, window, retryAfterS) : AGENT_REFUSAL_TEXT.AGENT_UNAVAILABLE}</p>;
}

/** Why a Cancel did not go through, in plain words. */
export function cancelErrorText(reason: unknown): string {
  const code = reason instanceof ApiError ? (reason.payload as { code?: unknown } | undefined)?.code : null;
  if (code === "NOT_ALLOWED") return "Only the person who asked and the conversation's managers can cancel it.";
  if (code === "NOT_RUNNING") return "It has already finished.";
  if (reason instanceof ApiError && reason.status === 404) return "This is no longer available.";
  if (reason instanceof TypeError) return "Could not reach Nook. Try again in a moment.";
  return "Could not cancel. Try again in a moment.";
}

/**
 * An agent reply that is not an answer (yet): `running` is "Thinking…" at a reserved height (64 px,
 * the timeline's fallback reserves the same) with Cancel for the person who ran it and managers;
 * `failed` one muted sentence; `cancelled` "Cancelled.". The answer itself is the row's normal Markdown.
 */
export function AgentState({ message, onCancel }: { message: MessageView; onCancel: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = message.agent!;
  if (state.state === "failed") return <p className="msg-agent-note">Couldn't answer: {agentErrorText(state.error, message.author?.runBy?.name, state.owner)}</p>;
  if (state.state === "cancelled") return <p className="msg-agent-note">Cancelled.</p>;
  const cancel = () => {
    setBusy(true);
    setError(null);
    onCancel().catch((reason: unknown) => setError(cancelErrorText(reason))).finally(() => setBusy(false));
  };
  return <div className="msg-agent-running">
    <p className="msg-agent-thinking" role="status"><span>Thinking</span><span className="msg-agent-dots" aria-hidden="true"><i /><i /><i /></span></p>
    {state.canCancel && <button type="button" className="msg-button" disabled={busy} onClick={cancel} aria-label={`Cancel ${message.author?.name ?? "the agent"}'s answer`}>{busy ? "Cancelling…" : "Cancel"}</button>}
    {error && <p className="msg-inline-error" role="alert">{error}</p>}
  </div>;
}

/** Per person, per device: the note was read ("Got it"). */
export const firstUseKey = (userId: string) => `nook:messages:agent-note:${userId}`;
export function firstUseSeen(userId: string) {
  try { return localStorage.getItem(firstUseKey(userId)) === "1"; } catch { return false; }
}

/**
 * Above the composer while an agent picked there stands in the box, until "Got it": what asking one
 * does. Never blocks Send. A labelled region (MSG-E fixes C), compact on a phone (the icon inline).
 */
export function AgentFirstUse({ userId, onDone }: { userId: string; onDone: () => void }) {
  if (firstUseSeen(userId)) return null;
  return <div className="msg-agent-first" role="region" aria-label="About asking an agent">
    <p><Info aria-hidden="true" />Asking an agent sends this thread to its AI model. The answer is posted here for everyone, marked as run by you, and uses your AI budget.</p>
    <button type="button" className="msg-button" onClick={() => { try { localStorage.setItem(firstUseKey(userId), "1"); } catch { /* storage refused: shown again next time */ } onDone(); }}>Got it</button>
  </div>;
}
