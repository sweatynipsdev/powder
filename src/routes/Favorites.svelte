<script lang="ts">
  import type { DataIndex } from '../../shared/types';
  import AlertsBanner from '../components/AlertsBanner.svelte';
  import AlertsMissing from '../components/AlertsMissing.svelte';
  import ElevationToggle from '../components/ElevationToggle.svelte';
  import FavoriteRow from '../components/FavoriteRow.svelte';
  import RefreshLine from '../components/RefreshLine.svelte';
  import { fmtDay } from '../lib/display';
  import { bestFavorite } from '../lib/favorites';
  import { favorites, followed } from '../lib/favorites.svelte';
  import { alertsMissing } from '../lib/issues';
  import { resortHref } from '../lib/router.svelte';
  import { travelWarning } from '../lib/travel';

  interface Props {
    index: DataIndex;
  }

  let { index }: Props = $props();
  let shown = $derived(followed(index.resorts));
  let best = $derived(bestFavorite(index.ranking, favorites.ids));
  // When nothing is open (pre-season), the pick is about snow, not a ski day: say so.
  let bestResort = $derived(best ? index.resorts.find((r) => r.id === best!.resortId) : undefined);
  let bestStatus = $derived(bestResort?.status);
  let warning = $derived(best && bestResort ? travelWarning(bestResort.alerts, best.day, alertsMissing(index.sources[best.resortId])) : null);
  let noAlerts = $derived(shown.filter((r) => alertsMissing(index.sources[r.id])));
  let alerts = $derived(
    [...new Map(shown.flatMap((r) => r.alerts.filter((a) => a.winter)).map((a) => [a.headline, a])).values()],
  );
  const name = (id: string) => index.resorts.find((r) => r.id === id)?.shortName ?? id;
</script>

<div class="stack">
  <div class="head">
    <h1>Favorites</h1>
    <ElevationToggle />
  </div>
  <RefreshLine {index} />

  <AlertsBanner {alerts} />
  {#if noAlerts.length}
    <AlertsMissing names={noAlerts.length < shown.length ? noAlerts.map((r) => r.shortName) : []} />
  {/if}

  {#if favorites.ready && !favorites.chosen}
    <a class="card hint" href="#/resorts">Showing the default resorts · <strong>Pick yours →</strong></a>
  {/if}

  {#if best}
    <a class="card best" href={resortHref(best.resortId)}>
      <span class="small label">{bestStatus?.state === 'open' ? 'Best bet this week' : 'Best snow this week'}</span>
      <strong>{name(best.resortId)} · {fmtDay(best.day)}</strong>
      {#if bestStatus && bestStatus.state !== 'open'}<span class="small muted">{bestStatus.text}</span>{/if}
      <span class="secondary small">{best.reason}</span>
      {#if warning}<span class="small travel">⚠ {warning}</span>{/if}
    </a>
  {/if}

  {#each shown as r (r.id)}
    <FavoriteRow resort={r} sources={index.sources[r.id]} />
  {/each}

  {#if favorites.ready && shown.length === 0}
    <div class="card empty">
      <strong>No favorites yet</strong>
      <a href="#/resorts">Star some resorts →</a>
    </div>
  {/if}

  <footer class="small muted">
    {#if index.enso}<p>{index.enso.status}: {index.enso.synopsis}</p>{/if}
    {#if index.usage?.lastRun}<p>Forecasts written by {index.usage.lastRun.model} · ${index.usage.monthToDateUsd.toFixed(2)} this month</p>{/if}
    <p><a href="#/settings">Settings</a></p>
  </footer>
</div>

<style>
  .stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap);
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .best {
    display: grid;
    gap: 3px;
    color: inherit;
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  }
  .best .label {
    color: var(--accent);
    font-weight: 700;
  }
  .best strong {
    font-size: 18px;
  }
  .travel {
    margin-top: 3px;
    font-weight: 600;
    color: var(--serious);
  }
  .hint {
    color: var(--text-2);
    font-size: 14px;
    border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .hint strong {
    color: var(--accent);
  }
  .empty {
    display: grid;
    gap: 6px;
    justify-items: start;
    padding: 24px 18px;
  }
  footer p {
    margin: 4px 2px;
  }
</style>
