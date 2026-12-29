// Caltrans road logic shared by the update job and the app. The job uses it twice a day; the
// app uses it on the phone, because Caltrans lets any web page read its chain-control and
// closure feeds. That keeps the road status current without a full update.

import type { CaltransLive, RoadSegment, RoadStatus, RoadsData } from './types';

/** How bad a road status is, for every agency. */
export const SEVERITY: RoadStatus[] = ['unknown', 'clear', 'advisory', 'R-1', 'R-2', 'R-3', 'closed'];

export const worse = (a: RoadStatus, b: RoadStatus): RoadStatus => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a);

const CWWP2 = 'https://cwwp2.dot.ca.gov/data';
const dd = (d: number) => String(d).padStart(2, '0');

export const ccUrl = (district: number) => `${CWWP2}/d${district}/cc/ccStatusD${dd(district)}.json`;
export const lcsUrl = (district: number) => `${CWWP2}/d${district}/lcs/lcsStatusD${dd(district)}.json`;

/** Show closures that start within this many hours. */
const UPCOMING_CLOSURE_HOURS = 12;

export function normalizeChainStatus(status: string, description = ''): RoadStatus {
  const s = `${status} ${description}`.toUpperCase();
  if (s.includes('CLOSED')) return 'closed';
  const m = status.toUpperCase().match(/R-?([0-3])/);
  if (!m) return 'unknown';
  return m[1] === '0' ? 'clear' : (`R-${m[1]}` as RoadStatus);
}

function inBox(lat: number, lon: number, [s, w, n, e]: CaltransLive['bbox']): boolean {
  return lat >= s && lat <= n && lon >= w && lon <= e;
}

// --- chain controls ----------------------------------------------------------

export interface CcFeed {
  data: {
    cc: {
      inService: string;
      location: { locationName: string; latitude: string; longitude: string; route: string; direction: string };
      statusData: {
        status: string;
        statusDescription: string;
        statusTimestamp?: { statusDate?: string; statusTime?: string };
      };
    };
  }[];
}

export interface ChainStation {
  name: string;
  route: string;
  lat: number;
  lon: number;
  status: RoadStatus;
  rawStatus: string;
  description: string;
  since: string | null;
}

export function parseCc(json: CcFeed): ChainStation[] {
  if (!Array.isArray(json?.data)) throw new Error('unexpected chain-control feed');
  return json.data
    .map(({ cc }) => cc)
    .filter((cc) => cc.inService !== 'false')
    .map((cc) => {
      const ts = cc.statusData.statusTimestamp;
      return {
        name: `${cc.location.locationName.replace(/[\s_]+$/g, '').replace(/(\s_)+/g, '').trim()} (${cc.location.direction})`,
        route: cc.location.route,
        lat: Number(cc.location.latitude),
        lon: Number(cc.location.longitude),
        status: normalizeChainStatus(cc.statusData.status, cc.statusData.statusDescription),
        rawStatus: cc.statusData.status,
        description: cc.statusData.statusDescription,
        since: ts?.statusDate ? `${ts.statusDate}T${(ts.statusTime ?? '00:00').slice(0, 5)}` : null,
      };
    });
}

// --- closures ------------------------------------------------------------------

export interface LcsFeed {
  data: {
    lcs: {
      location: {
        travelFlowDirection: string;
        begin: { beginLocationName: string; beginLatitude: string; beginLongitude: string; beginRoute: string };
        end: { endLocationName: string };
      };
      closure: {
        facility: string;
        typeOfClosure: string;
        typeOfWork: string;
        closureTimestamp: { closureStartEpoch: string; closureEndEpoch: string; isClosureEndIndefinite: string };
        code1097: { isCode1097: string };
      };
    };
  }[];
}

export interface Closure {
  route: string;
  lat: number;
  lon: number;
  description: string;
  start: string | null;
  end: string | null;
}

const epochIso = (s: string) => (s && Number(s) > 0 ? new Date(Number(s) * 1000).toISOString() : null);

