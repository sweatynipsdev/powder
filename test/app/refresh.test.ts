import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  API,
  budgetGate,
  checkToken,
  classifyFinished,
  cleanToken,
  dispatchUpdate,
  errorFrom,
  errorText,
  FETCH_STEP,
  fetchSkipped,
  findActiveRun,
  getRun,
  OM_LOG_URL,
  outcomeText,
  parsePending,
  type Pending,
  type RefreshError,
  type RunInfo,
  waitForNewData,
} from '../../src/lib/refresh';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  cache: RequestCache | undefined;
}

/** A fetch that records each request and answers from a script, in order. */
function fakeFetch(...script: (Response | Error)[]) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: (init?.body as string | undefined) ?? null,
      cache: init?.cache,
    });
    const next = script.shift();
    if (!next) throw new Error('no scripted response left');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { f, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const text = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers });
const run = (id: number, status: string, createdAt: string, conclusion: string | null = null, event = 'schedule') => ({
  id,
  status,
  conclusion,
  event,
  created_at: createdAt,
  html_url: `https://github.com/sweatynipsdev/powder/actions/runs/${id}`,
});
const TOKEN = 'github_pat_test';
const authed = (c: Call) => {
  expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(c.headers.accept).toBe('application/vnd.github+json');
  expect(c.headers['x-github-api-version']).toBe('2022-11-28');
};

describe('the pasted token', () => {
  it('drops spaces and newlines, and treats blank as none', () => {
    expect(cleanToken('  github_pat_x\n')).toBe('github_pat_x');
    expect(cleanToken('github_pat_a b')).toBe('github_pat_ab');
    expect(cleanToken('   \n')).toBeNull();
  });
});

describe('GitHub errors', () => {
  const kind = async (r: Response) => errorFrom(r);

  it('tells an expired token from a missing permission from the rate limit', async () => {
    expect(await kind(text(401, ''))).toEqual({ kind: 'bad-token' });
    expect(await kind(text(403, '', { 'x-ratelimit-remaining': '0' }))).toEqual({ kind: 'rate-limited' });
    expect(await kind(text(403, '', { 'retry-after': '60' }))).toEqual({ kind: 'rate-limited' });
    expect(await kind(text(429, ''))).toEqual({ kind: 'rate-limited' });
    expect(await kind(text(403, '', { 'x-ratelimit-remaining': '4999' }))).toEqual({ kind: 'no-permission' });
    expect(await kind(text(404, ''))).toEqual({ kind: 'no-permission' });
  });

  it("passes on GitHub's reason when it refuses the run", async () => {
    expect(await kind(json(422, { message: 'Unexpected inputs provided: ["from_app"]' }))).toEqual({
      kind: 'refused',
      message: 'Unexpected inputs provided: ["from_app"]',
    });
    expect(await kind(text(422, 'not json'))).toEqual({ kind: 'refused', message: 'HTTP 422' });
    expect(await kind(text(400, ''))).toEqual({ kind: 'refused', message: 'HTTP 400' });
  });

  it('calls 5xx a GitHub problem', async () => {
    expect(await kind(text(502, ''))).toEqual({ kind: 'github-down', status: 502 });
  });

  it('words each one for the app', () => {
    const cases: [RefreshError, string][] = [
      [{ kind: 'bad-token' }, "GitHub didn't accept the token. It may have expired: paste a new one in Settings."],
      [{ kind: 'no-permission' }, "The token can't start updates. It needs Actions: Read and write on powder."],
      [{ kind: 'rate-limited' }, "GitHub's rate limit is used up. Try again in a few minutes."],
      [{ kind: 'refused', message: 'Workflow is disabled' }, 'GitHub refused the run: Workflow is disabled'],
      [{ kind: 'github-down', status: 503 }, 'GitHub had a problem (HTTP 503). Try again in a few minutes.'],
      [{ kind: 'offline' }, "Couldn't reach GitHub. Check your connection."],
    ];
    for (const [e, s] of cases) expect(errorText(e)).toBe(s);
  });
});

