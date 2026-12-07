// The Refresh now button's GitHub side: start the "Update forecasts" workflow with the token
// this phone's owner pasted in Settings, follow the run, and tell when new data is out.
// Pure functions with fetch passed in, so they're tested in node; the state, storage and
// timers are in refresh.svelte.ts. The token goes only to api.github.com, in a header: never
// in a URL, never to another host, never logged.

import { nextRefreshAt, type OmLogRow, OM_WEIGHT_PER_RESORT, parseOmLog, RETRY_MARGIN } from '../../shared/omBudget';

export const REPO = 'sweatynipsdev/powder';
export const WORKFLOW = 'update.yml';
const REF = 'main';
export const API = 'https://api.github.com';
/** Public, cross-origin readable, cached up to 5 minutes; the workflow re-checks anyway. */
export const OM_LOG_URL = `https://raw.githubusercontent.com/${REPO}/${REF}/logs/openmeteo.csv`;
/** update.yml's step that spends the Open-Meteo budget: skipped means the budget check held the run. */
export const FETCH_STEP = 'Fetch and process forecast data';
export const POLL_MS = 20_000;
export const WATCH_LIMIT_MS = 3_600_000;
export const DATA_RETRIES = 4;
export const DATA_RETRY_MS = 15_000;
/** How long a full update usually takes, for the progress line. */
export const RUN_MINUTES = 12;

export const STILL_RUNNING = 'Still running on GitHub after an hour.';
export const NOT_FOUND = `Started the update, but couldn't find it on GitHub. It should finish in about ${RUN_MINUTES} min.`;

export type Fetch = typeof fetch;
export type RefreshError =
  | { kind: 'bad-token' }
  | { kind: 'no-permission' }
  | { kind: 'rate-limited' }
  | { kind: 'refused'; message: string }
  | { kind: 'github-down'; status: number }
  | { kind: 'offline' };
export type Result<T> = { ok: true; value: T } | { ok: false; error: RefreshError };
export interface RunInfo {
  id: number;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  createdAt: string;
  /** What started it: schedule, push, workflow_dispatch. */
  event: string;
}
/** The run this phone is following, kept in storage so reopening the app picks it back up. */
export interface Pending {
  runId: number;
  htmlUrl: string;
  startedAt: string;
  /** data.json's generatedAt when the run started: new data is any other value. */
  baseline: string;
  /** Started by this tap (vs. a run that was already going). */
  ours: boolean;
}
export type Outcome = 'updated' | 'deferred' | 'not-loaded' | 'no-new-data' | 'failed';

/** Statuses of a run that hasn't finished, including one waiting in the `pages` concurrency group. */
const ACTIVE = new Set(['queued', 'in_progress', 'pending', 'waiting', 'requested']);

// Wrapped so fetch is never called detached from window.
const defaultFetch: Fetch = (input, init) => fetch(input, init);

export function cleanToken(raw: string): string | null {
  const t = raw.replace(/\s+/g, '');
  return t || null;
}

export function ghHeaders(token: string): Record<string, string> {
  return { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `Bearer ${token}` };
}

