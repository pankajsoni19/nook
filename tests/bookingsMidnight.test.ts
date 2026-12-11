import { describe, expect, test } from "bun:test";
import { computeSlots, endsOnLaterDate, formatWhen, joinedEnd, overrideRanges, slotsByDate, timeOf, type HeldBooking, type Interval, type ScheduleInput, type SlotRules, type WeeklyRules } from "../shared/bookings";
import { addDays, utcToZoned, zonedToUtc } from "../shared/calendarRecurrence";
import { computeSlotsV0 } from "./support/bookingSlotsV0";

/**
 * Slots that cross midnight (D1753–D1758): a range ending at 24:00 joins the next date's range
 * starting at 00:00, in the schedule's zone, after both dates' overrides. Pure: a fixed clock and
 * explicit zones everywhere (the verify image runs in UTC; nothing here reads the machine's zone).
 */

const MINUTE = 60_000;
const ALL_DAY: WeeklyRules = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, [{ from: "00:00", to: "24:00" }]]));
const rules = (over: Partial<SlotRules> = {}): SlotRules => ({ durationMin: 60, intervalMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0, minNoticeMin: 0, maxDaysAhead: 365, ...over });
const at = (local: string, tz: string) => zonedToUtc(local, tz);
const slotsOf = (schedule: ScheduleInput, slotRules: SlotRules, window: { now: number; from: number; to: number }, extra: { busy?: Interval[]; held?: HeldBooking[] } = {}) =>
  computeSlots(schedule, slotRules, { busy: extra.busy ?? [], held: extra.held ?? [], nowMs: window.now, fromMs: window.from, toMs: window.to });
const day = (date: string, tz: string) => ({ now: at(`${addDays(date, -3)}T00:00`, tz), from: at(`${date}T00:00`, tz), to: at(`${addDays(date, 2)}T00:00`, tz) });
const has = (slots: number[], local: string, tz: string) => slots.includes(at(local, tz));

