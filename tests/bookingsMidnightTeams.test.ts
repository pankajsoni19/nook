import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";
import { addDays, utcToZoned, zonedToUtc } from "../shared/calendarRecurrence";

const { setMailTransportForTests } = await import("../server/mail");
const { bookingRow, typeRow } = await import("../server/bookings/model");
const { createBooking, rescheduleBooking, cancelBooking } = await import("../server/bookings/service");

/**
 * Slots that cross midnight with more than one host (D1753) and in calendar files, through the real
 * routes: collective types need every host's day to join and every host free on the next day; round
 * robin offers a crossing time when at least one host can take the whole span and assigns only such
 * a host; daily caps count the start day per host; booking, reschedule and cancel. The host's
 * calendar feed carries the booking's real start and length, and an outside busy feed with an event
 * just after midnight blocks the evening's crossing time. Zones are explicit (Asia/Kolkata).
 */

const TZ = "Asia/Kolkata";
let ana: Session;
let bo: Session;
const scheduleOf: Record<string, string> = {};
const day = addDays(utcToZoned(Date.now(), TZ).slice(0, 10), 7);
const next = addDays(day, 1);
const iso = (local: string) => new Date(zonedToUtc(local, TZ)).toISOString();
const late = iso(`${day}T23:30`);
const allDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((key) => [key, [{ from: "00:00", to: "24:00" }]]));

const json = async (response: Response) => { const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) as any : null }; };
const api = async (path: string, session: Session, method = "GET", body?: unknown) => json(await request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, session));
const slots = async (typeId: string, duration = 60) => (await api(`/bookings/types/${typeId}/slots?from=${day}&to=${addDays(day, 2)}&tz=${encodeURIComponent(TZ)}&duration=${duration}`, ana)).body;
const book = (typeId: string, start: string, email: string, session = ana) => api("/bookings", session, "POST", { type: typeId, start, duration: 60, booker: { name: "Night Owl", email, tz: TZ } });
const setOverride = async (who: Session, date: string, ranges: Array<{ from: string; to: string }> | null) =>
  expect((await api(`/bookings/schedules/${scheduleOf[who.userId]}/overrides`, who, "PUT", { date, ranges, note: "" })).status).toBe(200);
const clearOverride = async (who: Session, date: string) => expect((await api(`/bookings/schedules/${scheduleOf[who.userId]}/overrides/${date}`, who, "DELETE", {})).status).toBe(200);
const newType = async (body: Record<string, unknown>) => {
  const created = await api("/bookings/types", ana, "POST", { durations: [60], slotInterval: 30, minNotice: 0, hosts: [{ userId: ana.userId }, { userId: bo.userId }], ...body });
  if (created.status !== 201) throw new Error(JSON.stringify(created.body));
  return created.body.type.id as string;
};
const cancelAll = (typeId: string) => {
  for (const row of db.query("SELECT id FROM bookings WHERE type_id = ? AND status IN ('pending','confirmed')").all(typeId) as Array<{ id: string }>) cancelBooking(bookingRow(row.id)!, "host", ana.userId, null);
};

beforeAll(async () => {
  setMailTransportForTests(async () => ({ id: crypto.randomUUID() }));
  ana = await createUser("Ana Allday");
  bo = await createUser("Bo Morning");
  for (const who of [ana, bo]) {
    expect((await api("/bookings/profile", who)).status).toBe(200);
    expect((await api("/bookings/profile", who, "PUT", { handle: `night-${who.userId.slice(0, 8)}`, tz: TZ })).status).toBe(200);
    const id = (await api("/bookings/schedules", who)).body.schedules[0].id as string;
    expect((await api(`/bookings/schedules/${id}`, who, "PUT", { weekly: allDay, tz: TZ })).status).toBe(200);
    scheduleOf[who.userId] = id;
  }
});

afterAll(() => {
  db.query("DELETE FROM mail_outbox WHERE json_extract(payload, '$.bookingId') IN (SELECT id FROM bookings WHERE host_id IN (?, ?))").run(ana.userId, bo.userId);
  setMailTransportForTests(null);
});

