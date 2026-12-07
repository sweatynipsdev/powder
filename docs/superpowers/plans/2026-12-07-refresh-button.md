# Refresh button — plan

**Goal:** a Refresh now button that starts the update workflow with a token stored on the phone, follows the run, and reloads the data, while respecting the Open-Meteo budget.

**Architecture:**
- **Budget logic** moves to `shared/` so the app and the workflow share it.
- **GitHub calls** live in a pure, tested `src/lib/refresh.ts`.
- **State, storage and polling** live in `src/lib/refresh.svelte.ts`.
- **UI:** a `RefreshLine` component on Favorites and a `#/settings` page.
- **Workflow:** a `from_app` input that sends app runs through the existing budget guard.

**Spec:** `docs/superpowers/specs/2026-12-07-refresh-button-design.md`

**Execution:** inline, one commit per task, on branch `feat/refresh-button`.

## Global constraints (verbatim from the spec)

- **Repo and workflow:** `sweatynipsdev/powder`, workflow file `update.yml`, ref `main`.
- **GitHub API:** base `https://api.github.com`. Headers on every call: `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `Authorization: Bearer <token>`.
  - Dispatch: `POST /repos/sweatynipsdev/powder/actions/workflows/update.yml/dispatches`, body `{"ref":"main","inputs":{"from_app":"true"}}`. A 200 response carries `workflow_run_id` and `html_url`. A 204 with no body is handled too.
  - Active runs: `GET /repos/sweatynipsdev/powder/actions/workflows/update.yml/runs?per_page=10`. A run is active when its `status` is `queued`, `in_progress`, `pending`, `waiting` or `requested`.
  - One run: `GET /repos/sweatynipsdev/powder/actions/runs/<id>`.
  - Token check: `GET /repos/sweatynipsdev/powder`.
- **Open-Meteo log for the app's pre-check:** `https://raw.githubusercontent.com/sweatynipsdev/powder/main/logs/openmeteo.csv`.
- **Budget rule (unchanged):** a run is estimated at `resorts × per-resort weight × 1.15`. Defer when the last 24 h plus the estimate is over **9,500**, or the last 60 min plus the estimate is over **4,900**. A row exactly 24 h (or 60 min) old no longer counts.
- **Per-resort weight in the app:** `OM_WEIGHT_PER_RESORT = 53.94`, pinned by a test to `DET_WEIGHT + ENS_WEIGHT` to two decimals.
- **Storage keys:** `powder.githubToken` (the token, trimmed) and `powder.refreshRun` (JSON `{ runId, htmlUrl, startedAt, baseline, ours }`).
- **Timing:**
  - Poll the run every **20 s** while the app is open.
  - Stop watching **60 min** after the run started.
  - After a successful run, re-fetch `data.json` up to **4 times, 15 s apart**, until `generatedAt` changes.
- **Workflow input:** `from_app`, boolean, default `false`. The budget step runs when `(github.event_name == 'push' && steps.mode.outputs.mode == 'full') || inputs.from_app`.
- **UI copy:** the exact strings in the spec's "What the user sees" table, error list and Settings section.

## Risky inputs (each pinned to a test)