describe("the joining rule", () => {
  const tz = "Asia/Kolkata";
  const allDay: ScheduleInput = { tz, weekly: ALL_DAY, overrides: {} };

  test("an all-day schedule offers a 60-minute call at 23:30 (the old function never did)", () => {
    const window = day("2026-12-14", tz);
    const slots = slotsOf(allDay, rules(), window);
    expect(has(slots, "2026-12-14T23:30", tz)).toBe(true);
    expect(computeSlotsV0(allDay, rules(), { busy: [], held: [], nowMs: window.now, fromMs: window.from, toMs: window.to }).includes(at("2026-12-14T23:30", tz))).toBe(false);
    // Every half hour of the day is a slot: 48, listed under the start day.
    expect(slotsByDate(slots, tz)["2026-12-14"]).toHaveLength(48);
  });

  test("a blocked next day is never crossed: a day off, or an override that starts after 00:00", () => {
    const off = slotsOf({ tz, weekly: ALL_DAY, overrides: { "2026-12-15": null } }, rules(), day("2026-12-14", tz));
    expect(has(off, "2026-12-14T23:00", tz)).toBe(true);
    expect(has(off, "2026-12-14T23:30", tz)).toBe(false);
    const late = slotsOf({ tz, weekly: ALL_DAY, overrides: { "2026-12-15": [{ from: "00:30", to: "24:00" }] } }, rules(), day("2026-12-14", tz));
    expect(has(late, "2026-12-14T23:30", tz)).toBe(false);
    const early = slotsOf({ tz, weekly: ALL_DAY, overrides: { "2026-12-14": [{ from: "09:00", to: "23:00" }] } }, rules(), day("2026-12-14", tz));
    expect(has(early, "2026-12-14T22:00", tz)).toBe(true);
    expect(has(early, "2026-12-14T22:30", tz)).toBe(false);
    expect(has(early, "2026-12-14T23:30", tz)).toBe(false);
  });

  test("an override can open a crossing: 20:00–24:00 then 00:00–01:00 the next day", () => {
    const schedule: ScheduleInput = { tz, weekly: {}, overrides: { "2026-12-14": [{ from: "20:00", to: "24:00" }], "2026-12-15": [{ from: "00:00", to: "01:00" }] } };
    expect(joinedEnd(schedule, "2026-12-14", 60)).toBe(at("2026-12-15T01:00", tz));
    const slots = slotsOf(schedule, rules(), day("2026-12-14", tz));
    expect(slots.map((ms) => utcToZoned(ms, tz))).toEqual(["2026-12-14T20:00", "2026-12-14T20:30", "2026-12-14T21:00", "2026-12-14T21:30", "2026-12-14T22:00", "2026-12-14T22:30", "2026-12-14T23:00", "2026-12-14T23:30", "2026-12-15T00:00"]);
    expect(has(slotsOf(schedule, rules({ durationMin: 90 }), day("2026-12-14", tz)), "2026-12-14T23:45", tz)).toBe(false);
  });

  test("an override 18:00–24:00 followed by a day from 00:00 offers 23:00 and 23:30", () => {
    const schedule: ScheduleInput = { tz, weekly: ALL_DAY, overrides: { "2026-12-16": [{ from: "18:00", to: "24:00" }] } };
    const slots = slotsOf(schedule, rules(), day("2026-12-16", tz)).filter((slot) => utcToZoned(slot, tz).startsWith("2026-12-16"));
    expect(slots.map((slot) => utcToZoned(slot, tz).slice(11)).slice(-3)).toEqual(["22:30", "23:00", "23:30"]);
    expect(utcToZoned(slots[0]!, tz)).toBe("2026-12-16T18:00");
  });

  test("a stored override ending 23:59 means end of day (D1763): the same 23:00 and 23:30; 23:58 is unchanged", () => {
    const evening = (to: string): ScheduleInput => ({ tz, weekly: ALL_DAY, overrides: { "2026-12-16": [{ from: "18:00", to }] } });
    const startsOn = (schedule: ScheduleInput) => slotsOf(schedule, rules(), day("2026-12-16", tz)).filter((slot) => utcToZoned(slot, tz).startsWith("2026-12-16"));
    const literal = startsOn(evening("23:59"));
    expect(literal).toEqual(startsOn(evening("24:00")));
    expect(literal.map((slot) => utcToZoned(slot, tz).slice(11)).slice(-3)).toEqual(["22:30", "23:00", "23:30"]);
    expect(joinedEnd(evening("23:59"), "2026-12-16", 60)).toBe(joinedEnd(evening("24:00"), "2026-12-16", 60));
    expect(joinedEnd(evening("23:59"), "2026-12-16", 60)).toBe(at("2026-12-18T00:00", tz));
    expect(utcToZoned(startsOn(evening("23:58")).at(-1)!, tz)).toBe("2026-12-16T22:30");
    // The reader: only an exact 23:59 end, on overrides; null (a day off) and other ends untouched.
    expect(overrideRanges([{ from: "09:00", to: "12:00" }, { from: "18:00", to: "23:59" }])).toEqual([{ from: "09:00", to: "12:00" }, { from: "18:00", to: "24:00" }]);
    expect(overrideRanges(null)).toBeNull();
    const untouched = [{ from: "18:00", to: "23:58" }];
    expect(overrideRanges(untouched)).toBe(untouched);
    // Weekly hours are never read this way (their editor always saved 24:00).
    const weekly = slotsOf({ tz, weekly: { wed: [{ from: "18:00", to: "23:59" }] }, overrides: {} }, rules(), day("2026-12-16", tz));
    expect(utcToZoned(weekly.at(-1)!, tz)).toBe("2026-12-16T22:30");
  });

  test("chains: three all-day days carry a 12-hour call over midnight; a 24-hour reschedule length too", () => {
    const schedule: ScheduleInput = { tz, weekly: {}, overrides: { "2026-12-14": [{ from: "00:00", to: "24:00" }], "2026-12-15": [{ from: "00:00", to: "24:00" }], "2026-12-16": [{ from: "00:00", to: "24:00" }] } };
    expect(has(slotsOf(schedule, rules({ durationMin: 720 }), day("2026-12-14", tz)), "2026-12-14T23:30", tz)).toBe(true);
    expect(joinedEnd(schedule, "2026-12-14", 720)).toBe(at("2026-12-16T00:00", tz));
    expect(joinedEnd(schedule, "2026-12-14", 1440)).toBe(at("2026-12-16T00:00", tz));
    expect(joinedEnd(schedule, "2026-12-14", 1441)).toBe(at("2026-12-17T00:00", tz));
    const long = slotsOf(schedule, rules({ durationMin: 1440 }), { now: at("2026-12-10T00:00", tz), from: at("2026-12-14T00:00", tz), to: at("2026-12-17T00:00", tz) });
    expect(has(long, "2026-12-14T23:30", tz)).toBe(true);
    expect(has(long, "2026-12-15T00:30", tz)).toBe(true);
    expect(has(long, "2026-12-16T00:30", tz)).toBe(false);
    // Nothing joins after the last all-day date.
    expect(joinedEnd(schedule, "2026-12-16", 60)).toBeNull();
  });

  test("a 24:00 end whose next day starts at 09:00 keeps today's rule", () => {
    const schedule: ScheduleInput = { tz, weekly: { mon: [{ from: "18:00", to: "24:00" }], tue: [{ from: "09:00", to: "17:00" }] }, overrides: {} };
    expect(joinedEnd(schedule, "2026-12-14", 60)).toBeNull();
    const slots = slotsOf(schedule, rules(), day("2026-12-14", tz));
    expect(has(slots, "2026-12-14T23:00", tz)).toBe(true);
    expect(has(slots, "2026-12-14T23:30", tz)).toBe(false);
  });
});

