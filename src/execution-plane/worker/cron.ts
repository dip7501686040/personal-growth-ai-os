/**
 * Scheduled jobs — the single source of truth, used by cloudflare.config.ts
 * (to register the Cron Triggers) and src/execution-plane/worker/app.ts (to map a firing trigger
 * to its /api/cron/<job> route). Times are UTC. Replaces vercel.json.
 */
export const CRON_JOBS = [
  { schedule: "30 2 * * *", job: "daily-learning" },
  { schedule: "0 3 * * *", job: "morning-briefing" },
  { schedule: "0 4 * * *", job: "demo-reset" },
] as const;

export function jobForSchedule(cron: string): string | undefined {
  return CRON_JOBS.find((j) => j.schedule === cron)?.job;
}