describe('checking a token', () => {
  it('asks GitHub for the repo with the token', async () => {
    const { f, calls } = fakeFetch(json(200, { full_name: 'sweatynipsdev/powder' }));
    expect(await checkToken(TOKEN, f)).toEqual({ ok: true, value: true });
    expect(calls[0].url).toBe(`${API}/repos/sweatynipsdev/powder`);
    expect(calls[0].method).toBe('GET');
    authed(calls[0]);
  });

  it('reports a rejected token, and being offline', async () => {
    expect(await checkToken(TOKEN, fakeFetch(text(401, '')).f)).toEqual({ ok: false, error: { kind: 'bad-token' } });
    expect(await checkToken(TOKEN, fakeFetch(new TypeError('Load failed')).f)).toEqual({ ok: false, error: { kind: 'offline' } });
  });
});

describe('finding a run already going', () => {
  it('lists the workflow runs and picks the newest active one', async () => {
    const { f, calls } = fakeFetch(
      json(200, {
        workflow_runs: [
          run(30, 'completed', '2026-12-07T20:00:00Z', 'success'),
          run(20, 'in_progress', '2026-12-07T18:00:00Z'),
          run(25, 'queued', '2026-12-07T19:00:00Z'),
        ],
      }),
    );
    const r = await findActiveRun(TOKEN, f);
    expect(r).toEqual({
      ok: true,
      value: { id: 25, status: 'queued', conclusion: null, event: 'schedule', createdAt: '2026-12-07T19:00:00Z', htmlUrl: 'https://github.com/sweatynipsdev/powder/actions/runs/25' },
    });
    expect(calls[0].url).toBe(`${API}/repos/sweatynipsdev/powder/actions/workflows/update.yml/runs?per_page=10`);
    authed(calls[0]);
  });

  it('can look only for an app-started run (after a 204), never a scheduled one', async () => {
    const runs = {
      workflow_runs: [run(40, 'queued', '2026-12-07T21:31:00Z', null, 'schedule'), run(39, 'queued', '2026-12-07T21:30:05Z', null, 'workflow_dispatch')],
    };
    const r = await findActiveRun(TOKEN, fakeFetch(json(200, runs)).f, (x) => x.event === 'workflow_dispatch');
    expect(r.ok && r.value?.id).toBe(39);
  });

  it('counts a run waiting in the concurrency group as going, so a tap never cancels it', async () => {
    for (const status of ['queued', 'in_progress', 'pending', 'waiting', 'requested']) {
      const r = await findActiveRun(TOKEN, fakeFetch(json(200, { workflow_runs: [run(1, status, '2026-12-07T19:00:00Z')] })).f);
      expect(r.ok && r.value?.id, status).toBe(1);
    }
  });

  it('finds nothing when every run has finished', async () => {
    const r = await findActiveRun(TOKEN, fakeFetch(json(200, { workflow_runs: [run(1, 'completed', '2026-12-07T19:00:00Z', 'failure')] })).f);
    expect(r).toEqual({ ok: true, value: null });
  });
});

describe('starting a run', () => {
  it('dispatches update.yml on main with from_app, asking for the new run back', async () => {
    const { f, calls } = fakeFetch(
      json(200, {
        workflow_run_id: 123,
        run_url: 'https://api.github.com/repos/sweatynipsdev/powder/actions/runs/123',
        html_url: 'https://github.com/sweatynipsdev/powder/actions/runs/123',
      }),
    );
    expect(await dispatchUpdate(TOKEN, f)).toEqual({ ok: true, value: { runId: 123, htmlUrl: 'https://github.com/sweatynipsdev/powder/actions/runs/123' } });
    const c = calls[0];
    expect(c.url).toBe(`${API}/repos/sweatynipsdev/powder/actions/workflows/update.yml/dispatches`);
    expect(c.method).toBe('POST');
    expect(c.headers['content-type']).toBe('application/json');
    // Without return_run_details GitHub answers 204 with no run id (gh CLI sends it too).
    expect(JSON.parse(c.body ?? '')).toEqual({ ref: 'main', inputs: { from_app: 'true' }, return_run_details: true });
    authed(c);
  });

  it("treats a 204 (no run details) as started, with the run still to find", async () => {
    expect(await dispatchUpdate(TOKEN, fakeFetch(new Response(null, { status: 204 })).f)).toEqual({ ok: true, value: null });
    expect(await dispatchUpdate(TOKEN, fakeFetch(json(200, {})).f)).toEqual({ ok: true, value: null });
  });

  it('reports why GitHub refused', async () => {
    expect(await dispatchUpdate(TOKEN, fakeFetch(text(403, '')).f)).toEqual({ ok: false, error: { kind: 'no-permission' } });
  });
});

