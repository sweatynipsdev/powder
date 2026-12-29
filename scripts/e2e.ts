// Browser checks against the production build (run `npm run build` first):
//   1. iPhone-sized screenshots in WebKit (Safari's engine) of every screen and resort tab
//   2. The app stays dark even when the phone is in light mode
//   3. Tapping works: a timeline day opens its details, the model chart shows a tooltip
//   4. Offline: once the service worker has cached the app and data, the app still loads
//      with the network off and says it's showing cached data.
//   5. Live roads against a mocked Caltrans: down, retried, then current
//   6. Feeds that list the same notice, closure or alert twice
//   7. The Refresh button against a mocked GitHub (never the real one): Settings, a tap
//      from queued to new data, a budget block, a rejected token, and Remove.
//
//   npm run e2e [-- <screenshot dir>]     (default: screens/, gitignored)
//   E2E_URL=https://you.github.io/powder/ npm run e2e    check the deployed site instead

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices, type Page, webkit } from 'playwright';
import { preview } from 'vite';
import { fmtSnow } from '../shared/format';
import { localDate, prevDaysSnow } from '../shared/status';
import type { ResortData } from '../shared/types';

const PORT = 4174;
const URL = process.env.E2E_URL ?? `http://localhost:${PORT}/`;
const out = process.argv[2] ?? 'screens';
mkdirSync(out, { recursive: true });

const HOME = '.fav';
/** GitHub's API and raw file host: the Refresh button's only outside calls. */
const GITHUB = /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//;
const SUMMARY = 'section[aria-label="Snow summary"]';

const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures.push(what);
};

