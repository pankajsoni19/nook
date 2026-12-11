process.env.TZ = "Asia/Kolkata";
import { describe, expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import BookingPublicPage from "../src/bookings/public/BookingPublicPage";
import { slotTime } from "../src/bookings/SlotPicker";
import { moveToLabel } from "../src/bookings/api";
import { primeUnits } from "../src/ui/units";

/**
 * Times whose call ends on the next local day are marked "+1" and named with their end, on every
 * picker (the shared SlotPicker); "Move to …" names a next-day end; the public confirmation's "Book
 * another time" opens the picker on a fresh history entry.
 */
installDom("http://nook.test/p/book/priya/late-call");
primeUnits();

describe("slot buttons", () => {
  test("a time ending the next day gets a +1 mark and a name with its end; others are plain", () => {
    // 23:30 in Kolkata on Monday 14 December 2026; an hour ends Tuesday 00:30.
    const late = slotTime("2026-12-14T18:00:00.000Z", 60, "Asia/Kolkata");
    expect(late.time).toMatch(/^(23:30|11:30\sPM)$/);
    expect(late.next!.label).toMatch(/^(23:30|11:30\sPM), ends Tuesday (00:30|12:30\sAM)$/);
    expect(late.next!.title).toMatch(/^Ends Tuesday/);
    expect(slotTime("2026-12-14T18:00:00.000Z", 15, "Asia/Kolkata").next).toBeNull();
    expect(slotTime("2026-12-14T18:00:00.000Z", undefined, "Asia/Kolkata").next).toBeNull();
  });
  test("\"Move to …\" names the end when it is on the next day", () => {
    const at = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
    expect(moveToLabel("2026-12-14T18:00:00.000Z", 60, "Asia/Kolkata", at)).toBe("Move to Mon 14 Dec, 23:30 – Tue 15 Dec, 00:30");
    expect(moveToLabel("2026-12-14T10:00:00.000Z", 60, "Asia/Kolkata", at)).toBe("Move to Mon 14 Dec, 15:30");
  });
});

describe("Book another time", () => {
  test("opens the picker on a fresh entry; a reload there shows the picker, Back the confirmation", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const slot = `${month}-28T05:30:00.000Z`;
    mockApi({
      "GET /public/book/priya/late-call": () => ({ meta: { appName: "Nook", workspaceName: "Nook", logoUrl: null, renderNonce: "v1.n.s" }, host: { name: "Priya Shah", welcome: "", handle: "priya", tz: "Asia/Kolkata" },
        type: { slug: "late-call", title: "Late call", description: "", durations: [60], locationKind: "video_link", color: "#f6c453", locationLabel: "Video call", location: "", needsLocation: false, confirm: "auto", assignment: "single" },
        questions: null, verifyEmail: false, mail: true })
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/slots?")) return Response.json({ tz: "Asia/Kolkata", durations: [60], duration: 60, days: { [`${month}-28`]: [slot] } });
      if (url.endsWith("/bookings") && init?.method === "POST") return Response.json({ status: "confirmed", mailQueued: true, manageUrl: "/p/book/manage/TOKEN", booking: { typeTitle: "Late call", hostName: "Priya Shah", start: slot, end: `${month}-28T06:30:00.000Z`, tz: "Asia/Kolkata", when: "x", location: "", locationKind: "video_link" } }, { status: 201 });
      return original(input, init);
    }) as typeof fetch;
    try {
      window.history.pushState(null, "");
      const view = await render(<BookingPublicPage path="/p/book/priya/late-call" search="" />);
      await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
      await view.click(view.container.querySelector(".bk-slots-time")!);
      const set = (selector: string, value: string) => { const input = view.container.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
      set("input[autocomplete=name]", "Ana Silva");
      set("input[type=email]", "ana@example.org");
      await view.click(view.button("Confirm booking")!);
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      const length = window.history.length;
      const another = view.button("Book another time")!;
      expect(another.className).toContain("secondary");
      await view.click(another);
      await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
      expect(window.history.length).toBe(length + 1);
      expect((window.history.state as { bkStep?: string; done?: unknown }).bkStep).toBe("pick");
      expect((window.history.state as { done?: unknown }).done).toBeUndefined();
      // A reload here: the picker, not the old confirmation.
      await view.unmount();
      const reloaded = await render(<BookingPublicPage path="/p/book/priya/late-call" search="" />);
      await reloaded.waitFor(() => reloaded.container.querySelector(".bk-slots-time"));
      expect(reloaded.container.textContent).not.toContain("You're booked");
      await reloaded.unmount();
    } finally {
      globalThis.fetch = original;
    }
  });
});