describe('following a run', () => {
  it('reads one run', async () => {
    const { f, calls } = fakeFetch(json(200, run(123, 'completed', '2026-12-07T21:00:00Z', 'success')));
    expect(await getRun(TOKEN, 123, f)).toEqual({
      ok: true,
      value: {
        id: 123,
        status: 'completed',
        conclusion: 'success',
        event: 'schedule',
        createdAt: '2026-12-07T21:00:00Z',
        htmlUrl: 'https://github.com/sweatynipsdev/powder/actions/runs/123',
      },
    });
    expect(calls[0].url).toBe(`${API}/repos/sweatynipsdev/powder/actions/runs/123`);
    authed(calls[0]);
  });

  const jobs = (fetch: string) => ({
    jobs: [
      { name: 'slot', steps: [] },
      {
        name: 'update',
        steps: [
          { name: 'Check the Open-Meteo budget', conclusion: 'success' },
          { name: FETCH_STEP, conclusion: fetch },
        ],
      },
    ],
  });

  it("reads the run's steps to tell a budget hold from a run that fetched", async () => {
    const { f, calls } = fakeFetch(json(200, jobs('skipped')));
    expect(await fetchSkipped(TOKEN, 123, f)).toEqual({ ok: true, value: true });
    expect(calls[0].url).toBe(`${API}/repos/sweatynipsdev/powder/actions/runs/123/jobs`);
    authed(calls[0]);
    expect(await fetchSkipped(TOKEN, 123, fakeFetch(json(200, jobs('success'))).f)).toEqual({ ok: true, value: false });
    expect(await fetchSkipped(TOKEN, 123, fakeFetch(json(200, { jobs: [] })).f)).toEqual({ ok: true, value: null });
  });

  it('names a step update.yml really has', () => {
    const yml = readFileSync(new URL('../../.github/workflows/update.yml', import.meta.url), 'utf8');
    expect(yml).toContain(`- name: ${FETCH_STEP}\n`);
  });

  const done = (conclusion: string): RunInfo => ({ id: 1, status: 'completed', conclusion, htmlUrl: '', createdAt: '', event: 'workflow_dispatch' });

  it('says what a finished run did', () => {
    expect(classifyFinished(done('success'), true, true, null)).toBe('updated');
    expect(classifyFinished(done('success'), false, true, null)).toBe('updated');
    expect(classifyFinished(done('success'), true, false, true)).toBe('deferred');
    expect(classifyFinished(done('success'), true, false, false)).toBe('not-loaded');
    expect(classifyFinished(done('success'), true, false, null)).toBe('not-loaded');
    expect(classifyFinished(done('success'), false, false, null)).toBe('no-new-data');
    expect(classifyFinished(done('failure'), true, true, null)).toBe('failed');
    expect(classifyFinished(done('cancelled'), false, false, null)).toBe('failed');
    expect(outcomeText('deferred')).toBe('Skipped by the Open-Meteo budget check.');
    expect(outcomeText('not-loaded')).toBe("The update finished, but the new forecasts haven't loaded yet. Reopen the app in a minute.");
    expect(outcomeText('no-new-data')).toBe('That update finished without new forecasts.');
    expect(outcomeText('failed')).toBe('The update failed on GitHub.');
  });
});

