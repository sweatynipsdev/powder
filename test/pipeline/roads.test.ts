// The Caltrans logic the update job and the app share, and which notice belongs to which road.

import { describe, expect, it } from 'vitest';
import { type CaltransSegmentConfig, loadConfig } from '../../pipeline/config';
import { noticeApplies } from '../../pipeline/sources/caltrans';
import { applyLive, conditions, type LiveDistrict, liveDistricts, noticeDisagrees, parseCc, parseLcs } from '../../shared/roads';
import type { RoadSegment, RoadsData } from '../../shared/types';

const segments = loadConfig().resorts.flatMap((r) => r.roads.filter((s): s is CaltransSegmentConfig => s.provider === 'caltrans'));
const seg = (label: string) => {
  const s = segments.find((x) => x.label.startsWith(label));
  if (!s) throw new Error(`no segment ${label}`);
  return s;
};

const AT = new Date('2026-12-29T02:00:00Z');
const box: [number, number, number, number] = [37, -119, 38, -118];
const station = (status: string, over: Partial<ReturnType<typeof parseCc>[number]> = {}) => ({
  ...parseCc({ data: [{ cc: { inService: 'true', location: { locationName: 'Tom_s Place', latitude: '37.5', longitude: '-118.6', route: 'US-395', direction: 'North' }, statusData: { status, statusDescription: `${status} text` } } }] })[0],
  ...over,
});
const closure = (start: string | null, end: string | null = null) => ({ route: 'US-395', lat: 37.5, lon: -118.6, description: 'Northbound A to B: full closure', start, end });
const published = (over: Partial<RoadSegment> = {}): RoadsData => ({
  segments: [
    { label: 'x', route: 'US-395', status: 'clear', restriction: null, stations: 3, worst: null, closures: [], notes: ['A notice'], live: { district: 9, routes: ['US-395'], bbox: box }, ...over },
  ],
  worst: 'clear',
  textAsOf: 'Monday 8:00 AM',
  agencies: ['Caltrans'],
});
const reading = (over: Partial<LiveDistrict> = {}): Record<number, LiveDistrict> => ({ 9: { stations: [station('R-2')], closures: [], at: AT.getTime(), ...over } });

describe('written notices', () => {
  // Real Caltrans statements from 2026-12-28.
  const PAST_203 = 'Chains or snow tires are required from 8 mi north of the Jct of SR 203 to the south Jct of SR 158 (Mono Co)';

  it("keeps a notice for the road past Mammoth off the drive to Mammoth, and on June Lake's", () => {
    expect(noticeApplies(PAST_203, seg('US-395 Bishop'))).toBe(false);
    expect(noticeApplies(PAST_203, seg('US-395 Mammoth'))).toBe(true);
  });

  it("keeps Bridgeport's notices off June Lake's road, though both are in Mono County", () => {
    const june = seg('US-395 Mammoth');
    expect(noticeApplies('Chains or snow tires are required from the Bridgeport to 3 mi north of Bridgeport (Mono Co)', june)).toBe(false);
    expect(noticeApplies('Chains or snow tires are required from north side of Bridgeport to 26 mi south of the Nevada State Line (Mono Co)', june)).toBe(false);
    expect(noticeApplies('Chains or snow tires are required from the south Jct of SR 158 to Bridgeport (Mono Co)', june)).toBe(true);
  });

  it('keeps a notice that starts on the drive, even when it ends past it', () => {
    expect(noticeApplies('Chains are required from Toms Place to 8 mi north of the Jct of SR 203 (Mono Co)', seg('US-395 Bishop'))).toBe(true);
    expect(noticeApplies('A high wind advisory is in effect from Bishop to the Nevada State Line - Travel is not recommended for campers', seg('US-395 Bishop'))).toBe(true);
    expect(noticeApplies('Chains or snow tires are required from Bishop to the Jct of SR 203 (Mono Co)', seg('US-395 Bishop'))).toBe(true);
  });

  it('leaves winter pass closures beyond a resort off its drive', () => {
    const ebbetts = 'Is closed from the Mt Reba Turnoff to 7.2 mi west of the Jct of SR 89 /Ebbetts Pass/ (Alpine Co) - For the winter - Motorists are advised to use an alternate route';
    const sonora = 'Is closed from 6 mi east of Strawberry to 5.3 mi west of the Jct of US 395 /Sonora Pass/ (Tuolumne,Mono Co) - For the Winter - Motorists are advised to use an alternate route';
    expect(noticeApplies(ebbetts, seg('SR-4 Arnold'))).toBe(false);
    expect(noticeApplies('Is closed from Arnold to the Mt Reba Turnoff (Alpine Co) - Due to snow', seg('SR-4 Arnold'))).toBe(true);
    expect(noticeApplies(sonora, seg('SR-108 Long Barn'))).toBe(false);
    expect(noticeApplies('Is closed from Long Barn to Strawberry (Tuolumne Co) - Due to an accident', seg('SR-108 Long Barn'))).toBe(true);
  });

  it('flags a clear road whose own notice still asks for chains', () => {
    expect(noticeDisagrees(published({ notes: [PAST_203] }).segments[0])).toBe(true);
    expect(noticeDisagrees(published({ notes: ['1-way controlled traffic at various locations'] }).segments[0])).toBe(false);
    expect(noticeDisagrees(published({ notes: [PAST_203], status: 'R-1' }).segments[0])).toBe(false);
  });
});

