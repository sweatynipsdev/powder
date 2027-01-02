import { describe, expect, it } from 'vitest';
import { type CaltransSegmentConfig, loadConfig, type WsdotSegmentConfig } from '../../pipeline/config';
import { parseAvalanche } from '../../pipeline/sources/avalanche';
import { buildSegment, normalizeChainStatus, parseCc, parseRoadsText } from '../../pipeline/sources/caltrans';
import { worse } from '../../pipeline/sources/roadStatus';
import { buildWsdotSegment, parseWsdot, wsdotStatus } from '../../pipeline/sources/wsdot';
import { ecccAlertsUrl, parseEcccAlerts } from '../../pipeline/sources/eccc';
import { parseAvcan } from '../../pipeline/sources/avcan';
import { kmlPoint, normalizeCategory, parseArcPoint, parseEnso, parseKml, pointInRing } from '../../pipeline/sources/cpc';
import { parseDateline, parseExpertPage } from '../../pipeline/sources/expert';
import { afdSections, fetchOffice, filterAfd, parseAfd, parseAlerts, unwrap } from '../../pipeline/sources/nws';
import { durationHours, gridToHourly, parseGrid } from '../../pipeline/sources/nwsGrid';
import { parseDeterministic, parseEnsemble } from '../../pipeline/sources/openMeteo';
import { normalizeTimestamp, num, parseMtnpowder } from '../../pipeline/sources/report';
import { cdecDate, cocorahsStation, parseAcis, parseAwdb, parseCdec } from '../../pipeline/sources/snowpack';
import { FIXTURE_DIR, fixtureJson, fixtureText, recordedAt } from '../helpers';
import { configureHttp } from '../../pipeline/http';

const config = loadConfig();
const resort = (id: string) => config.resorts.find((r) => r.id === id)!;

describe('Open-Meteo', () => {
  it('parses every deterministic model at both elevations', () => {
    const det = parseDeterministic(fixtureJson('api.open-meteo.com/v1/forecast?latitude=39.1969'));
    expect(det.models.map((m) => m.id)).toEqual(['gfs', 'ecmwf', 'icon', 'gem', 'aifs', 'hrrr', 'nam', 'nbm']);
    expect(Object.keys(det.elevs.summit)).toHaveLength(8);
    expect(det.times[0]).toMatch(/T00:00$/);
    // ICON stops around day 7; GFS runs the full 16 days.
    expect(det.models.find((m) => m.id === 'icon')!.hours).toBeLessThan(200);
    expect(det.models.find((m) => m.id === 'gfs')!.hours).toBe(det.times.length);
    // Summit is colder than base at the same hour.
    const h = 12;
    expect(det.elevs.summit.gfs!.temp[h]!).toBeLessThan(det.elevs.base.gfs!.temp[h]!);
  });

  it('parses GEFS and ECMWF ensemble members', () => {
    const ens = parseEnsemble(fixtureJson('ensemble-api.open-meteo.com/v1/ensemble?latitude=39.1969'));
    expect(ens.ensembles).toEqual([
      expect.objectContaining({ id: 'gefs', members: 31 }),
      expect.objectContaining({ id: 'ecmwf-ens', members: 51 }),
    ]);
    expect(ens.elevs.summit).toHaveLength(82);
    expect(ens.elevs.base).toHaveLength(82);
  });
});