describe("collective: a crossing time needs every host", () => {
  let typeId = "";
  beforeAll(async () => { typeId = await newType({ title: "Night panel", slug: "night-panel", assignment: "collective" }); });

  test("Bo's next day starting 09:00 removes 23:30; 23:00 (ending at midnight) stays", async () => {
    await setOverride(bo, next, [{ from: "09:00", to: "24:00" }]);
    const listed = await slots(typeId);
    expect(listed.days[day]).toContain(iso(`${day}T23:00`));
    expect(listed.days[day]).not.toContain(late);
    expect((await book(typeId, late, "panel-refused@night.example")).body.code).toBe("SLOT_TAKEN");
    await clearOverride(bo, next);
  });

  test("both all day: 23:30 is offered, booked with Bo as co-host, rescheduled and cancelled", async () => {
    expect((await slots(typeId)).days[day]).toContain(late);
    const booked = await book(typeId, late, "panel@night.example");
    expect(booked.status).toBe(201);
    expect(booked.body.booking.end).toBe(iso(`${next}T00:30`));
    expect(booked.body.booking.hostId).toBe(ana.userId);
    expect(booked.body.booking.cohosts.map((host: any) => host.id ?? host.userId)).toEqual([bo.userId]);
    // Each host's calendar holds the event at the real instants.
    const events = db.query("SELECT e.start_local, e.tz, e.duration_minutes FROM booking_events b JOIN events e ON e.id = b.event_id WHERE b.booking_id = ?").all(booked.body.booking.id) as Array<{ start_local: string; tz: string; duration_minutes: number }>;
    expect(events).toEqual([{ start_local: `${day}T23:30`, tz: TZ, duration_minutes: 60 }, { start_local: `${day}T23:30`, tz: TZ, duration_minutes: 60 }]);
    // Both are now busy at 00:00 the next day.
    expect((await slots(typeId)).days[next]).not.toContain(iso(`${next}T00:00`));
    // Reschedule to 23:00 the same evening, then back across midnight, then cancel.
    const moved = rescheduleBooking(bookingRow(booked.body.booking.id)!, { start: iso(`${day}T23:00`), by: "host", actorId: ana.userId }).booking;
    expect(moved.end_utc).toBe(iso(`${next}T00:00`));
    expect((db.query("SELECT user_id FROM booking_cohosts WHERE booking_id = ?").all(moved.id) as Array<{ user_id: string }>).map((row) => row.user_id)).toEqual([bo.userId]);
    const again = rescheduleBooking(moved, { start: late, by: "host", actorId: ana.userId }).booking;
    expect(again.end_utc).toBe(iso(`${next}T00:30`));
    expect(cancelBooking(again, "host", ana.userId, null).status).toBe("cancelled");
    expect((await slots(typeId)).days[day]).toContain(late);
  });

  test("a next-day booking of Bo's, or a day off, removes 23:30 for the panel", async () => {
    const solo = await api("/bookings/types", bo, "POST", { title: "Bo early", slug: "bo-early", durations: [30], minNotice: 0 });
    expect(solo.status).toBe(201);
    const early = await api("/bookings", bo, "POST", { type: solo.body.type.id, start: iso(`${next}T00:00`), duration: 30, booker: { name: "Early", email: "early@night.example", tz: TZ } });
    expect(early.status).toBe(201);
    expect((await slots(typeId)).days[day]).not.toContain(late);
    cancelBooking(bookingRow(early.body.booking.id)!, "host", bo.userId, null);
    expect((await slots(typeId)).days[day]).toContain(late);
    await setOverride(bo, next, null);
    const off = await slots(typeId);
    expect(off.days[day]).not.toContain(late);
    expect(off.days[day]).toContain(iso(`${day}T23:00`));
    await clearOverride(bo, next);
  });
});

