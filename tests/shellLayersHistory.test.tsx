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

test("the drawer shows the highlighted current item too: at the top when it and its app row show there, else just far enough", () => {
  // Tasks' row at 300, "Launch plan" under Recent at 560–604 in a 520 px list: below the fold.
  expect(drawerScrollTop(0, 520, 300, 344, 900, { top: 560, bottom: 604 })).toBe(604 - 520 + 4);
  // Both in view at the top: the top.
  expect(drawerScrollTop(0, 700, 300, 344, 900, { top: 560, bottom: 604 })).toBe(0);
  // Scrolled before: positions are from the visible top, the answer from the list's top.
  expect(drawerScrollTop(100, 520, 200, 244, 800, { top: 460, bottom: 504 })).toBe(604 - 520 + 4);
  // Row and item do not fit together (360 × 640's short list): the item wins, the row goes above.
  const short = drawerScrollTop(0, 200, 300, 344, 900, { top: 560, bottom: 604 });
  expect(short).toBe(604 - 200 + 4);
  expect(short).toBeGreaterThan(300);
});

/** A ResizeObserver whose ticks the test runs itself. */
function fakeResizeObserver() {
  const callbacks: Array<() => void> = [];
  const saved = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    constructor(callback: () => void) { callbacks.push(callback); }
    observe() { /* ticks come from tick() */ }
    disconnect() { const index = callbacks.length - 1; if (index >= 0) callbacks.splice(index, 1); }
  };
  return { tick: () => { for (const callback of [...callbacks]) callback(); }, restore: () => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = saved; } };
}

test("the drawer's list is the person's once they touch or scroll it: a later resize never moves it back", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  const observer = fakeResizeObserver();
  try {
    startOnBoard();
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    await view.click(view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!);
    const box = document.querySelector<HTMLElement>("#app-drawer .app-sidebar-scroll")!;
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 500 });
    // The person scrolls the list down…
    await act(async () => {
      box.dispatchEvent(new Event("touchstart"));
      box.scrollTop = 300;
      box.dispatchEvent(new Event("scroll"));
    });
    expect(box.scrollTop).toBe(300);
    expect(document.querySelector("#app-drawer .app-sidebar")!.hasAttribute("data-scrolled")).toBe(true);
    // …and the footer settles: the list stays where they put it.
    await act(async () => { observer.tick(); });
    expect(box.scrollTop).toBe(300);
    await act(async () => { box.scrollTop = 0; box.dispatchEvent(new Event("scroll")); });
    expect(document.querySelector("#app-drawer .app-sidebar")!.hasAttribute("data-scrolled")).toBe(false);
  } finally {
    observer.restore();
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("Forward onto the drawer's entry after the window widened does not open it, hidden, for later", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  try {
    startOnBoard();
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    await view.click(view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!);
    await browser(view, "back");
    expect(document.getElementById("app-drawer")).toBeNull();
    // Widened to a computer, then Forward: nothing opens, and the browser steps back off the entry.
    (window as unknown as { innerWidth: number }).innerWidth = 1280;
    await browser(view, "forward");
    await act(async () => { await Bun.sleep(400); });
    expect(document.getElementById("app-drawer")).toBeNull();
    expect(isDialogSentinelState(window.history.state)).toBe(false);
    expect(window.location.pathname).toBe("/tasks/LAP");
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("closing the palette puts focus back where it was, else on the ☰ (phone) or the sidebar's Search, never the body", async () => {
  quietApi();
  const width = window.innerWidth;
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  const frame = async () => { await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null))); await Bun.sleep(20); }); };
  try {
    startOnBoard();
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    const menu = view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!;
    // Phone: ☰ → Search → Escape: focus is on the ☰.
    await view.click(menu);
    await view.click(document.querySelector<HTMLButtonElement>("#app-drawer .app-sidebar-search")!);
    await act(async () => { await Bun.sleep(80); });
    await key(document.querySelector('.palette input[role="combobox"]')!, { key: "Escape" });
    await frame();
    expect(document.querySelector(".palette")).toBeNull();
    expect(document.activeElement).toBe(menu);
    // Back closes it the same way.
    await view.click(menu);
    await view.click(document.querySelector<HTMLButtonElement>("#app-drawer .app-sidebar-search")!);
    await act(async () => { await Bun.sleep(80); });
    expect(document.querySelector(".palette")).not.toBeNull();
    await browser(view, "back");
    await frame();
    expect(document.querySelector(".palette")).toBeNull();
    expect(document.activeElement).toBe(menu);
    await view.unmount();
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
  // A computer: the opener gets focus back; when it has gone, the sidebar's Search.
  await view2();
  async function view2() {
    startOnBoard();
    const holder = document.createElement("button");
    holder.textContent = "Somewhere";
    document.body.append(holder);
    const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={[]} /></AppFrame>);
    holder.focus();
    await key(holder, { key: "k", ctrlKey: true });
    await key(document.querySelector('.palette input[role="combobox"]')!, { key: "Escape" });
    await frame();
    expect(document.activeElement).toBe(holder);
    await key(holder, { key: "k", ctrlKey: true });
    holder.remove();
    await key(document.querySelector('.palette input[role="combobox"]')!, { key: "Escape" });
    await frame();
    expect(document.activeElement).toBe(view.container.querySelector(".app-sidebar .app-sidebar-search"));
  }
});