describe('CPC', () => {
  it('normalizes categories', () => {
    expect(normalizeCategory('Above')).toBe('above');
    expect(normalizeCategory('Normal')).toBe('normal');
    expect(normalizeCategory('EC')).toBe('ec');
  });

  it('reads a map-service point query', () => {
    const r = parseArcPoint(fixtureJson(/cpc_6_10_day_outlk\/MapServer\/1\/query.*39\.1969/));
    expect(['above', 'below', 'normal', 'ec']).toContain(r.cat.cat);
    expect(r.valid).toMatch(/^[A-Z][a-z]{2} \d+–/);
  });

  it('treats "no polygon" as equal chances', () => {
    expect(parseArcPoint({ features: [] })).toEqual({ cat: { cat: 'ec', prob: null }, valid: null });
  });

  it('finds the week 3–4 category with point-in-polygon on the KML', () => {
    const pms = parseKml(fixtureText('wk34temp_latest.kml'));
    expect(pms.length).toBeGreaterThan(3);
    const r = kmlPoint(pms, 39.1969, -120.2357);
    expect(['above', 'below', 'normal', 'ec']).toContain(r.cat.cat);
    expect(r.valid).toMatch(/–/);
  });

  it('point-in-ring handles a simple square', () => {
    const sq: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]];
    expect(pointInRing(1, 1, sq)).toBe(true);
    expect(pointInRing(3, 1, sq)).toBe(false);
  });

  it('parses the ENSO advisory', () => {
    const enso = parseEnso(fixtureText('ensodisc.shtml'));
    expect(enso.status).toMatch(/El Niño|La Niña|Neutral|Watch|Advisory|Not Active/);
    expect(enso.synopsis.length).toBeGreaterThan(20);
  });
});

