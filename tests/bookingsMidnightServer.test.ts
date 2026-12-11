import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";
import { makeKey, ok } from "./support/mcpClient";
import { addDays, utcToZoned, zonedToUtc } from "../shared/calendarRecurrence";

const { issueRenderNonce } = await import("../server/public");
const { resetPublicLimits } = await import("../server/public/limits");
const { resetPublicSlotCache } = await import("../server/bookings/publicRoutes");
const { bookingIcs, cancelBooking, createBooking, rescheduleBooking } = await import("../server/bookings/service");
const { bookingsMailTemplates } = await import("../server/bookings/mail");
const { bookingRow, typeRow } = await import("../server/bookings/model");
const { setMailTransportForTests } = await import("../server/mail");

/**
 * Slots that cross midnight, end to end (D1753–D1758): the public slot list and booking POST, the
 * re-check on booking (no trust in the client), the next day's bookings, a day off, reschedule to
 * and from a crossing slot, cancel, the mail's "when", the ICS instants, and MCP's tools, which all
 * call the one slot function. The host's schedule is all day in Asia/Kolkata; zones are explicit.
 */

const TZ = "Asia/Kolkata";
let host: Session;
let handle = "";
let typeId = "";
let scheduleId = "";
// A Kolkata date well inside the booking window, and the next one.
const day = addDays(utcToZoned(Date.now(), TZ).slice(0, 10), 6);
const next = addDays(day, 1);
const iso = (local: string, tz = TZ) => new Date(zonedToUtc(local, tz)).toISOString();
const late = iso(`${day}T23:30`);

