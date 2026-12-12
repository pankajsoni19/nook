import { useEffect, useState, type CSSProperties } from "react";
import { ApiError } from "../api";

/**
 * The person's own search pause after a search of theirs ran too long (`SEARCH_BUSY`, reason
 * `cooldown`): how many seconds the server said, and when that answer arrived (ms since the epoch).
 * The notice counts down from then, whatever re-renders, and never searches again by itself.
 */
export type SearchPause = { seconds: number; at: number };

const isPause = (code: unknown, reason: unknown) => code === "SEARCH_BUSY" && reason === "cooldown";

/** A refused search's pause, from its 429 (`Retry-After`); null for every other failure. */
export function searchPauseOf(failure: unknown, at = Date.now()): SearchPause | null {
  if (!(failure instanceof ApiError) || failure.status !== 429) return null;
  const payload = failure.payload as { code?: unknown; reason?: unknown } | undefined;
  if (!isPause(payload?.code, payload?.reason) || !failure.retryAfter || failure.retryAfter <= 0) return null;
  return { seconds: Math.ceil(failure.retryAfter), at };
}

/** A search across apps whose sections were refused for the pause: the seconds the section gives (`retryAfter`), else its words. */
export function sectionsPauseOf(sections: ReadonlyArray<{ code?: string; reason?: string; error?: string; retryAfter?: number }>, at = Date.now()): SearchPause | null {
  const paused = sections.find((section) => isPause(section.code, section.reason));
  if (!paused) return null;
  const seconds = typeof paused.retryAfter === "number" ? paused.retryAfter : Number(/about (\d+) seconds?/.exec(paused.error ?? "")?.[1] ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? { seconds: Math.ceil(seconds), at } : null;
}

/** The server's words (server/searchPool.ts `searchCooldownMessage`) with the seconds left; once it is over, that search works again. */
export const searchPauseText = (seconds: number) => seconds > 0
  ? `Your last search took too long, so search is paused for you for about ${seconds} ${seconds === 1 ? "second" : "seconds"}. Try more specific words.`
  : "You can search again now.";

const secondsLeft = (seconds: number, startedAt: number, now: number) => Math.max(0, Math.ceil((startedAt + seconds * 1000 - now) / 1000));

/**
 * Whole seconds left of `retryAfterSeconds` counted from `startedAt` (when the answer arrived, not
 * the render), ticking once a second on the second boundaries of that time; null without a pause.
 * A new `startedAt` starts over; the timer stops at zero and on unmount.
 */
export function useRetryCountdown(retryAfterSeconds: number | null, startedAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (retryAfterSeconds === null || startedAt === null) return;
    const end = startedAt + retryAfterSeconds * 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time < end) timer = setTimeout(tick, (end - time) % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [retryAfterSeconds, startedAt]);
  return retryAfterSeconds === null || startedAt === null ? null : secondsLeft(retryAfterSeconds, startedAt, now);
}

/**
 * The pause, counting down. Screen readers hear it twice: when it shows (the full wait) and when it
 * ends; the ticking number is for the eye only (aria-hidden), so it is not read every second.
 */
export function SearchPauseNotice({ pause, className, style, as: Tag = "p" }: { pause: SearchPause; className?: string; style?: CSSProperties; as?: "p" | "span" }) {
  const left = useRetryCountdown(pause.seconds, pause.at) ?? 0;
  return <Tag className={`search-pause${className ? ` ${className}` : ""}`} style={style}>
    <span aria-hidden="true">{searchPauseText(left)}</span>
    <span className="ui-visually-hidden" role="status" aria-live="polite" aria-atomic="true">{searchPauseText(left > 0 ? pause.seconds : 0)}</span>
  </Tag>;
}