describe('snowpack', () => {
  it('parses SNOTEL hourly data', () => {
    const sp = parseAwdb(resort('palisades').snowpack!, fixtureJson('stationTriplets=784%3ACA%3ASNTL'));
    expect(sp.station.network).toBe('SNOTEL');
    expect(sp.observedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(sp.series.length).toBeGreaterThan(25);
    expect(sp.change.h24).toHaveProperty('sweIn');
  });

  it('pads CDEC dates', () => {
    expect(cdecDate('2026-9-23 0:00')).toBe('2026-09-23 00:00');
    expect(cdecDate('2026-10-22 23:00')).toBe('2026-10-22 23:00');
    expect(cdecDate('garbage')).toBeNull();
  });

  it('parses CDEC and drops off-season sensor garbage', () => {
    const sp = parseCdec(resort('mammoth').snowpack!, fixtureJson('cdec.water.ca.gov'));
    expect(sp.station.network).toBe('CDEC');
    // Mammoth Pass reported about −217" depth in the recording: not a real value.
    expect(sp.depthIn === null || sp.depthIn >= 0).toBe(true);
    expect(sp.series.every((d) => d.depthIn === null || d.depthIn >= 0)).toBe(true);
  });

  it("keeps each day's 7am depth beside its last one, and none when the sensor had nothing near 7am", () => {
    const row = (date: string, value: number) => ({ SENSOR_NUM: 18, date, value });
    const sp = parseCdec(resort('mammoth').snowpack!, [
      row('2026-11-1 5:00', 3), row('2026-11-1 7:00', 4), row('2026-11-1 23:00', 12),
      row('2026-11-2 0:00', 12), row('2026-11-2 7:00', -217), row('2026-11-2 22:00', 11),
    ]);
    expect(sp.series).toEqual([
      { date: '2026-11-01', depthIn: 12, sweIn: null, morningDepthIn: 4 },
      { date: '2026-11-02', depthIn: 11, sweIn: null, morningDepthIn: null },
    ]);
  });

  it('parses CoCoRaHS via ACIS, including traces and missing days', () => {
    const today = recordedAt.toISOString().slice(0, 10);
    const sp = parseAcis(resort('bigbear').snowpack!, fixtureJson('data.rcc-acis.org'), today);
    expect(sp.station.network).toBe('CoCoRaHS');
    expect(sp.newSnow).not.toBeNull();
    expect(sp.note).toMatch(/Volunteer observer/);
    const synthetic = parseAcis(
      resort('bigbear').snowpack!,
      { data: [['2026-02-16', 'T', 'M', '0.00'], ['2026-02-17', '12.0', 'M', '1.2'], ['2026-02-18', '5.0', '24', '0.5']] },
      '2026-02-18',
    );
    expect(synthetic.newSnow).toEqual({ h24: 5, h48: 17, d7: 17 });
    expect(synthetic.depthIn).toBe(24);
  });

  it('maps ACIS ids to CoCoRaHS station numbers', () => expect(cocorahsStation('US1CASR0098')).toBe('CA-SR-98'));
});

describe('NWS', () => {
  it('splits the AFD into sections and unwraps lines', () => {
    const text = '.KEY MESSAGES...\n\n* Snow tonight\n  above 7000 ft.\n\n&&\n\n.DISCUSSION...\nA cold front\nmoves in.\n\n&&\n';
    const s = afdSections(text);
    expect([...s.keys()]).toEqual(['KEY MESSAGES', 'DISCUSSION']);
    expect(unwrap(s.get('KEY MESSAGES')!)).toBe('* Snow tonight above 7000 ft.');
    const afd = parseAfd('REV', text, '2026-10-23T09:40:00Z', 'https://example');
    expect(afd.discussion).toBe('A cold front moves in.');
  });

  it('reads headings that carry their own issue time (Salt Lake City writes them that way)', () => {
    const text =
      '.KEY MESSAGES, Issued 1059 AM MDT Fri Oct 23 2026...\n\n- Showers continue Friday.\n\n&&\n\n.DISCUSSION, Issued 1059 AM MDT Fri Oct 23 2026...\nA trough pivots\ninto northern Utah.\n\n&&\n\n.SLC WATCHES/WARNINGS/ADVISORIES...\nUT...None.\n&&\n';
    expect([...afdSections(text).keys()]).toEqual(['KEY MESSAGES', 'DISCUSSION', 'SLC WATCHES/WARNINGS/ADVISORIES']);
    const afd = parseAfd('SLC', text, '2026-10-23T16:59:00Z', 'https://example');
    expect(afd.keyMessages).toBe('- Showers continue Friday.');
    expect(afd.discussion).toBe('A trough pivots into northern Utah.');
  });

  it('drops forecast-discussion sentences about other parts of the region', () => {
    const afd = {
      office: 'REV',
      issuedAt: 'x',
      url: 'u',
      keyMessages: '* Dry weekend. Showers near the Oregon border Monday.\n\n* Showers in northeast CA only.',
      discussion: 'A ridge builds over the Sierra. Breezy near Pyramid Lake. Snow returns early November.',
    };
    const out = filterAfd(afd, ['Oregon border', 'northeast CA', 'Pyramid Lake']);
    expect(out.keyMessages).toBe('* Dry weekend.');
    expect(out.discussion).toBe('A ridge builds over the Sierra. Snow returns early November.');
    expect(filterAfd(afd, [])).toBe(afd);
  });

  it('parses alerts and flags winter products', () => {
    const alerts = parseAlerts({
      features: [
        { id: 'u1', properties: { id: '1', event: 'Winter Storm Warning', headline: 'WSW', severity: 'Severe', onset: null, ends: null, expires: null, description: 'Heavy snow.\nTravel very difficult.' } },
        { id: 'u2', properties: { id: '2', event: 'Lake Wind Advisory', headline: null, severity: 'Minor', onset: null, ends: null, expires: null, description: null } },
      ],
    });
    expect(alerts.map((a) => a.winter)).toEqual([true, false]);
    expect(alerts[0].description).toBe('Heavy snow. Travel very difficult.');
    expect(alerts[1].headline).toBe('Lake Wind Advisory');
  });
});

describe('avalanche.org', () => {
  it('handles the early-season summary with no ratings', () => {
    const a = parseAvalanche('ESAC', 128, fixtureJson('center_id=ESAC'));
    expect(a.zoneName).toBe('Eastside Region');
    expect(a.overall).toBe(-1);
    expect(a.overallText).toBe('No rating yet');
  });

  it('reads in-season danger by elevation band', () => {
    const a = parseAvalanche('SAC', 2458, {
      product_type: 'forecast',
      danger: [
        { lower: 1, middle: 2, upper: 3, valid_day: 'current' },
        { lower: 2, middle: 3, upper: 3, valid_day: 'tomorrow' },
      ],
      bottom_line: '<p>Wind slabs near and above treeline.</p>',
      forecast_avalanche_problems: [{ name: 'Wind Slab' }],
      forecast_zone: [{ id: 2458, name: 'Central Sierra Nevada', url: 'https://x' }],
    });
    expect(a.current).toEqual({ upper: 3, middle: 2, lower: 1 });
    expect(a.overall).toBe(3);
    expect(a.overallText).toBe('Considerable');
    expect(a.bottomLine).toBe('Wind slabs near and above treeline.');
    expect(a.problems).toEqual(['Wind Slab']);
  });
});

describe('Caltrans', () => {
  it('maps chain-control codes', () => {
    expect(normalizeChainStatus('R-0')).toBe('clear');
    expect(normalizeChainStatus('R-2')).toBe('R-2');
    expect(normalizeChainStatus('ROAD CLOSED', 'Closed to traffic.')).toBe('closed');
    expect(worse('R-1', 'closed')).toBe('closed');
    expect(worse('R-2', 'clear')).toBe('R-2');
  });

  it('ranks "traction tires advised" between clear and R-1', () => {
    expect(worse('clear', 'advisory')).toBe('advisory');
    expect(worse('advisory', 'R-1')).toBe('R-1');
    expect(worse('advisory', 'unknown')).toBe('advisory');
  });

  it('matches stations to segments, including the mislabeled "I-40" records', () => {
    const stations = parseCc(fixtureJson('ccStatusD03.json'));
    const seg = resort('palisades').roads[0] as CaltransSegmentConfig;
    const out = buildSegment(seg, stations, [], null);
    expect(out.stations).toBeGreaterThan(20);
    expect(stations.some((s) => s.route === 'I-40')).toBe(true);
  });

  it('reports the worst station and a closure', () => {
    const seg = resort('palisades').roads[2] as CaltransSegmentConfig;
    const mk = (status: string) => ({ name: 'x', route: 'SR-89', lat: 39.2, lon: -120.2, status: normalizeChainStatus(status), rawStatus: status, description: status, since: null });
    const out = buildSegment(seg, [mk('R-0'), mk('R-2'), mk('R-1')], [], null);
    expect(out.status).toBe('R-2');
    expect(out.worst?.status).toBe('R-2');
    const closed = buildSegment(seg, [mk('R-0')], [{ route: 'SR-89', lat: 39.2, lon: -120.2, endLat: 39.2, endLon: -120.2, description: 'closed', start: null, end: null }], null);
    expect(closed.status).toBe('closed');
  });

  it('parses the highway-conditions text by route and area', () => {
    const t = parseRoadsText(fixtureText('roads.dot.ca.gov'));
    expect(t.asOf).toMatch(/2026/);
    expect(t.routes.size).toBeGreaterThan(0);
    for (const statements of t.routes.values()) for (const s of statements) expect(s.text).not.toMatch(/<|&nbsp;/);
  });
});

describe('MtnPowder report', () => {
  it('parses MtnPowder strings', () => {
    expect(num('12')).toBe(12);
    expect(num('--')).toBeNull();
    expect(normalizeTimestamp('2026-06-08T10:02:25-0700')).toBe('2026-06-08T10:02:25-07:00');
  });

  it('splits Palisades and Alpine out of the same feed', () => {
    const feed = fixtureJson('resortId=61');
    const pal = parseMtnpowder(resort('palisades').report!, feed as never, [], recordedAt);
    const alp = parseMtnpowder(resort('alpine').report!, feed as never, [], recordedAt);
    expect(pal.areas[0].name).toMatch(/Palisades/);
    expect(alp.areas[0].name).toMatch(/Alpine/);
    expect(pal.liftsTotal! + alp.liftsTotal!).toBe(39);
  });

  it('adds Snow Summit lifts into Big Bear and drops empty "--" stations', () => {
    const bb = resort('bigbear').report!;
    const r = parseMtnpowder(bb, fixtureJson('resortId=57') as never, [fixtureJson('resortId=58') as never], recordedAt);
    expect(r.areas.every((a) => a.name !== '--')).toBe(true);
    expect(r.liftsTotal).toBeGreaterThan(11);
  });

  it('flags old reports as not fresh', () => {
    const r = parseMtnpowder(resort('palisades').report!, fixtureJson('resortId=61') as never, [], new Date('2026-10-23T12:00:00Z'));
    expect(r.updatedAt).not.toBeNull();
    expect(r.fresh).toBe(false);
  });
});

describe('NWS office', () => {
  it('comes from the points lookup when the config leaves it out', async () => {
    configureHttp({ mode: 'replay', dir: FIXTURE_DIR, failPattern: null, retryDelaysMs: [] });
    const r = structuredClone(resort('palisades'));
    delete r.nws!.afdOffice;
    expect(await fetchOffice(r)).toBe('REV');
  });
});

describe('NWS forecast grid', () => {
  const det = parseDeterministic(fixtureJson('api.open-meteo.com/v1/forecast?latitude=39.1969'));
  const tz = 'America/Los_Angeles';

  it('reads ISO durations', () => {
    expect(durationHours('PT6H')).toBe(6);
    expect(durationHours('P1DT6H')).toBe(30);
    expect(durationHours('P1D')).toBe(24);
    expect(durationHours('PT30M')).toBe(1);
  });

  it('spreads totals over their hours and copies states', () => {
    const times = ['2026-10-24T05:00', '2026-10-24T06:00', '2026-10-24T07:00', '2026-10-24T08:00'];
    // 12:00Z is 5am PDT, so a 3-hour total covers the hours ending 6, 7 and 8am.
    const layer = { values: [{ validTime: '2026-10-24T12:00:00+00:00/PT3H', value: 30 }] };
    expect(gridToHourly(layer, times, tz, 'sum', (v) => v)).toEqual([null, 10, 10, 10]);
    expect(gridToHourly(layer, times, tz, 'state', (v) => v)).toEqual([null, 30, 30, 30]);
    expect(gridToHourly(undefined, times, tz, 'sum', (v) => v)).toEqual([null, null, null, null]);
  });

  it("puts the forecasters' grid on the model time axis in inches", () => {
    const grid = parseGrid(fixtureJson(/gridpoints\/REV\/27,93$/) as never, det.times, tz);
    expect(grid.elevationFt).toBeGreaterThan(5000);
    expect(grid.snow).toHaveLength(det.times.length);
    expect(grid.snow.some((v) => v !== null)).toBe(true);
    expect(grid.snow.every((v) => v === null || v >= 0)).toBe(true);
    expect(grid.pop.every((v) => v === null || (v >= 0 && v <= 100))).toBe(true);
  });

  it('rejects a grid with no snow or precipitation layers', () => {
    expect(() => parseGrid({ properties: {} }, det.times, tz)).toThrow(/no snowfall/);
  });
});

describe('local expert page', () => {
  const tz = 'America/Los_Angeles';
  const cfg = resort('mammoth').expert!;

  it("reads the forecaster's dateline as local time", () => {
    expect(parseDateline('Wednesday, October 21st, 2026 @ 2 PM', tz)).toBe('2026-10-21T21:00:00.000Z');
    expect(parseDateline('Friday, January 8th, 2027 @ 10:30 AM', tz)).toBe('2027-01-08T18:30:00.000Z');
    expect(parseDateline('no date here', tz)).toBeNull();
  });

  it('credits and links the forecaster without republishing their words', () => {
    const post = parseExpertPage(cfg, fixtureJson('mammothsnowman') as never, tz);
    expect(post.title).not.toMatch(/\d{5}$/);
    expect(post.url).toBe(cfg.url);
    expect(post.publishedAt).not.toBeNull();
    expect(post.excerpt).toMatch(new RegExp(`^${cfg.author}'s local forecast, updated .*Read the full discussion on ${cfg.source}\\.$`));
    expect(post.text.length).toBeGreaterThan(200);
    expect(post.text.length).toBeLessThanOrEqual(4000);
    expect(post.text).not.toContain(cfg.cutAt!);
  });

  it('falls back to the edit time without a dateline, and needs content', () => {
    const post = parseExpertPage(cfg, { modified_gmt: '2026-10-22T17:36:03', content: { rendered: '<p>Snow likely.</p>' } }, tz);
    expect(post.publishedAt).toBe('2026-10-22T17:36:03Z');
    expect(() => parseExpertPage(cfg, {}, tz)).toThrow(/no content/);
  });
});

describe('WSDOT pass reports', () => {
  // Rows shaped like the live feed on 2026-10-23 (off-season), for the passes we use.
  const OFF_SEASON = 'Reports have ended for this season. Traditionally weather and road conditions are reported on this page from November 1 to April 1.';
  const row = (PassName: string, m1: string | null, m2: string | null, extra: Record<string, unknown> = {}) => ({
    attributes: { PassName, Weather: '', RoadCondition: OFF_SEASON, DisplayDate: null, TravelDirection1: 'Eastbound', PublicMessage1: m1, TravelDirection2: 'Westbound', PublicMessage2: m2, ...extra },
  });
  const feed = (...rows: unknown[]) => ({ features: rows });
  const live = feed(
    row('Stevens Pass US 2', 'No restrictions', 'No restrictions'),
    row('Snoqualmie Pass I-90', 'No restrictions', 'No restrictions', { Weather: 'Travel impacts will be updated here if conditions cause delays of an hour or more.' }),
    row('Crystal to Greenwater SR 410', 'No restrictions', 'No restrictions'),
    row('Mt. Baker Hwy SR 542', 'No restrictions', 'No restrictions'),
  );
  const cfg = (pass: string): WsdotSegmentConfig => ({ provider: 'wsdot', label: pass, route: 'US-2', pass });

  it('maps every restriction tier by what it asks of a passenger car', () => {
    expect(wsdotStatus('')).toBeNull();
    expect(wsdotStatus('No restrictions')).toBe('clear');
    expect(wsdotStatus('Traction tires advised.')).toBe('advisory');
    expect(wsdotStatus('Traction tires required.')).toBe('R-1');
    expect(wsdotStatus('Chains required on all vehicles except all wheel drive.')).toBe('R-2');
    expect(wsdotStatus('Chains are required on all vehicles.')).toBe('R-3');
    expect(wsdotStatus('Pass closed.')).toBe('closed');
    // Chains for heavy vehicles don't make it R-3 for a car.
    expect(wsdotStatus('Traction tires required. Chains required on vehicles towing and over 10,000 GVW.')).toBe('R-1');
    expect(wsdotStatus('Traction tires required. Chains required on all vehicles over 10,000 GVW.')).toBe('R-1');
    // A closure for trucks isn't a closed pass, and "None" means no restrictions.
    expect(wsdotStatus('Closed to oversize vehicles.')).toBe('unknown');
    expect(wsdotStatus('Pass closed to all traffic.')).toBe('closed');
    expect(wsdotStatus('None')).toBe('clear');
  });

  it('lets unknown wording one way outrank "No restrictions" the other way', () => {
    const seg = buildWsdotSegment(cfg('Stevens Pass US 2'), parseWsdot(feed(row('Stevens Pass US 2', 'Use extreme caution.', 'No restrictions'))));
    expect(seg.status).toBe('unknown');
    expect(seg.restriction).toBe('Eastbound: Use extreme caution.');
  });

  it('never reads wording it does not know as clear', () => {
    expect(wsdotStatus('Oversize vehicles prohibited.')).toBe('unknown');
    const seg = buildWsdotSegment(cfg('Stevens Pass US 2'), parseWsdot(feed(row('Stevens Pass US 2', 'Use extreme caution', 'Use extreme caution'))));
    expect(seg.status).toBe('unknown');
    expect(seg.restriction).toBe('Use extreme caution');
  });

  it('reads the off-season feed as clear, with the report text kept as notes', () => {
    const seg = buildWsdotSegment(cfg('Snoqualmie Pass I-90'), parseWsdot(live));
    expect(seg).toMatchObject({ status: 'clear', restriction: 'No restrictions', stations: 0, closures: [] });
    expect(seg.notes).toEqual([OFF_SEASON, 'Travel impacts will be updated here if conditions cause delays of an hour or more.']);
    // The worst line says what the restriction is; the report stays in the notes, not both.
    expect(seg.worst).toEqual({ name: 'Snoqualmie Pass I-90', status: 'No restrictions', description: 'No restrictions', since: null });
  });

  it('takes the worse direction and says which one', () => {
    const winter = row('Stevens Pass US 2', 'Traction tires required.', 'No restrictions', { DisplayDate: Date.UTC(2026, 11, 2, 15, 30) });
    const seg = buildWsdotSegment(cfg('Stevens Pass US 2'), parseWsdot(feed(winter)));
    expect(seg.status).toBe('R-1');
    expect(seg.restriction).toBe('Eastbound: Traction tires required.');
    expect(seg.worst?.since).toBe('2026-12-02T07:30');
  });

  it('gets its status from the restrictions, not the road report (Mt. Baker closes above the ski area)', () => {
    const report = 'SR 542 is closed at milepost 55 above the Mt. Baker Ski Area for the winter.';
    const seg = buildWsdotSegment(cfg('Mt. Baker Hwy SR 542'), parseWsdot(feed(row('Mt. Baker Hwy SR 542', 'No restrictions', 'No restrictions', { RoadCondition: report }))));
    expect(seg.status).toBe('clear');
    expect(seg.notes).toContain(report);
  });

  it('fails loudly when a configured pass is not in the feed', () => {
    expect(() => buildWsdotSegment(cfg('Stevens Pass US 99'), parseWsdot(live))).toThrow(/Stevens Pass US 99/);
    expect(() => parseWsdot({ error: { code: 400 } })).toThrow();
  });
});

describe('ECCC alerts', () => {
  const now = new Date('2026-12-02T18:00:00Z');
  // Shaped like the live weather-alerts collection: one feature per alert per forecast zone.
  const TEXT = 'Heavy snow is expected.\n\nTotal snowfall: 25 to 35 cm.\n\nVisibility may be suddenly reduced.';
  const square = (w: number, s: number, e: number, n: number) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
  const ZONES: Record<string, { name: string; geometry: unknown }> = {
    'fea1-2325': { name: 'Whistler', geometry: square(-123.2, 49.95, -122.7, 50.3) },
    'fea1-2290': { name: 'Howe Sound', geometry: square(-123.4, 49.4, -123.0, 49.8) },
  };
  const whistler = { lat: 50.1146, lon: -122.9547 };
  const feature = (alertId: string, zone: string, over: Record<string, unknown> = {}) => ({
    id: `${alertId}_${zone}`,
    geometry: ZONES[zone].geometry,
    properties: {
      alert_code: 'WS', alert_type: 'warning', alert_name_en: 'snowfall warning', alert_short_name_en: 'Snowfall',
      publication_datetime: '2026-12-02T15:00:00.000Z', validity_datetime: '2026-12-02T18:00:00.000Z', event_end_datetime: '2026-12-03T18:00:00.000Z',
      expiration_datetime: '2026-12-03T03:00:00.000Z', alert_text_en: TEXT, risk_colour_en: 'yellow', feature_name_en: ZONES[zone].name,
      province: 'BC', status_en: 'issued', feature_id: zone, ...over,
    },
  });
  const collection = (...features: unknown[]) => ({ type: 'FeatureCollection', numberMatched: features.length, features });

  it('asks for alerts in the box west,south,east,north', () => {
    expect(ecccAlertsUrl([50.05, -123.0, 50.15, -122.9])).toBe('https://api.weather.gc.ca/collections/weather-alerts/items?f=json&bbox=-123,50.05,-122.9,50.15&limit=50');
  });

  it("keeps active alerts for the resort's own zone, once each, text unaltered", () => {
    const alerts = parseEcccAlerts(
      collection(
        feature('1001', 'fea1-2325'),
        // The same alert again (a split zone), and one for the neighbouring zone only.
        feature('1001', 'fea1-2325'),
        feature('2001', 'fea1-2290', { alert_name_en: 'rainfall warning', alert_short_name_en: 'Rainfall' }),
        feature('1002', 'fea1-2325', { alert_name_en: 'wind warning', alert_short_name_en: 'Wind', status_en: 'ended' }),
        feature('1004', 'fea1-2325', { alert_name_en: 'wind warning', alert_short_name_en: 'Wind', status_en: 'cancelled' }),
        feature('1003', 'fea1-2325', { alert_name_en: 'special weather statement', alert_short_name_en: 'Special weather', expiration_datetime: '2026-12-02T12:00:00.000Z' }),
      ),
      now,
      whistler,
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      id: '1001',
      event: 'snowfall warning',
      headline: 'snowfall warning · Whistler',
      severity: 'yellow',
      winter: true,
      source: 'ECCC',
      url: 'https://weather.gc.ca/warnings/index_e.html?prov=bc',
    });
    expect(alerts[0].description).toBe(TEXT);
  });

  it('reads an empty collection as no alerts, and rejects anything else or a cut-off page (ECCC)', () => {
    expect(parseEcccAlerts(collection(), now, whistler)).toEqual([]);
    expect(() => parseEcccAlerts({ code: 'InvalidParameterValue' }, now, whistler)).toThrow();
    expect(() => parseEcccAlerts({ ...collection(feature('1001', 'fea1-2325')), numberMatched: 60 }, now, whistler)).toThrow(/60 matched/);
  });
});