describe("round robin: a crossing time goes only to a host who can take the whole span", () => {
  let typeId = "";
  beforeAll(async () => { typeId = await newType({ title: "Night support", slug: "night-support", assignment: "round_robin" }); });

  test("Bo's next day from 09:00: 23:30 is still offered (Ana can) and goes to Ana even when Bo has fewer bookings", async () => {
    // Ana carries this type's load, so the rotation would pick Bo whenever both are free.
    const load = createBooking({ type: typeRow(typeId)!, start: iso(`${addDays(day, 3)}T10:00`), durationMin: 60, booker: { name: "Load", email: "load@night.example", tz: TZ }, source: "internal", actorId: ana.userId, hostId: ana.userId });
    expect(load.booking.host_id).toBe(ana.userId);
    const both = await book(typeId, iso(`${day}T12:00`), "both@night.example");
    expect(both.body.booking.hostId).toBe(bo.userId);
    cancelBooking(bookingRow(both.body.booking.id)!, "host", ana.userId, null);
    await setOverride(bo, next, [{ from: "09:00", to: "24:00" }]);
    expect((await slots(typeId)).days[day]).toContain(late);
    const crossing = await book(typeId, late, "rr@night.example");
    expect(crossing.status).toBe(201);
    expect(crossing.body.booking.hostId).toBe(ana.userId);
    expect(crossing.body.booking.end).toBe(iso(`${next}T00:30`));
    // Ana is now taken at 23:30 and Bo cannot cross: no 23:30 left; 23:00 neither (Ana busy from 23:30, Bo can, ends at midnight).
    const after = await slots(typeId);
    expect(after.days[day]).not.toContain(late);
    expect(after.days[day]).toContain(iso(`${day}T23:00`));
    cancelBooking(bookingRow(crossing.body.booking.id)!, "host", ana.userId, null);
  });

  test("a reschedule of Bo's booking onto the crossing time moves it to Ana", async () => {
    const bos = await book(typeId, iso(`${day}T15:00`), "move@night.example");
    expect(bos.status).toBe(201);
    let row = bookingRow(bos.body.booking.id)!;
    if (row.host_id !== bo.userId) {
      // Make sure the booking starts with Bo (Bo is still the lighter host).
      throw new Error(`expected Bo to take the 15:00 booking, got ${row.host_id === ana.userId ? "Ana" : row.host_id}`);
    }
    row = rescheduleBooking(row, { start: late, by: "host", actorId: ana.userId }).booking;
    expect(row.host_id).toBe(ana.userId);
    expect(row.end_utc).toBe(iso(`${next}T00:30`));
    expect(cancelBooking(row, "host", ana.userId, null).status).toBe("cancelled");
  });

  test("Ana's next-day conflict or day off with Bo unable to cross: 23:30 is not offered and cannot be booked", async () => {
    const solo = await api("/bookings/types", ana, "POST", { title: "Ana early", slug: "ana-early", durations: [30], minNotice: 0 });
    const early = await api("/bookings", ana, "POST", { type: solo.body.type.id, start: iso(`${next}T00:00`), duration: 30, booker: { name: "Early", email: "ana-early@night.example", tz: TZ } });
    expect(early.status).toBe(201);
    expect((await slots(typeId)).days[day]).not.toContain(late);
    expect((await book(typeId, late, "rr-refused@night.example")).body.code).toBe("SLOT_TAKEN");
    cancelBooking(bookingRow(early.body.booking.id)!, "host", ana.userId, null);
    await setOverride(ana, next, null);
    expect((await slots(typeId)).days[day]).not.toContain(late);
    await clearOverride(ana, next);
    // Bo all day again: either host can cross.
    await clearOverride(bo, next);
    expect((await slots(typeId)).days[day]).toContain(late);
  });

  test("a daily limit counts the crossing booking on its start day, per host", async () => {
    cancelAll(typeId);
    const capped = await newType({ title: "Night capped", slug: "night-capped", assignment: "round_robin", dailyLimit: 1 });
    // Ana alone can cross (Bo from 09:00 the next day).
    await setOverride(bo, next, [{ from: "09:00", to: "24:00" }]);
    const first = await book(capped, late, "cap1@night.example");
    expect(first.status).toBe(201);
    expect(first.body.booking.hostId).toBe(ana.userId);
    const listed = await slots(capped);
    // Ana's one booking of the type is counted on the start day: her other times that day go, and only
    // Bo's day is left (up to 23:00, ending at his midnight; no 23:30, he cannot cross).
    const ownDay = await api(`/bookings/types/${capped}/slots?from=${day}&to=${addDays(day, 2)}&tz=${encodeURIComponent(TZ)}&duration=60`, ana);
    expect(ownDay.body.days[day]).toContain(iso(`${day}T22:00`));
    expect(ownDay.body.days[day]).toContain(iso(`${day}T23:00`));
    expect(ownDay.body.days[day]).not.toContain(late);
    // The next day is untouched by Ana's count: her 01:00 there is offered (Bo is not open until 09:00).
    expect(listed.days[next]).toContain(iso(`${next}T01:00`));
    expect(listed.days[next]).not.toContain(iso(`${next}T00:00`));
    // Bo books 22:00 on the start day: now Bo's day is full too.
    const second = await book(capped, iso(`${day}T22:00`), "cap2@night.example");
    expect(second.body.booking.hostId).toBe(bo.userId);
    const full = await slots(capped);
    expect(full.days[day] ?? []).toEqual([]);
    expect(full.days[next]).toContain(iso(`${next}T01:00`));
    cancelAll(capped);
    await clearOverride(bo, next);
  });
});