describe("rules around a crossing slot", () => {
  const tz = "Europe/London";
  const allDay: ScheduleInput = { tz, weekly: ALL_DAY, overrides: {} };
  const held = (startLocal: string, minutes: number, before = 0, after = 0): HeldBooking => {
    const start = at(startLocal, tz);
    return { start, end: start + minutes * MINUTE, bufferBefore: before, bufferAfter: after, typeId: "t" };
  };

  test("buffers reach past midnight and must be free of other bookings and busy time there", () => {
    const window = day("2026-12-14", tz);
    expect(has(slotsOf(allDay, rules({ bufferAfterMin: 15 }), window), "2026-12-14T23:30", tz)).toBe(true);
    const busy = [{ start: at("2026-12-15T00:40", tz), end: at("2026-12-15T01:00", tz) }];
    expect(has(slotsOf(allDay, rules(), window, { busy }), "2026-12-14T23:30", tz)).toBe(true);
    expect(has(slotsOf(allDay, rules({ bufferAfterMin: 15 }), window, { busy }), "2026-12-14T23:30", tz)).toBe(false);
    // A buffer may run into a closed next day: buffers need free time, not open hours (today's rule).
    const closed = slotsOf({ tz, weekly: ALL_DAY, overrides: { "2026-12-15": null } }, rules({ bufferAfterMin: 30 }), window);
    expect(has(closed, "2026-12-14T23:00", tz)).toBe(true);
  });

  test("a booking or calendar event early on the next day blocks the slot that would reach it", () => {
    const window = day("2026-12-14", tz);
    const next = slotsOf(allDay, rules(), window, { held: [held("2026-12-15T00:15", 30)] });
    expect(has(next, "2026-12-14T23:30", tz)).toBe(false);
    expect(has(next, "2026-12-14T23:00", tz)).toBe(true);
    const event = slotsOf(allDay, rules(), window, { busy: [{ start: at("2026-12-15T00:00", tz), end: at("2026-12-15T00:30", tz) }] });
    expect(has(event, "2026-12-14T23:30", tz)).toBe(false);
    // The held booking's own buffer before it counts as well.
    expect(has(slotsOf(allDay, rules(), window, { held: [held("2026-12-15T01:00", 30, 45)] }), "2026-12-14T23:30", tz)).toBe(false);
  });

  test("daily caps count a booking on the day it starts, crossing or not", () => {
    const window = day("2026-12-14", tz);
    const slots = slotsOf(allDay, rules({ dailyLimit: 1 }), window, { held: [held("2026-12-14T23:30", 60)] });
    expect(slotsByDate(slots, tz)["2026-12-14"]).toBeUndefined();
    expect(has(slots, "2026-12-15T09:00", tz)).toBe(true);
    // A crossing booking does not fill the next day's cap.
    expect(slotsByDate(slots, tz)["2026-12-15"]!.length).toBeGreaterThan(40);
  });

  test("notice, booking window and end date count the start", () => {
    const now = at("2026-12-14T23:00", tz);
    const near = slotsOf(allDay, rules({ minNoticeMin: 15 }), { now, from: at("2026-12-14T00:00", tz), to: at("2026-12-16T00:00", tz) });
    expect(has(near, "2026-12-14T23:30", tz)).toBe(true);
    expect(has(near, "2026-12-14T23:00", tz)).toBe(false);
    // Today is the 14th; three days ahead is the 17th: its 23:30 is offered, ending on the 18th.
    const window = slotsOf(allDay, rules({ maxDaysAhead: 3 }), { now: at("2026-12-14T08:00", tz), from: at("2026-12-14T00:00", tz), to: at("2026-12-20T00:00", tz) });
    expect(has(window, "2026-12-17T23:30", tz)).toBe(true);
    expect(has(window, "2026-12-18T00:00", tz)).toBe(false);
    const dated = slotsOf(allDay, rules({ dateTo: "2026-12-17" }), { now: at("2026-12-14T08:00", tz), from: at("2026-12-14T00:00", tz), to: at("2026-12-20T00:00", tz) });
    expect(has(dated, "2026-12-17T23:30", tz)).toBe(true);
    expect(has(dated, "2026-12-18T00:00", tz)).toBe(false);
  });

  test("a slot that only crosses the visitor's midnight is listed under the visitor's start day", () => {
    const kolkata: ScheduleInput = { tz: "Asia/Kolkata", weekly: ALL_DAY, overrides: {} };
    const slots = slotsOf(kolkata, rules(), day("2026-12-14", "Asia/Kolkata"));
    const crossing = at("2026-12-14T23:30", "Asia/Kolkata");
    // 23:30 in Kolkata is 13:00 in New York, on the 14th there.
    expect(utcToZoned(crossing, "America/New_York")).toBe("2026-12-14T13:00");
    expect(slotsByDate(slots, "America/New_York")["2026-12-14"]).toContain(new Date(crossing).toISOString());
    // 10:00 in Kolkata is 23:30 on the 13th in New York: listed under the 13th for that visitor.
    expect(slotsByDate(slots, "America/New_York")["2026-12-13"]).toContain(new Date(at("2026-12-14T10:00", "Asia/Kolkata")).toISOString());
  });
});

