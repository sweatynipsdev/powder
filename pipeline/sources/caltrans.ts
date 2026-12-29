// Caltrans road conditions for the drive: chain controls (CWWP2 cc feed), full mainline
// closures (CWWP2 lcs feed) and the highway-conditions text from roads.dot.ca.gov. The feeds
// are read by shared/roads.ts, which the app also uses to refresh them on the phone. The text
// page can't be read from a web page, so notices only change with a full update.

import { ccUrl, type CcFeed, type ChainStation, type Closure, conditions, type LcsFeed, lcsUrl, parseCc, parseLcs } from '../../shared/roads';
import type { RoadSegment } from '../../shared/types';
import type { CaltransSegmentConfig } from '../config';
import { now } from '../clock';
import { fetchJson, fetchText } from '../http';
import { decodeEntities } from './text';

export { ccUrl, lcsUrl, normalizeChainStatus, parseCc, parseLcs } from '../../shared/roads';

export const roadsTextUrl = (numbers: string[]) => `https://roads.dot.ca.gov/roadscell.php?roadnumber=${numbers.join(',')}`;

// --- highway conditions text -----------------------------------------------------

export interface RoadsText {
  asOf: string | null;
  /** "I 80" → statements. */
  routes: Map<string, { area: string | null; text: string }[]>;
}

const NO_RESTRICTIONS = /no traffic restrictions are reported/i;

export function parseRoadsText(html: string): RoadsText {
  const asOf = html.match(/latest reported as of ([^<.]+(?:\.\d+)?[^<]*?)\.?<\/em>/i)?.[1]?.trim() ?? null;
  const routes = new Map<string, { area: string | null; text: string }[]>();
  for (const block of html.split(/<h3>/i).slice(1)) {
    const name = decodeEntities(block.slice(0, block.indexOf('</h3>'))).trim();
    const statements: { area: string | null; text: string }[] = [];
    let area: string | null = null;
    for (const [, p] of block.matchAll(/<p>([\s\S]*?)<\/p>/gi)) {
      const header = p.match(/<strong>\s*\[([^\]]+)\]\s*<\/strong>/i);
      if (header) area = header[1].trim();
      const text = decodeEntities(p.replace(/<strong>[\s\S]*?<\/strong>/gi, '').replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (text) statements.push({ area, text });
    }
    routes.set(name, statements);
  }
  return { asOf, routes };
}

// --- assembly ----------------------------------------------------------------------

/** "Chains are required from A to B - For the winter" → [A, B]; a notice about one place → the whole notice. */
function noticeEnds(text: string): string[] {
  const m = text.match(/\bfrom (.+?) to (.+?)(?: - |$)/i);
  return m ? [m[1], m[2]] : [text];
}

/**
 * Whether a notice belongs to this segment. Caltrans lists notices per highway, so one that names
 * a segment's end can be about the road past it ("from 8 mi north of the Jct of SR 203"). It's
 * dropped only when both of its ends are past the segment; when in doubt, it's shown.
 */
export function noticeApplies(text: string, seg: Pick<CaltransSegmentConfig, 'textMatch' | 'textBeyond'>): boolean {
  const has = (s: string, words: string[]) => words.some((w) => s.toLowerCase().includes(w.toLowerCase()));
  if (seg.textMatch.length && !has(text, seg.textMatch)) return false;
  return !noticeEnds(text).every((end) => has(end, seg.textBeyond));
}

export function buildSegment(
  seg: CaltransSegmentConfig,
  stations: ChainStation[],
  closures: Closure[],
  text: RoadsText | null,
): RoadSegment {
  const live = {
    district: seg.district,
    routes: [seg.route, ...seg.aliases],
    bbox: seg.bbox,
    ...(seg.ignoreStations.length && { ignore: seg.ignoreStations }),
  };
  const notes = (text?.routes.get(seg.textRoute) ?? [])
    .filter((s) => !NO_RESTRICTIONS.test(s.text) && noticeApplies(s.text, seg))
    .map((s) => s.text)
    .slice(0, 4);

  return {
    label: seg.label,
    route: seg.route,
    // "Chains R-2" is already Caltrans's own wording.
    restriction: null,
    ...conditions(live, stations, closures, now()),
    notes,
    live,
  };
}

async function settle<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export async function fetchCaltrans(segs: CaltransSegmentConfig[]): Promise<{ segments: RoadSegment[]; textAsOf: string | null }> {
  const districts = [...new Set(segs.map((s) => s.district))];
  const textRoutes = [...new Set(segs.map((s) => s.textRoute.replace(/^\D+/, '')))];
  const [cc, lcs, text] = await Promise.all([
    Promise.all(districts.map((d) => fetchJson<CcFeed>(ccUrl(d)).then(parseCc))),
    // Closures and text are supplementary; the chain-control feed is the source of truth.
    settle(Promise.all(districts.map((d) => fetchJson<LcsFeed>(lcsUrl(d)).then((j) => parseLcs(j, now()))))),
    settle(fetchText(roadsTextUrl(textRoutes)).then(parseRoadsText)),
  ]);
  const stations = cc.flat();
  const closures = lcs?.flat() ?? [];
  return { segments: segs.map((seg) => buildSegment(seg, stations, closures, text)), textAsOf: text?.asOf ?? null };
}
