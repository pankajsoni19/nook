import { addDays, dateToDay, isValidTimeZone, utcToZoned, weekdayIndex, zonedToUtc } from "../../shared/calendarRecurrence";
import { minutesOf, timeOf, weekOf, WEEKDAY_KEYS, type HeldBooking, type Interval, type ScheduleInput, type SlotRules } from "../../shared/bookings";

/**
 * A frozen copy of `computeSlots` as released in v0.57.2 (commit c62762dd), before slots could
 * cross midnight. Copied verbatim from shared/bookings.ts at that commit; never edit it. The
 * unchanged-behaviour matrix (tests/bookingsMidnight.test.ts) compares the live function with it
 * for every schedule that does not join a 24:00 end to a 00:00 start.
 */
const MINUTE = 60_000;
const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;
const localDate = (ms: number, tz: string) => utcToZoned(ms, tz).slice(0, 10);

export function computeSlotsV0(schedule: ScheduleInput, rules: SlotRules, input: { busy: readonly Interval[]; held: readonly HeldBooking[]; nowMs: number; fromMs: number; toMs: number }): number[] {
  if (!isValidTimeZone(schedule.tz)) return [];
  const duration = rules.durationMin * MINUTE;
  const before = rules.bufferBeforeMin * MINUTE;
  const after = rules.bufferAfterMin * MINUTE;
  const earliest = Math.max(input.fromMs, input.nowMs + rules.minNoticeMin * MINUTE);
  const today = localDate(input.nowMs, schedule.tz);
  const lastDate = addDays(today, rules.maxDaysAhead);
  const busy = [...input.busy].sort((a, b) => a.start - b.start);
  const held = input.held;
  const perDay = new Map<string, number>();
  const perWeek = new Map<string, number>();
  const counted = held.filter((booking) => !rules.typeId || booking.typeId === rules.typeId);
  for (const booking of counted) {
    const date = localDate(booking.start, schedule.tz);
    perDay.set(date, (perDay.get(date) ?? 0) + 1);
    perWeek.set(weekOf(date), (perWeek.get(weekOf(date)) ?? 0) + 1);
  }
  const out = new Set<number>();
  let date = localDate(input.fromMs - 86_400_000, schedule.tz);
  const endDate = localDate(input.toMs + 86_400_000, schedule.tz);
  for (let guard = 0; date <= endDate && guard < 400; guard += 1, date = addDays(date, 1)) {
    if (date < today || date > lastDate) continue;
    if (rules.dateFrom && date < rules.dateFrom) continue;
    if (rules.dateTo && date > rules.dateTo) continue;
    if (rules.dailyLimit && (perDay.get(date) ?? 0) >= rules.dailyLimit) continue;
    if (rules.weeklyLimit && (perWeek.get(weekOf(date)) ?? 0) >= rules.weeklyLimit) continue;
    const ranges = Object.hasOwn(schedule.overrides, date) ? schedule.overrides[date] ?? [] : schedule.weekly[WEEKDAY_KEYS[weekdayIndex(dateToDay(date))]!] ?? [];
    for (const range of ranges) {
      const rangeEnd = range.to === "24:00" ? zonedToUtc(`${addDays(date, 1)}T00:00`, schedule.tz) : zonedToUtc(`${date}T${range.to}`, schedule.tz);
      const endMinute = range.to === "24:00" ? 1440 : minutesOf(range.to);
      for (let minute = minutesOf(range.from); minute + rules.durationMin <= endMinute; minute += rules.intervalMin) {
        if (minute >= 1440) break;
        const start = zonedToUtc(`${date}T${timeOf(minute)}`, schedule.tz);
        const end = start + duration;
        // A wall time a DST jump skipped lands later; it must still fit the range and be on this date.
        if (end > rangeEnd || localDate(start, schedule.tz) !== date) continue;
        if (start < earliest || start >= input.toMs) continue;
        const padded = { start: start - before, end: end + after };
        if (busy.some((interval) => overlaps(padded, interval))) continue;
        if (held.some((booking) => overlaps(padded, booking) || overlaps({ start, end }, { start: booking.start - booking.bufferBefore * MINUTE, end: booking.end + booking.bufferAfter * MINUTE }))) continue;
        out.add(start);
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}
