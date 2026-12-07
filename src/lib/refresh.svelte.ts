// The Refresh now button's state: the GitHub token (saved on this phone only), the run being
// followed, and the polling. The GitHub calls and the rules are in refresh.ts.
//   tap → a run already going? follow it : budget allows? dispatch and follow it : "blocked"
//   follow → poll every 20 s → finished → wait for the new data.json → reload, or say why not

import type { DataIndex } from '../../shared/types';
import { loadIndex } from './data';
import {
  budgetGate,
  checkToken,
  classifyFinished,
  cleanToken,
  dispatchUpdate,
  errorText,
  fetchSkipped,
  findActiveRun,
  getRun,
  NOT_FOUND,
  outcomeText,
  type Pending,
  parsePending,
  POLL_MS,
  STILL_RUNNING,
  waitForNewData,
  WATCH_LIMIT_MS,
} from './refresh';
import { reloadData, store } from './store.svelte';

const TOKEN_KEY = 'powder.githubToken';
const RUN_KEY = 'powder.refreshRun';
/** Don't re-read the Open-Meteo log more often than this just for page visits. */
const BUDGET_RECHECK_MS = 60_000;

export type Phase = 'idle' | 'blocked' | 'starting' | 'queued' | 'running' | 'loading' | 'notice';
export type SaveResult = 'saved' | 'saved-unchecked' | 'rejected' | 'empty' | 'storage-blocked';

function storageWorks(): boolean {
  try {
    localStorage.setItem('powder.probe', '1');
    localStorage.removeItem('powder.probe');
    return true;
  } catch {
    return false;
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: nothing is remembered, and Settings says so.
  }
}

export const refresh = $state({
  token: read(TOKEN_KEY),
  storageOk: storageWorks(),
  phase: 'idle' as Phase,
  /** The notice line: an error, or why a finished run brought no new data. */
  message: null as string | null,
  /** The GitHub page of the run being followed, or the one a notice is about. */
  runUrl: null as string | null,
  startedAt: null as string | null,
  /** When the budget allows the next refresh, while `blocked`. */
  nextAt: null as string | null,
});

let pending: Pending | null = null;
let polling = false;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let budgetTimer: ReturnType<typeof setTimeout> | undefined;
let lastBudgetCheck = 0;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const busy = () => ['starting', 'queued', 'running', 'loading'].includes(refresh.phase);

function show(phase: Phase, message: string | null = null, runUrl: string | null = null): void {
  refresh.phase = phase;
  refresh.message = message;
  refresh.runUrl = runUrl;
}

export async function saveToken(raw: string): Promise<SaveResult> {
  if (!refresh.storageOk) return 'storage-blocked';
  const token = cleanToken(raw);
  if (!token) return 'empty';
  const check = await checkToken(token);
  if (!check.ok && check.error.kind === 'bad-token') return 'rejected';
  write(TOKEN_KEY, token);
  refresh.token = token;
  lastBudgetCheck = 0;
  if (refresh.phase === 'notice') show('idle');
  return check.ok ? 'saved' : 'saved-unchecked';
}

export function removeToken(): void {
  write(TOKEN_KEY, null);
  write(RUN_KEY, null);
  refresh.token = null;
  pending = null;
  clearTimeout(pollTimer);
  clearTimeout(budgetTimer);
  refresh.startedAt = null;
  refresh.nextAt = null;
  show('idle');
}

function setBlocked(next: Date, index: DataIndex): void {
  refresh.nextAt = next.toISOString();
  show('blocked');
  clearTimeout(budgetTimer);
  budgetTimer = setTimeout(() => void checkBudget(index, true), Math.max(0, next.getTime() - Date.now()) + 1_000);
}

/**
 * The pre-check, so a button that would only start a deferred run shows as blocked instead.
 * Page visits re-read the log at most once a minute; `force` (a new token, new data, the
 * blocked time passing) always does.
 */
export async function checkBudget(index: DataIndex, force = false): Promise<void> {
  if (refresh.phase !== 'idle' && refresh.phase !== 'blocked') return;
  if (!force && Date.now() - lastBudgetCheck < BUDGET_RECHECK_MS) return;
  lastBudgetCheck = Date.now();
  const next = await budgetGate(new Date(), index.resorts.length, index.generatedAt);
  // A tap may have started a run while the log loaded.
  if (refresh.phase !== 'idle' && refresh.phase !== 'blocked') return;
  if (next) setBlocked(next, index);
  else {
    clearTimeout(budgetTimer);
    refresh.nextAt = null;
    show('idle');
  }
}

