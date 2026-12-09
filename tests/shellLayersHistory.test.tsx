import { expect, test } from "bun:test";
import { useEffect } from "react";
import "../src/workspaceModules";
import { installDom, mockApi, render, type Rendered } from "./support/dom";
import { buildNavTree, type NavItem } from "../src/shell/navModel";
import { drawerScrollTop } from "../src/shell/AppSidebar";
import { withHistoryDepth } from "../src/appShellNavigation";
import { PageHeader } from "../src/shell/PageHeader";

/**
 * D1744, D1746: the phone drawer and the ⌘K palette are history layers, as sheets are. Back closes
 * the layer only (the page stays), Forward opens it again, Escape (or a tap outside) leaves no dead
 * entry, and a move made from one pushes from the page's own entry, so Back returns to the page the
 * layer was opened on. D1747: where the drawer's list opens.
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

test("palette: Back closes it and keeps the page; a pick moves from the page's own entry", async () => {
  quietApi();
  startOnBoard();
  const routes: string[] = [];
  const moves: Array<{ id: string; sentinel: boolean; path: string }> = [];
  const view = await render(<AppFrame tree={tree()} displayName="Ada" onAccount={noop} onSignOut={noop}
    onNavigate={(item: NavItem) => moves.push({ id: item.id, sentinel: isDialogSentinelState(window.history.state), path: window.location.pathname })}><Page routes={routes} /></AppFrame>);
  const palette = () => document.querySelector<HTMLInputElement>('.palette input[role="combobox"]');
  await key(window, { key: "k", ctrlKey: true });
  expect(palette()).not.toBeNull();
  await browser(view, "back");
  expect(palette()).toBeNull();
  expect(window.location.pathname).toBe("/tasks/LAP");
  expect(routes).toEqual([]);
  await browser(view, "forward");
  expect(palette()).not.toBeNull();
  expect(palette()!.value).toBe("");
  // Escape: closed, its entry popped.
  await key(palette()!, { key: "Escape" });
  await settle();
  expect(palette()).toBeNull();
  expect(isDialogSentinelState(window.history.state)).toBe(false);
  // A pick: the move runs once the palette's entry is gone.
  await key(window, { key: "k", ctrlKey: true });
  await act(async () => {
    const input = palette()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "calendar");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await key(palette()!, { key: "Enter" });
  await view.waitFor(() => moves.length === 1);
  expect(moves[0]).toEqual({ id: "calendar", sentinel: false, path: "/tasks/LAP" });
  expect(routes).toEqual([]);
});

test("the drawer's Search opens the palette with the typing box focused (the drawer gives focus back to nothing)", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  try {
    startOnBoard();
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    await view.click(view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!);
    await view.click(document.querySelector<HTMLButtonElement>("#app-drawer .app-sidebar-search")!);
    await act(async () => { await Bun.sleep(80); });
    expect(document.getElementById("app-drawer")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.palette input[role="combobox"]'));
    // The palette took over the drawer's entry: Back closes it, and the page stays.
    await browser(view, "back");
    expect(document.querySelector(".palette")).toBeNull();
    expect(window.location.pathname).toBe("/tasks/LAP");
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("the phone drawer keeps Search and Home above its list", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  try {
    startOnBoard();
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    await view.click(view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!);
    const pins = document.querySelector("#app-drawer .app-sidebar-pins")!;
    expect(pins.nextElementSibling?.classList.contains("app-sidebar-scroll")).toBe(true);
    expect([...pins.querySelectorAll(".app-sidebar-label")].map((element) => element.textContent)).toEqual(["Search", "Home"]);
    // Neither is in the scrolling list too.
    const scroll = document.querySelector("#app-drawer .app-sidebar-scroll")!;
    expect(scroll.querySelector(".app-sidebar-search")).toBeNull();
    expect(scroll.querySelector('a[href="/"]')).toBeNull();
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("the drawer opens at the top while the current app's row shows there; otherwise only as far as it needs", () => {
  // Row fully in view at the top: the top, however far the list was scrolled.
  expect(drawerScrollTop(0, 500, 300, 344, 600)).toBe(0);
  expect(drawerScrollTop(200, 500, 100, 144, 400)).toBe(0);
  // Row below the fold (top at 821 from the list's top): its row and two sections show at the bottom.
  expect(drawerScrollTop(0, 400, 821, 865, 1300)).toBe(865 + 88 - 400 + 4);
  // A short group: only as far as its end.
  expect(drawerScrollTop(0, 400, 821, 865, 900)).toBe(900 - 400 + 4);
  // A very short list: never past the row's top.
  expect(drawerScrollTop(0, 30, 821, 865, 1300)).toBe(821);
});
