import { expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";

/**
 * Back from an open file closes the preview: Files' popstate listener is registered once, so App's
 * earlier popstate listener re-rendering it (a new `navigate` each render) cannot remove it mid-dispatch.
 */
installDom("http://nook.test/files");
const { act, useEffect, useState } = await import("react");
const { flushSync } = await import("react-dom");
const { FilesApp } = await import("../src/files/FilesApp");
const { formatRoute } = await import("../src/router");
type Route = import("../src/router").Route;

const stamp = "2026-12-01T00:00:00Z";
const doc = (name: string) => ({ id: `a1b2c3d4-0000-4000-8000-00000000000${name.slice(8, 9)}`, name, folder_id: "f1", owner_id: "u1", owner_name: "Ada Admin", is_owner: 1, mime_type: "text/plain", preview_kind: "text", size_bytes: 10,
  visibility: "private", sharing_override: 0, created_at: stamp, updated_at: stamp, deleted_at: null });
const documents = ["review-01.txt", "review-02.txt"].map(doc);
const folders = [{ id: "f1", name: "Default", parent_id: null, is_default: 1, is_owner: 1, owner_name: "Ada Admin", created_at: stamp, updated_at: stamp }];

/** Stands in for App: its popstate listener comes first and renders it (and so Files) at once. */
function Host() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onPop = () => { flushSync(() => setTick((tick) => tick + 1)); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // A new function each render, as App's navigate is.
  const navigate = (route: Route, options?: { replace?: boolean }) => {
    if (options?.replace) window.history.replaceState(window.history.state, "", formatRoute(route));
    else window.history.pushState(null, "", formatRoute(route));
  };
  return <FilesApp userId="u1" displayName="Ada Admin" navigate={navigate} flash={() => undefined} onHome={() => undefined} onSettings={() => undefined} onSignOut={() => undefined} />;
}

test("Back from an open file closes the preview, though App's earlier popstate listener re-renders Files", async () => {
  mockApi({ "GET /folders?include=system": () => ({ folders }), "GET /files": () => ({ documents }), "GET /files/a1b2c3d4-0000-4000-8000-000000000002/preview": () => ({ text: "hello" }) });
  const view = await render(<Host />);
  const row = await view.waitFor(() => document.querySelector<HTMLElement>('#file-list [data-document-id="a1b2c3d4-0000-4000-8000-000000000002"]'));
  await view.click(row);
  await view.waitFor(() => document.querySelector(".file-preview-title")?.textContent === "review-02.txt");
  expect(window.location.pathname).not.toBe("/files");
  // A render with a new navigate (any App render) keeps Files' popstate listener: in a browser, App's
  // listener renders first during the same dispatch, and a listener removed then is skipped.
  const moves: string[] = [];
  const add = window.addEventListener, remove = window.removeEventListener;
  window.addEventListener = function (this: Window, type: string, ...rest: unknown[]) { if (type === "popstate") moves.push("add"); return (add as (...args: unknown[]) => void).call(this, type, ...rest); } as typeof window.addEventListener;
  window.removeEventListener = function (this: Window, type: string, ...rest: unknown[]) { if (type === "popstate") moves.push("remove"); return (remove as (...args: unknown[]) => void).call(this, type, ...rest); } as typeof window.removeEventListener;
  try { await view.rerender(<Host />); } finally { window.addEventListener = add; window.removeEventListener = remove; }
  expect(moves).toEqual([]);
  // Back: the browser shows the list's entry and fires popstate.
  await act(async () => {
    window.history.replaceState(null, "", "/files");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  });
  await view.waitFor(() => !document.querySelector(".file-preview-title"));
});
