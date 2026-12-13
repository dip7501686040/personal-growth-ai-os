import { addDays, localDateString, localToUtc } from "@/domain/booking/time";

/**
 * Google resets the Gemini free tier's daily request limits at midnight Pacific time, so "today" for every
 * quota in the app is the America/Los_Angeles calendar day — not the UTC day.
 */
export const QUOTA_TZ = "America/Los_Angeles";

/** The quota day an instant falls in, "YYYY-MM-DD". */
export const quotaDay = (now: Date = new Date()): string => localDateString(now, QUOTA_TZ);

/** The instant the given quota day began. */
export function quotaDayStart(now: Date = new Date()): Date {
  return localToUtc(quotaDay(now), "00:00", QUOTA_TZ) ?? new Date(now.getTime() - (now.getTime() % 86_400_000));
}

/** When the current quota day ends and the counters start again. */
export function quotaResetAt(now: Date = new Date()): Date {
  return localToUtc(addDays(quotaDay(now), 1), "00:00", QUOTA_TZ) ?? new Date(quotaDayStart(now).getTime() + 86_400_000);
}