| # | Input | Expected | Test in |
|---|---|---|---|
| 1 | A scheduled run is `pending` or `queued` in the `pages` concurrency group when you tap | No dispatch; follow that run (`ours: false`) | T2 (`findActiveRun` statuses) |
| 2 | Dispatch answers 204 with no body | Treated as started; look the run up (`dispatchUpdate` returns `null`) | T2 |
| 3 | Token pasted with spaces or a trailing newline | Stored trimmed; whitespace-only becomes `null` | T2 (`cleanToken`) |
| 4 | 403 caused by the rate limit (`x-ratelimit-remaining: 0`) vs a permission problem | `rate-limited` vs `no-permission` | T2 |
| 5 | Run succeeds but `data.json` stays old for a short while | Up to 4 fetches 15 s apart before "no new data" | T2 (`waitForNewData`) |
| 6 | Log row exactly 60 min or 24 h old | Not counted; `nextRefreshAt` lands exactly on `row.at + 1h` / `+24h` | T1 |
| 7 | Open-Meteo log unreachable | Button stays enabled; the workflow decides | T2 (`budgetGate` returns `null`) |
| 8 | Pending run older than 60 min when the app opens | Dropped, with "Still running on GitHub after an hour." | T2 (`parsePending`) |
| 9 | Garbage in `powder.refreshRun` | Ignored | T2 (`parsePending`) |
| 10 | e2e or a no-token phone touching the real GitHub API | Never: no calls without a token; e2e catch-all route fails anything unmocked | T5 |
| 11 | App runs renamed `from_app` in only one place | Test fails | T1 (workflow text test) |

## T1. Shared budget check and the workflow input

**Files:**
- Create: `shared/omBudget.ts`.
- Modify:
  - `pipeline/sources/omBudget.ts`: remove the moved code and re-export it from shared.
  - `scripts/omBudget.ts`: the deferral note depends on the trigger.
  - `.github/workflows/update.yml`.
- Test: `test/pipeline/omBudget.test.ts`.

**Produces (`shared/omBudget.ts`, no Node imports):**
```ts
export interface OmLogRow { at: Date; trigger: string; weight: number }
export const RETRY_MARGIN = 1.15;
export const DAY_LIMIT = 9_500;
export const HOUR_LIMIT = 4_900;
export const OM_WEIGHT_PER_RESORT = 53.94;
export function parseOmLog(csv: string): OmLogRow[];
export function budgetCheck(rows: OmLogRow[], now: Date, runWeight: number): { day: number; hour: number; estimate: number; defer: boolean };
/** The earliest moment from `now` on when budgetCheck no longer defers: `now` itself, or the moment a row leaves the 60-min or 24-h window. */
export function nextRefreshAt(rows: OmLogRow[], now: Date, runWeight: number): Date;
```

**Steps:**
- [x] **Tests first**, in `omBudget.test.ts`:
  - `nextRefreshAt` returns `now` with an empty log.
  - With one 2,600-weight row 10 min old and runWeight 41 × 53.94, it returns `row.at + 60 min` exactly. It also returns that time for a row 60 min old minus 1 ms.
  - With three rows inside 24 h whose sum pushes the day over 9,500, it returns the 24-h exit of the oldest row that has to leave.
  - `OM_WEIGHT_PER_RESORT` is close to `DET_WEIGHT + ENS_WEIGHT` to 2 places.
  - The workflow text test: `update.yml` declares `from_app:` under `workflow_dispatch` inputs with `type: boolean`, and the budget step's `if:` contains `inputs.from_app`.
- [x] **Shared module:**
  - Move `OmLogRow`, `parseOmLog`, `budgetCheck`, the limits and `RETRY_MARGIN` to `shared/omBudget.ts`, and add `OM_WEIGHT_PER_RESORT` and `nextRefreshAt`.
  - `nextRefreshAt`'s candidates are `now` plus each row's `at + 3_600_000` and `at + 86_400_000` that is after `now`, sorted. Return the first where `budgetCheck(rows, t, w).defer` is false, or the last candidate.
- [x] **Re-export:** `pipeline/sources/omBudget.ts` re-exports them with `export { … } from '../../shared/omBudget'`, so `scripts/slotCheck.ts`, `scripts/omBudget.ts` and the tests keep their imports.
- [x] **Deferral note:** `scripts/omBudget.ts` writes `This push deploys with the next scheduled run.` for `GITHUB_EVENT_NAME=push`, and otherwise `Nothing was updated; the next scheduled run will update.`
- [x] **`update.yml`:**
  - Add the input `from_app: { description: Started from the app's Refresh button (goes through the Open-Meteo budget check), type: boolean, default: false }`.
  - Change the budget step's `if:` to `(github.event_name == 'push' && steps.mode.outputs.mode == 'full') || inputs.from_app`.
  - Update the comments: the header line about manual runs, and "Scheduled and manual runs never defer" becomes "Scheduled runs and runs started on GitHub never defer; runs from the app's Refresh button do".
