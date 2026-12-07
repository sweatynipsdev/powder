<script lang="ts">
  // "Updated 2h ago", plus a Refresh now button on a phone that has a GitHub token saved
  // (Settings). While a refresh runs, the line follows it.
  import { untrack } from 'svelte';
  import type { DataIndex } from '../../shared/types';
  import { clockTime, timeAgo } from '../lib/display';
  import { RUN_MINUTES } from '../lib/refresh';
  import { busy, checkBudget, refresh, startRefresh } from '../lib/refresh.svelte';

  interface Props {
    index: DataIndex;
  }

  let { index }: Props = $props();

  // Keeps "started N min ago" and "Updated N min ago" current.
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  // With a token, check the Open-Meteo budget up front (and again after new data), so a
  // button that would only start a deferred run says when the next refresh is possible.
  $effect(() => {
    const resorts = index.resorts.length;
    if (refresh.token) untrack(() => void checkBudget(resorts));
  });

  let updated = $derived(`Updated ${timeAgo(index.generatedAt, now)}`);
  let minutes = $derived(refresh.startedAt ? Math.floor((now - Date.parse(refresh.startedAt)) / 60_000) : 0);
  let line = $derived.by(() => {
    switch (refresh.phase) {
      case 'blocked':
        return `${updated} · next refresh possible ${clockTime(refresh.nextAt)}`;
      case 'starting':
        return 'Starting…';
      case 'queued':
        return 'Refresh queued on GitHub…';
      case 'running':
        return `Updating · about ${RUN_MINUTES} min, started ${minutes < 1 ? 'just now' : `${minutes} min ago`}`;
      case 'loading':
        return 'Loading the new forecasts…';
      case 'notice':
        return refresh.message ?? updated;
      default:
        return `${updated} · refreshes early morning and evening`;
    }
  });

  function tap() {
    now = Date.now();
    void startRefresh(index.generatedAt, index.resorts.length);
  }
</script>

<div class="refresh">
  <p class="small muted line" aria-live="polite">
    {line}{#if refresh.phase === 'notice' && refresh.runUrl}
      · <a href={refresh.runUrl} target="_blank" rel="noopener">View run</a>{/if}
  </p>
  {#if refresh.token}
    <button class="pill" type="button" disabled={busy() || refresh.phase === 'blocked'} onclick={tap}>Refresh now</button>
  {/if}
</div>

<style>
  .refresh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: -8px 2px 0;
  }
  .line {
    margin: 0;
    min-width: 0;
  }
  .pill {
    flex: none;
    padding: 5px 12px;
    font-size: 13px;
  }
  .pill:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
