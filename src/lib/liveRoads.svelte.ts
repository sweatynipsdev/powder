// Current chain controls and closures, read on the phone straight from Caltrans. Only screens
// that show roads ask for them: a district is 0.2-0.5 MB, so it's kept for a few minutes.

import { applyLive, ccUrl, liveDistricts, type LiveDistrict, lcsUrl, parseCc, parseLcs } from '../../shared/roads';
import type { RoadsData, RoadStatus } from '../../shared/types';

const FRESH_MS = 5 * 60_000;
/** After a failure, wait this long before trying again on our own. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 20_000;

class LiveRoads {
  districts = $state.raw<Record<number, LiveDistrict>>({});
  /** When each district last failed (epoch ms); cleared by a good read. */
  failed = $state.raw<Record<number, number>>({});
  loading = $state.raw<number[]>([]);
}
export const live = new LiveRoads();

async function getJson(url: string) {
  const res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function load(d: number): Promise<void> {
  live.loading = [...live.loading, d];
  try {
    const at = Date.now();
    // Chain controls are what matters; without the closure feed, the last update's closures stay.
    const [stations, closures] = await Promise.all([
      getJson(ccUrl(d)).then(parseCc),
      getJson(lcsUrl(d))
        .then((j) => parseLcs(j, new Date(at)))
        .catch(() => null),
    ]);
    if (!stations.length) throw new Error('no chain-control stations');
    live.districts = { ...live.districts, [d]: { stations, closures, at } };
    const { [d]: _, ...rest } = live.failed;
    live.failed = rest;
  } catch {
    live.failed = { ...live.failed, [d]: Date.now() };
  } finally {
    live.loading = live.loading.filter((x) => x !== d);
  }
}

/** Reads these districts unless they're recent, already loading, or just failed (`force` skips that wait). */
export function ensureLive(districts: number[], force = false): void {
  if (!navigator.onLine || document.visibilityState !== 'visible') return;
  const now = Date.now();
  for (const d of districts) {
    if (live.loading.includes(d) || now - (live.districts[d]?.at ?? 0) < FRESH_MS) continue;
    if (!force && now - (live.failed[d] ?? 0) < RETRY_MS) continue;
    void load(d);
  }
}

/** How long a reading still counts as live once it can't be renewed. */
const LIVE_MS = 30 * 60_000;

/** The districts read recently enough to stand in for the published data. */
export function current(now: number): Record<number, LiveDistrict> {
  return Object.fromEntries(Object.entries(live.districts).filter(([, x]) => now - x.at < LIVE_MS));
}

/** The drive's worst status right now, when every Caltrans stretch has a live reading; otherwise null. */
export function liveWorst(roads: RoadsData | null | undefined, now: number): RoadStatus | null {
  const need = liveDistricts(roads);
  const have = current(now);
  return roads && need.length && need.every((d) => have[d]) ? applyLive(roads, have, new Date(now)).worst : null;
}