describe('the Open-Meteo budget, before tapping', () => {
  const now = new Date('2026-12-07T21:30:00Z');
  const log = (rows: string) => text(200, `timestamp,trigger,weighted_calls\n${rows}`);

  const OLD_DATA = '2026-12-07T08:27:00.000Z';

  it('blocks until a recent run leaves the hour window, reading the public log without the token', async () => {
    const { f, calls } = fakeFetch(log('2026-12-07T21:20:00.000Z,workflow_dispatch,2600\n'));
    expect(await budgetGate(now, 41, OLD_DATA, f)).toEqual(new Date('2026-12-07T22:20:00.000Z'));
    expect(calls[0].url).toBe(OM_LOG_URL);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].cache).toBe('no-store');
  });

  it('allows a run when the budget has room', async () => {
    expect(await budgetGate(now, 41, OLD_DATA, fakeFetch(log(`${OLD_DATA},schedule,2549\n`)).f)).toBeNull();
  });

  it("counts the run behind the data on screen before its row reaches the (cached) log", async () => {
    // A refresh landed at 21:20; the log copy is from before its row was committed.
    expect(await budgetGate(now, 41, '2026-12-07T21:20:00.000Z', fakeFetch(log(`${OLD_DATA},schedule,2549\n`)).f)).toEqual(
      new Date('2026-12-07T22:20:00.000Z'),
    );
  });

  it("doesn't count that run twice once its row is in", async () => {
    // 3,500 + 3,000 + 2,543 is under 9,500; counting the 18:30 run again would go over.
    const rows = '2026-12-07T16:30:00.000Z,schedule,3500\n2026-12-07T18:30:00.000Z,workflow_dispatch,3000\n';
    expect(await budgetGate(now, 41, '2026-12-07T18:30:00.000Z', fakeFetch(log(rows)).f)).toBeNull();
  });

  it("doesn't block when the log can't be read (the workflow still checks)", async () => {
    expect(await budgetGate(now, 41, OLD_DATA, fakeFetch(new TypeError('Load failed')).f)).toBeNull();
    expect(await budgetGate(now, 41, OLD_DATA, fakeFetch(text(404, '')).f)).toBeNull();
  });
});

describe('a run this phone is following', () => {
  const now = new Date('2026-12-07T21:30:00Z');
  const p: Pending = { runId: 123, htmlUrl: 'https://github.com/x', startedAt: '2026-12-07T21:00:00.000Z', baseline: '2026-12-07T08:27:39.649Z', ours: true };

  it('resumes when the app reopens', () => {
    expect(parsePending(JSON.stringify(p), now)).toEqual({ pending: p, expired: null });
  });

  it('gives up after an hour', () => {
    const old = { ...p, startedAt: '2026-12-07T20:29:00.000Z' };
    expect(parsePending(JSON.stringify(old), now)).toEqual({ pending: null, expired: old });
  });

  it('ignores anything else in storage', () => {
    for (const raw of [null, '', 'x', '{}', 'null', JSON.stringify({ ...p, runId: '123' }), JSON.stringify({ ...p, ours: 'yes' }), JSON.stringify({ ...p, startedAt: 'soon' })])
      expect(parsePending(raw, now), String(raw)).toEqual({ pending: null, expired: null });
  });
});

describe('waiting for the new data to show up', () => {
  function script(...values: (string | Error)[]) {
    let loads = 0;
    const sleeps: number[] = [];
    const load = async () => {
      loads++;
      const v = values.shift() ?? 'old';
      if (v instanceof Error) throw v;
      return v;
    };
    const sleep = async (ms: number) => void sleeps.push(ms);
    return { load, sleep, loads: () => loads, sleeps };
  }

  const isNew = (v: string) => v !== 'old';

  it('returns the new copy as soon as generatedAt changes', async () => {
    const s = script('old', 'old', 'new');
    expect(await waitForNewData(s.load, isNew, s.sleep)).toBe('new');
    expect(s.loads()).toBe(3);
    expect(s.sleeps).toEqual([15_000, 15_000]);
  });

  it('tries 4 times, 15 s apart, before saying nothing changed', async () => {
    const s = script();
    expect(await waitForNewData(s.load, isNew, s.sleep)).toBeNull();
    expect(s.loads()).toBe(4);
    expect(s.sleeps).toEqual([15_000, 15_000, 15_000]);
  });

  it('counts a failed load as unchanged and keeps trying', async () => {
    const s = script(new Error('offline'), 'new');
    expect(await waitForNewData(s.load, isNew, s.sleep)).toBe('new');
    expect(s.loads()).toBe(2);
  });
});