const json = async (response: Response) => { const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) as any : null }; };
const api = async (path: string, session: Session, method = "GET", body?: unknown) => json(await request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, session));
const pub = async (path: string, method = "GET", body?: unknown) => json(await fetch(`${origin}/api/public${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
const slots = async (tz = TZ, from = day, to = addDays(day, 2)) => { resetPublicSlotCache(); return (await pub(`/book/${handle}/late-call/slots?from=${from}&to=${to}&tz=${encodeURIComponent(tz)}&duration=60`)).body; };
const booker = (email: string) => ({ name: "Bea Booker", email, tz: TZ });
const allDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((key) => [key, [{ from: "00:00", to: "24:00" }]]));

beforeAll(async () => {
  setMailTransportForTests(async () => ({ id: crypto.randomUUID() }));
  host = await createUser("Night Host");
  expect((await api("/bookings/profile", host)).status).toBe(200);
  handle = `night-${host.userId.slice(0, 6)}`;
  expect((await api("/bookings/profile", host, "PUT", { handle, tz: TZ })).status).toBe(200);
  const schedules = await api("/bookings/schedules", host);
  scheduleId = schedules.body.schedules[0].id;
  expect((await api(`/bookings/schedules/${scheduleId}`, host, "PUT", { weekly: allDay, tz: TZ })).status).toBe(200);
  const created = await api("/bookings/types", host, "POST", { title: "Late call", slug: "late-call", durations: [60], slotInterval: 30, minNotice: 0, public: true });
  expect(created.status).toBe(201);
  typeId = created.body.type.id;
});

afterAll(() => {
  // This file's bookings queue mail; drop it so another file's mail dispatch never sends it to that file's transport.
  db.query("DELETE FROM mail_outbox WHERE user_id = ? OR json_extract(payload, '$.bookingId') IN (SELECT id FROM bookings WHERE host_id = ?)").run(host.userId, host.userId);
  setMailTransportForTests(null);
});

describe("offered and booked across midnight", () => {
  test("the public page lists 23:30 under the day it starts, in the host's zone and in New York", async () => {
    const listed = await slots();
    expect(listed.days[day]).toContain(late);
    expect(listed.days[next]).not.toContain(late);
    // 23:30 in Kolkata is 13:00 (winter) or 14:00 in New York, the same date there.
    const newYork = await slots("America/New_York", addDays(day, -1), addDays(day, 2));
    const nyDate = utcToZoned(Date.parse(late), "America/New_York").slice(0, 10);
    expect(newYork.days[nyDate]).toContain(late);
  });

  test("the public POST books it, re-checks the slot, and refuses it twice", async () => {
    resetPublicLimits();
    const body = (email: string) => ({ start: late, duration: 60, tz: TZ, name: "Ana", email, nonce: issueRenderNonce("booking", typeId, Date.now() - 10_000), website: "" });
    const first = await pub(`/book/${handle}/late-call/bookings`, "POST", body("ana@night.example"));
    if (first.status !== 201) throw new Error(JSON.stringify(first.body));
    expect(first.body.booking.end).toBe(iso(`${next}T00:30`));
    // The confirmation page's "when" shows the next day's date on the end.
    expect(first.body.booking.when).toMatch(/23:30 – .*00:30 \(Asia\/Kolkata\)/);
    const second = await pub(`/book/${handle}/late-call/bookings`, "POST", body("bo@night.example"));
    expect(second.body.code).toBe("SLOT_TAKEN");
    // 00:00 on the next day overlaps it too; 00:30 is free again.
    const after = await slots();
    expect(after.days[next]).not.toContain(iso(`${next}T00:00`));
    expect(after.days[next]).toContain(iso(`${next}T00:30`));
    expect(after.days[day]).not.toContain(iso(`${day}T23:00`));
    const row = db.query("SELECT * FROM bookings WHERE booker_email_norm = 'ana@night.example'").get() as any;
    cancelBooking(bookingRow(row.id)!, "host", host.userId, null);
  });

  test("a booking early on the next day, or a day off, removes the crossing slot", async () => {
    const type = typeRow(typeId)!;
    const early = createBooking({ type, start: iso(`${next}T00:00`), durationMin: 60, booker: booker("early@night.example"), source: "internal", actorId: host.userId, hostId: host.userId });
    expect((await slots()).days[day]).not.toContain(late);
    cancelBooking(early.booking, "host", host.userId, null);
    expect((await slots()).days[day]).toContain(late);
    expect((await api(`/bookings/schedules/${scheduleId}/overrides`, host, "PUT", { date: next, ranges: null })).status).toBe(200);
    const blocked = await slots();
    expect(blocked.days[day]).not.toContain(late);
    expect(blocked.days[day]).toContain(iso(`${day}T23:00`));
    expect(() => createBooking({ type, start: late, durationMin: 60, booker: booker("nope@night.example"), source: "public", actorId: null })).toThrow("just taken");
    expect((await api(`/bookings/schedules/${scheduleId}/overrides/${next}`, host, "DELETE", {})).status).toBe(200);
  });

  test("reschedule to and from a crossing slot; cancel it", () => {
    const type = typeRow(typeId)!;
    const created = createBooking({ type, start: iso(`${day}T10:00`), durationMin: 60, booker: booker("move@night.example"), source: "internal", actorId: host.userId, hostId: host.userId });
    const moved = rescheduleBooking(created.booking, { start: late, by: "host", actorId: host.userId }).booking;
    expect(moved.start_utc).toBe(late);
    expect(moved.end_utc).toBe(iso(`${next}T00:30`));
    const back = rescheduleBooking(moved, { start: iso(`${day}T22:00`), by: "host", actorId: host.userId }).booking;
    expect(back.end_utc).toBe(iso(`${day}T23:00`));
    const again = rescheduleBooking(back, { start: late, by: "host", actorId: host.userId }).booking;
    expect(cancelBooking(again, "host", host.userId, null).status).toBe("cancelled");
  });

  test("mail and ICS: the end carries the next day's date; DTSTART and DTEND are the real instants", async () => {
    const type = typeRow(typeId)!;
    const created = createBooking({ type, start: late, durationMin: 60, booker: booker("mail@night.example"), source: "internal", actorId: host.userId, hostId: host.userId });
    const data = (bookingsMailTemplates()["bookings.confirmed"] as any).resolveExternal({ bookingId: created.booking.id }).data;
    const long = (iso2: string) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso2));
    expect(data.when).toBe(`${long(late)}, 23:30 – ${long(iso(`${next}T00:30`))}, 00:30 (Asia/Kolkata)`);
    // The rendered confirmation (text and HTML) carries it, with the ICS attached.
    const rendered = (bookingsMailTemplates()["bookings.confirmed"] as any).render(data, { instanceName: "Nook", tz: TZ });
    expect(rendered.text).toContain(data.when);
    expect(rendered.html).toContain("23:30 – ");
    expect(rendered.attachments[0].filename).toBe("booking.ics");
    const ics = bookingIcs(bookingRow(created.booking.id)!);
    // QA keeps the rendered mail and the calendar file when asked (BL5_MAIL_OUT=<folder>).
    if (process.env.BL5_MAIL_OUT) {
      await Bun.write(`${process.env.BL5_MAIL_OUT}/confirmation-email.txt`, `Subject: ${rendered.subject}\n\n${rendered.text}`);
      await Bun.write(`${process.env.BL5_MAIL_OUT}/booking.ics`, ics);
    }
    const compact = (value: string) => value.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    expect(ics).toContain(`DTSTART:${compact(late)}`);
    expect(ics).toContain(`DTEND:${compact(iso(`${next}T00:30`))}`);
    cancelBooking(created.booking, "host", host.userId, null);
  });

  test("MCP get_availability and create_booking offer and book the same crossing slot", async () => {
    const key = makeKey(host, ["bookings:read", "bookings:write"]);
    const listed = await ok(key, "get_availability", { typeId, from: day, to: addDays(day, 1), tz: TZ });
    expect(listed.days[day]).toContain(late);
    const booked = await ok(key, "create_booking", { typeId, start: late, booker: { name: "Agent Booker", email: "mcp@night.example", tz: TZ } });
    expect(booked.end).toBe(iso(`${next}T00:30`));
    const list = await ok(key, "list_bookings", { view: "upcoming" });
    expect(list.items.some((item: any) => item.start === late)).toBe(true);
    cancelBooking(bookingRow(booked.id)!, "host", host.userId, null);
  });
});

describe("a date override that runs to midnight (D1761)", () => {
  test("18:00–24:00 is saved as given and, followed by a day from 00:00, offers 23:00 and 23:30", async () => {
    const date = addDays(day, 9);
    const saved = await api(`/bookings/schedules/${scheduleId}/overrides`, host, "PUT", { date, ranges: [{ from: "18:00", to: "24:00" }], note: "" });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).toContain('"to":"24:00"');
    const listed = (await slots(TZ, date, addDays(date, 1))).days[date] as string[];
    expect(listed).toContain(iso(`${date}T23:00`));
    expect(listed).toContain(iso(`${date}T23:30`));
    expect(listed[0]).toBe(iso(`${date}T18:00`));
    expect((await api(`/bookings/schedules/${scheduleId}/overrides/${date}`, host, "DELETE", {})).status).toBe(200);
  });
});

describe("a stored override ending 23:59 means end of day (D1763)", () => {
  const date = addDays(day, 10);
  const after = addDays(date, 1);
  const storeLiteral = (to: string) => {
    // As saved before v0.58.0 (the form sent its end-of-day "23:59" as is); the API still accepts it.
    db.query("INSERT INTO availability_overrides (id, schedule_id, date, ranges_json, note) VALUES (?, ?, ?, ?, '') ON CONFLICT (schedule_id, date) DO UPDATE SET ranges_json = excluded.ranges_json")
      .run(crypto.randomUUID(), scheduleId, date, JSON.stringify([{ from: "18:00", to }]));
  };
  const removeOverride = async () => expect((await api(`/bookings/schedules/${scheduleId}/overrides/${date}`, host, "DELETE", {})).status).toBe(200);

  test("public slots, the booking POST re-check, reschedule and MCP all read it as 24:00; the stored row is not rewritten", async () => {
    storeLiteral("23:59");
    const listed = (await slots(TZ, date, after)).days[date] as string[];
    expect(listed[0]).toBe(iso(`${date}T18:00`));
    expect(listed).toContain(iso(`${date}T23:00`));
    expect(listed).toContain(iso(`${date}T23:30`));
    // The schedule as the editor reads it shows the end of day.
    const schedule = (await api("/bookings/schedules", host)).body.schedules.find((item: any) => item.id === scheduleId);
    expect(schedule.overrides.find((item: any) => item.date === date).ranges).toEqual([{ from: "18:00", to: "24:00" }]);
    expect((db.query("SELECT ranges_json FROM availability_overrides WHERE schedule_id = ? AND date = ?").get(scheduleId, date) as { ranges_json: string }).ranges_json).toContain("23:59");
    // MCP get_availability offers it too.
    const key = makeKey(host, ["bookings:read", "bookings:write"]);
    expect((await ok(key, "get_availability", { typeId, from: date, to: after, tz: TZ })).days[date]).toContain(iso(`${date}T23:30`));
    // The public POST re-checks the slot against the same reading and books it.
    resetPublicLimits();
    const crossing = iso(`${date}T23:30`);
    const posted = await pub(`/book/${handle}/late-call/bookings`, "POST", { start: crossing, duration: 60, tz: TZ, name: "Old Override", email: "old-override@night.example", nonce: issueRenderNonce("booking", typeId, Date.now() - 10_000), website: "" });
    if (posted.status !== 201) throw new Error(JSON.stringify(posted.body));
    expect(posted.body.booking.end).toBe(iso(`${after}T00:30`));
    const row = bookingRow((db.query("SELECT id FROM bookings WHERE booker_email_norm = 'old-override@night.example'").get() as { id: string }).id)!;
    // Reschedule within the evening to 23:00 (ends at the old literal 23:59's midnight) and cancel.
    const moved = rescheduleBooking(row, { start: iso(`${date}T23:00`), by: "host", actorId: host.userId }).booking;
    expect(moved.end_utc).toBe(iso(`${after}T00:00`));
    expect(cancelBooking(moved, "host", host.userId, null).status).toBe("cancelled");
    // A re-save from the editor's view stores 24:00.
    expect((await api(`/bookings/schedules/${scheduleId}/overrides`, host, "PUT", { date, ranges: schedule.overrides.find((item: any) => item.date === date).ranges, note: "" })).status).toBe(200);
    expect((db.query("SELECT ranges_json FROM availability_overrides WHERE schedule_id = ? AND date = ?").get(scheduleId, date) as { ranges_json: string }).ranges_json).toContain("24:00");
    await removeOverride();
  });

  test("an override ending 23:58 is unchanged: its last 60-minute slot is 22:30", async () => {
    storeLiteral("23:58");
    const listed = (await slots(TZ, date, after)).days[date] as string[];
    expect(listed.at(-1)).toBe(iso(`${date}T22:30`));
    const schedule = (await api("/bookings/schedules", host)).body.schedules.find((item: any) => item.id === scheduleId);
    expect(schedule.overrides.find((item: any) => item.date === date).ranges).toEqual([{ from: "18:00", to: "23:58" }]);
    await removeOverride();
  });
});