async function shoot(page: Page, name: string, hash: string, ready: string) {
  await page.goto(URL + hash);
  await page.waitForSelector(ready, { timeout: 15_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const server = process.env.E2E_URL ? null : await preview({ preview: { port: PORT, strictPort: true }, logLevel: 'warn' });
try {
  // --- Screenshots (WebKit, iPhone) -------------------------------------------------
  const wk = await webkit.launch();
  const ctx = await wk.newContext({ ...devices['iPhone 14'], colorScheme: 'dark', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A phone without a Refresh token never talks to GitHub: record and refuse anything that tries.
  const ghCalls: string[] = [];
  await ctx.route(GITHUB, (route) => {
    ghCalls.push(route.request().url());
    return route.fulfill({ status: 599 });
  });

  // A fresh phone starts on the default resorts, with a nudge to pick its own.
  await page.goto(URL);
  await page.waitForSelector(HOME);
  check(await page.locator('.hint').isVisible(), 'a new phone sees the "pick your resorts" banner');

  const screens: [string, string, string][] = [
    ['home', '#/', HOME],
    ['resorts', '#/resorts', '.search'],
    ['forecasts', '#/forecasts', '.post, .card'],
    ['roads', '#/roads', '.section-title'],
    ['palisades-summary', '#/r/palisades', SUMMARY],
    ['mammoth-summary', '#/r/mammoth', SUMMARY],
    ['mammoth-weather', '#/r/mammoth/weather', 'figure'],
    ['mammoth-report', '#/r/mammoth/report', '.section-title'],
    ['mammoth-forecast', '#/r/mammoth/forecast', '.post'],
    ['bigbear-summary', '#/r/bigbear', SUMMARY],
    ['settings', '#/settings', 'form'],
  ];
  const wide: string[] = [];
  for (const [name, hash, ready] of screens) {
    await shoot(page, name, hash, ready);
    if (!(await noOverflow(page))) wide.push(name);
  }
  check(wide.length === 0, `no horizontal page scroll at iPhone width${wide.length ? `: ${wide.join(', ')}` : ''}`);

  // Each chart at real size, for checking labels and geometry by eye.
  await page.goto(URL + '#/r/mammoth/weather');
  await page.waitForSelector('figure');
  const figures = page.locator('figure');
  for (let i = 0; i < (await figures.count()); i++) await figures.nth(i).screenshot({ path: join(out, `mammoth-chart-${i + 1}.png`) });

  // Timeline: tap a forecast day, as on the phone, and its details open.
  await page.goto(URL + '#/r/mammoth');
  await page.waitForSelector(SUMMARY);

  // "Prev 1–5 Days" shows what the data holds: Mammoth's own reports first (its station has no
  // working depth sensor), then the station.
  const mammothData = (await (await page.request.get(URL + 'data/resorts/mammoth.json')).json()) as ResortData;
  const prev = prevDaysSnow(mammothData.reportedSnow, mammothData.snowpack?.data, localDate(new Date(mammothData.generatedAt), mammothData.tz));
  const prevSeg = page.locator(`${SUMMARY} .seg`).first();
  const labels = await prevSeg.locator('button.col').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  const shownTotal = (await prevSeg.locator('.bracket strong').innerText()).trim();
  const total = prev.some((d) => d.inches !== null) ? `${fmtSnow(prev.reduce((s, d) => s + (d.inches ?? 0), 0))}"` : '—';
  check(
    labels.length === 5 && shownTotal === total && prev.every((d, i) => labels[i].includes(`: ${fmtSnow(d.inches)} inches`) && labels[i].endsWith(d.source ? `, ${d.source}` : 'inches')),
    `Mammoth's previous 5 days match the data, reports first (${prev.map((d) => d.inches ?? '·').join(' ')}, total ${total})`,
  );
  const day = page.locator(`${SUMMARY} button.col:not([disabled])`).nth(2);
  await day.tap();
  await page.waitForTimeout(200);
  check(await page.locator(`${SUMMARY} .detail`).isVisible(), 'tapping a timeline day shows its details');
  await page.locator(SUMMARY).screenshot({ path: join(out, 'mammoth-timeline.png') });

  // Cams load once scrolled into view (they're lazy, so full-page shots show them empty).
  const cam = page.locator('.cam img').first();
  await cam.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => (document.querySelector('.cam img') as HTMLImageElement | null)?.naturalWidth, null, { timeout: 10_000 }).catch(() => null);
  check(await cam.evaluate((img: HTMLImageElement) => img.naturalWidth > 0), 'resort cam image loads');
  await page.locator('.carousel').screenshot({ path: join(out, 'mammoth-cams.png') });

  // Cam viewer. Palisades has two resort cams with their own players, then a Caltrans cam with
  // live video, then a Caltrans still.
  await page.goto(URL + '#/r/palisades');
  await page.waitForSelector(SUMMARY);
  await page.locator('.cam').first().scrollIntoViewIfNeeded();
  check((await page.locator('.cam .live').count()) === 3, 'live cams carry a LIVE badge, stills don\'t');
  await page.waitForFunction(() => (document.querySelector('.cam img') as HTMLImageElement | null)?.naturalWidth, null, { timeout: 10_000 }).catch(() => null);
  await page.locator('.carousel').screenshot({ path: join(out, 'palisades-cams.png') });
  await page.locator('.cam').first().click();
  const viewer = page.locator('[role="dialog"]');
  await viewer.waitFor({ timeout: 5_000 });
  check(await viewer.locator('iframe[src*="relay.ozolio.com/pub.api?cmd=embed"]').isVisible(), 'a resort cam opens full screen in its own live player');
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: join(out, 'cam-viewer-player.png') });
  await viewer.getByRole('button', { name: 'Next cam' }).click();
  await viewer.getByRole('button', { name: 'Next cam' }).click();
  const hls = await page.evaluate(() => document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '');
  check(await viewer.locator(hls ? 'video[src$=".m3u8"]' : 'img').isVisible(), `a Caltrans live cam opens as ${hls ? 'video' : 'its still (no native HLS in this browser)'}`);
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: join(out, 'cam-viewer-video.png') });
  await viewer.getByRole('button', { name: 'Next cam' }).click();
  const big = viewer.locator('img[src*="t="]');
  await page.waitForFunction(() => (document.querySelector('[role="dialog"] img') as HTMLImageElement | null)?.naturalWidth, null, { timeout: 10_000 }).catch(() => null);
  check(await big.evaluate((img: HTMLImageElement) => img.naturalWidth > 0).catch(() => false), 'a still cam opens large and loads, with a refreshing URL');
  await page.screenshot({ path: join(out, 'cam-viewer-still.png') });
  await viewer.getByRole('button', { name: 'Close' }).click();
  check((await viewer.count()) === 0 && (await page.evaluate(() => document.documentElement.style.overflow)) === '', 'closing the viewer returns to the page, scrollable again');

  await page.goto(URL + '#/roads');
  await page.waitForSelector('.cams button');
  await page.locator('.cams button').first().click();
  check(await viewer.isVisible(), 'a road cam on the Roads screen opens the viewer');
  await viewer.getByRole('button', { name: 'Close' }).click();

  // Mammoth's cams are YouTube live streams.
  await page.goto(URL + '#/r/mammoth');
  await page.waitForSelector(SUMMARY);
  await page.locator('.cam').first().scrollIntoViewIfNeeded();
  await page.locator('.cam').first().click();
  check(await viewer.locator('iframe[src^="https://www.youtube-nocookie.com/embed/"]').isVisible(), "Mammoth's summit cam opens its YouTube live stream");
  const ytId = (await viewer.locator('iframe').getAttribute('src'))?.match(/embed\/([\w-]+)/)?.[1];
  const ytLink = await viewer.getByRole('link', { name: /Open in YouTube/ }).getAttribute('href');
  check(!!ytId && ytLink === `https://www.youtube.com/watch?v=${ytId}`, 'a YouTube cam links to its watch page, for when the player asks for a sign-in');
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: join(out, 'cam-viewer-youtube.png') });
  await viewer.getByRole('button', { name: 'Close' }).click();

  // Model chart: tap for the tooltip.
  const plume = page.locator('[aria-label="Running snowfall totals by model"]');
  await plume.scrollIntoViewIfNeeded();
  const box = (await plume.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width * 0.62, box.y + box.height / 2);
  await page.waitForTimeout(200);
  check(await page.locator('.tip').isVisible(), 'model chart tooltip appears on tap');
  await plume.screenshot({ path: join(out, 'tooltip.png') });

  // Favorites: unstar Big Bear on its page, it leaves Favorites and stays gone after a
  // reload; star it again from the Resorts tab and it's back.
  const bigBearOnHome = () => page.locator(`${HOME}[href="#/r/bigbear"]`).count();
  await page.goto(URL + '#/r/bigbear');
  await page.waitForSelector(SUMMARY);
  await page.getByRole('button', { name: /^Remove .* from favorites$/ }).tap();
  await page.goto(URL + '#/');
  await page.waitForSelector(HOME);
  check((await bigBearOnHome()) === 0, 'an unstarred resort leaves Favorites');
  await page.reload();
  await page.waitForSelector(HOME);
  check((await bigBearOnHome()) === 0, 'it stays unstarred after a reload');
  check((await page.locator('.hint').count()) === 0, 'the "pick your resorts" banner goes once you pick');
  await page.goto(URL + '#/resorts');
  await page.waitForSelector('.search');
  await page.locator('li:has(a[href="#/r/bigbear"]) button.star').tap();
  await page.goto(URL + '#/');
  await page.waitForSelector(HOME);
  check((await bigBearOnHome()) === 1, 'starring from the Resorts tab adds it back');

  // Back from a shared link goes to Favorites, even after switching tabs on the resort; from
  // inside the app it returns to where you came from.
  await page.goto(URL + '#/r/mammoth');
  await page.reload();
  await page.waitForSelector(SUMMARY);
  await page.locator('nav.tabs a', { hasText: 'Weather' }).tap();
  await page.waitForSelector('figure');
  await page.locator('a.back').tap();
  await page.waitForSelector(HOME);
  check(new globalThis.URL(page.url()).hash === '#/', 'Back from a shared link goes to Favorites, even after switching tabs');
  await page.goto(URL + '#/resorts');
  await page.waitForSelector('.search');
  await page.locator('a[href="#/r/june"]').tap();
  await page.waitForSelector(SUMMARY);
  await page.locator('a.back').tap();
  await page.waitForSelector('.search');
  check(new globalThis.URL(page.url()).hash === '#/resorts', 'Back returns to the Resorts list you came from');

  // Search ignores case and punctuation and filters the list.
  await page.goto(URL + '#/resorts');
  await page.fill('.search', 'MAM');
  const listed = await page.locator('li .name').allTextContents();
  check(listed.some((n) => /Mammoth/.test(n)) && !listed.some((n) => /Palisades/.test(n)), `resort search filters the list (${listed.join(', ')})`);

  // Out-of-state regions: listed, with 511 links where no agency is read, a CAIC link for
  // Colorado, and WSDOT pass reports for Washington.
  await page.goto(URL + '#/resorts');
  await page.waitForSelector('.search');
  const regions = await page.locator('section h2.section-title').allTextContents();
  check(['Utah', 'Colorado', 'Pacific Northwest'].every((r) => regions.includes(r)), `the Resorts tab lists the new regions (${regions.join(', ')})`);

  await shoot(page, 'alta-report', '#/r/alta/report', '.section-title');
  check((await page.locator('section[aria-label="Roads"]').count()) === 0 && (await page.locator('a[href*="udot.utah.gov"]').count()) === 1, 'Alta links to UDOT instead of a roads panel');

  await shoot(page, 'vail-report', '#/r/vail/report', '.section-title');
  check((await page.locator('a[href^="https://avalanche.state.co.us"]', { hasText: 'Avalanche forecast at avalanche.state.co.us' }).count()) === 1, 'Vail links to the CAIC forecast');

  await page.goto(URL + '#/resorts');
  await page.waitForSelector('.search');
  await page.locator('li:has(a[href="#/r/crystal"]) button.star').tap();
  await shoot(page, 'roads-crystal', '#/roads', 'section[aria-label="Roads"]');
  const crystalRoads = page.locator('section[aria-label="Roads"]', { hasText: 'Crystal to Greenwater SR 410' });
  check((await crystalRoads.count()) === 1 && (await crystalRoads.getByText('WSDOT mountain pass reports').count()) === 1, 'a starred Washington resort shows its WSDOT pass report');
  // WSDOT's wording changes with the season, so read it from the data rather than hardcoding it.
  const restriction: string = await page.evaluate(async () => (await (await fetch('./data/resorts/crystal.json')).json()).roads.data.segments[0].restriction);
  check((await crystalRoads.locator('p', { hasText: restriction }).count()) <= 1, `WSDOT's road report ("${restriction.slice(0, 40)}") isn't repeated as a note`);
  await page.goto(URL + '#/resorts');
  await page.waitForSelector('.search');
  await page.locator('li:has(a[href="#/r/crystal"]) button.star').tap();

  // Whistler: no NWS and no NOAA outlooks (ENSO stays), and Avalanche Canada's rating
  // without its text, which their terms keep out of the app.
  await shoot(page, 'whistler-summary', '#/r/whistler', SUMMARY);
  check((await page.getByText("NOAA's outlooks cover the US only.").count()) === 1, 'Whistler shows no NOAA outlooks, and says why');
  await shoot(page, 'whistler-weather', '#/r/whistler/weather', '.section-title');
  check((await page.locator('h2.section-title', { hasText: 'National Weather Service' }).count()) === 0, 'Whistler has no NWS section');
  await shoot(page, 'whistler-report', '#/r/whistler/report', '.section-title');
  check(
    (await page.locator('section', { hasText: 'Avalanche Canada' }).count()) >= 1 && (await page.getByText('hazard may exist').count()) === 0,
    "Whistler's avalanche card shows Avalanche Canada's rating but not its text",
  );

  await page.goto(URL + '#/');
  await page.waitForSelector(HOME);
  check((await page.locator('.refresh button').count()) === 0, 'no Refresh button without a token');
  check((await page.locator('footer a[href="#/settings"]').count()) === 1, 'the Favorites footer links to Settings');
  check(ghCalls.length === 0, `the app makes no GitHub calls without a token${ghCalls.length ? `: ${ghCalls.join(', ')}` : ''}`);

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await ctx.close();

  // --- Live roads and missing alerts (WebKit, Caltrans mocked) -------------------------
  {
    const lctx = await wk.newContext({ ...devices['iPhone 14'], colorScheme: 'dark', serviceWorkers: 'block' });
    await lctx.addInitScript(() => localStorage.setItem('powder.favorites', '["mammoth"]'));
    const lp = await lctx.newPage();
    const lerrors: string[] = [];
    lp.on('pageerror', (e) => lerrors.push(e.message));
    let caltrans: 'down' | 'R-2' = 'down';
    let asked = 0;
    // One chain-control station on the Sherwin Grade; no closures. Real responses allow any origin.
    await lctx.route(/^https:\/\/cwwp2\.dot\.ca\.gov\/data\/d\d+\/(cc|lcs)\//, (route) => {
      asked++;
      if (caltrans === 'down') return route.abort();
      const cc = {
        inService: 'true',
        location: { locationName: 'Test Station', latitude: '37.55', longitude: '-118.65', route: 'US-395', direction: 'North' },
        statusData: { status: caltrans, statusDescription: 'Chains required except 4WD with snow tires.' },
      };
      return route.fulfill({ json: { data: route.request().url().includes('/cc/') ? [{ cc }] : [] }, headers: { 'access-control-allow-origin': '*' } });
    });
    // Alerts failed for every resort, as when the NWS refused the 2026-12-28 update.
    await lctx.route('**/data/data.json*', async (route) => {
      const res = await route.fetch();
      const d = await res.json();
      for (const x of d.resorts) x.alerts = [];
      for (const x of Object.values(d.sources) as Record<string, unknown>[]) x.alerts = { ok: false, stale: false, fetchedAt: null };
      return route.fulfill({ json: d });
    });

    await lp.goto(URL);
    await lp.waitForSelector(HOME);
    check(await lp.getByText('Weather alerts unavailable').isVisible(), 'Favorites says when weather alerts failed to load');
    check(await lp.locator('.best .travel', { hasText: "alerts didn't load" }).isVisible(), 'the best bet says its storm warnings are unknown');
    check(asked === 0, 'Favorites alone does not download road data from Caltrans');

    await lp.goto(URL + '#/roads');
    const panel = lp.locator('section[aria-label="Roads"]');
    await panel.getByText("Couldn't reach Caltrans").waitFor({ timeout: 10_000 });
    check((await panel.locator('li').count()) === 3, "with Caltrans down, the last update's roads stay up");
    caltrans = 'R-2';
    await panel.getByRole('button', { name: 'Retry' }).tap();
    await panel.getByText('Live from Caltrans').waitFor({ timeout: 10_000 });
    check(await panel.locator('li', { hasText: 'Sherwin Grade' }).getByText('Chains R-2').isVisible(), 'Retry brings in the current chain controls');
    await lp.screenshot({ path: join(out, 'roads-live.png'), fullPage: true });
    await lp.goto(URL + '#/');
    await lp.waitForSelector(HOME);
    check(await lp.locator(HOME).getByText('Roads: Chains R-2').isVisible(), 'Favorites then shows the same live road status');

    // All four resort tabs fit, and the hourly forecast starts at the present.
    await lp.goto(URL + '#/r/mammoth/weather');
    await lp.waitForSelector('nav.tabs');
    const tabs = await lp.locator('nav.tabs a').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((b) => ({ left: b.left, right: b.right, height: b.height, wide: innerWidth })));
    check(tabs.length === 4 && tabs.every((t) => t.left >= 0 && t.right <= t.wide && t.height >= 44), 'all four resort tabs fit on screen and are big enough to tap');
    check(lerrors.length === 0, `no page errors with live roads${lerrors.length ? `: ${lerrors.join('; ')}` : ''}`);
    await lctx.close();
  }

  // --- Feeds that repeat themselves (WebKit) -------------------------------------------
  // On 2026-12-29 Caltrans listed one SR-89 chain notice twice. The panel used each notice's
  // text as its list key, Svelte threw on the duplicate, and tapping Roads did nothing.
  {
    const dctx = await wk.newContext({ ...devices['iPhone 14'], colorScheme: 'dark', serviceWorkers: 'block' });
    await dctx.addInitScript(() => localStorage.setItem('powder.favorites', '["mammoth"]'));
    const dp = await dctx.newPage();
    const derrors: string[] = [];
    dp.on('pageerror', (e) => derrors.push(e.message));
    await dctx.route(/^https:\/\/cwwp2\.dot\.ca\.gov\//, (route) => route.abort());
    const NOTICE = 'Chains are required on a repeated test stretch';
    const CLOSURE = 'Northbound Test Rd to Test Creek: full closure (Test work)';
    await dctx.route('**/data/resorts/mammoth.json*', async (route) => {
      const d = await (await route.fetch()).json();
      const s = d.roads.data.segments[0];
      s.notes = [NOTICE, NOTICE];
      // The same closure on two nights: same words, different times.
      s.closures = [1, 2].map((n) => ({ description: CLOSURE, start: `2027-01-0${n}T06:00:00Z`, end: `2027-01-0${n}T12:00:00Z` }));
      return route.fulfill({ json: d });
    });
    let repeatAlerts = false;
    await dctx.route('**/data/data.json*', async (route) => {
      const d = await (await route.fetch()).json();
      if (!repeatAlerts) return route.fulfill({ json: d });
      const alert = { event: 'Test Warning', headline: 'Test Warning issued by NWS', winter: true, source: 'NWS', onset: null, ends: null };
      for (const x of d.resorts) if (x.id === 'mammoth') x.alerts = [alert, alert];
      return route.fulfill({ json: d });
    });

    await dp.goto(URL);
    await dp.waitForSelector(HOME);
    await dp.waitForLoadState('networkidle');
    await dp.locator('nav.tabbar a', { hasText: 'Roads' }).tap();
    const roads = await dp.locator('main h1', { hasText: 'Roads' }).waitFor({ timeout: 5_000 }).then(() => true, () => false);
    check(roads, 'tapping Roads opens it when Caltrans repeats a notice and a closure');
    check((await dp.getByText(NOTICE).count()) === 1, 'a repeated notice is shown once');
    check((await dp.getByText(CLOSURE).count()) === 2, 'the same closure on two nights is shown twice');
    repeatAlerts = true;
    await dp.goto(URL + '#/');
    await dp.reload();
    const home = await dp.waitForSelector(HOME, { timeout: 5_000 }).then(() => true, () => false);
    check(home, 'Favorites opens when two alerts share a headline');
    check(derrors.length === 0, `no page errors with repeated feed entries${derrors.length ? `: ${derrors.join('; ')}` : ''}`);
    await dctx.close();
  }

  // --- Refresh button (WebKit, GitHub mocked, fake clock) ------------------------------
  // Every GitHub request is answered here and anything not mocked is refused, so this can
  // never start a real run.
  {
    const rctx = await wk.newContext({ ...devices['iPhone 14'], colorScheme: 'dark', serviceWorkers: 'block' });
    const rp = await rctx.newPage();
    const rerrors: string[] = [];
    rp.on('pageerror', (e) => rerrors.push(e.message));
    const REPO_API = 'https://api.github.com/repos/sweatynipsdev/powder';
    const RUN_PAGE = 'https://github.com/sweatynipsdev/powder/actions/runs/123';
    const LOG_HEADER = 'timestamp,trigger,weighted_calls\n';
    const unmocked: string[] = [];
    const dispatched: { auth: string | undefined; body: unknown }[] = [];
    let dispatchStatus = 200;
    let runCalls = 0;
    let omLog = LOG_HEADER;
    /** The new data.json's generatedAt, once the mocked run has finished. */
    let newDataAt: string | null = null;
    const run = (status: string, conclusion: string | null) => ({
      id: 123,
      status,
      conclusion,
      event: 'workflow_dispatch',
      created_at: new Date().toISOString(),
      html_url: RUN_PAGE,
    });

    await rctx.route(GITHUB, (route) => {
      unmocked.push(`${route.request().method()} ${route.request().url()}`);
      return route.fulfill({ status: 599 });
    });
    await rctx.route((u) => u.href === REPO_API, (route) => route.fulfill({ json: { full_name: 'sweatynipsdev/powder' } }));
    await rctx.route((u) => u.href === `${REPO_API}/actions/workflows/update.yml/runs?per_page=10`, (route) => route.fulfill({ json: { workflow_runs: [] } }));
    await rctx.route((u) => u.href === `${REPO_API}/actions/workflows/update.yml/dispatches`, (route) => {
      dispatched.push({ auth: route.request().headers().authorization, body: route.request().postDataJSON() });
      return dispatchStatus === 200
        ? route.fulfill({ json: { workflow_run_id: 123, run_url: `${REPO_API}/actions/runs/123`, html_url: RUN_PAGE } })
        : route.fulfill({ status: dispatchStatus, json: { message: 'Bad credentials' } });
    });
    await rctx.route((u) => u.href === `${REPO_API}/actions/runs/123`, (route) => {
      runCalls++;
      if (runCalls === 3) newDataAt = new Date().toISOString();
      return route.fulfill({ json: runCalls === 1 ? run('queued', null) : runCalls === 2 ? run('in_progress', null) : run('completed', 'success') });
    });
    await rctx.route((u) => u.href === 'https://raw.githubusercontent.com/sweatynipsdev/powder/main/logs/openmeteo.csv', (route) =>
      route.fulfill({ body: omLog, contentType: 'text/plain' }),
    );
    // Once the run has finished, data.json carries the new generatedAt.
    await rctx.route('**/data/data.json', async (route) => {
      const res = await route.fetch();
      const json = await res.json();
      if (newDataAt) json.generatedAt = newDataAt;
      return route.fulfill({ response: res, json });
    });

    const seen = (text: string) =>
      rp
        .getByText(text)
        .first()
        .waitFor({ timeout: 10_000 })
        .then(() => true, () => false);
    const button = rp.locator('.refresh button');
    const home = async () => {
      await rp.reload();
      await rp.waitForSelector(HOME);
      await button.waitFor({ timeout: 10_000 }).catch(() => null);
      await rp.waitForFunction(() => !(document.querySelector('.refresh button') as HTMLButtonElement | null)?.disabled, null, { timeout: 5_000 }).catch(() => null);
    };

    await rp.clock.install();
    await rp.goto(URL + '#/settings');
    await rp.waitForSelector('form');
    await rp.fill('#token', '  github_pat_e2etest1234 ');
    await rp.getByRole('button', { name: 'Save' }).tap();
    check(
      (await seen('Saved. GitHub accepted the token.')) && (await seen('Token saved (…1234)')),
      'Settings checks the token with GitHub, saves it, and shows only its last 4 characters',
    );
    await rp.screenshot({ path: join(out, 'settings-saved.png') });

    // Tap: queued → updating → the new data loads.
    await rp.goto(URL + '#/');
    await home();
    check(await button.isEnabled(), 'with a token saved, Favorites has a Refresh now button');
    await rp.screenshot({ path: join(out, 'refresh-ready.png') });
    await button.tap();
    check(await seen('Refresh queued on GitHub…'), 'a tap starts a run and shows it queued');
    check(
      dispatched.length === 1 &&
        dispatched[0].auth === 'Bearer github_pat_e2etest1234' &&
        JSON.stringify(dispatched[0].body) === '{"ref":"main","inputs":{"from_app":"true"},"return_run_details":true}',
      `the run is dispatched on main with from_app, asking for its id back, with the cleaned token (${JSON.stringify(dispatched)})`,
    );
    await rp.clock.fastForward(20_000);
    check(await seen('Updating · about 12 min'), 'the line follows the run: updating');
    await rp.screenshot({ path: join(out, 'refresh-running.png') });
    await rp.clock.fastForward(20_000);
    check(await seen('Updated just now'), 'when the run finishes, the new data loads ("Updated just now")');
    // The log copy (header only here, as when GitHub's cache is behind) doesn't have the run
    // yet; the run behind the new data still blocks the next one for an hour.
    check(
      (await seen('next refresh possible')) && (await button.isDisabled()),
      'right after a refresh, without reloading, the button is blocked until the budget allows another',
    );
    await rp.screenshot({ path: join(out, 'refresh-blocked.png') });

    // A refresh the Open-Meteo budget would defer, from the log alone: blocked, with the time.
    newDataAt = null;
    omLog = `${LOG_HEADER}${new Date(Date.now() - 10 * 60_000).toISOString()},workflow_dispatch,2600\n`;
    await home();
    check((await seen('next refresh possible')) && (await button.isDisabled()), 'when the logged runs would defer a run, the button is disabled and says when');

    // An expired token says where to fix it.
    omLog = LOG_HEADER;
    dispatchStatus = 401;
    await home();
    await button.tap();
    check(await seen('paste a new one in Settings'), 'a rejected token points to Settings');

    await rp.goto(URL + '#/settings');
    await rp.getByRole('button', { name: 'Remove' }).tap();
    check((await rp.locator('#token').count()) === 1 && (await seen('Token removed.')), 'Remove forgets the token');
    await rp.goto(URL + '#/');
    await rp.waitForSelector(HOME);
    check((await button.count()) === 0, 'after Remove, the Refresh button is gone');

    check(unmocked.length === 0, `the refresh checks only reach the mocked GitHub${unmocked.length ? `: ${unmocked.join(', ')}` : ''}`);
    check(rerrors.length === 0, `no page errors in the refresh checks${rerrors.length ? `: ${rerrors.join('; ')}` : ''}`);
    await rctx.close();
  }

  // Always dark: a phone in light mode still gets the dark app.
  const light = await wk.newContext({ ...devices['iPhone 14'], colorScheme: 'light', serviceWorkers: 'block' });
  const lp = await light.newPage();
  await lp.goto(URL);
  await lp.waitForSelector(HOME);
  const bg = await lp.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [r, g, b] = (bg.match(/\d+/g) ?? []).map(Number);
  check(r + g + b < 120, `dark even in light mode (body ${bg})`);
  await light.close();
  await wk.close();

  // --- Offline (Chromium: service worker support) ------------------------------------
  const cr = await chromium.launch();
  const octx = await cr.newContext({ ...devices['Pixel 7'] });
  const op = await octx.newPage();
  await op.goto(URL);
  await op.waitForSelector(HOME);
  await op.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Reload so the now-active worker controls the page and caches data as it's fetched.
  await op.reload();
  await op.waitForSelector(HOME);
  check(await op.evaluate(() => !!navigator.serviceWorker.controller), 'service worker controls the page');
  await op.goto(URL + '#/r/mammoth');
  await op.waitForSelector(SUMMARY);

  await octx.setOffline(true);
  await op.goto(URL);
  await op.reload();
  await op.waitForSelector(HOME, { timeout: 10_000 }).catch(() => null);
  check((await op.locator(HOME).count()) > 0, 'home renders offline from cache');
  check((await op.locator('text=Offline · showing data from').count()) > 0, 'offline banner is shown');
  await op.goto(URL + '#/r/mammoth');
  await op.waitForSelector(SUMMARY, { timeout: 10_000 }).catch(() => null);
  check((await op.locator(SUMMARY).count()) > 0, 'a visited resort renders offline');
  await op.screenshot({ path: join(out, 'offline.png'), fullPage: false });
  await cr.close();
} finally {
  if (server) await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : `\nAll browser checks passed. Screenshots in ${out}/`);
process.exit(failures.length ? 1 : 0);
