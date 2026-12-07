// Open-Meteo's free daily and hourly budget, checked across runs from logs/openmeteo.csv.
// Shared by the workflow's push guard (scripts/omBudget.ts) and the app's Refresh button,
// so both make the same call. No Node imports: the app bundles this.

/** Retries added 15% on the 2026-10-23 21:49 run (178 of 1,311). */
export const RETRY_MARGIN = 1.15;
/** Under the free 10,000/day and 5,000/hour, with room for a run that retries more than usual. */
export const DAY_LIMIT = 9_500;
export const HOUR_LIMIT = 4_900;
/**
 * One resort's two Open-Meteo requests (DET_WEIGHT + ENS_WEIGHT in pipeline/sources/openMeteo.ts,
 * which the app can't import). A test keeps the two equal.
 */
export const OM_WEIGHT_PER_RESORT = 53.94;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface OmLogRow {
  at: Date;
  trigger: string;
  weight: number;
}

export function parseOmLog(csv: string): OmLogRow[] {
  return csv
    .split('\n')
    .map((line) => line.trim().split(','))
    .filter((f) => f.length === 3)
    .map(([ts, trigger, w]) => ({ at: new Date(ts), trigger, weight: Number(w) }))
    .filter((r) => !Number.isNaN(r.at.getTime()) && Number.isFinite(r.weight));
}

/**
 * Whether a full run now would push the last 24 hours or 60 minutes over budget. `runWeight`
 * is the run's weight before retries (resorts × per-resort weight).
 */
export function budgetCheck(rows: OmLogRow[], now: Date, runWeight: number): { day: number; hour: number; estimate: number; defer: boolean } {
  const since = (ms: number) => rows.filter((r) => now.getTime() - r.at.getTime() < ms).reduce((s, r) => s + r.weight, 0);
  const day = since(DAY_MS);
  const hour = since(HOUR_MS);
  const estimate = Math.round(runWeight * RETRY_MARGIN);
  return { day, hour, estimate, defer: day + estimate > DAY_LIMIT || hour + estimate > HOUR_LIMIT };
}

/**
 * The earliest moment from `now` on when a full run wouldn't defer. Totals only fall as rows
 * age out, so it's `now` or the moment some row leaves the hour or the 24-hour window.
 */
export function nextRefreshAt(rows: OmLogRow[], now: Date, runWeight: number): Date {
  const exits = rows.flatMap((r) => [r.at.getTime() + HOUR_MS, r.at.getTime() + DAY_MS]).filter((t) => t > now.getTime());
  const candidates = [now.getTime(), ...exits.sort((a, b) => a - b)];
  const t = candidates.find((c) => !budgetCheck(rows, new Date(c), runWeight).defer) ?? candidates[candidates.length - 1];
  return new Date(t);
}
