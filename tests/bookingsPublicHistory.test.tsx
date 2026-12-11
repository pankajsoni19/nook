process.env.TZ = "Asia/Kolkata";
import { describe, expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import BookingPublicPage, { readStepState } from "../src/bookings/public/BookingPublicPage";
import { primeUnits } from "../src/ui/units";

/**
 * The public booking page's history entries (D1759) keep the chosen length next to the time and
 * zone, so a reload on the form books the length picked; and what is read back from an entry is
 * checked, so a garbage entry opens the plain picker instead of throwing.
 */
installDom("http://nook.test/p/book/priya/talk");
primeUnits();

const month = new Date().toISOString().slice(0, 7);
const slot = `${month}-28T05:30:00.000Z`;
const page = () => ({ meta: { appName: "Nook", workspaceName: "Nook", logoUrl: null, renderNonce: "v1.n.s" }, host: { name: "Priya Shah", welcome: "", handle: "priya", tz: "Asia/Kolkata" },
  type: { slug: "talk", title: "Talk", description: "", durations: [30, 60], locationKind: "video_link", color: "#f6c453", locationLabel: "Video call", location: "", needsLocation: false, confirm: "auto", assignment: "single" },
  questions: null, verifyEmail: false, mail: true });

function stubFetch() {
  const original = globalThis.fetch;
  const asked: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/slots?")) { asked.push(new URL(url, "http://nook.test").searchParams.get("duration") ?? ""); return Response.json({ tz: "Asia/Kolkata", durations: [30, 60], duration: 60, days: { [`${month}-28`]: [slot] } }); }
    if (url.endsWith("/bookings") && init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return Response.json({ status: "confirmed", mailQueued: true, manageUrl: "", booking: { typeTitle: "Talk", hostName: "Priya Shah", start: slot, end: `${month}-28T06:30:00.000Z`, tz: "Asia/Kolkata", when: "x", location: "", locationKind: "video_link" } }, { status: 201 });
    }
    return original(input, init);
  }) as typeof fetch;
  return { asked, posted, restore: () => { globalThis.fetch = original; } };
}

describe("the chosen length in history", () => {
  test("a reload on the details step keeps 60 minutes and books 60", async () => {
    mockApi({ "GET /public/book/priya/talk": page });
    const net = stubFetch();
    try {
      window.history.pushState(null, "");
      const first = await render(<BookingPublicPage path="/p/book/priya/talk" search="" />);
      await first.waitFor(() => first.container.querySelector(".bk-pub-durations"));
      const sixty = [...first.container.querySelectorAll<HTMLElement>(".bk-pub-durations [role=radio]")].find((button) => button.textContent === "1 h")!;
      await first.click(sixty);
      await first.waitFor(() => net.asked.includes("60") && first.container.querySelector(".bk-slots-time"));
      await first.click(first.container.querySelector(".bk-slots-time")!);
      await first.waitFor(() => first.container.querySelector("input[type=email]"));
      // Reload: a new page on the same entry.
      await first.unmount();
      const view = await render(<BookingPublicPage path="/p/book/priya/talk" search="" />);
      await view.waitFor(() => view.container.querySelector("input[type=email]"));
      expect(view.container.querySelector(".bk-pub-facts")!.textContent).toContain("1 h");
      const set = (selector: string, value: string) => { const input = view.container.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
      set("input[autocomplete=name]", "Ana Silva");
      set("input[type=email]", "ana@example.org");
      await view.click(view.button("Confirm booking")!);
      await view.waitFor(() => net.posted.length === 1);
      expect(net.posted[0]!.duration).toBe(60);
      expect(net.posted[0]!.start).toBe(slot);
      await view.waitFor(() => view.container.textContent?.includes("You're booked"));
      await view.unmount();
    } finally {
      net.restore();
    }
  });

  test("a garbage entry opens the plain picker without throwing", async () => {
    mockApi({ "GET /public/book/priya/talk": page });
    const net = stubFetch();
    try {
      for (const state of [
        { bkStep: "details", start: "not a time", tz: "Mars/Olympus_Mons", duration: "60" },
        { bkStep: "details", start: 42, tz: 7 },
        { bkStep: "done", done: { status: "confirmed", booking: null } },
        { bkStep: "done", done: { status: "confirmed", mailQueued: true, manageUrl: "", booking: { typeTitle: "T", hostName: "H", start: slot, end: slot, tz: "Nowhere/City", when: "", location: "", locationKind: "toString" } } },
        { bkStep: "pick", picked: "yesterday", duration: 45 },
        "a string"
      ]) {
        window.history.pushState(state, "");
        const view = await render(<BookingPublicPage path="/p/book/priya/talk" search="" />);
        await view.waitFor(() => view.container.querySelector(".bk-slots-time"));
        expect(view.container.querySelector("input[type=email]")).toBeNull();
        expect(view.container.textContent).not.toContain("You're booked");
        // A length the type does not offer falls back to the first one.
        expect(view.container.querySelector(".bk-pub-durations [aria-checked=true]")!.textContent).toBe("30 min");
        await view.unmount();
      }
    } finally {
      net.restore();
    }
  });
});

describe("readStepState", () => {
  test("keeps well-formed fields and drops the rest", () => {
    expect(readStepState(null)).toBeNull();
    expect(readStepState({ bkStep: "details", start: slot, tz: "Asia/Dubai", duration: 60 })).toEqual({ bkStep: "details", start: slot, tz: "Asia/Dubai", duration: 60 });
    expect(readStepState({ bkStep: "details", start: slot, tz: "Not/AZone", duration: 1.5 })).toEqual({ bkStep: "details", start: slot });
    expect(readStepState({ done: { status: "confirmed" } })).toEqual({});
  });
});