export async function errorFrom(res: Response): Promise<RefreshError> {
  const s = res.status;
  if (s === 401) return { kind: 'bad-token' };
  // GitHub signals both its primary limit (remaining 0) and its secondary one (retry-after) on a 403.
  if (s === 429 || (s === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after')))) return { kind: 'rate-limited' };
  if (s === 403 || s === 404) return { kind: 'no-permission' };
  if (s >= 500) return { kind: 'github-down', status: s };
  let message = `HTTP ${s}`;
  if (s === 422) {
    const body = (await readJson(res)) as { message?: unknown } | null;
    if (typeof body?.message === 'string' && body.message) message = body.message;
  }
  return { kind: 'refused', message };
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function call(token: string, path: string, f: Fetch, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Result<Response>> {
  let res: Response;
  try {
    res = await f(API + path, { ...init, headers: { ...ghHeaders(token), ...init.headers } });
  } catch {
    return { ok: false, error: { kind: 'offline' } };
  }
  return res.ok ? { ok: true, value: res } : { ok: false, error: await errorFrom(res) };
}

const runPage = (id: number) => `https://github.com/${REPO}/actions/runs/${id}`;

function toRunInfo(j: unknown): RunInfo {
  const r = (j ?? {}) as Record<string, unknown>;
  const id = Number(r.id);
  return {
    id,
    status: String(r.status ?? ''),
    conclusion: typeof r.conclusion === 'string' ? r.conclusion : null,
    htmlUrl: typeof r.html_url === 'string' ? r.html_url : runPage(id),
    createdAt: String(r.created_at ?? ''),
    event: String(r.event ?? ''),
  };
}

export async function checkToken(token: string, f: Fetch = defaultFetch): Promise<Result<true>> {
  const r = await call(token, `/repos/${REPO}`, f);
  return r.ok ? { ok: true, value: true } : r;
}

/** The newest run of update.yml that hasn't finished (and that `accept` takes), or null. */
export async function findActiveRun(token: string, f: Fetch = defaultFetch, accept: (r: RunInfo) => boolean = () => true): Promise<Result<RunInfo | null>> {
  const r = await call(token, `/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=10`, f);
  if (!r.ok) return r;
  const body = (await readJson(r.value)) as { workflow_runs?: unknown } | null;
  const runs = (Array.isArray(body?.workflow_runs) ? body.workflow_runs : [])
    .map(toRunInfo)
    .filter((x) => ACTIVE.has(x.status) && accept(x))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { ok: true, value: runs[0] ?? null };
}

/**
 * Starts update.yml with from_app. `return_run_details` makes GitHub answer 200 with the new
 * run's id (without it, 204 and no body). `null` when it didn't say which run it is anyway.
 */
export async function dispatchUpdate(token: string, f: Fetch = defaultFetch): Promise<Result<{ runId: number; htmlUrl: string } | null>> {
  const r = await call(token, `/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, f, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: REF, inputs: { from_app: 'true' }, return_run_details: true }),
  });
  if (!r.ok) return r;
  if (r.value.status === 204) return { ok: true, value: null };
  const b = (await readJson(r.value)) as { workflow_run_id?: unknown; html_url?: unknown } | null;
  if (typeof b?.workflow_run_id !== 'number') return { ok: true, value: null };
  return { ok: true, value: { runId: b.workflow_run_id, htmlUrl: typeof b.html_url === 'string' ? b.html_url : runPage(b.workflow_run_id) } };
}

export async function getRun(token: string, runId: number, f: Fetch = defaultFetch): Promise<Result<RunInfo>> {
  const r = await call(token, `/repos/${REPO}/actions/runs/${runId}`, f);
  return r.ok ? { ok: true, value: toRunInfo(await readJson(r.value)) } : r;
}

/** Whether the run skipped its forecast fetch (the budget check held it); null if the step isn't there. */
export async function fetchSkipped(token: string, runId: number, f: Fetch = defaultFetch): Promise<Result<boolean | null>> {
  const r = await call(token, `/repos/${REPO}/actions/runs/${runId}/jobs`, f);
  if (!r.ok) return r;
  const body = (await readJson(r.value)) as { jobs?: { steps?: { name?: unknown; conclusion?: unknown }[] }[] } | null;
  const step = (body?.jobs ?? []).flatMap((j) => j.steps ?? []).find((s) => s.name === FETCH_STEP);
  return { ok: true, value: step ? step.conclusion === 'skipped' : null };
}

/**
 * When the next refresh is allowed, if not now. Reads the public Open-Meteo log (without the
 * token) and makes the workflow's budget call. The log can lag GitHub by up to 5 minutes, so
 * the run behind the data on screen (`generatedAt`, the same timestamp as its log row) counts
 * even before its row shows up. Anything going wrong returns null: the workflow still checks,
 * so a failed pre-check never blocks the button.
 */
export async function budgetGate(now: Date, resorts: number, generatedAt: string | null, f: Fetch = defaultFetch): Promise<Date | null> {
  try {
    const res = await f(OM_LOG_URL, { cache: 'no-store' });
    if (!res.ok) return null;
    const rows: OmLogRow[] = parseOmLog(await res.text());
    const runWeight = resorts * OM_WEIGHT_PER_RESORT;
    const at = generatedAt ? Date.parse(generatedAt) : Number.NaN;
    if (!Number.isNaN(at) && !rows.some((r) => Math.abs(r.at.getTime() - at) < 2_000))
      rows.push({ at: new Date(at), trigger: 'data.json', weight: Math.round(runWeight * RETRY_MARGIN) });
    const next = nextRefreshAt(rows, now, runWeight);
    return next.getTime() > now.getTime() ? next : null;
  } catch {
    return null;
  }
}

/**
 * What a finished run did. `fetchSkipped` (ours only) tells a budget hold from new data that
 * hasn't shown up yet.
 */
export function classifyFinished(run: RunInfo, ours: boolean, dataChanged: boolean, fetchWasSkipped: boolean | null): Outcome {
  if (run.conclusion !== 'success') return 'failed';
  if (dataChanged) return 'updated';
  if (!ours) return 'no-new-data';
  return fetchWasSkipped === true ? 'deferred' : 'not-loaded';
}

export function outcomeText(o: Exclude<Outcome, 'updated'>): string {
  return {
    deferred: 'Skipped by the Open-Meteo budget check.',
    'not-loaded': "The update finished, but the new forecasts haven't loaded yet. Reopen the app in a minute.",
    'no-new-data': 'That update finished without new forecasts.',
    failed: 'The update failed on GitHub.',
  }[o];
}

function isPending(p: unknown): p is Pending {
  if (!p || typeof p !== 'object') return false;
  const x = p as Record<string, unknown>;
  return (
    typeof x.runId === 'number' &&
    Number.isFinite(x.runId) &&
    typeof x.htmlUrl === 'string' &&
    typeof x.startedAt === 'string' &&
    !Number.isNaN(Date.parse(x.startedAt)) &&
    typeof x.baseline === 'string' &&
    typeof x.ours === 'boolean'
  );
}

/** The stored run, split by whether it's past the watch limit (still worth one look at GitHub). */
export function parsePending(raw: string | null, now: Date): { pending: Pending | null; expired: Pending | null } {
  let p: unknown = null;
  try {
    p = raw ? JSON.parse(raw) : null;
  } catch {
    p = null;
  }
  if (!isPending(p)) return { pending: null, expired: null };
  return now.getTime() - Date.parse(p.startedAt) > WATCH_LIMIT_MS ? { pending: null, expired: p } : { pending: p, expired: null };
}

/**
 * After a successful run, Pages can serve the old data.json for a little while. Load it up to
 * `tries` times, `gapMs` apart, and return the first copy that `isNew` accepts, or null.
 */
export async function waitForNewData<T>(
  load: () => Promise<T>,
  isNew: (data: T) => boolean,
  sleep: (ms: number) => Promise<void>,
  tries = DATA_RETRIES,
  gapMs = DATA_RETRY_MS,
): Promise<T | null> {
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(gapMs);
    try {
      const data = await load();
      if (isNew(data)) return data;
    } catch {
      // A failed load counts as unchanged.
    }
  }
  return null;
}

export function errorText(e: RefreshError): string {
  switch (e.kind) {
    case 'bad-token':
      return "GitHub didn't accept the token. It may have expired: paste a new one in Settings.";
    case 'no-permission':
      return "The token can't start updates. It needs Actions: Read and write on powder.";
    case 'rate-limited':
      return "GitHub's rate limit is used up. Try again in a few minutes.";
    case 'refused':
      return `GitHub refused the run: ${e.message}`;
    case 'github-down':
      return `GitHub had a problem (HTTP ${e.status}). Try again in a few minutes.`;
    case 'offline':
      return "Couldn't reach GitHub. Check your connection.";
  }
}
