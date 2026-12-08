/**
 * One draft save at a time (D1719). A save waits for the one in flight, then checks whether it is
 * still due (`due`; `skip` answers when not), sends `put` and records it in `saving` only for the
 * PUT itself. `after` (App's navigation reload) runs once the PUT has settled, outside `saving`, so
 * a save sent as the page is left waits for at most one PUT, not for that PUT's follow-up reload.
 */
export async function serialDraftSave<T>(saving: { current: Promise<T> | null }, steps: {
  due: () => boolean;
  skip: () => T;
  put: () => Promise<T>;
  after: () => Promise<unknown>;
  onError: (reason: unknown) => void;
}): Promise<T> {
  if (saving.current) await saving.current;
  if (!steps.due()) return steps.skip();
  const task = steps.put();
  saving.current = task;
  let result: T;
  try {
    result = await task;
  } catch (reason) {
    steps.onError(reason);
    throw reason;
  } finally {
    if (saving.current === task) saving.current = null;
  }
  await steps.after();
  return result;
}