describe('conditions', () => {
  const where = { district: 9, routes: ['US-395'], bbox: box };

  it('skips gates past the resort, but not the road to it', () => {
    const gate = station('ROAD CLOSED', { name: 'MOUNT REBA ROAD - EBBETTS PASS (East)' });
    expect(conditions(where, [station('R-0'), gate], [], AT).status).toBe('closed');
    expect(conditions({ ...where, ignore: ['Ebbetts Pass'] }, [station('R-0'), gate], [], AT).status).toBe('clear');
    expect(conditions({ ...where, ignore: ['Ebbetts Pass'] }, [station('ROAD CLOSED'), gate], [], AT).status).toBe('closed');
  });

  it('is unknown with no stations, never clear', () => {
    expect(conditions(where, [], [], AT).status).toBe('unknown');
  });

  it('lists a closure that has not started without calling the road closed', () => {
    const later = conditions(where, [station('R-0')], [closure('2026-12-29T06:00:00Z')], AT);
    expect(later.status).toBe('clear');
    expect(later.closures).toHaveLength(1);
    expect(conditions(where, [station('R-0')], [closure('2026-12-29T01:00:00Z')], AT).status).toBe('closed');
  });
});

describe('live roads on the phone', () => {
  it('replaces the status and keeps the written notices', () => {
    const out = applyLive(published(), reading(), AT);
    expect(out.worst).toBe('R-2');
    expect(out.segments[0]).toMatchObject({ status: 'R-2', stations: 1, notes: ['A notice'] });
    expect(out.textAsOf).toBe('Monday 8:00 AM');
  });

  it('leaves data without a location, such as WSDOT and older files, as published', () => {
    const old = published({ live: undefined, status: 'advisory' });
    expect(liveDistricts(old)).toEqual([]);
    expect(applyLive(old, reading(), AT).segments[0].status).toBe('advisory');
    expect(liveDistricts(null)).toEqual([]);
  });

  it('leaves a district that could not be read as published', () => {
    expect(applyLive(published({ status: 'R-1' }), {}, AT)).toMatchObject({ worst: 'R-1' });
  });

  it('keeps published closures when only the closure feed failed, until they end', () => {
    const c = { description: 'full closure', start: '2026-12-29T01:00:00Z' };
    const clear = reading({ stations: [station('R-0')], closures: null });
    expect(applyLive(published({ status: 'closed', closures: [{ ...c, end: null }] }), clear, AT).worst).toBe('closed');
    expect(applyLive(published({ status: 'closed', closures: [{ ...c, end: '2026-12-29T01:30:00Z' }] }), clear, AT)).toMatchObject({ worst: 'clear' });
    // With a good closure feed, a closure that has gone is gone.
    expect(applyLive(published({ status: 'closed', closures: [{ ...c, end: null }] }), reading({ stations: [station('R-0')] }), AT).worst).toBe('clear');
  });

  it('rejects a feed that is not the expected shape instead of reading it as all clear', () => {
    expect(() => parseCc({} as never)).toThrow();
    expect(() => parseLcs({} as never, AT)).toThrow();
  });
});