- [x] **Checks:** `npx vitest run test/pipeline`, then `actionlint .github/workflows/update.yml`.
- [x] **Commit:** "Budget check in shared/; app-started runs go through it".

## T2. GitHub client logic (`src/lib/refresh.ts`)

**Files:**
- Create: `src/lib/refresh.ts`.
- Test: `test/app/refresh.test.ts`.

**Consumes:** `parseOmLog`, `nextRefreshAt`, `OM_WEIGHT_PER_RESORT` from `shared/omBudget`.

**Produces:**
```ts
export const REPO = 'sweatynipsdev/powder';
export const WORKFLOW = 'update.yml';
export const API = 'https://api.github.com';
export const OM_LOG_URL = 'https://raw.githubusercontent.com/sweatynipsdev/powder/main/logs/openmeteo.csv';
export const POLL_MS = 20_000;
export const WATCH_LIMIT_MS = 3_600_000;
export const DATA_RETRIES = 4;
export const DATA_RETRY_MS = 15_000;
export const RUN_MINUTES = 12;
export type Fetch = typeof fetch;
export type RefreshError =
  | { kind: 'bad-token' } | { kind: 'no-permission' } | { kind: 'rate-limited' }
  | { kind: 'refused'; message: string } | { kind: 'github-down'; status: number } | { kind: 'offline' };
export type Result<T> = { ok: true; value: T } | { ok: false; error: RefreshError };
export interface RunInfo { id: number; status: string; conclusion: string | null; htmlUrl: string; createdAt: string }
export interface Pending { runId: number; htmlUrl: string; startedAt: string; baseline: string; ours: boolean }
export type Outcome = 'updated' | 'deferred' | 'no-new-data' | 'failed';

export function cleanToken(raw: string): string | null;
export function ghHeaders(token: string): Record<string, string>;
export async function errorFrom(res: Response): Promise<RefreshError>;
export async function checkToken(token: string, f?: Fetch): Promise<Result<true>>;
export async function findActiveRun(token: string, f?: Fetch): Promise<Result<RunInfo | null>>;
export async function dispatchUpdate(token: string, f?: Fetch): Promise<Result<{ runId: number; htmlUrl: string } | null>>;
export async function getRun(token: string, runId: number, f?: Fetch): Promise<Result<RunInfo>>;
export async function budgetGate(now: Date, resorts: number, f?: Fetch): Promise<Date | null>;
export function classifyFinished(run: RunInfo, ours: boolean, dataChanged: boolean): Outcome;
export function parsePending(raw: string | null, now: Date): { pending: Pending | null; expired: Pending | null };
export async function waitForNewData(load: () => Promise<string>, baseline: string, sleep: (ms: number) => Promise<void>, tries?: number, gapMs?: number): Promise<boolean>;
export function errorText(e: RefreshError): string;
```

**Behavior:**
- **`cleanToken`** removes all whitespace; an empty result is `null`.
- **`errorFrom`:**
  - 401 → `bad-token`.
  - 403 or 429 with header `x-ratelimit-remaining: 0` → `rate-limited`.
  - Other 403, and 404 → `no-permission`.
  - 422 → `refused` with the body's `message`, or `HTTP 422` if there isn't one.
  - ≥500 → `github-down`.
  - Anything else → `refused` with `HTTP <code>`.
- **Network failures:** every call turns a thrown `fetch` into `offline`.
- **`findActiveRun`:**
  - Reads `workflow_runs` and returns the newest whose status is in `{queued, in_progress, pending, waiting, requested}`, or `null`.
  - Maps `html_url` → `htmlUrl` and `created_at` → `createdAt`.