export async function startRefresh(index: DataIndex): Promise<void> {
  const token = refresh.token;
  if (!token || pending || busy()) return;
  // Remove (Settings) while this is starting: drop it.
  const removed = () => refresh.token !== token;
  clearTimeout(budgetTimer);
  show('starting');
  const baseline = index.generatedAt;

  // Never dispatch while a run is going: in the `pages` concurrency group a new pending run
  // cancels the one already waiting, which may be a scheduled run.
  const active = await findActiveRun(token);
  if (removed()) return;
  if (!active.ok) return show('notice', errorText(active.error));
  if (active.value) {
    const a = active.value;
    return follow({ runId: a.id, htmlUrl: a.htmlUrl, startedAt: a.createdAt, baseline, ours: false });
  }

  const next = await budgetGate(new Date(), index.resorts.length, index.generatedAt);
  if (removed()) return;
  if (next) return setBlocked(next, index);

  const tapped = Date.now();
  const started = await dispatchUpdate(token);
  if (removed()) return;
  if (!started.ok) return show('notice', errorText(started.error));
  const startedAt = new Date(tapped).toISOString();
  if (started.value) return follow({ ...started.value, startedAt, baseline, ours: true });

  // GitHub accepted the run without saying which it is: look for an app-started run created
  // since the tap (a minute's slack for clock skew), never a scheduled or push run.
  const ours = (r: { event: string; createdAt: string }) => r.event === 'workflow_dispatch' && Date.parse(r.createdAt) >= tapped - 60_000;
  for (const wait of [5_000, 10_000]) {
    await sleep(wait);
    if (removed()) return;
    const found = await findActiveRun(token, undefined, ours);
    if (removed()) return;
    if (found.ok && found.value) return follow({ runId: found.value.id, htmlUrl: found.value.htmlUrl, startedAt, baseline, ours: true });
  }
  show('notice', NOT_FOUND);
}

function follow(p: Pending): void {
  if (!refresh.token) return;
  pending = p;
  write(RUN_KEY, JSON.stringify(p));
  refresh.startedAt = p.startedAt;
  show('queued', null, p.htmlUrl);
  void poll();
}

function finish(message: string | null, runUrl: string | null = null): void {
  pending = null;
  write(RUN_KEY, null);
  clearTimeout(pollTimer);
  refresh.startedAt = null;
  if (message === null) show('idle');
  else show('notice', message, runUrl);
}

async function poll(): Promise<void> {
  clearTimeout(pollTimer);
  const p = pending;
  const token = refresh.token;
  if (!p || !token || polling) return;
  polling = true;
  try {
    // Ask GitHub first: a phone that slept through the run should still get its result.
    const r = await getRun(token, p.runId);
    if (pending !== p) return;
    const overdue = Date.now() - Date.parse(p.startedAt) > WATCH_LIMIT_MS;
    if (!r.ok) {
      // Only a rejected token stops the watch; anything else is retried at the next poll.
      if (r.error.kind === 'bad-token') return finish(errorText(r.error), p.htmlUrl);
      if (overdue) return finish(STILL_RUNNING, p.htmlUrl);
      pollTimer = setTimeout(() => void poll(), POLL_MS);
      return;
    }
    const run = r.value;
    if (run.status !== 'completed') {
      if (overdue) return finish(STILL_RUNNING, p.htmlUrl);
      refresh.phase = run.status === 'in_progress' ? 'running' : 'queued';
      pollTimer = setTimeout(() => void poll(), POLL_MS);
      return;
    }

    let fresh: DataIndex | null = null;
    if (run.conclusion === 'success') {
      refresh.phase = 'loading';
      fresh = await waitForNewData(loadIndex, (d) => d.generatedAt !== p.baseline, sleep);
      if (pending !== p) return;
    }
    let skipped: boolean | null = null;
    if (run.conclusion === 'success' && !fresh && p.ours) {
      const s = await fetchSkipped(token, p.runId);
      if (pending !== p) return;
      skipped = s.ok ? s.value : null;
    }
    const outcome = classifyFinished(run, p.ours, fresh !== null, skipped);
    if (outcome !== 'updated') return finish(outcomeText(outcome), p.htmlUrl);
    try {
      await reloadData(fresh ?? undefined);
    } catch {
      // The index is already in; a resort that failed keeps its old data until next time.
    }
    finish(null);
    // The run that just landed is in the budget now: show when the next one is possible.
    if (store.index) void checkBudget(store.index, true);
  } finally {
    polling = false;
  }
}

/** On app start: pick back up a run this phone was following, even one past the hour (it may have finished). */
export function resumeRefresh(): void {
  const { pending: p, expired } = parsePending(read(RUN_KEY), new Date());
  if (!refresh.token) return write(RUN_KEY, null);
  const run = p ?? expired;
  if (run) follow(run);
}

// Phones pause timers in the background: check as soon as the app is back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pending) void poll();
});
