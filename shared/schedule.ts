// When the update job is scheduled, for the "Updates are scheduled for…" line and for the
// workflow's check that skips a scheduled run. GitHub cron is UTC, so the local times move with
// daylight saving and with each resort's time zone. GitHub usually starts scheduled runs hours
// late, so these are the earliest times data lands.

/** Keep in step with the cron lines in .github/workflows/update.yml (a test checks). Each has a backup cron after it. */
export const UPDATE_TIMES_UTC: { h: number; m: number }[] = [
  { h: 9, m: 20 },
  { h: 0, m: 20 },
];

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A scheduled run skips while the last full update is younger than this. GitHub sometimes drops
 * a scheduled run (the 09:20 run on 2026-11-02), so each slot has a backup cron; the backup
 * starts 1-4 hours after the slot's own run and skips.
 *
 * The rule is the data's age, not which slot a run was for, because GitHub starts runs very late:
 * 5-7 hours in Oct 2026, 13-22 hours from 2026-11-30. Until 2026-12-02 a run skipped when any
 * full update had landed since its slot's time. The 12-01 00:20 run started at 16:13, after
 * 09:20, so the 09:20 run (started 12-02 06:55) skipped, and the site went 25 hours stale.
 * (On 2026-11-03 the clock-based version of that rule did the same.)
 *
 * At 8 hours, no 24 hours can hold four scheduled full updates, so scheduled runs stay under
 * Open-Meteo's daily budget (2,200-2,800 calls each against DAY_LIMIT 9,500).
 */
export const MIN_HOURS_BETWEEN_UPDATES = 8;

export function updatedRecently(now: Date, lastRun: Date | null): boolean {
  return lastRun !== null && now.getTime() - lastRun.getTime() < MIN_HOURS_BETWEEN_UPDATES * 3_600_000;
}

/** "2:20am and 5:20pm MST": the update times at the resort, earliest first, on `ref`'s day. */
export function refreshCaption(tz: string, ref: Date): string {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' });
  const day = ref.toISOString().slice(0, 10);
  const local = UPDATE_TIMES_UTC.map(({ h, m }) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(`${day}T${pad(h)}:${pad(m)}:00Z`)).map((x) => [x.type, x.value]));
    const pm = p.dayPeriod === 'PM';
    return { minutes: ((Number(p.hour) % 12) + (pm ? 12 : 0)) * 60 + Number(p.minute), text: `${p.hour}:${p.minute}${pm ? 'pm' : 'am'}`, zone: p.timeZoneName };
  }).sort((a, b) => a.minutes - b.minutes);
  return `${local.map((t) => t.text).join(' and ')} ${local[0].zone}`;
}