- **`dispatchUpdate`:**
  - POSTs the body from the constraints with `Content-Type: application/json`.
  - A 200 with `workflow_run_id` → `{ runId, htmlUrl }`; a 204 (or 200 without an id) → `null`.
- **`budgetGate`:**
  - Fetches `OM_LOG_URL` with `{ cache: 'no-store' }` and **no** Authorization header.
  - Returns `nextRefreshAt(...)` when it's later than `now`, otherwise `null`. Any failure returns `null`.
  - runWeight = `resorts × OM_WEIGHT_PER_RESORT`.
- **`classifyFinished`:**
  - Conclusion `success` and `dataChanged` → `updated`.
  - `success` without new data → `deferred` if `ours`, else `no-new-data`.
  - Anything else → `failed`.
- **`parsePending`:**
  - Invalid JSON or wrong types → both `null`.
  - `now - startedAt > WATCH_LIMIT_MS` → `{ pending: null, expired }`.
- **`waitForNewData`:**
  - Calls `load` up to `tries` times, sleeping `gapMs` between calls (not before the first).
  - Returns `true` as soon as a result differs from `baseline`. A throwing `load` counts as unchanged.
- **`errorText`:** the spec's strings exactly.

**Steps:**
- [x] **Tests first** with a fake `fetch` that records URL, method, headers and body, and returns scripted `Response`s:
  - Request shape for each call, including the Authorization header and no Authorization header on the raw log.
  - Every row of the error mapping, including rate-limited 403 vs permission 403.
  - `offline` on a thrown fetch.
  - `findActiveRun` for each active status, completed runs ignored, newest first.
  - The 204 and 200 dispatch results.
  - `budgetGate` blocked, allowed, and on fetch failure.
  - All four `classifyFinished` outcomes.
  - `parsePending` for valid, expired and garbage values.
  - `cleanToken` with `'  github_pat_x\n'` and `'   '`.
  - `waitForNewData`: change on the 3rd try, never changing (4 calls, 3 sleeps), and throwing.
  - `errorText` for each kind.
- [x] **Implement** `src/lib/refresh.ts`.
- [x] **Checks:** `npx vitest run test/app`.
- [x] **Commit:** "Refresh: GitHub client logic".

## T3. Refresh state, storage and data reload

**Files:**
- Create: `src/lib/refresh.svelte.ts`.
- Modify: `src/lib/store.svelte.ts` (add `reloadData`).

**Consumes:** everything from T2, plus `loadIndex` from `src/lib/data.ts`.

**Produces:**
```ts
export type Phase = 'idle' | 'blocked' | 'starting' | 'queued' | 'running' | 'loading' | 'notice';
export const refresh: {
  token: string | null; storageOk: boolean; phase: Phase;
  message: string | null; runUrl: string | null; startedAt: string | null; nextAt: string | null;
};
export function saveToken(raw: string): Promise<'saved' | 'saved-unchecked' | 'rejected' | 'empty' | 'storage-blocked'>;
export function removeToken(): void;
export function checkBudget(resorts: number): Promise<void>;
export function startRefresh(baseline: string, resorts: number): Promise<void>;
export function resumeRefresh(): void;
// store.svelte.ts
export function reloadData(): Promise<void>;
```

**Behavior:**
- **Storage:** reads and writes go through `try/catch`. `storageOk` is false when `localStorage` throws on a probe write.
- **`saveToken`:**
  - Runs `cleanToken`, then `checkToken`.
  - `ok` → store and return `saved`.
  - `bad-token` → don't store; return `rejected`.
  - Any other error → store and return `saved-unchecked`.
- **`checkBudget`:** only acts in `idle` or `blocked`. It sets `blocked` with `nextAt`, plus a timer that calls `checkBudget` again at `nextAt`, or it sets `idle`.
- **`startRefresh`:**
  - Sets `starting`.
  - Follows an active run if there is one (`ours: false`, `startedAt` = its `createdAt`).
  - Otherwise runs `budgetGate` (blocked → `blocked`, stop), then dispatches.
  - On a `null` dispatch, looks for the run with `findActiveRun` after 5 s and 15 s. If neither finds it: `notice` with `Started the update, but couldn't find it on GitHub. It should finish in about 12 min.`
  - Writes the pending run, polls immediately, then every `POLL_MS`.
