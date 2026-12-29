// Finds the present in an hourly forecast that may have been published many hours ago.

import type { HourlyData } from '../../shared/types';

/** Wall-clock time in `tz` as "YYYY-MM-DDTHH:MM", the format hourly times use. */
export function wallClock(at: Date, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The hourly forecast from the hour in progress on. Each stamp is the end of its hour. Null once every hour has passed. */
export function hoursFromNow(h: HourlyData, tz: string, at: Date): HourlyData | null {
  const now = wallClock(at, tz);
  const i = h.time.findIndex((t) => t >= now);
  if (i < 0) return null;
  if (i === 0) return h;
  const cut = <T>(v: T): T => (Array.isArray(v) ? (v.slice(i) as T) : v && typeof v === 'object' ? (Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) as T) : v);
  return cut(h);
}