describe('Avalanche Canada', () => {
  const band = (value: string) => ({ rating: { value, display: value } });
  const ratings = (alp: string, tln: string, btl: string) => ({ ratings: { alp: band(alp), tln: band(tln), btl: band(btl) } });

  it('reads the off-season province-wide product as no rating, without throwing', () => {
    // Shaped like the live point product on 2026-10-23.
    const off = {
      url: 'https://avalanche.ca/forecasts/181218e0',
      type: 'avalancheforecast',
      report: {
        title: 'Akamina-Badshot-Battle-Birkenhead-Blue River-Bonnington-Boundary-Brandywine-Bull-Central Selkirk-Clearwater-Clemina',
        dateIssued: '2026-10-01T23:00:00.000Z',
        validUntil: '2026-11-26T00:00:00.000Z',
        highlights: '<p><a href="https://avalanche.ca/early-season-conditions">Avalanche hazard may exist where there is snow.</a></p>',
        summaries: [{ type: { value: 'weather-summary' }, content: ' <p>More details in the Mountain Weather Forecast.</p>' }],
        dangerRatings: [ratings('earlyseason', 'earlyseason', 'earlyseason'), ratings('earlyseason', 'earlyseason', 'earlyseason')],
        problems: [],
      },
    };
    const a = parseAvcan(off);
    expect(a).toMatchObject({ center: 'Avalanche Canada', zoneName: 'Province-wide', overall: 0, overallText: 'No rating', publicText: false });
    expect(a.current).toEqual({ upper: 0, middle: 0, lower: 0 });
    expect(a.bottomLine).toBe('Avalanche hazard may exist where there is snow.');
  });

  it('maps the in-season bands, problems and text, and keeps the text out of the app', () => {
    const a = parseAvcan({
      url: 'https://avalanche.ca/forecasts/sea-to-sky',
      type: 'avalancheforecast',
      report: {
        title: 'Sea To Sky',
        highlights: '<p>Fresh wind slabs are reactive near ridgecrests.</p>',
        summaries: [{ content: '<p>Avalanche summary.</p>' }, { content: '<p>Snowpack summary.</p>' }],
        dangerRatings: [ratings('considerable', 'moderate', 'low'), ratings('high', 'considerable', 'moderate')],
        problems: [{ type: { value: 'windSlab', display: 'Wind Slab' } }, { type: { value: 'stormSlab', display: 'Storm Slab' } }],
      },
    });
    expect(a).toMatchObject({ zoneName: 'Sea To Sky', overall: 3, overallText: 'Considerable', problems: ['Wind Slab', 'Storm Slab'], publicText: false });
    expect(a.current).toEqual({ upper: 3, middle: 2, lower: 1 });
    expect(a.tomorrow).toEqual({ upper: 4, middle: 3, lower: 2 });
    expect(a.discussion).toBe('Avalanche summary.\n\nSnowpack summary.');
    expect(() => parseAvcan({ message: 'Not found' })).toThrow();
  });
});