- **Poll:**
  - `getRun` → `queued` or `running` from `status`.
  - On `completed`: `success` → `loading` and `waitForNewData(() => loadIndex().then(d => d.generatedAt), baseline, sleep)`; changed → `reloadData()`.
  - Then `classifyFinished`: `updated` → `idle`, anything else → `notice` with its text and `runUrl`. Clear the pending run.
  - A 401 → `notice` with the error text, pending cleared. Other errors keep polling.
  - When `now - startedAt > WATCH_LIMIT_MS` → `notice` "Still running on GitHub after an hour.", pending cleared.
  - On `visibilitychange` to visible while a run is pending, poll now.
- **`resumeRefresh`:** runs `parsePending` on the stored value. `pending` → resume polling; `expired` → the hour notice.
- **`reloadData`:** fetch the index and assign it (keeping the old one until then); reset `indexPromise` to a resolved promise; clear `resortPromises`; `ensureResorts(Object.keys(store.resorts))`.

**Steps:**
- [x] **Implement** both files. This is UI state with no node test harness for runes; it's covered by T5's browser checks.
- [x] **Checks:** `npm run typecheck`, which must show 0 errors and 0 warnings.
- [x] **Commit:** "Refresh: state, storage, polling and data reload".

## T4. UI: RefreshLine, Settings, route, footer link

**Files:**
- Create: `src/components/RefreshLine.svelte`, `src/routes/Settings.svelte`.
- Modify:
  - `src/lib/router.svelte.ts`: a `settings` route and a header comment line.
  - `src/App.svelte`: render Settings before the `store.index` branch, and call `resumeRefresh()` once.
  - `src/routes/Favorites.svelte`: swap in `RefreshLine` and make the footer always render with the Settings link.

**Consumes:** `refresh`, `saveToken`, `removeToken`, `checkBudget`, `startRefresh` (T3); `errorText` and `RUN_MINUTES` (T2); `timeAgo` and `clockTime` from `src/lib/display`.

**Behavior:**
- **RefreshLine:**
  - Props: `{ index: DataIndex }`. It keeps the `.updated` layout: a line (`aria-live="polite"`) plus a `.pill` button **Refresh now**, shown only when `refresh.token`.
  - Line text per phase, as in the spec table:
    - Running: `Updating · about 12 min, started N min ago`, with `just now` when N < 1.
    - Notice: shows `refresh.message` and a **View run** link (`target="_blank"`, `rel="noopener"`) when `runUrl` is set.
  - The button is disabled in `blocked`, `starting`, `queued`, `running` and `loading`.
  - An `$effect` calls `checkBudget(index.resorts.length)` when a token is present.
  - A 30 s ticking `now` keeps "started N min ago" current.
- **Settings:** the spec's copy and steps. The field is `type="password" autocomplete="off" autocapitalize="off" spellcheck="false"`. Results show in a `role="status"` line.
- **Footer:** `<p><a href="#/settings">Settings</a></p>` always, with the ENSO and cost lines as before.

**Steps:**
- [x] **Implement.**
- [x] **Checks:** `npm run typecheck`, which must show 0 errors and 0 warnings.
- [x] **Commit:** "Refresh: button on Favorites and a Settings page".

## T5. Browser checks

**Files:**
- Modify: `scripts/e2e.ts`.