/** Every wall step of each date that exists in the zone and lies in the window is a slot; no instant twice; each on a step. */
function expectComplete(slots: number[], tz: string, from: string, days: number, step: number, window: { from: number; to: number }, durationMin: number) {
  expect(new Set(slots).size).toBe(slots.length);
  const set = new Set(slots);
  for (let index = 0; index < days; index += 1) {
    const date = addDays(from, index);
    for (let minute = 0; minute < 1440; minute += step) {
      const wall = `${date}T${timeOf(minute)}`;
      const instant = zonedToUtc(wall, tz);
      if (utcToZoned(instant, tz) !== wall || instant < window.from || instant >= window.to) continue;
      // In a repeated hour a late wall time may be offered at its later occurrence only (the one that
      // crosses midnight): the first would end before midnight past the old wall-clock bound, and a
      // slot that ends there without crossing stays out exactly as before (no later occurrence to use).
      const later = [30, 60].map((shift) => instant + shift * MINUTE).find((other) => utcToZoned(other, tz) === wall);
      const midnight = zonedToUtc(`${addDays(date, 1)}T00:00`, tz);
      const oldHole = minute + durationMin > 1440 && instant + durationMin * MINUTE <= midnight && (later === undefined || later + durationMin * MINUTE <= midnight);
      if (oldHole) {
        expect(set.has(instant)).toBe(false);
        continue;
      }
      if (!set.has(instant) && !(later !== undefined && set.has(later))) throw new Error(`${tz} ${wall} missing (step ${step})`);
    }
  }
  const offStep = slots.filter((slot) => Number(utcToZoned(slot, tz).slice(14)) % step !== 0);
  expect(offStep).toEqual([]);
}

