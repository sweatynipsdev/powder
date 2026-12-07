// The Refresh now button's state: the GitHub token (saved on this phone only), the run being
// followed, and the polling. The GitHub calls and the rules are in refresh.ts.
//   tap → a run already going? follow it : budget allows? dispatch and follow it : "blocked"
//   follow → poll every 20 s → finished → wait for the new data.json → reload, or say why not

import { loadIndex } from './data';
import {
  budgetGate,
  checkToken,
  classifyFinished,
  cleanToken,
  dispatchUpdate,
  errorText,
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
import { reloadData } from './store.svelte';

const TOKEN_KEY = 'powder.githubToken';
const RUN_KEY = 'powder.refreshRun';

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

function setBlocked(next: Date, resorts: number): void {
  refresh.nextAt = next.toISOString();
  show('blocked');
  clearTimeout(budgetTimer);
  budgetTimer = setTimeout(() => void checkBudget(resorts), Math.max(0, next.getTime() - Date.now()) + 1_000);
}

/** The pre-check, so a button that would only start a deferred run shows as blocked instead. */
export async function checkBudget(resorts: number): Promise<void> {
  if (refresh.phase !== 'idle' && refresh.phase !== 'blocked') return;
  const next = await budgetGate(new Date(), resorts);
  // A tap may have started a run while the log loaded.
  if (refresh.phase !== 'idle' && refresh.phase !== 'blocked') return;
  if (next) setBlocked(next, resorts);
  else {
    refresh.nextAt = null;
    show('idle');
  }
}

export async function startRefresh(baseline: string, resorts: number): Promise<void> {
  const token = refresh.token;
  if (!token || pending || busy()) return;
  clearTimeout(budgetTimer);
  show('starting');

  // Never dispatch while a run is going: in the `pages` concurrency group a new pending run
  // cancels the one already waiting, which may be a scheduled run.
  const active = await findActiveRun(token);
  if (!active.ok) return show('notice', errorText(active.error));
  if (active.value) {
    const a = active.value;
    return follow({ runId: a.id, htmlUrl: a.htmlUrl, startedAt: a.createdAt, baseline, ours: false });
  }

  const next = await budgetGate(new Date(), resorts);
  if (next) return setBlocked(next, resorts);

  const started = await dispatchUpdate(token);
  if (!started.ok) return show('notice', errorText(started.error));
  const startedAt = new Date().toISOString();
  if (started.value) return follow({ ...started.value, startedAt, baseline, ours: true });

  // GitHub accepted the run without saying which it is: look for it.
  for (const wait of [5_000, 10_000]) {
    await sleep(wait);
    const found = await findActiveRun(token);
    if (found.ok && found.value) return follow({ runId: found.value.id, htmlUrl: found.value.htmlUrl, startedAt, baseline, ours: true });
  }
  show('notice', NOT_FOUND);
}

function follow(p: Pending): void {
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
  if (Date.now() - Date.parse(p.startedAt) > WATCH_LIMIT_MS) return finish(STILL_RUNNING, p.htmlUrl);
  polling = true;
  try {
    const r = await getRun(token, p.runId);
    if (pending !== p) return;
    if (!r.ok) {
      // Only a rejected token stops the watch; anything else is retried at the next poll.
      if (r.error.kind === 'bad-token') return finish(errorText(r.error), p.htmlUrl);
      pollTimer = setTimeout(() => void poll(), POLL_MS);
      return;
    }
    const run = r.value;
    if (run.status !== 'completed') {
      refresh.phase = run.status === 'in_progress' ? 'running' : 'queued';
      pollTimer = setTimeout(() => void poll(), POLL_MS);
      return;
    }
    let changed = false;
    if (run.conclusion === 'success') {
      refresh.phase = 'loading';
      changed = await waitForNewData(() => loadIndex().then((d) => d.generatedAt), p.baseline, sleep);
      if (pending !== p) return;
      if (changed) {
        try {
          await reloadData();
        } catch {
          // The new data loads next time the app opens.
        }
      }
    }
    const outcome = classifyFinished(run, p.ours, changed);
    if (outcome === 'updated') finish(null);
    else finish(outcomeText(outcome), p.htmlUrl);
  } finally {
    polling = false;
  }
}

/** On app start: pick back up a run this phone was following. */
export function resumeRefresh(): void {
  const { pending: p, expired } = parsePending(read(RUN_KEY), new Date());
  if (!refresh.token) return write(RUN_KEY, null);
  if (p) return follow(p);
  if (expired) {
    write(RUN_KEY, null);
    show('notice', STILL_RUNNING, expired.htmlUrl);
  }
}

// Phones pause timers in the background: check as soon as the app is back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pending) void poll();
});
