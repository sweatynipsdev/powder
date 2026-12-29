// Says which data is missing or old, in words, with what matters for safety first.

import type { SourceKey, SourceStatus } from '../../shared/types';

/** Most important first. */
const NAMES: [SourceKey, string][] = [
  ['alerts', 'Weather alerts'],
  ['avalanche', 'Avalanche forecast'],
  ['roads', 'Road report'],
  ['forecast', 'Snow forecast'],
  ['nws', 'NWS forecast'],
  ['report', 'Resort report'],
  ['snowpack', 'Snow station'],
  ['afd', 'NWS discussion'],
  ['cpc', 'Long-range outlook'],
  ['expert', 'Local expert'],
];

type Statuses = Partial<Record<SourceKey, SourceStatus>> | null | undefined;

function age(iso: string, now: number): string {
  const h = Math.max(1, Math.round((now - Date.parse(iso)) / 3_600_000));
  return h < 36 ? `${h}h old` : `${Math.round(h / 24)} days old`;
}

export function sourceIssues(statuses: Statuses, now: number, skip: SourceKey[] = []): { key: SourceKey; text: string }[] {
  return NAMES.flatMap(([key, name]) => {
    const s = statuses?.[key];
    if (!s || s.ok || skip.includes(key)) return [];
    return [{ key, text: s.stale && s.fetchedAt ? `${name} ${age(s.fetchedAt, now)}` : `${name} unavailable` }];
  });
}

/** Alerts didn't arrive, so an empty alerts list doesn't mean there are none. */
export const alertsMissing = (statuses: Statuses): boolean => !!statuses?.alerts && !statuses.alerts.ok;