**Steps:**
- [x] **Main WebKit context:** route `https://api.github.com/**` to record every call and fulfill 599. Check `the app makes no GitHub calls without a token` and `no Refresh button without a token`. Add a `settings` screenshot via the footer link.
- [x] **New WebKit context "refresh"**, using `page.clock.install()`:
  - **Routes:**
    - The catch-all (registered first).
    - `GET …/repos/sweatynipsdev/powder` → 200.
    - `GET …/workflows/update.yml/runs*` → `{ workflow_runs: [] }`.
    - `POST …/dispatches` → 200 `{ workflow_run_id: 123, run_url, html_url }`.
    - `GET …/actions/runs/123`: 1st call queued, 2nd in_progress, after that completed/success.
    - `raw.githubusercontent.com/**` → a header-only log.
    - `**/data/data.json` → the real file, with `generatedAt` set to now once the run has completed.
  - **Settings flow:** fill the token, Save → `Saved. GitHub accepted the token.` and `Token saved (…`.
  - **Tap flow:** go to Favorites, tap **Refresh now** → `Refresh queued on GitHub…`. `clock.fastForward(20_000)` → `Updating · about 12 min`, then screenshot `refresh-running.png`. Fast-forward again → `Updated just now`.
  - **Blocked:** reload with a log row of 2,600 weight 10 min old → the button is disabled and `Next refresh possible` shows.
  - **401:** dispatch → 401 → the text contains `paste a new one in Settings`.
  - **Remove:** Settings → Remove → the token field is back.
- [x] **Checks:** `npm run build && npm run e2e`, then look at `screens/settings.png` and `screens/refresh-running.png`.
- [x] **Commit:** "Refresh: browser checks".

## T6. Docs

**Files:**
- Modify: `AGENTS.md`, `README.md`.

**Steps:**
- [x] **AGENTS.md:**
  - Rules: add after "No API keys…": "The one exception is the Refresh button's GitHub token: each phone's owner pastes it in Settings, and it stays in that phone's storage. It's never in code, the bundle or the repo. Any future Pages site on this account shares its storage (same origin)."
  - "Where things are": `src/lib/refresh*.ts`.
  - Open-Meteo bullet: app-started runs count against the budget too.
- [x] **README.md:** a short "Refresh button" section with the token steps and what a tap costs (≈2,500 Open-Meteo calls, a few cents of Haiku).
- [x] **Commit:** "Docs: Refresh button".

## Finish

- [ ] Whole-branch review with the `code-review` skill, pointed at the Rulings below. Fix every finding in one batch.
- [ ] Final checks: `npm test`, `npm run typecheck`, `npm run build`, `npm run e2e`, and look at the screenshots.
- [ ] Report the results and the rulings, then ask Mikey about merging and pushing. Pushing triggers a full update, because `update.yml` changes.
- [ ] After the push, and with Mikey's OK: he makes the token, pastes it, and taps once live.

## Rulings

- Ruling: a 403 with a `retry-after` header also counts as `rate-limited`, and so does any 429 (the spec named only `x-ratelimit-remaining: 0`) — GitHub's secondary rate limit answers 403 with `retry-after` and no zero count, and calling that a permission problem would send Mikey to remake a good token — cost if wrong: a real permission 403 that carries `retry-after` reads as "rate limit used up"; no such response is documented.
- Ruling: the finished-run and give-up texts live in `refresh.ts` (`outcomeText`, `STILL_RUNNING`, `NOT_FOUND`) next to `errorText` — keeps every string the app shows about a run in one tested place — cost if wrong: none; the copy matches the spec.
- Ruling: a 200 dispatch reply without a numeric `workflow_run_id` is handled like a 204 (look the run up) — same recovery path, no new state — cost if wrong: none.
- Ruling: the blocked line keeps the age, `Updated 2h ago · next refresh possible Sun 3:10 PM`, instead of only `Next refresh possible …` — right after a refresh the hourly budget always blocks for an hour, and dropping "Updated …" would hide that the refresh just worked — cost if wrong: a longer line on narrow phones (it wraps).
- Ruling: after a real refresh the line reads about "Updated 11 min ago", not "Updated just now" — `generatedAt` is when the pipeline fetched, roughly 10 minutes before the deploy lands, and the line should show the data's real age — cost if wrong: none; e2e sets `generatedAt` to now, so it checks "just now".
- Ruling: for a run that was already going, the 60-minute watch limit counts from the run's `created_at` — that's when it really started, and it's what "started N min ago" shows — cost if wrong: a run created long before the tap is given up on sooner.
- Ruling: the budget pre-check doesn't run while a notice is showing; tapping re-checks — keeps the notice (e.g. "The update failed on GitHub") on screen until Mikey acts — cost if wrong: a blocked budget only shows after a tap in that state.
- Ruling: Settings adds two strings not in the spec, `Paste a token first.` and `Token removed.`, and highlights no tab — feedback for an empty save and a removal — cost if wrong: none.

