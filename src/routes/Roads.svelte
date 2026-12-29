<script lang="ts">
  import type { DataIndex } from '../../shared/types';
  import AlertsMissing from '../components/AlertsMissing.svelte';
  import RoadsPanel from '../components/RoadsPanel.svelte';
  import { favorites, followed } from '../lib/favorites.svelte';
  import { alertsMissing } from '../lib/issues';
  import { store } from '../lib/store.svelte';

  interface Props {
    index: DataIndex;
  }

  let { index }: Props = $props();
  // App loads every favorite's file in the background; these fill in as they arrive.
  let shown = $derived(followed(index.resorts));
  let noAlerts = $derived(shown.filter((r) => alertsMissing(index.sources[r.id])));
</script>

<div class="stack">
  <h1>Roads</h1>
  <p class="muted small sub">Chain controls, closures and highway cams for the drive to each of your favorites.</p>
  {#if noAlerts.length}
    <AlertsMissing names={noAlerts.length < shown.length ? noAlerts.map((r) => r.shortName) : []} />
  {/if}
  {#if favorites.ready && shown.length === 0}
    <p class="card muted">No favorites yet. <a href="#/resorts">Star some resorts →</a></p>
  {/if}
  {#each shown as s (s.id)}
    {@const r = store.resorts[s.id]}
    <h2 class="section-title">{s.name}</h2>
    {#if r?.roads}
      <RoadsPanel roads={r.roads.data} status={r.roads.status} cams={r.links.roadCams} />
    {:else if r?.links.roads}
      <a class="card" href={r.links.roads} target="_blank" rel="noopener">Road conditions for the drive →</a>
    {:else if r}
      <p class="card muted">No routes configured.</p>
    {:else}
      <p class="card muted">Loading…</p>
    {/if}
  {/each}
</div>

<style>
  .stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap);
  }
  .sub {
    margin: -8px 2px 0;
  }
  .stack > :global(.section-title) {
    margin-bottom: -4px;
  }
</style>