describe("all-day schedules in many zones, durations and steps", () => {
  const zones = ["Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Auckland", "America/Havana", "Asia/Beirut", "America/Santiago"];
  const durations = [15, 30, 60, 90, 180];
  const steps = [15, 30, 60];
  // Windows around each zone's 2026 DST changes (Havana and Beirut change AT midnight; Santiago at 24:00).
  const windows = [{ from: "2026-03-06", days: 3 }, { from: "2026-03-27", days: 10 }, { from: "2026-09-05", days: 2 }, { from: "2026-09-26", days: 2 }, { from: "2026-10-23", days: 10 }];
  for (const tz of zones) for (const durationMin of durations) for (const intervalMin of steps) {
    test(`${tz}, ${durationMin} min every ${intervalMin}: no slot missing or twice`, () => {
      for (const window of windows) {
        const from = at(`${window.from}T00:00`, tz);
        const to = at(`${addDays(window.from, window.days)}T00:00`, tz);
        const slots = slotsOf({ tz, weekly: ALL_DAY, overrides: {} }, rules({ durationMin, intervalMin }), { now: from - 86_400_000, from, to });
        expectComplete(slots, tz, window.from, window.days, intervalMin, { from, to }, durationMin);
      }
    });
  }

  test("DST at midnight: Havana's missing 00:00 and Beirut's repeated hour give real 60-minute slots", () => {
    // Havana, 8 Mar 2026: 00:00 does not exist (clocks go to 01:00). 23:30 on the 7th ends 01:30 on the 8th, 60 real minutes.
    const havana = slotsOf({ tz: "America/Havana", weekly: ALL_DAY, overrides: {} }, rules(), day("2026-03-07", "America/Havana"));
    const late = at("2026-03-07T23:30", "America/Havana");
    expect(havana).toContain(late);
    expect(utcToZoned(late + 60 * MINUTE, "America/Havana")).toBe("2026-03-08T01:30");
    expect(joinedEnd({ tz: "America/Havana", weekly: ALL_DAY, overrides: { "2026-03-08": [{ from: "00:00", to: "02:00" }] } }, "2026-03-07", 60)).toBe(at("2026-03-08T02:00", "America/Havana"));
    // Blocking the 8th still blocks the crossing on that DST night.
    expect(slotsOf({ tz: "America/Havana", weekly: ALL_DAY, overrides: { "2026-03-08": null } }, rules(), day("2026-03-07", "America/Havana"))).not.toContain(late);
    // Beirut, 24 Oct 2026: a 25-hour day (23:00–24:00 twice). 23:30 is offered once.
    const beirut = slotsOf({ tz: "Asia/Beirut", weekly: ALL_DAY, overrides: {} }, rules(), day("2026-10-24", "Asia/Beirut"));
    expect(beirut.filter((slot) => utcToZoned(slot, "Asia/Beirut") === "2026-10-24T23:30")).toHaveLength(1);
  });
});