### Whole-branch review (2026-12-07)

Ten findings. Eight were fixed in one batch; two are left as they are, with the reason recorded.

- Ruling (fixed #3): the dispatch body adds `return_run_details: true` — confirmed in the gh CLI source (`pkg/cmd/workflow/run/run.go`): without it GitHub answers 204 with no run id, so every real tap would have gone through the 15-second lookup. The e2e mock always answered 200, which hid it. The spec's constraint is updated — cost if wrong: none; gh sends the same field.
- Ruling (fixed #1): the poll asks GitHub for the run before applying the 60-minute limit, and a pending run past the hour is still followed on app start — a phone that slept through the run gets its real result instead of "Still running" — cost if wrong: one extra API call for a run that really is stuck.
- Ruling (fixed #2): after new data lands, the budget is re-checked (forced). `budgetGate` also counts the run behind the data on screen (`generatedAt` equals its log row's timestamp) when the log copy doesn't have that row yet — raw.githubusercontent caches up to 5 minutes and the row is committed at the end of the run, so re-checking alone would still show an enabled button that only starts a deferred run — cost if wrong: if a future pipeline wrote generatedAt and the log time differently, a run could be counted twice (2 s match window), blocking a refresh that would be allowed.
- Ruling (fixed #4): the 204 fallback only adopts a `workflow_dispatch` run created after the tap (a minute's slack for clock skew) — a scheduled or push run must never be taken for ours — cost if wrong: a manual run started on GitHub within that minute could be adopted; it's still a real update.
- Ruling (fixed #5): our run that succeeds without new data asks GitHub which steps ran. If `Fetch and process forecast data` was skipped it's "Skipped by the Open-Meteo budget check"; otherwise it's the new `not-loaded` text — a slow Pages update must not be blamed on the budget. A test pins the step name to `update.yml` — cost if wrong: if the jobs call fails, the message says "haven't loaded yet" even for a budget hold.
- Ruling (fixed #7): `startRefresh` stops after any await if the token changed (Remove during "Starting…"), and `follow` won't start without a token — cost if wrong: none.
- Ruling (fixed #8): `waitForNewData` returns the new index and `reloadData(fresh)` uses it, so data.json is fetched once. Resort files that fail keep their old data — cost if wrong: none.
- Ruling (fixed #10): page visits re-read the Open-Meteo log at most once a minute; a new token, new data and the blocked time passing force a re-read — cost if wrong: a log change inside that minute shows on the next forced check or the tap (which re-checks).
- Ruling (not changed, #6): the Settings check can't prove the token has "Actions: Read and write". Fine-grained tokens can read public repos, and no read-only endpoint needs Actions write. The first tap reports a missing permission in plain words — cost if wrong: one failed tap after setting up a token with the wrong permission.
- Ruling (not changed, #9): `OM_WEIGHT_PER_RESORT = 53.94` stays a constant pinned by a test to `DET_WEIGHT + ENS_WEIGHT` — deriving it in `shared/` means moving the pipeline's model and variable lists out of `pipeline/sources/openMeteo.ts`, a refactor outside this feature, and the test fails CI the moment they drift — cost if wrong: one manual edit when the models change.
