process.env.TZ = "Asia/Kolkata";
import { describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom, mockApi, render } from "./support/dom";
import BookingPublicPage from "../src/bookings/public/BookingPublicPage";
import BookingsApp from "../src/bookings/BookingsApp";
import type { Booking } from "../src/bookings/api";
import { crossingEnd, guestTimeLabel, keepTimeTogether, publicWhen, spanLabel, viewerZone } from "../src/bookings/api";
import { primeUnits } from "../src/ui/units";
import { endFromInput, endInputValue, OverridesEditor, type OverrideRow } from "../src/ui/schedule/AvailabilityEditor";

/**
 * Crossing midnight on screen (D1757, D1759): the end shows its own date when it falls on a later
 * day in the zone shown; the public booking flow is one history entry per step, so Back and Forward
 * move a layer at a time and never post the form again. The viewer's zone is pinned (Asia/Kolkata).
 */
installDom("http://nook.test/p/book/priya/late-call");
primeUnits();

describe("labels", () => {
  test("a span across midnight names the end's day; one inside a day does not", () => {
    // The runtime's locale picks the clock style (23:30 or 11:30 PM); the shape is what counts.
    expect(spanLabel("2026-12-14T18:00:00.000Z", "2026-12-14T19:00:00.000Z", "Asia/Kolkata")).toMatch(/^(23:30|11:30\sPM) – .*15.*, (00:30|12:30\sAM)$/);
    expect(spanLabel("2026-12-14T18:00:00.000Z", "2026-12-14T19:00:00.000Z", "America/New_York")).toMatch(/^(13:00|1:00\sPM)–(14:00|2:00\sPM)$/);
    expect(crossingEnd("2026-12-14T18:00:00.000Z", 60, "Asia/Kolkata")).toMatch(/15/);
    expect(crossingEnd("2026-12-14T17:00:00.000Z", 60, "Asia/Kolkata")).toBeNull();
  });
});

describe("the host's list", () => {
  test("a booking across midnight shows its times and the day it ends; one inside a day does not", async () => {
    const base: Booking = {
      id: "b1", shortId: "k7f3q2ab01", href: "/bookings/b/k7f3q2ab01", typeId: "t1", typeTitle: "Late call", typeDeleted: false, color: "#f6c453", hostId: "u1", hostName: "Priya Shah",
      cohosts: [], start: "2030-03-04T18:00:00.000Z", end: "2030-03-04T19:00:00.000Z", durationMin: 60, bookerTz: "Asia/Kolkata", status: "confirmed", bookerName: "Ana Silva", bookerEmail: "ana@example.org",
      guests: [], locationKind: "video_link", location: "", contactId: null, cardId: null, eventId: null, rescheduledFromId: null, cancelReason: null, cancelledBy: null,
      source: "public", createdAt: "2030-03-01T00:00:00.000Z", revision: 1
    };
    mockApi({
      "GET /bookings?view=upcoming": () => ({ items: [base, { ...base, id: "b2", shortId: "k7f3q2ab02", start: "2030-03-05T10:00:00.000Z", end: "2030-03-05T11:00:00.000Z", bookerName: "Lena Fischer" }], nextCursor: null }),
      "GET /bookings?view=pending": () => ({ items: [], nextCursor: null })
    });
    const view = await render(<BookingsApp route={{ app: "bookings", path: [], search: "" }} userId="u1" displayName="Priya" role="member" navigate={() => undefined}
      onOpenPath={() => undefined} flash={() => undefined} onHome={() => undefined} onSettings={() => undefined} onSignOut={() => undefined} />);
    await view.waitFor(() => view.container.querySelectorAll(".bk-row").length === 2);
    const [late, day] = [...view.container.querySelectorAll(".bk-row-time")];
    expect(late!.querySelector(".bk-row-ends")!.textContent).toMatch(/^ends .*5/);
    // The date never wraps inside itself in the narrow 390 px column ("Dec" alone on a line): one no-wrap span.
    expect(late!.querySelector(".bk-row-ends .bk-row-ends-date")!.textContent).toMatch(/5/);
    expect(await Bun.file(new URL("../src/bookings/bookings.css", import.meta.url)).text()).toContain(".bk-row-ends-date { white-space: nowrap; }");
    expect(day!.querySelector(".bk-row-ends")).toBeNull();
  });
});

