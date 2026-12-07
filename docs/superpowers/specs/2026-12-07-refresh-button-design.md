# Refresh button — design

**Status:** approved in chat 2026-12-07.

## Goal

A **Refresh now** button in the app that starts the "Update forecasts" workflow, shows its progress, and reloads the data when it finishes, without letting repeated taps exhaust Open-Meteo's free tier.

## Decisions (chat, 2026-12-07)

- **The app calls GitHub directly with a token the phone's owner pastes in.** Mikey chose this over an iOS Shortcut (no in-app button) and a serverless proxy (needs an account). He accepted that it bends AGENTS.md's "No API keys in the app or the repo" rule: the token is never in code, the bundle, or the repo, only in one phone's storage.
- **The token is a fine-grained GitHub token** limited to the powder repo with "Actions: Read and write".
- **The token is entered in a Settings page**, reached by a **Settings** link in the Favorites footer. It has to be pasted inside the installed app, because iOS keeps a home-screen app's storage separate from Safari's.
- **Runs started from the app go through the Open-Meteo budget guard**, the same one pushes use. Scheduled runs, and manual runs started on GitHub, still never defer.
- **The app checks the budget before starting a run** and disables the button with the next allowed time, so a tap never starts a run that will only defer. The workflow still has the final say.

## Constraints

- **Repo and workflow:** `sweatynipsdev/powder`, workflow file `update.yml`, ref `main`.
- **GitHub API:** base `https://api.github.com`. Headers on every call: `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `Authorization: Bearer <token>`.
  - Dispatch: `POST /repos/sweatynipsdev/powder/actions/workflows/update.yml/dispatches`, body `{"ref":"main","inputs":{"from_app":"true"},"return_run_details":true}`. With `return_run_details` the 200 response carries `workflow_run_id` and `html_url`; without it GitHub answers 204 with no body. A 204 is handled too (see the data flow).
  - Run steps: `GET /repos/sweatynipsdev/powder/actions/runs/<id>/jobs`. When step `Fetch and process forecast data` was skipped, the budget check held the run.
  - Active runs: `GET /repos/sweatynipsdev/powder/actions/workflows/update.yml/runs?per_page=10`. A run is active when its `status` is `queued`, `in_progress`, `pending`, `waiting` or `requested`.
  - One run: `GET /repos/sweatynipsdev/powder/actions/runs/<id>`.
  - Token check: `GET /repos/sweatynipsdev/powder`.
- **Open-Meteo log for the app's pre-check:** `https://raw.githubusercontent.com/sweatynipsdev/powder/main/logs/openmeteo.csv`. It allows cross-origin reads and is cached up to 5 minutes, which is fine because the workflow re-checks.
- **Budget rule (unchanged):** a run is estimated at `resorts × per-resort weight × 1.15`. Defer when the last 24 h plus the estimate is over **9,500**, or the last 60 min plus the estimate is over **4,900**. A row exactly 24 h (or 60 min) old no longer counts.
- **Per-resort weight in the app:** `OM_WEIGHT_PER_RESORT = 53.94`, pinned by a test to `DET_WEIGHT + ENS_WEIGHT` to two decimals.
- **Storage keys:** `powder.githubToken` (the token, trimmed) and `powder.refreshRun` (JSON `{ runId, htmlUrl, startedAt, baseline, ours }`).
- **Timing:**
  - Poll the run every **20 s** while the app is open.
  - Stop watching **60 min** after the run started and say it's still running.
  - After a successful run, re-fetch `data.json` up to **4 times, 15 s apart**, until `generatedAt` changes.
- **Workflow input:** `from_app`, boolean, default `false`. The budget step runs when `(github.event_name == 'push' && steps.mode.outputs.mode == 'full') || inputs.from_app`.

## What the user sees

On Favorites, the "Updated …" line becomes a component. It shows the normal line when the phone has no token, and otherwise:

