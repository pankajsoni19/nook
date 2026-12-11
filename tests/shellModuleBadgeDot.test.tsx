import { expect, test } from "bun:test";
import "../src/workspaceModules";
import { installDom, mockApi, render } from "./support/dom";
import { buildNavTree } from "../src/shell/navModel";
import { PageHeader } from "../src/shell/PageHeader";

/**
 * D1769: the frame runs every shown app row's module badge (D1536), so on a phone it is fetched while
 * the drawer is closed, lights the ☰ dot when it asks for attention, and the drawer's row shows the
 * same value without fetching again.
 */
installDom("http://nook.test/tasks");
const { act } = await import("react");
const { AppFrame, badgeWantsAttention } = await import("../src/shell/AppFrame");
const { resetSidebarBadgeForTests } = await import("../src/messages/sidebarBadge");

const features = { vault: true, agents: true, reports: true, time: true, crm: true, bookings: true };
const tree = () => buildNavTree({ disabledModules: [], features, role: "member", active: "tasks" });
const noop = () => undefined;

async function phoneFrame(unread: { unreadChannels: number; mentions: number }) {
  resetSidebarBadgeForTests();
  const api = mockApi({
    "GET /inbox/count": () => ({ pending: 0 }),
    "GET /notifications?unread=1&limit=1": () => ({ items: [], unreadCount: 0 }),
    "GET /messages/unread": () => unread
  });
  (window as unknown as { innerWidth: number }).innerWidth = 390;
  const view = await render(<AppFrame tree={tree()} displayName="Ada" onNavigate={noop} onAccount={noop} onSignOut={noop}><main className="app-page"><PageHeader title="Tasks" /></main></AppFrame>);
  await act(async () => { await Bun.sleep(30); });
  return { api, view, unreadCalls: () => api.calls.filter((call) => call.path === "/messages/unread").length };
}

test("the ☰ dot lights with the drawer closed when Messages reports unread; the drawer's row shows the same count with no second poll", async () => {
  const width = window.innerWidth;
  try {
    const { view, unreadCalls } = await phoneFrame({ unreadChannels: 2, mentions: 3 });
    const menu = () => view.container.querySelector<HTMLButtonElement>(".shell-menu-button")!;
    expect(document.getElementById("app-drawer")).toBeNull();
    await view.waitFor(() => menu().querySelector(".shell-menu-dot"));
    expect(menu().getAttribute("aria-label")).toBe("Open menu, new items");
    expect(unreadCalls()).toBe(1);
    await view.click(menu());
    const row = document.querySelector<HTMLAnchorElement>("#app-drawer a.app-sidebar-link[href='/messages']")!;
    expect(row.getAttribute("aria-label")).toBe("Messages, 3 mentions");
    expect(row.querySelector(".app-sidebar-badge-app")!.textContent).toBe("3");
    await act(async () => { await Bun.sleep(30); });
    // Opening the drawer did not start a second poll.
    expect(unreadCalls()).toBe(1);
    await view.unmount();
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("nothing unread anywhere: no dot", async () => {
  const width = window.innerWidth;
  try {
    const { view, unreadCalls } = await phoneFrame({ unreadChannels: 0, mentions: 0 });
    await view.waitFor(() => unreadCalls() === 1);
    await act(async () => { await Bun.sleep(30); });
    expect(view.container.querySelector(".shell-menu-button .shell-menu-dot")).toBeNull();
    await view.unmount();
  } finally {
    (window as unknown as { innerWidth: number }).innerWidth = width;
  }
});

test("a dot or a count above zero asks for attention", () => {
  expect(badgeWantsAttention({ kind: "dot", label: "unread messages" })).toBe(true);
  expect(badgeWantsAttention({ kind: "count", count: 1, label: "1 mention" })).toBe(true);
  expect(badgeWantsAttention({ kind: "count", count: 0, label: "none" })).toBe(false);
  expect(badgeWantsAttention(null)).toBe(false);
});