describe("calendar files", () => {
  test("the host's calendar feed carries a crossing booking at its start with its length", async () => {
    const typeId = await api("/bookings/types", ana, "POST", { title: "Feed check", slug: "feed-check", durations: [60], slotInterval: 30, minNotice: 0 });
    expect(typeId.status).toBe(201);
    const booked = await book(typeId.body.type.id, late, "feed@night.example");
    expect(booked.status).toBe(201);
    const calendarId = (db.query("SELECT e.calendar_id FROM booking_events b JOIN events e ON e.id = b.event_id WHERE b.booking_id = ?").get(booked.body.booking.id) as { calendar_id: string }).calendar_id;
    const feed = await api(`/calendars/${calendarId}/feeds`, ana, "POST", { detail: "full" });
    expect(feed.status).toBe(201);
    const response = await fetch(`${origin}/api/calendars/${calendarId}/feed.ics?token=${encodeURIComponent(feed.body.token)}`);
    expect(response.status).toBe(200);
    const lines = (await response.text()).replace(/\r\n /g, "").split("\r\n");
    const start = lines.findIndex((line) => line.startsWith("SUMMARY:Feed check"));
    expect(start).toBeGreaterThan(-1);
    const event = lines.slice(lines.lastIndexOf("BEGIN:VEVENT", start), lines.indexOf("END:VEVENT", start));
    expect(event).toContain(`DTSTART;TZID=${TZ}:${day.replace(/-/g, "")}T233000`);
    expect(event).toContain("DURATION:PT60M");
    cancelBooking(bookingRow(booked.body.booking.id)!, "host", ana.userId, null);
    // Cancelled: gone from the feed.
    const after = await (await fetch(`${origin}/api/calendars/${calendarId}/feed.ics?token=${encodeURIComponent(feed.body.token)}`)).text();
    expect(after).not.toContain("SUMMARY:Feed check");
  });

  test("an outside busy feed with 00:00–00:30 the next day blocks the evening's 23:30, not 23:00", async () => {
    const typeId = (await api("/bookings/types", ana, "POST", { title: "Feed busy", slug: "feed-busy", durations: [60], slotInterval: 30, minNotice: 0 })).body.type.id as string;
    expect((await slots(typeId)).days[day]).toContain(late);
    const utc = (local: string) => new Date(zonedToUtc(local, TZ)).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:night", `DTSTART:${utc(`${next}T00:00`)}`, `DTEND:${utc(`${next}T00:30`)}`, "SUMMARY:After midnight", "END:VEVENT", "END:VCALENDAR"].join("\r\n"), { headers: { "Content-Type": "text/calendar" } }) });
    try {
      const added = await api("/bookings/feeds", ana, "POST", { label: "Outside", url: `http://127.0.0.1:${server.port}/night.ics` });
      expect(added.status).toBe(201);
      expect(added.body.feed.status).toBe("ok");
      const listed = await slots(typeId);
      expect(listed.days[day]).not.toContain(late);
      expect(listed.days[day]).toContain(iso(`${day}T23:00`));
      expect(listed.days[next]).not.toContain(iso(`${next}T00:00`));
      expect(listed.days[next]).toContain(iso(`${next}T00:30`));
      expect((await book(typeId, late, "feed-refused@night.example")).body.code).toBe("SLOT_TAKEN");
      expect((await api(`/bookings/feeds/${added.body.feed.id}`, ana, "DELETE", {})).status).toBe(204);
    } finally {
      server.stop(true);
    }
  });
});
