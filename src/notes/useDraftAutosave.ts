import { useCallback, useEffect, useRef } from "react";

/**
 * The open note's draft autosave (D1709): `save` runs `delay` ms after the last change while `dirty`.
 * A save still waiting is sent at once when the page is hidden or left (pagehide: Back or Forward to
 * another page load, a closed tab, a reload) and when the owner unmounts, through the same `save`, so
 * it is the debounced draft save made early: never a publish, with the same revision check, and only
 * when one was due (nothing changed, nothing waiting: nothing sent). The early save is called with
 * `{ leaving: true }` (D1719: a keepalive request when the body is small enough, so a closed tab does
 * not cancel it). In-app moves keep their own path (leaving Notes saves and may publish); the timer
 * is not cancelled there: when it fires, the second save finds nothing changed and sends nothing.
 */
export function useDraftAutosave({ dirty, save, delay = 900, onSchedule }: {
  dirty: boolean;
  /** Changes identity with the text it saves (the timer restarts then, as typing does). */
  save: (options?: { leaving?: boolean }) => Promise<unknown>;
  delay?: number;
  onSchedule?: () => void;
}) {
  const timerRef = useRef<number | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const onScheduleRef = useRef(onSchedule);
  onScheduleRef.current = onSchedule;

  const cancel = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  /** Sends the waiting save now; false when none was waiting. */
  const flush = useCallback(() => {
    if (timerRef.current === null) return false;
    cancel();
    void saveRef.current({ leaving: true }).catch(() => undefined);
    return true;
  }, [cancel]);

  // Declared before the timer's effect: on unmount its cleanup runs first and still sees the timer.
  useEffect(() => () => { flush(); }, [flush]);
  useEffect(() => {
    const onHide = (event: Event) => {
      if (event.type === "pagehide" || document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [flush]);

  useEffect(() => {
    if (!dirty) return undefined;
    onScheduleRef.current?.();
    const timer = window.setTimeout(() => {
      if (timerRef.current === timer) timerRef.current = null;
      void save().catch(() => undefined);
    }, delay);
    timerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [dirty, save, delay]);

  return { cancel, flush };
}
