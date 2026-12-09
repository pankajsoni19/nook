import { expect, test } from "bun:test";
import { useEffect } from "react";
import "../src/workspaceModules";
import { installDom, mockApi, render, type Rendered } from "./support/dom";
import { buildNavTree, type NavItem } from "../src/shell/navModel";
import { withHistoryDepth } from "../src/appShellNavigation";
import { PageHeader } from "../src/shell/PageHeader";

/**
 * D1744: the phone drawer is a history layer, as sheets are. Back closes the drawer only (the page
 * stays), Forward opens it again, Escape (or a tap outside) leaves no dead entry, and a move made
 * from it pushes from the page's own entry, so Back returns to the page it was opened on.
 */
installDom("http://nook.test/tasks/LAP");
const { act } = await import("react");
const { AppFrame } = await import("../src/shell/AppFrame");
const { isDialogSentinelState, popStateClosedDialog } = await import("../src/historyDialogs");

const features = { vault: true, agents: true, reports: true, time: true, crm: true, bookings: true };
const tree = () => buildNavTree({ disabledModules: [], features, role: "member", active: "tasks" });
const quietApi = () => mockApi({ "GET /inbox/count": () => ({ pending: 0 }), "GET /notifications?unread=1&limit=1": () => ({ items: [], unreadCount: 0 }) });
const noop = () => undefined;

/** App's popstate handler: a dialog first, else the page follows the URL (recorded). */
function Page({ routes }: { routes: string[] }) {
  useEffect(() => {
    const onPop = (event: PopStateEvent) => { if (!popStateClosedDialog(event)) routes.push(window.location.pathname); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [routes]);
  return <main className="app-page"><PageHeader title="Tasks" /></main>;
}

/** Browser Back or Forward, then whatever steps the app takes itself, until history is quiet. */
async function browser(view: Rendered, move: "back" | "forward") {
  let popped: () => void = noop;
  const onPop = () => popped();
  const nextPop = (ms: number) => new Promise<boolean>((resolve) => { const timer = setTimeout(() => resolve(false), ms); popped = () => { clearTimeout(timer); resolve(true); }; });
  window.addEventListener("popstate", onPop);
  try {
    await act(async () => {
      const first = nextPop(1000);
      if (move === "back") window.history.back(); else window.history.forward();
      if (!(await first)) return;
      while (await nextPop(40)) { /* the app stepped again */ }
    });
    await act(async () => { await Bun.sleep(0); });
  } finally {
    window.removeEventListener("popstate", onPop);
  }
  await view.waitFor(() => true);
}
const settle = () => act(async () => { await Bun.sleep(60); });
const key = async (target: EventTarget, init: KeyboardEventInit) => { await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); }); };

/** The page the layers open on: /tasks, then /tasks/LAP pushed over it (an entry this visit wrote). */
function startOnBoard() {
  window.history.replaceState(withHistoryDepth({}, 0), "", "/tasks");
  window.history.pushState(withHistoryDepth({}, 1), "", "/tasks/LAP");
}

test("phone drawer: Back closes it only, Forward opens it again; Escape leaves no dead entry", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  try {
    startOnBoard();
    const routes: string[] = [];
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={routes} /></AppFrame>);
    const menu = () => view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!;
    const drawer = () => document.getElementById("app-drawer");
    await view.click(menu());
    expect(drawer()).not.toBeNull();
    expect(isDialogSentinelState(window.history.state)).toBe(true);
    await browser(view, "back");
    expect(drawer()).toBeNull();
    expect(window.location.pathname).toBe("/tasks/LAP");
    expect(routes).toEqual([]);
    await browser(view, "forward");
    expect(drawer()).not.toBeNull();
    await browser(view, "back");
    expect(drawer()).toBeNull();
    expect(routes).toEqual([]);
    // Escape closes it and pops its entry: the next Back is the page's.
    await view.click(menu());
    await key(drawer()!, { key: "Escape" });
    await settle();
    expect(drawer()).toBeNull();
    expect(isDialogSentinelState(window.history.state)).toBe(false);
    await browser(view, "back");
    expect(window.location.pathname).toBe("/tasks");
    expect(routes).toEqual(["/tasks"]);
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});
