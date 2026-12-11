import { describe, expect, test } from "bun:test";
import { DURATION_CHOICES, durationChips } from "../src/bookings/TypeEditor";
import { durationLabel } from "../src/bookings/api";
import { notificationWhen, titleWithWhen } from "../shared/bookings";

/**
 * Booking type lengths past two hours in the editor (TODO), a length set elsewhere shown as a chip,
 * and the host's in-app notification titles with the start (and a next-day end).
 */
describe("the editor's lengths", () => {
  test("offers 2.5, 3, 4, 6 and 8 hours, within the server's 12-hour limit", () => {
    for (const minutes of [150, 180, 240, 360, 480]) expect(DURATION_CHOICES).toContain(minutes);
    expect(Math.max(...DURATION_CHOICES)).toBeLessThanOrEqual(720);
    expect(durationLabel(150)).toBe("2 h 30 min");
    expect(durationLabel(480)).toBe("8 h");
  });
  test("a length the type has that is not a usual one is shown too, in order", () => {
    expect(durationChips([50, 30, 600])).toEqual([15, 20, 30, 45, 50, 60, 90, 120, 150, 180, 240, 360, 480, 600]);
    expect(durationChips([30])).toEqual([...DURATION_CHOICES]);
  });
});

describe("notification titles", () => {
  test("the start in the host's zone; an end on the next local day carries its date", () => {
    expect(notificationWhen("2030-03-05T08:30:00.000Z", "2030-03-05T09:00:00.000Z", "Europe/Berlin")).toBe("Tue 5 Mar, 09:30");
    expect(notificationWhen("2030-03-04T18:00:00.000Z", "2030-03-04T19:00:00.000Z", "Asia/Kolkata")).toBe("Mon 4 Mar, 23:30 – Tue 5 Mar, 00:30");
  });
  test("a long head is shortened, never the time", () => {
    const when = "Mon 4 Mar, 23:30 – Tue 5 Mar, 00:30";
    expect(titleWithWhen("New booking: Call with Ana", when)).toBe(`New booking: Call with Ana · ${when}`);
    const long = titleWithWhen(`New booking: ${"x".repeat(300)}`, when);
    expect(long.length).toBe(200);
    expect(long.endsWith(` · ${when}`)).toBe(true);
    expect(long).toContain("… · ");
  });
});