| State | Line | Button |
|---|---|---|
| Ready | `Updated 2h ago · refreshes early morning and evening` | **Refresh now** |
| Budget blocks a run | `Next refresh possible Sun 3:10 PM` (Pacific, `clockTime`) | Disabled |
| Starting | `Starting…` | Disabled |
| Queued | `Refresh queued on GitHub…` | Disabled |
| Running | `Updating · about 12 min, started 3 min ago` | Disabled |
| Loading data | `Loading the new forecasts…` | Disabled |
| Done | The ready line, which now reads `Updated just now` | **Refresh now** |
| Deferred (our run, fetch step skipped) | `Skipped by the Open-Meteo budget check.` + **View run** | **Refresh now** |
| Our run fetched, but no new data showed | `The update finished, but the new forecasts haven't loaded yet. Reopen the app in a minute.` + **View run** | **Refresh now** |
| Watched run, no new data | `That update finished without new forecasts.` + **View run** | **Refresh now** |
| Run failed | `The update failed on GitHub.` + **View run** | **Refresh now** |
| Watching for over 60 min | `Still running on GitHub after an hour.` + **View run** | **Refresh now** |
| Error | The error's text (below) | **Refresh now** |

**Error text:**
- `bad-token` (401): `GitHub didn't accept the token. It may have expired: paste a new one in Settings.`
- `no-permission` (403 not from rate limiting, or 404): `The token can't start updates. It needs Actions: Read and write on powder.`
- `rate-limited` (403 or 429 with `x-ratelimit-remaining: 0`): `GitHub's rate limit is used up. Try again in a few minutes.`
- `refused` (422): `GitHub refused the run: <message from GitHub>`
- `github-down` (5xx): `GitHub had a problem (HTTP <code>). Try again in a few minutes.`
- `offline` (fetch threw): `Couldn't reach GitHub. Check your connection.`

**Settings page (`#/settings`):**
- Title "Settings" and a "Refresh button" section: `Paste a GitHub token to get a Refresh now button on Favorites. It stays on this phone only.`
- Steps:
  1. Open github.com/settings/personal-access-tokens/new (a link).
  2. Name it "powder refresh" and pick the longest expiry offered.
  3. Under Repository access choose "Only select repositories", then powder.
  4. Under Permissions, set Actions to "Read and write".
  5. Generate it, copy it, and paste it below inside the installed app.
- A password field, plus **Save**.
- **When saved:** `Token saved (…abcd)` (last 4 characters) and **Remove**.
- **Save results:**
  - `Saved. GitHub accepted the token.`
  - `GitHub didn't accept that token.` The token is not saved.
  - `Saved, but couldn't check it with GitHub right now.`
- **Storage blocked:** `This browser won't let Powder save anything (private browsing?), so the token can't be stored.`

## Units

- **`shared/omBudget.ts` (new):** the budget pieces both sides need, with no Node imports.
  - `OmLogRow`, `parseOmLog`, `budgetCheck`, `DAY_LIMIT`, `HOUR_LIMIT`, `RETRY_MARGIN`, `OM_WEIGHT_PER_RESORT`.
  - `nextRefreshAt(rows, now, runWeight): Date`, which returns `now` when a run is allowed now.
  - `pipeline/sources/omBudget.ts` re-exports these, so existing imports keep working.
- **`src/lib/refresh.ts` (new, pure, unit-tested):**
  - GitHub calls, each taking an injected `fetch`: `checkToken`, `findActiveRun`, `dispatchUpdate`, `getRun`.
  - `classifyFinished`, `parsePending`, `cleanToken`, `waitForNewData`, `errorText`.
