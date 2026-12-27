// Derived facts shared by the pipeline summary, the written brief and the app, so all three
// say the same thing about whether a resort is open and how much snow just fell.

import type { DaySnow, Last24, ReportData, ResortStatus, SnowpackData } from './types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso: string) => {
  const [, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
};

/** A report older than this means the resort is closed (off-season), not just slow to update. */
export const CLOSED_AFTER_DAYS = 14;

/** Today's date (YYYY-MM-DD) at the resort. */
export function localDate(now: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Before the morning of opening day, in the resort's own time zone. */
export const beforeOpening = (openingDate: string | undefined, now: Date, tz: string): boolean =>
  !!openingDate && localDate(now, tz) < openingDate;

export interface StatusOptions {
  openingDate?: string;
  /** The resort's own time zone: opening day starts at its midnight. */
  tz: string;
  /** The resort has a report feed (configured), even if this run couldn't read it. */
  hasFeed?: boolean;
}

/**
 * What zero lifts running means on a current report. Lifts stop every night and in storms, so
 * the count alone can't say a resort hasn't opened. The feed's own Open/Closed isn't enough
 * either: some say Open before the season, so it only counts with snow on the ground.
 */
export function liftsStopped(report: ReportData): 'in-season' | 'closed' | 'not-open' {
  if (!report.baseDepthIn) return 'not-open';
  if (/^open/i.test(report.operatingStatus ?? '')) return 'in-season';
  return /^closed/i.test(report.operatingStatus ?? '') ? 'closed' : 'not-open';
}

export function resortOpenStatus(report: ReportData | null | undefined, now: Date, opts: StatusOptions): ResortStatus {
  const open = report?.fresh && report.liftsOpen;
  // Before the scheduled opening day, say so (unless lifts are already turning).
  if (!open && opts.openingDate && beforeOpening(opts.openingDate, now, opts.tz))
    return { state: 'not-open', text: `Opening ${shortDate(opts.openingDate)}` };
  if (!report)
    return opts.hasFeed
      ? { state: 'unknown', text: 'Lift report unavailable' }
      : // No snow-report feed: we can't tell if lifts are turning, so say where to look.
        { state: 'unknown', text: 'Lift status on resort site' };
  if (!report.fresh) {
    if (!report.updatedAt) return { state: 'unknown', text: 'No current report' };
    const days = Math.floor((now.getTime() - Date.parse(report.updatedAt)) / 86_400_000);
    return days > CLOSED_AFTER_DAYS
      ? { state: 'closed', text: `Closed · last report ${shortDate(report.updatedAt)}` }
      : { state: 'unknown', text: `Report ${days} days old` };
  }
  if (!report.liftsTotal) return { state: 'unknown', text: report.operatingStatus ?? 'Status unknown' };
  if (report.liftsOpen) return { state: 'open', text: `Open · ${report.liftsOpen}/${report.liftsTotal} lifts` };
  const stopped = liftsStopped(report);
  if (stopped === 'in-season') return { state: 'open', text: `Open for the season · 0/${report.liftsTotal} lifts` };
  if (stopped === 'closed') return { state: 'closed', text: `Closed · 0/${report.liftsTotal} lifts` };
  return { state: 'not-open', text: 'Not open yet' };
}

/**
 * Snow stations (SNOTEL, CDEC) keep local standard time all year, so a time with no offset
 * from one gets the zone's standard (January) offset: -08:00 in California, -07:00 in Utah.
 */
export function stationTimeIso(local: string, tz: string): string {
  if (local.length > 16) return local;
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(new Date(Date.UTC(2026, 0, 15)))
    .find((p) => p.type === 'timeZoneName')!.value; // "GMT-07:00", or "GMT" for UTC
  return `${local}:00${zone.replace('GMT', '') || '+00:00'}`;
}

export function last24(report: ReportData | null | undefined, snowpack: SnowpackData | null | undefined): Last24 {
  if (report?.fresh && report.h24 !== null) return { inches: report.h24, source: 'reported', at: report.updatedAt };
  if (snowpack?.newSnow?.h24 !== null && snowpack?.newSnow?.h24 !== undefined)
    return { inches: snowpack.newSnow.h24, source: 'estimated', at: snowpack.observedAt };
  const gain = snowpack?.change.h24.depthIn;
  if (gain !== null && gain !== undefined) return { inches: Math.max(0, gain), source: 'estimated', at: snowpack!.observedAt };
  return { inches: null, source: null, at: null };
}

/** New snow at a station over 24h or 7 days. A depth loss is settling or melt, not snowfall, so it counts as 0. */
export function stationNewSnow(snowpack: SnowpackData, span: 'h24' | 'd7'): number | null {
  const v = snowpack.newSnow?.[span] ?? snowpack.change[span].depthIn ?? snowpack.change[span].sweIn;
  return v === null ? null : Math.max(0, v);
}

/** A day's new snow and where it came from, for the days before today. */
export interface PrevDay {
  date: string;
  inches: number | null;
  source: Last24['source'];
}

/** Calendar arithmetic on "YYYY-MM-DD" strings. */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * New snow on each of the `days` days before `today`, oldest first, each the 24h ending that
 * morning, as "Last 24 Hours" is for today: the resort's own report when there is one, else the
 * station's estimate, else nothing.
 */
export function prevDaysSnow(reported: DaySnow[] | undefined, snowpack: SnowpackData | null | undefined, today: string, days = 5): PrevDay[] {
  const report = new Map((reported ?? []).map((d) => [d.date, d.inches]));
  const station = stationMorningSnow(snowpack);
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(today, i - days);
    const r = report.get(date);
    if (r !== undefined) return { date, inches: r, source: 'reported' };
    const s = station.get(date);
    return s === undefined || s === null ? { date, inches: null, source: null } : { date, inches: s, source: 'estimated' };
  });
}

/**
 * A station's new snow for the 24h ending each morning. CoCoRaHS observers measure each morning,
 * so their days already end then. An hourly station uses the gain in its ~7am depth; without one
 * (data built before 2026-11-04, or no reading near 7am), the previous calendar day's gain.
 */
function stationMorningSnow(snowpack: SnowpackData | null | undefined): Map<string, number | null> {
  const daily = stationDailySnow(snowpack);
  if (!snowpack || snowpack.station.network === 'CoCoRaHS') return new Map(daily.map((d) => [d.date, d.inches]));
  const calendar = new Map(daily.map((d) => [d.date, d.inches]));
  const morning = new Map(snowpack.series.map((d) => [d.date, d.morningDepthIn ?? null]));
  return new Map(
    snowpack.series.map((d) => {
      const now = morning.get(d.date) ?? null;
      const before = morning.get(addDays(d.date, -1)) ?? null;
      return [d.date, now !== null && before !== null ? Math.max(0, now - before) : (calendar.get(addDays(d.date, -1)) ?? null)];
    }),
  );
}

/** New snow by day from a station: measured by an observer, or estimated from depth gains. */
export function stationDailySnow(snowpack: SnowpackData | null | undefined): { date: string; inches: number | null }[] {
  const s = snowpack?.series ?? [];
  return s.map((d, i) => {
    if (d.newIn !== undefined && d.newIn !== null) return { date: d.date, inches: d.newIn };
    const prev = s[i - 1]?.depthIn;
    return { date: d.date, inches: d.depthIn === null || prev === null || prev === undefined ? null : Math.max(0, d.depthIn - prev) };
  });
}
