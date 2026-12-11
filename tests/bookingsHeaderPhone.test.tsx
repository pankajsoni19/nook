import { expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import BookingsApp from "../src/bookings/BookingsApp";
import { primeUnits } from "../src/ui/units";

/**
 * The host's /bookings header at 390 px (TODO): "New booking type" is its "+" icon alone on a phone,
 * named and titled by its label, so the title and the ⋯ menu fit; other modules' primary actions are
 * unchanged (the compact form is opt-in).
 */
installDom("http://nook.test/bookings");
primeUnits();

test("the primary action is a compact, named + button; the label is hidden only on phones", async () => {
  mockApi({
    "GET /bookings?view=upcoming": () => ({ items: [], nextCursor: null }),
    "GET /bookings?view=pending": () => ({ items: [], nextCursor: null })
  });
  const view = await render(<BookingsApp route={{ app: "bookings", path: [], search: "" }} userId="u1" displayName="Priya" role="member" navigate={() => undefined}
    onOpenPath={() => undefined} flash={() => undefined} onHome={() => undefined} onSettings={() => undefined} onSignOut={() => undefined} />);
  await view.waitFor(() => view.container.querySelector(".ui-module-actions"));
  const button = view.container.querySelector<HTMLButtonElement>(".ui-module-actions .action-button")!;
  expect(button.classList.contains("ui-module-primary-compact")).toBe(true);
  expect(button.textContent).toBe("New booking type");
  expect(button.getAttribute("title")).toBe("New booking type");
  // Named by aria-label, so a phone can drop the label's box (the button lint saw a text button
  // with no side padding while the label was only clipped).
  expect(button.getAttribute("aria-label")).toBe("New booking type");
  expect(button.querySelector("svg")).not.toBeNull();
  // The ⋯ menu is still there.
  expect(view.container.querySelector(".ui-module-actions .more-menu-button, .ui-module-actions [aria-haspopup='menu']")).not.toBeNull();
  const css = await Bun.file(new URL("../src/ui/workspace.css", import.meta.url)).text();
  const phone = css.slice(css.indexOf("@media (max-width: 760px) {\n  /* Two rows"));
  expect(phone).toContain(".ui-module-actions .action-button.ui-module-primary-compact { width: 44px; min-width: 44px; justify-content: center; padding: 0; }");
  expect(phone).toContain(".ui-module-primary-compact .ui-module-primary-label { display: none; }");
  await view.unmount();
});