- **`src/lib/refresh.svelte.ts` (new):** the `$state` the UI reads; token and pending-run storage; tap → check → dispatch or follow → poll → reload; resuming a pending run when the app opens.
- **`src/lib/store.svelte.ts`:** `reloadData()` re-fetches `data.json` and every resort already loaded, keeping the old data on screen until the new data arrives.
- **`src/components/RefreshLine.svelte` (new):** the line and button above.
- **`src/routes/Settings.svelte` (new)** and a `settings` route in `router.svelte.ts`. `App.svelte` renders Settings without waiting for `data.json`. The Favorites footer always renders, with the Settings link.
- **`.github/workflows/update.yml`:** the `from_app` input, the budget step condition, and updated comments.
- **`scripts/omBudget.ts`:** the deferral note depends on the trigger. A push says it deploys with the next scheduled run; an app run says nothing was updated and the next scheduled run will update.

## Data flow on a tap

1. If the phone holds a pending run, follow it and stop here.
2. Find an active run of `update.yml`. If there is one, follow it with `ours: false`. Never dispatch while a run is active: the workflow's `pages` concurrency group lets a new pending run cancel an older pending one, such as a scheduled run.
3. Fetch the Open-Meteo log and compute `nextRefreshAt`. If it's in the future, show it and stop. If the log can't be fetched, carry on.
4. Dispatch the run. On 200, follow `workflow_run_id`. On 204, look for the run with `findActiveRun` after 5 s and again after 15 s. If neither finds it, show `Started the update, but couldn't find it on GitHub. It should finish in about 12 min.` and stop.
5. Save the pending run (`baseline` = the current `generatedAt`).
6. Poll every 20 s until `status == completed`.
7. On `success`, call `waitForNewData`. If `generatedAt` changed, reload the data, clear the pending run and show Ready. If it didn't, show Deferred for our run or "no new forecasts" for a watched run.
8. On any other conclusion, show "failed" with View run.

The Favorites component also calls the budget pre-check when it mounts with a token, so a blocked button shows before a tap.

## Failure handling

- **Any GitHub error:** shows its text. The pending run is kept only when the run was already started.
- **Polling errors** (offline, 5xx): keep the pending run and retry at the next poll. Only a 401 stops polling.
- **Storage blocked:** no token can be saved, so no button. Settings says why.
- **App closed mid-run:** the pending run resumes on the next open. A pending run more than 60 min old is dropped with "Still running on GitHub after an hour."

## Security

- **Where the token lives:** only in `localStorage` for `sweatynipsdev.github.io`. It's never logged, never put in a URL, and sent only to `api.github.com`.
- **Same-origin exposure:** today powder is the account's only Pages site. A future Pages repo on the same account would share that storage, and that is noted in AGENTS.md.
- **What a leaked token could do:** run, cancel, re-run or delete powder's workflow runs. It can't touch code, secrets, or other repos.
- **No raw HTML:** the app renders none (`{@html}` is unused), so injected data text can't run script.
- **The e2e checks** route every `api.github.com` request to a mock, with a catch-all that fails, so tests can never start a real run.

## Testing

- **Unit (vitest, node):**
  - `nextRefreshAt` and the per-resort weight pin.
  - Workflow text checks: `from_app` is declared, and the budget step checks it.
  - Every `refresh.ts` function, with a fake `fetch`: request shapes, error mapping, active-run statuses, the 204 fallback, `parsePending` expiry, `cleanToken`, `waitForNewData` retries, and `classifyFinished`.
- **Browser (e2e, WebKit, GitHub mocked, Playwright clock):**
  - With no token there's no button, and the Settings link works.
  - Settings saves and removes a token.
  - A tap walks through queued → updating → loading → `Updated just now`.
  - A heavy log disables the button with `Next refresh possible`.
  - A 401 shows the Settings hint.
  - Screenshots: `settings.png`, `refresh-running.png`.
- **Live:** after merge, Mikey makes the token and taps once, with his OK, since that's a real run.

## Out of scope

- Showing the button to anyone without a token, or sharing a token across phones.
- Cancelling a run from the app.
- A refresh button on resort pages.
- Push notifications when a run finishes.
