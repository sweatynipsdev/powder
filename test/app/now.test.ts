import { describe, expect, it } from 'vitest';
import type { HourlyData } from '../../shared/types';
import { hoursFromNow, wallClock } from '../../src/lib/hours';
import { alertsMissing, sourceIssues } from '../../src/lib/issues';
import { travelWarning } from '../../src/lib/travel';

const time = ['2026-12-28T22:00', '2026-12-28T23:00', '2026-12-29T00:00', '2026-12-29T01:00'];
const row = [1, 2, 3, 4];
const hourly = { time, tempF: { summit: row, base: row }, snowIn: { summit: row, base: row }, precipIn: row, slr: row, popPct: row, snowLevelFt: row, windMph: row, gustMph: row, windDir: row, cloudPct: row, icon: ['clear', 'snow', 'snow', 'snow'] } as HourlyData;
const PT = 'America/Los_Angeles';

describe('hoursFromNow', () => {
  it("starts every row at the hour in progress, on the resort's clock", () => {
    const h = hoursFromNow(hourly, PT, new Date('2026-12-29T07:30:00Z'))!; // 11:30 pm Pacific
    expect(h.time).toEqual(['2026-12-29T00:00', '2026-12-29T01:00']);
    expect(h.tempF.base).toEqual([3, 4]);
    expect(h.snowIn.summit).toEqual([3, 4]);
    expect(h.icon).toEqual(['snow', 'snow']);
    // The same instant is an hour later in Utah.
    expect(hoursFromNow(hourly, 'America/Denver', new Date('2026-12-29T07:30:00Z'))!.time[0]).toBe('2026-12-29T01:00');
  });

  it('keeps fresh data whole and returns nothing once it has run out', () => {
    expect(hoursFromNow(hourly, PT, new Date('2026-12-29T05:30:00Z'))).toBe(hourly);
    expect(hoursFromNow(hourly, PT, new Date('2026-12-29T09:01:00Z'))).toBeNull();
  });

  it('writes midnight as 00, not 24', () => {
    expect(wallClock(new Date('2026-12-29T08:05:00Z'), PT)).toBe('2026-12-29T00:05');
  });
});

describe('sourceIssues', () => {
  const now = Date.parse('2026-12-29T02:00:00Z');
  const ok = { ok: true, stale: false, fetchedAt: '2026-12-29T00:00:00Z' };
  const stale = { ok: false, stale: true, fetchedAt: '2026-12-28T05:00:00Z' };
  const gone = { ok: false, stale: false, fetchedAt: null };

  it('names each problem, safety first, and leaves out what is fine', () => {
    expect(sourceIssues({ nws: stale, forecast: ok, alerts: gone, roads: stale }, now).map((i) => i.text)).toEqual(['Weather alerts unavailable', 'Road report 21h old', 'NWS forecast 21h old']);
    expect(sourceIssues({ nws: stale, alerts: gone }, now, ['alerts']).map((i) => i.key)).toEqual(['nws']);
    expect(sourceIssues(undefined, now)).toEqual([]);
  });

  it('tells failed alerts from no alerts', () => {
    expect(alertsMissing({ alerts: gone })).toBe(true);
    expect(alertsMissing({ alerts: ok })).toBe(false);
    expect(alertsMissing(undefined)).toBe(false);
  });
});

describe('travelWarning', () => {
  const alert = (event: string, onset: string | null, ends: string | null, winter = true) => ({ event, headline: event, winter, onset, ends });
  const storm = alert('Winter Storm Warning', '2026-12-29T22:00', '2026-12-31T16:00');

  it('warns when a storm warning covers the ski day or the day before', () => {
    expect(travelWarning([storm], '2026-12-31', false)).toBe('Winter Storm Warning until Thu 4pm. You may not be able to get there.');
    expect(travelWarning([storm], '2027-01-01', false)).toMatch(/^Winter Storm Warning/);
  });

  it('stays quiet when it is over by then, has not started, or is not about winter weather', () => {
    expect(travelWarning([storm], '2027-01-02', false)).toBeNull();
    expect(travelWarning([storm], '2026-12-28', false)).toBeNull();
    expect(travelWarning([alert('Red Flag Warning', null, null, false)], '2026-12-31', false)).toBeNull();
  });

  it('puts a storm ahead of a lesser alert, and is milder about the lesser one', () => {
    const wind = alert('Wind Advisory', '2026-12-29T22:00', '2026-12-31T16:00');
    expect(travelWarning([wind, storm], '2026-12-31', false)).toMatch(/^Winter Storm Warning/);
    expect(travelWarning([wind], '2026-12-31', false)).toMatch(/Check the roads/);
  });

  it('says so when alerts did not load, and handles older data without times', () => {
    expect(travelWarning([], '2026-12-31', true)).toMatch(/didn't load/);
    expect(travelWarning([], '2026-12-31', false)).toBeNull();
    expect(travelWarning([{ event: 'Blizzard Warning', headline: '', winter: true }], '2026-12-31', false)).toBe('Blizzard Warning. You may not be able to get there.');
  });
});