const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const weekdayOf = (date: string) => WEEKDAY[new Date(`${date}T12:00:00Z`).getUTCDay()]!;

describe("a 25-hour day whose repeated hour is 23:00–24:00", () => {
  // Beirut 24 Oct 2026 and Santiago 4 Apr 2026 repeat 23:00–24:00: the first 23:30 + 60 min ends at
  // the second 23:30, before midnight, so it crosses nothing and stays out as it always was.
  for (const [tz, date] of [["Asia/Beirut", "2026-10-24"], ["America/Santiago", "2026-04-04"]] as const) {
    test(`${tz} ${date}: the only new slot is the one that crosses the joined midnight`, () => {
      const schedule: ScheduleInput = { tz, weekly: { [weekdayOf(date)]: [{ from: "22:00", to: "24:00" }], [weekdayOf(addDays(date, 1))]: [{ from: "00:00", to: "01:00" }] }, overrides: {} };
      const window = day(date, tz);
      const slots = slotsOf(schedule, rules(), window);
      const midnight = at(`${addDays(date, 1)}T00:00`, tz);
      // Never "23:30–23:30": the first 23:30 is not offered (the old list never had it either).
      expect(slots).not.toContain(at(`${date}T23:30`, tz));
      const old = computeSlotsV0(schedule, rules(), { busy: [], held: [], nowMs: window.now, fromMs: window.from, toMs: window.to });
      expect(old.filter((slot) => !slots.includes(slot))).toEqual([]);
      const extra = slots.filter((slot) => !old.includes(slot));
      // The second 23:30, ending 00:30, is the one new slot.
      expect(extra).toEqual([midnight - 30 * MINUTE]);
      expect(utcToZoned(extra[0]!, tz)).toBe(`${date}T23:30`);
      expect(utcToZoned(extra[0]! + 60 * MINUTE, tz)).toBe(`${addDays(date, 1)}T00:30`);
    });
  }
});

describe("dates in mail and on pages", () => {
  test("the end carries its own date when it falls on a later local date", () => {
    const start = new Date(at("2026-12-14T23:30", "Asia/Kolkata")).toISOString();
    const end = new Date(at("2026-12-15T00:30", "Asia/Kolkata")).toISOString();
    expect(formatWhen(start, end, "Asia/Kolkata")).toBe("Mon, 14 Dec 2026, 23:30 – Tue, 15 Dec 2026, 00:30 (Asia/Kolkata)");
    // The same call in New York is 13:00–14:00 on one day: the short form, as before.
    expect(formatWhen(start, end, "America/New_York")).toBe("Mon, 14 Dec 2026, 13:00–14:00 (America/New York)");
    expect(endsOnLaterDate(start, end, "Asia/Kolkata")).toBe(true);
    expect(endsOnLaterDate(start, end, "America/New_York")).toBe(false);
    const sameDay = new Date(at("2026-12-14T22:30", "Asia/Kolkata")).toISOString();
    expect(formatWhen(sameDay, start, "Asia/Kolkata")).toBe("Mon, 14 Dec 2026, 22:30–23:30 (Asia/Kolkata)");
  });
});

// ---------------------------------------------------------------- unchanged behaviour (D1758)

/**
 * Schedules that never join a 24:00 end to a 00:00 start: the live function must give exactly the
 * frozen v0.57.2 list, over 60-day windows that include each zone's DST changes.
 */