describe("the confirmation's filled button", () => {
  test("keeps its own label colour inside the confirmation's text block", async () => {
    const css = await Bun.file(new URL("../src/bookings/public/bookingPublic.css", import.meta.url)).text();
    expect(css).toContain(".ui-public-text a.bk-pub-button:not(.secondary, .danger) { color: #fff; }");
  });
});

describe("public booking page across midnight", () => {
  test("23:30 shows its next-day end on the form; Back and Forward step one layer; the form posts once", async () => {
    expect(viewerZone()).toBe("Asia/Kolkata");
    const month = new Date().toISOString().slice(0, 7);
    const slot = `${month}-28T18:00:00.000Z`;
    const api = mockApi({
      "GET /public/book/priya/late-call": () => ({ meta: { appName: "Nook", workspaceName: "Nook", logoUrl: null, renderNonce: "v1.n.s" }, host: { name: "Priya Shah", welcome: "", handle: "priya", tz: "Asia/Kolkata" },
        type: { slug: "late-call", title: "Late call", description: "", durations: [60], locationKind: "video_link", color: "#f6c453", locationLabel: "Video call", location: "", needsLocation: false, confirm: "auto", assignment: "single" },
        questions: null, verifyEmail: false, mail: true })
    });
    const original = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/slots?")) return Response.json({ tz: "Asia/Kolkata", durations: [60], duration: 60, days: { [`${month}-28`]: [slot] } });
      if (url.endsWith("/bookings") && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "confirmed", mailQueued: true, manageUrl: "/p/book/manage/TOKEN", booking: { typeTitle: "Late call", hostName: "Priya Shah", start: slot, end: `${month}-28T19:00:00.000Z`, tz: "Asia/Kolkata", when: "Mon, 28 Dec 2026, 23:30 – Tue, 29 Dec 2026, 00:30 (Asia/Kolkata)", location: "", locationKind: "video_link" } }, { status: 201 });
      }
      return original(input, init);
    }) as typeof fetch;
    // Back or Forward, waiting for its popstate inside act() so React applies the step change.
    const go = (direction: "back" | "forward") => act(async () => {
      const done = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
      window.history[direction]();
      await done;
    });
    try {
      const startLength = window.history.length;
      const view = await render(<BookingPublicPage path="/p/book/priya/late-call" search="" />);
      await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
      // The time, with a "+1" mark: the hour-long call ends the next day (named so for screen readers).
      expect(view.container.querySelector(".bk-slots-time")!.textContent).toMatch(/^(23:30|11:30\sPM)\+1$/);
      expect(view.container.querySelector(".bk-slots-time")!.getAttribute("aria-label")).toMatch(/^(23:30|11:30\sPM), ends [A-Z][a-z]+day (00:30|12:30\sAM)$/);
      await view.click(view.container.querySelector(".bk-slots-time")!);
      expect(window.history.length).toBe(startLength + 1);
      // The chosen time on the form names the end on the next day.
      const chosen = view.container.querySelector(".bk-pub-chosen")!.textContent!;
      expect(chosen).toContain("28");
      expect(chosen).toContain("29");
      expect(chosen).toContain("–");
      // Back: the times again, on the picked day; Forward: the form.
      await go("back");
      await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
      expect(view.container.querySelector("input[type=email]")).toBeNull();
      await go("forward");
      await view.waitFor(() => view.container.querySelector("input[type=email]"));
      const set = (selector: string, value: string) => { const input = view.container.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
      set("input[autocomplete=name]", "Ana Silva");
      set("input[type=email]", "ana@example.org");
      await view.click(view.button("Confirm booking")!);
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      // Formatted in the browser like the form (locale, clock, chosen zone), not the server's mail text.
      expect(view.container.querySelector(".bk-pub-done")!.textContent).toContain(publicWhen(slot, `${month}-28T19:00:00.000Z`, "Asia/Kolkata"));
      // The confirmation took the form's entry: Back goes to the times, Forward to the confirmation; nothing is posted again.
      expect(window.history.length).toBe(startLength + 1);
      await go("back");
      await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
      await go("forward");
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      expect(posts).toBe(1);
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(0);
      // Mail was sent: the entry keeps no manage link (its token); the restored page points to the email (D1762).
      expect(JSON.stringify(window.history.state)).not.toContain("TOKEN");
      expect(view.container.querySelector("a[href*='TOKEN']")).toBeNull();
      expect(view.container.textContent).toContain("Use the links in that email");
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("Back after a reload on the confirmation", () => {
  test("reopens the picker on the picked day and zone (kept in the picker's own entry); Forward shows the confirmation; one POST", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const early = `${month}-27T04:30:00.000Z`;
    const slot = `${month}-28T18:00:00.000Z`;
    mockApi({
      "GET /public/book/priya/late-call": () => ({ meta: { appName: "Nook", workspaceName: "Nook", logoUrl: null, renderNonce: "v1.n.s" }, host: { name: "Priya Shah", welcome: "", handle: "priya", tz: "Asia/Kolkata" },
        type: { slug: "late-call", title: "Late call", description: "", durations: [60], locationKind: "video_link", color: "#f6c453", locationLabel: "Video call", location: "", needsLocation: false, confirm: "auto", assignment: "single" },
        questions: null, verifyEmail: false, mail: false })
    });
    const original = globalThis.fetch;
    let posts = 0;
    const zonesAsked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/slots?")) { zonesAsked.push(new URL(url, "http://nook.test").searchParams.get("tz") ?? ""); return Response.json({ tz: "Asia/Dubai", durations: [60], duration: 60, days: { [`${month}-27`]: [early], [`${month}-28`]: [slot] } }); }
      if (url.endsWith("/bookings") && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "confirmed", mailQueued: false, manageUrl: "/p/book/manage/TOKEN", booking: { typeTitle: "Late call", hostName: "Priya Shah", start: slot, end: `${month}-28T19:00:00.000Z`, tz: "Asia/Dubai", when: "server text", location: "", locationKind: "video_link" } }, { status: 201 });
      }
      return original(input, init);
    }) as typeof fetch;
    const go = (direction: "back" | "forward") => act(async () => {
      const done = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
      window.history[direction]();
      await done;
    });
    try {
      // A fresh visit: the picker's entry has no step yet; the visitor chose Dubai on an earlier visit of this entry.
      window.history.pushState({ tz: "Asia/Dubai" }, "");
      const first = await render(<BookingPublicPage path="/p/book/priya/late-call" search="" />);
      await first.waitFor(() => first.container.querySelector(".bk-slots-day.selected"));
      expect(first.container.querySelector(".bk-slots-day.selected")!.getAttribute("data-date")).toBe(`${month}-27`);
      await first.click(first.container.querySelector(`[data-date="${month}-28"]`)!);
      await first.click(first.container.querySelector(".bk-slots-time")!);
      const set = (selector: string, value: string) => { const input = first.container.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
      set("input[autocomplete=name]", "Ana Silva");
      set("input[type=email]", "ana@example.org");
      await first.click(first.button("Confirm booking")!);
      await first.waitFor(() => first.container.textContent?.includes("You're booked"));
      // Reload: a new page on the same entry shows the confirmation from it.
      await first.unmount();
      const view = await render(<BookingPublicPage path="/p/book/priya/late-call" search="" />);
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      // No mail: the page is the visitor's only copy of the manage link, so the entry keeps it (D1762).
      expect(view.container.querySelector("a[href='/p/book/manage/TOKEN']")).not.toBeNull();
      await go("back");
      await view.waitFor(() => view.container.querySelector(".bk-slots-day.selected"));
      expect(view.container.querySelector(".bk-slots-day.selected")!.getAttribute("data-date")).toBe(`${month}-28`);
      expect(view.container.querySelector<HTMLInputElement>(".bk-slots-zone-input")!.value).toBe("Asia/Dubai");
      expect(zonesAsked.every((zone) => zone === "Asia/Dubai")).toBe(true);
      await go("forward");
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      expect(posts).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("the public confirmation's time", () => {
  test("is formatted like the form, in the visitor's locale and chosen zone, with the year and the zone; AM/PM never wraps", () => {
    const start = "2026-12-29T18:00:00.000Z";
    const end = "2026-12-29T19:00:00.000Z";
    expect(publicWhen(start, end, "Asia/Kolkata", "en-US")).toBe("Tuesday, December 29, 2026, 11:30 PM – Wednesday, December 30, 2026, 12:30 AM (Asia/Kolkata)");
    expect(publicWhen(start, end, "Asia/Kolkata", "en-GB")).toBe("Tuesday, 29 December 2026, 23:30 – Wednesday, 30 December 2026, 00:30 (Asia/Kolkata)");
    // Same day in New York; the zone as the zone field names it.
    expect(publicWhen(start, end, "America/New_York", "en-US")).toBe("Tuesday, December 29, 2026, 1:00 PM–2:00 PM (America/New York)");
    expect(publicWhen(start, end, "America/New_York", "en-GB")).toBe("Tuesday, 29 December 2026, 13:00–14:00 (America/New York)");
    expect(keepTimeTogether("11:30 PM")).toBe("11:30 PM");
    expect(keepTimeTogether("11:30 PM")).toBe("11:30 PM");
  });
});

describe("the guest's own time on the host's detail", () => {
  test("names the guest's date when it differs from the host's, and the guest's end across the guest's midnight", () => {
    // 23:30 in Kolkata on Tue 22 Dec is 07:00 on Wed 23 Dec in Auckland.
    const start = "2026-12-22T18:00:00.000Z";
    const end = "2026-12-22T19:00:00.000Z";
    const auckland = guestTimeLabel(start, end, "Asia/Kolkata", "Pacific/Auckland");
    expect(auckland).toMatch(/^Wed,? (23 Dec|Dec 23), (07:00|7:00\sAM)$/);
    // Same date for both: the time alone, as before.
    expect(guestTimeLabel("2026-12-22T04:30:00.000Z", "2026-12-22T05:30:00.000Z", "Asia/Kolkata", "Asia/Dubai")).toMatch(/^(08:30|8:30\sAM)$/);
    // The call crosses the guest's midnight (23:30–00:30 in Dubai, 01:00–02:00 the next day in Kolkata).
    const crossing = guestTimeLabel("2026-12-22T19:30:00.000Z", "2026-12-22T20:30:00.000Z", "Asia/Kolkata", "Asia/Dubai");
    expect(crossing).toMatch(/^Tue,? (22 Dec|Dec 22), (23:30|11:30\sPM) – Wed,? (23 Dec|Dec 23), (00:30|12:30\sAM)$/);
  });
});

describe("the date override editor (D1761)", () => {
  test("its end works like the weekly end: 23:59 saves as 24:00, and 24:00 shows as 23:59", async () => {
    const put: OverrideRow[] = [];
    const view = await render(<OverridesEditor overrides={[]} today="2030-01-01" onPut={(row) => { put.push(row); }} onRemove={() => undefined} />);
    const set = (selector: string, value: string) => { const input = view.container.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
    await act(async () => { set("input[type=date]", "2030-01-05"); });
    await view.click(view.container.querySelector<HTMLInputElement>(".ui-availability-switch input")!);
    await act(async () => { set("input[aria-label='Override from']", "18:00"); });
    await act(async () => { set("input[aria-label='Override to']", "23:59"); });
    expect(view.container.querySelector<HTMLInputElement>("input[aria-label='Override to']")!.value).toBe("23:59");
    await view.click(view.button("Add override")!);
    expect(put).toEqual([{ date: "2030-01-05", ranges: [{ from: "18:00", to: "24:00" }], note: "" }]);
    expect(endInputValue("24:00")).toBe("23:59");
    expect(endFromInput("23:59")).toBe("24:00");
    expect(endFromInput("23:55")).toBe("23:55");
  });

  test("an override stored with a 23:59 end is listed as running to midnight (24:00), as a 24:00 one is (D1763)", async () => {
    const view = await render(<OverridesEditor overrides={[{ date: "2030-01-05", ranges: [{ from: "18:00", to: "23:59" }], note: "" }, { date: "2030-01-06", ranges: [{ from: "18:00", to: "23:58" }], note: "" }]}
      today="2030-01-01" onPut={() => undefined} onRemove={() => undefined} />);
    const hours = [...view.container.querySelectorAll(".ui-overrides-hours")].map((node) => node.textContent);
    expect(hours).toEqual(["18:00–24:00", "18:00–23:58"]);
  });
});
