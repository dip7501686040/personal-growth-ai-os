/**
 * Time-zone helpers built on Intl (no date library). An organization's opening hours and
 * a customer's "tomorrow at 4pm" are wall-clock times in the organization's zone; the
 * database stores UTC instants.
 */

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    dtf(tz);
    return true;
  } catch {
    return false;
  }
}

export type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/** The wall-clock fields of an instant in `tz`. */
export function utcToLocalParts(date: Date, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of dtf(tz).formatToParts(date)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour === 24 ? 0 : out.hour,
    minute: out.minute,
    second: out.second,
  };
}

/** Offset of `tz` from UTC at an instant, in ms (positive east of Greenwich). */
function tzOffsetMs(date: Date, tz: string): number {
  const p = utcToLocalParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * The instant at which the wall clock in `tz` reads the given date and time.
 * Returns null for a time that doesn't exist (skipped by a DST jump).
 * In the repeated hour of a DST fall-back the earlier instant is returned.
 */
export function localToUtc(dateStr: string, timeStr: string, tz: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const t = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!d || !t) return null;
  const [y, mo, da] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [h, mi] = [Number(t[1]), Number(t[2])];
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59) return null;
  const naive = Date.UTC(y, mo - 1, da, h, mi);
  // Try the offsets in force around that instant; accept the first that round-trips.
  const candidates = new Set<number>();
  for (const probe of [naive - 86_400_000, naive, naive + 86_400_000]) {
    candidates.add(tzOffsetMs(new Date(probe), tz));
  }
  const hits: number[] = [];
  for (const off of candidates) {
    const ts = naive - off;
    const p = utcToLocalParts(new Date(ts), tz);
    if (p.year === y && p.month === mo && p.day === da && p.hour === h && p.minute === mi) hits.push(ts);
  }
  if (hits.length === 0) return null; // nonexistent local time
  const dt = new Date(Math.min(...hits));
  // Reject dates like Feb 31 that Date.UTC rolled over.
  const check = utcToLocalParts(dt, tz);
  return check.day === da && check.month === mo ? dt : null;
}

/** "YYYY-MM-DD" of an instant in `tz`. */
export function localDateString(date: Date, tz: string): string {
  const p = utcToLocalParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** "HH:mm" of an instant in `tz`. */
export function localTimeString(date: Date, tz: string): string {
  const p = utcToLocalParts(date, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** Adds calendar days to a "YYYY-MM-DD" string (no time-zone maths involved). */
export function addDays(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** 0 = Sunday … 6 = Saturday, for a calendar date. */
export function weekdayOf(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** "HH:mm[:ss]" → minutes since midnight. */
export function hhmmToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
