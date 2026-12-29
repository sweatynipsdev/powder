<script lang="ts">
  // The AI ranks every resort; this shows only the phone's favorites, in that order. The
  // ranking's overall summary is left out because it can name resorts the reader doesn't follow.
  import type { DataIndex, Ranking, ResortSummary } from '../../shared/types';
  import { fmtDay, timeAgo } from '../lib/display';
  import { alertsMissing } from '../lib/issues';
  import { resortHref } from '../lib/router.svelte';
  import { travelWarning } from '../lib/travel';

  interface Props {
    ranking: Ranking;
    resorts: ResortSummary[];
    favorites: string[];
    sources: DataIndex['sources'];
  }

  let { ranking, resorts, favorites, sources }: Props = $props();
  const name = (id: string) => resorts.find((r) => r.id === id)?.shortName ?? id;
  let entries = $derived(ranking.entries.filter((e) => favorites.includes(e.resortId)));
  let best = $derived(entries[0]);
  let bestStatus = $derived(best ? resorts.find((r) => r.id === best.resortId)?.status : undefined);
  // Missing alerts are mentioned once, on the top pick, rather than on every line.
  const warningFor = (e: Ranking['entries'][number]) =>
    travelWarning(resorts.find((r) => r.id === e.resortId)?.alerts ?? [], e.day, e === best && alertsMissing(sources[e.resortId]));
</script>

{#if best}
  <section class="card ranking">
    <p class="small muted">{bestStatus?.state === 'open' ? 'Best bet this week' : 'Best snow this week'}</p>
    <h2>{name(best.resortId)} · {fmtDay(best.day)}</h2>
    {#if bestStatus && bestStatus.state !== 'open'}<p class="small muted">{bestStatus.text}</p>{/if}
    <ol>
      {#each entries as e (e.resortId)}
        {@const warning = warningFor(e)}
        <li>
          <a href={resortHref(e.resortId)}><strong>{name(e.resortId)}</strong></a>
          <span class="muted small">{fmtDay(e.day)}</span>
          <p class="small secondary">{e.reason}</p>
          {#if warning}<p class="small travel">⚠ {warning}</p>{/if}
        </li>
      {/each}
    </ol>
    <p class="small muted">Written {timeAgo(ranking.generatedAt)} by {ranking.model}</p>
  </section>
{/if}

<style>
  .ranking {
    display: grid;
    gap: 6px;
  }
  .ranking > p {
    margin: 0;
  }
  ol {
    margin: 4px 0;
    padding-left: 20px;
    display: grid;
    gap: 8px;
  }
  li p {
    margin: 2px 0 0;
  }
  .travel {
    font-weight: 600;
    color: var(--serious);
  }
  a {
    text-decoration: none;
  }
</style>