describe("unchanged behaviour for every schedule that does not join", () => {
  const shapes: Record<string, (tz: string) => ScheduleInput> = {
    "9–17 weekdays": (tz) => ({ tz, weekly: Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((key) => [key, [{ from: "09:00", to: "17:00" }]])), overrides: {} }),
    "split ranges": (tz) => ({ tz, weekly: { mon: [{ from: "08:00", to: "12:00" }, { from: "13:00", to: "18:30" }], wed: [{ from: "07:15", to: "09:45" }, { from: "20:00", to: "23:00" }], sat: [{ from: "10:00", to: "14:00" }] }, overrides: {} }),
    "24:00 end, next day from 09:00": (tz) => ({ tz, weekly: { mon: [{ from: "18:00", to: "24:00" }], tue: [{ from: "09:00", to: "17:00" }], fri: [{ from: "20:00", to: "24:00" }] }, overrides: {} }),
    "00:00 start, day before ends 22:00": (tz) => ({ tz, weekly: { mon: [{ from: "08:00", to: "22:00" }], tue: [{ from: "00:00", to: "06:00" }, { from: "09:00", to: "12:00" }], sun: [{ from: "00:00", to: "03:00" }] }, overrides: {} }),
    "all-day with no neighbour": (tz) => ({ tz, weekly: { wed: [{ from: "00:00", to: "24:00" }], sat: [{ from: "00:00", to: "24:00" }], mon: [{ from: "06:00", to: "24:00" }] }, overrides: {} }),
    "overrides": (tz) => ({ tz, weekly: Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((key) => [key, [{ from: "09:00", to: "17:00" }]])),
      overrides: { "2026-03-10": null, "2026-03-11": [{ from: "10:00", to: "11:00" }], "2026-03-14": [{ from: "21:00", to: "24:00" }], "2026-10-24": [{ from: "00:00", to: "24:00" }], "2026-10-27": null, "2026-11-01": [{ from: "00:00", to: "02:00" }], "2026-03-18": [{ from: "19:00", to: "23:58" }], "2026-10-14": [{ from: "08:00", to: "12:00" }, { from: "20:30", to: "23:58" }] } })
  };
  const zones = ["UTC", "Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Auckland", "America/Havana", "Asia/Beirut", "America/Santiago"];
  const variants: Array<{ name: string; rules: SlotRules; extra: (tz: string) => { busy: Interval[]; held: HeldBooking[] } }> = [
    { name: "30 min every 30", rules: rules({ durationMin: 30 }), extra: () => ({ busy: [], held: [] }) },
    { name: "60 min every 15, buffers, notice", rules: rules({ intervalMin: 15, bufferBeforeMin: 10, bufferAfterMin: 20, minNoticeMin: 240 }), extra: () => ({ busy: [], held: [] }) },
    { name: "90 min every 30, caps, busy and held", rules: rules({ durationMin: 90, dailyLimit: 1, weeklyLimit: 3, typeId: "t" }), extra: (tz) => ({
      busy: [{ start: at("2026-03-16T10:00", tz), end: at("2026-03-16T11:00", tz) }, { start: at("2026-10-26T23:00", tz), end: at("2026-10-27T01:00", tz) }],
      held: [{ start: at("2026-03-17T09:00", tz), end: at("2026-03-17T10:00", tz), bufferBefore: 0, bufferAfter: 30, typeId: "t" }, { start: at("2026-11-02T20:00", tz), end: at("2026-11-02T21:30", tz), bufferBefore: 15, bufferAfter: 0, typeId: "other" }]
    }) },
    { name: "180 min every 60, horizon 40 days", rules: rules({ durationMin: 180, intervalMin: 60, maxDaysAhead: 40 }), extra: () => ({ busy: [], held: [] }) }
  ];
  const windows = ["2026-03-01", "2026-10-01"];
  let compared = 0;
  for (const [shapeName, shape] of Object.entries(shapes)) for (const tz of zones) {
    test(`${shapeName} in ${tz}`, () => {
      for (const variant of variants) for (const start of windows) {
        const schedule = shape(tz);
        const from = at(`${start}T00:00`, tz);
        const input = { ...variant.extra(tz), nowMs: from - 12 * 3_600_000, fromMs: from, toMs: at(`${addDays(start, 60)}T00:00`, tz) };
        const now = computeSlots(schedule, variant.rules, input);
        const before = computeSlotsV0(schedule, variant.rules, input);
        expect(now).toEqual(before);
        compared += now.length;
      }
    });
  }
  test("the matrix compared real slot lists", () => expect(compared).toBeGreaterThan(50_000));
});