export function parseLcs(json: LcsFeed, at: Date): Closure[] {
  if (!Array.isArray(json?.data)) throw new Error('unexpected lane-closure feed');
  const t = at.getTime() / 1000;
  return json.data
    .map(({ lcs }) => lcs)
    .filter((c) => c.closure.facility === 'Mainline' && c.closure.typeOfClosure === 'Full')
    .filter((c) => {
      const start = Number(c.closure.closureTimestamp.closureStartEpoch);
      const end = Number(c.closure.closureTimestamp.closureEndEpoch);
      const indefinite = c.closure.closureTimestamp.isClosureEndIndefinite === 'true';
      const inPlace = c.closure.code1097.isCode1097 === 'true';
      return (inPlace || start <= t + UPCOMING_CLOSURE_HOURS * 3600) && (indefinite || !end || end >= t);
    })
    .map((c) => {
      const l = c.location;
      return {
        route: l.begin.beginRoute,
        lat: Number(l.begin.beginLatitude),
        lon: Number(l.begin.beginLongitude),
        description: `${l.travelFlowDirection}bound ${l.begin.beginLocationName} to ${l.end.endLocationName}: full closure (${c.closure.typeOfWork})`,
        start: epochIso(c.closure.closureTimestamp.closureStartEpoch),
        end: c.closure.closureTimestamp.isClosureEndIndefinite === 'true' ? null : epochIso(c.closure.closureTimestamp.closureEndEpoch),
      };
    });
}

// --- one stretch of road ---------------------------------------------------------

type Conditions = Pick<RoadSegment, 'status' | 'stations' | 'worst' | 'closures'>;

const started = (c: { start: string | null }, at: Date) => !c.start || Date.parse(c.start) <= at.getTime();

/** What the stations and closures inside a segment's box say about it. */
export function conditions(where: CaltransLive, stations: ChainStation[], closures: Closure[], at: Date): Conditions {
  const routes = new Set(where.routes);
  const ignored = (name: string) => (where.ignore ?? []).some((x) => name.toLowerCase().includes(x.toLowerCase()));
  const matched = stations.filter((s) => routes.has(s.route) && inBox(s.lat, s.lon, where.bbox) && !ignored(s.name));
  let status: RoadStatus = matched.length ? 'clear' : 'unknown';
  let worst: ChainStation | null = null;
  for (const s of matched) {
    if (SEVERITY.indexOf(s.status) > SEVERITY.indexOf(status)) {
      status = s.status;
      worst = s;
    }
  }
  const mine = closures.filter((c) => routes.has(c.route) && inBox(c.lat, c.lon, where.bbox));
  if (mine.some((c) => started(c, at))) status = 'closed';
  return {
    status,
    stations: matched.length,
    worst: worst && { name: worst.name, status: worst.rawStatus, description: worst.description, since: worst.since },
    closures: mine.map(({ description, start, end }) => ({ description, start, end })),
  };
}

// --- on the phone ------------------------------------------------------------------

/** One Caltrans district as just read. `closures` is null when only that feed failed. */
export interface LiveDistrict {
  stations: ChainStation[];
  closures: Closure[] | null;
  /** When it was read (epoch ms). */
  at: number;
}

export const liveDistricts = (roads: RoadsData | null | undefined): number[] => [
  ...new Set((roads?.segments ?? []).flatMap((s) => (s.live ? [s.live.district] : []))),
];

/** The published roads with every segment we have a live reading for brought up to date. Notices stay as published. */
export function applyLive(roads: RoadsData, live: Record<number, LiveDistrict>, at: Date): RoadsData {
  const segments = roads.segments.map((s) => {
    const d = s.live && live[s.live.district];
    if (!s.live || !d) return s;
    const c = conditions(s.live, d.stations, d.closures ?? [], at);
    // Only the closure feed failed: keep the closures from the last update instead of dropping them.
    if (d.closures === null && s.closures.length) {
      const open = s.closures.filter((x) => !x.end || Date.parse(x.end) >= at.getTime());
      return { ...s, ...c, closures: open, status: open.some((x) => started(x, at)) ? ('closed' as const) : c.status };
    }
    return { ...s, ...c };
  });
  return { ...roads, segments, worst: segments.reduce<RoadStatus>((w, s) => worse(w, s.status), 'unknown') };
}

const CHAIN_NOTICE = /\b(chains|snow tires)\b.*\brequired\b/i;

/** The stations say no chain controls, but a written notice for this stretch says otherwise. */
export const noticeDisagrees = (s: RoadSegment): boolean => s.status === 'clear' && s.notes.some((n) => CHAIN_NOTICE.test(n));