test("the \"?\" sheet is a layer (D1767): Back closes it only, Forward opens it again, Escape leaves no dead entry", async () => {
  quietApi();
  startOnBoard();
  const routes: string[] = [];
  const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><Page routes={routes} /></AppFrame>);
  const sheet = () => document.querySelector(".shortcut-sheet");
  await key(window, { key: "?" });
  expect(sheet()).not.toBeNull();
  expect(isDialogSentinelState(window.history.state)).toBe(true);
  await browser(view, "back");
  expect(sheet()).toBeNull();
  expect(window.location.pathname).toBe("/tasks/LAP");
  expect(routes).toEqual([]);
  await browser(view, "forward");
  expect(sheet()).not.toBeNull();
  await browser(view, "back");
  expect(sheet()).toBeNull();
  expect(routes).toEqual([]);
  // Escape: closed, its entry popped; the next Back is the page's.
  await key(window, { key: "?" });
  expect(sheet()).not.toBeNull();
  await key(sheet()!, { key: "Escape" });
  await settle();
  expect(sheet()).toBeNull();
  expect(isDialogSentinelState(window.history.state)).toBe(false);
  await browser(view, "back");
  expect(window.location.pathname).toBe("/tasks");
  expect(routes).toEqual(["/tasks"]);
});

test("Customize sidebar is a layer (D1767): Back closes it, Forward reopens Customize (not the \"?\" sheet), × leaves no dead entry", async () => {
  quietApi();
  startOnBoard();
  const routes: string[] = [];
  const customize = { apps: [{ id: "tasks", label: "Tasks", icon: (() => null) as never, shown: true }], onShown: noop };
  const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop} customize={customize}><Page routes={routes} /></AppFrame>);
  const sheet = () => document.querySelector(".customize-sheet");
  await view.click(view.container.querySelector<HTMLButtonElement>('button[aria-label="Customize sidebar"]')!);
  expect(sheet()).not.toBeNull();
  expect(isDialogSentinelState(window.history.state)).toBe(true);
  await browser(view, "back");
  expect(sheet()).toBeNull();
  expect(routes).toEqual([]);
  await browser(view, "forward");
  expect(sheet()).not.toBeNull();
  expect(document.querySelector(".shortcut-sheet")).toBeNull();
  // The sheet's own close button: closed, its entry popped.
  await view.click(sheet()!.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')!);
  await settle();
  expect(sheet()).toBeNull();
  expect(isDialogSentinelState(window.history.state)).toBe(false);
  await browser(view, "back");
  expect(window.location.pathname).toBe("/tasks");
  expect(routes).toEqual(["/tasks"]);
});