/**
 * Schedules that DO join, over the same zones, variants and windows: every old slot is still offered,
 * and every extra slot's span contains a joined local midnight (a 24:00 end meeting a 00:00 start).
 */
describe("schedules that join: old slots kept, every extra slot crosses a joined midnight", () => {
  const shapes: Record<string, (tz: string) => ScheduleInput> = {
    "all day every day": (tz) => ({ tz, weekly: ALL_DAY, overrides: {} }),
    "evenings into early mornings": (tz) => ({ tz, weekly: Object.fromEntries(WEEKDAY.map((key) => [key, [{ from: "00:00", to: "01:30" }, { from: "18:00", to: "24:00" }]])), overrides: {} }),
    "22–24 then 00–01, with overrides": (tz) => ({ tz, weekly: { fri: [{ from: "22:00", to: "24:00" }], sat: [{ from: "00:00", to: "01:00" }, { from: "22:00", to: "24:00" }], sun: [{ from: "00:00", to: "01:00" }] },
      overrides: { "2026-03-14": [{ from: "21:00", to: "24:00" }], "2026-03-15": [{ from: "00:00", to: "24:00" }], "2026-04-04": [{ from: "22:00", to: "24:00" }], "2026-10-24": [{ from: "22:00", to: "24:00" }], "2026-10-25": [{ from: "00:00", to: "02:00" }] } })
  };
  const zones = ["UTC", "Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Auckland", "America/Havana", "Asia/Beirut", "America/Santiago"];
  const variants: SlotRules[] = [rules({ durationMin: 30 }), rules({ intervalMin: 15, bufferBeforeMin: 10, bufferAfterMin: 20 }), rules({ durationMin: 90 }), rules({ durationMin: 180, intervalMin: 60 })];
  const windows = ["2026-03-01", "2026-03-28", "2026-10-01"];
  const rangesOf = (schedule: ScheduleInput, date: string) => Object.hasOwn(schedule.overrides, date) ? schedule.overrides[date] ?? [] : schedule.weekly[weekdayOf(date)] ?? [];
  /** The instants of local midnights that join: a date with a range ending 24:00 whose next date starts 00:00. */
  const joinedMidnights = (schedule: ScheduleInput, from: string, days: number) => {
    const out: number[] = [];
    for (let index = -1; index <= days; index += 1) {
      const date = addDays(from, index);
      if (rangesOf(schedule, date).some((range) => range.to === "24:00") && rangesOf(schedule, addDays(date, 1))[0]?.from === "00:00") out.push(at(`${addDays(date, 1)}T00:00`, schedule.tz));
    }
    return out;
  };
  let extras = 0;
  for (const [shapeName, shape] of Object.entries(shapes)) for (const tz of zones) {
    test(`${shapeName} in ${tz}`, () => {
      for (const variant of variants) for (const start of windows) {
        const schedule = shape(tz);
        const from = at(`${start}T00:00`, tz);
        const input = { busy: [], held: [], nowMs: from - 12 * 3_600_000, fromMs: from, toMs: at(`${addDays(start, 30)}T00:00`, tz) };
        const now = computeSlots(schedule, variant, input);
        const before = computeSlotsV0(schedule, variant, input);
        const kept = new Set(now);
        expect(before.filter((slot) => !kept.has(slot))).toEqual([]);
        const midnights = joinedMidnights(schedule, start, 31);
        const old = new Set(before);
        const stray = now.filter((slot) => !old.has(slot) && !midnights.some((midnight) => slot < midnight && slot + variant.durationMin * MINUTE > midnight));
        expect(stray.map((slot) => utcToZoned(slot, tz))).toEqual([]);
        extras += now.length - before.length;
      }
    });
  }
  test("the joined matrix found extra slots to check", () => expect(extras).toBeGreaterThan(1000));
});
