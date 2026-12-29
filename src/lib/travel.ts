// A travel warning for a recommended ski day. The AI that picks the day isn't shown weather
// alerts, so this comes straight from them.

import type { ResortSummary } from '../../shared/types';
import { periodTime } from './display';

type SummaryAlert = ResortSummary['alerts'][number];

const STORM = /(winter storm|blizzard|ice storm|snow squall|lake effect snow).*(warning|watch)/i;

const dayBefore = (ymd: string) => new Date(Date.parse(`${ymd}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

const covers = (a: SummaryAlert, day: string) => (!a.onset || a.onset.slice(0, 10) <= day) && (!a.ends || a.ends.slice(0, 10) >= dayBefore(day));

/** For a ski day (YYYY-MM-DD): the winter alert in force that day or the day before, when you'd drive up. */
export function travelWarning(alerts: SummaryAlert[], day: string, missing: boolean): string | null {
  const now = alerts.filter((a) => a.winter && covers(a, day));
  const a = now.find((x) => STORM.test(x.event)) ?? now[0];
  if (a) {
    const until = a.ends ? ` until ${periodTime(a.ends)}` : '';
    return `${a.event}${until}. ${STORM.test(a.event) ? 'You may not be able to get there.' : 'Check the roads before you go.'}`;
  }
  return missing ? "Weather alerts didn't load. Check for storm warnings before you go." : null;
}
