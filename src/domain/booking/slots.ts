import { addDays, hhmmToMinutes, localDateString, localToUtc, localTimeString, weekdayOf } from "./time";

/**
 * Pure slot computation — no database. The service layer loads the inputs and
 * hands them here, so this is easy to test against awkward calendars.
 */

export type HoursRow = { weekday: number; opensAt: string; closesAt: string };
export type Closure = { startsOn: string; endsOn: string };
export type BusyRange = { resourceId: string; startsAt: Date; endsAt: Date };

export type SlotInput = {
  timezone: string;
  hours: HoursRow[];
  closures: Closure[];
  resourceIds: string[];
  busy: BusyRange[];
  durationMin: number;
  /** Granularity of start times, in minutes. */
  stepMin: number;
  /** The earliest bookable instant (now + minimum notice). */
  earliest: Date;
  /** First calendar day to consider ("YYYY-MM-DD" in the organization's zone). */
  fromDate: string;
  days: number;
};

export type Slot = { start: Date; end: Date; date: string; time: string; resourceIds: string[] };

function isClosed(date: string, closures: Closure[]): boolean {
  return closures.some((c) => date >= c.startsOn && date <= c.endsOn);
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Every bookable start time in the window, with the resources that are free for it. */
export function computeSlots(input: SlotInput): Slot[] {
  const slots: Slot[] = [];
  const dur = input.durationMin * 60_000;
  for (let i = 0; i < input.days; i++) {
    const date = addDays(input.fromDate, i);
    if (isClosed(date, input.closures)) continue;
    const intervals = input.hours.filter((h) => h.weekday === weekdayOf(date));
    for (const iv of intervals) {
      const open = hhmmToMinutes(iv.opensAt);
      const close = hhmmToMinutes(iv.closesAt);
      for (let m = open; m + input.durationMin <= close; m += input.stepMin) {
        const hh = String(Math.floor(m / 60)).padStart(2, "0");
        const mm = String(m % 60).padStart(2, "0");
        const start = localToUtc(date, `${hh}:${mm}`, input.timezone);
        if (!start || start < input.earliest) continue;
        const s = start.getTime();
        const e = s + dur;
        const free = input.resourceIds.filter(
          (r) => !input.busy.some((b) => b.resourceId === r && overlaps(s, e, b.startsAt.getTime(), b.endsAt.getTime())),
        );
        if (free.length > 0) slots.push({ start, end: new Date(e), date, time: `${hh}:${mm}`, resourceIds: free });
      }
    }
  }
  return slots.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Is exactly this start time bookable? (Used to re-check right before writing.) */
export function findSlot(input: SlotInput, start: Date): Slot | undefined {
  const date = localDateString(start, input.timezone);
  const time = localTimeString(start, input.timezone);
  return computeSlots({ ...input, fromDate: date, days: 1 }).find((s) => s.date === date && s.time === time);
}
