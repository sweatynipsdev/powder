<script lang="ts">
  import { untrack } from 'svelte';
  import { applyLive, liveDistricts, noticeDisagrees } from '../../shared/roads';
  import type { Cam, RoadsData, SourceStatus } from '../../shared/types';
  import { clock } from '../lib/clock.svelte';
  import { clockTime, ROAD_STATUS, timeAgo } from '../lib/display';
  import { current, ensureLive, live } from '../lib/liveRoads.svelte';
  import CamViewer from './CamViewer.svelte';
  import StaleChip from './StaleChip.svelte';

  interface Props {
    roads: RoadsData | null;
    status: SourceStatus;
    cams: Cam[];
  }

  let { roads, status, cams }: Props = $props();

  let open = $state<number | null>(null);

  // Caltrans's current readings on top of the last update's, renewed while the panel is on screen.
  let districts = $derived(liveDistricts(roads));
  let have = $derived(current(clock.now));
  let shown = $derived(roads ? applyLive(roads, have, new Date(clock.now)) : null);
  let read = $derived(districts.filter((d) => have[d]).map((d) => have[d].at));
  let liveState = $derived(
    !districts.length ? null : read.length === districts.length ? 'live' : districts.some((d) => live.loading.includes(d)) ? 'loading' : 'failed',
  );
  $effect(() => {
    void clock.now;
    const need = districts;
    untrack(() => ensureLive(need));
  });

  /** The stations say clear but a written notice for the same stretch says chains: don't show a green tick. */
  const NOTICE = { tone: 'warning', label: 'See chain notice', icon: '!' } as const;

  // Data cached on a phone before WSDOT was added has no agencies: it was all Caltrans.
  const AGENCIES: Record<string, { caption: string; link: { label: string; url: string } }> = {
    Caltrans: { caption: 'Caltrans chain controls and highway conditions', link: { label: 'Caltrans QuickMap', url: 'https://quickmap.dot.ca.gov/' } },
    WSDOT: { caption: 'WSDOT mountain pass reports', link: { label: 'WSDOT mountain passes', url: 'https://wsdot.com/travel/real-time/mountainpasses' } },
  };
  let agencies = $derived((roads?.agencies ?? ['Caltrans']).map((a) => AGENCIES[a]).filter(Boolean));
</script>

<section class="card" aria-label="Roads">
  <div class="head">
    {#if liveState === 'live'}
      <span class="small livebar"><span class="ldot"></span>Live from Caltrans · checked {timeAgo(new Date(Math.min(...read)).toISOString(), clock.now)}</span>
    {:else if liveState === 'loading'}
      <span class="small muted">Checking Caltrans… showing {clockTime(status.fetchedAt)}</span>
    {:else if liveState === 'failed'}
      <span class="small secondary">Couldn't reach Caltrans. Showing {clockTime(status.fetchedAt)}.</span>
      <button type="button" class="retry" onclick={() => ensureLive(districts, true)}>Retry</button>
    {:else}
      <StaleChip {status} hasData={!!roads} />
    {/if}
  </div>
  {#if shown}
    <ul>
      {#each shown.segments as s (s.label)}
        {@const st = noticeDisagrees(s) ? NOTICE : ROAD_STATUS[s.status]}
        <li>
          <div class="row">
            <span class="secondary">{s.label}</span>
            <span class="status {st.tone}"><span aria-hidden="true">{st.icon}</span>{s.restriction ?? st.label}</span>
          </div>
          {#if s.worst}
            <p class="small secondary">{s.worst.name}: {s.worst.description}{s.worst.since ? ` (since ${s.worst.since.replace('T', ' ')})` : ''}</p>
          {/if}
          <!-- Caltrans repeats itself: never key on its wording, or a repeat stops the screen from drawing. -->
          {#each s.closures as c, i (i)}
            <p class="small secondary">⛔ {c.description}{c.start ? ` · ${clockTime(c.start)}` : ''}{c.end ? `–${clockTime(c.end)}` : ''}</p>
          {/each}
          {#each [...new Set(s.notes)] as n (n)}<p class="small muted">{n}</p>{/each}
        </li>
      {/each}
    </ul>
    <p class="small muted">
      {#if liveState === 'live'}
        Chain controls and closures are live.{shown.textAsOf ? ` Written notices are from ${shown.textAsOf}.` : ''}
      {:else}
        {agencies.map((a) => a.caption).join(' · ')}{shown.textAsOf ? `, as of ${shown.textAsOf}` : ''}.
      {/if}
    </p>
  {/if}
  {#if cams.length}
    <div class="cams">
      {#each cams as c, i (c.url)}
        <button type="button" onclick={() => (open = i)}>
          <span class="frame">
            <img src={c.url} alt={c.label} loading="lazy" />
            {#if c.video || c.player}<span class="live">LIVE</span>{/if}
          </span>
          <span class="small secondary">{c.label}</span>
        </button>
      {/each}
    </div>
    {#if open !== null}
      <CamViewer {cams} start={open} onclose={() => (open = null)} />
    {/if}
  {/if}
  {#each agencies as a (a.link.url)}
    <p class="small"><a href={a.link.url} target="_blank" rel="noopener">{a.link.label} ↗</a></p>
  {/each}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .livebar {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--text-2);
    font-weight: 600;
  }
  .ldot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
  }
  .retry {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--hairline);
    border-radius: 10px;
    background: var(--card-2);
    color: var(--accent);
    font: inherit;
    font-weight: 700;
  }
  ul {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: grid;
    gap: 10px;
  }
  .row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  p {
    margin: 4px 0 0;
  }
  .cams {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-top: 12px;
  }
  .cams button {
    display: grid;
    gap: 4px;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
  }
  .frame {
    position: relative;
  }
  .cams img {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 10;
    object-fit: cover;
    border-radius: 8px;
    background: var(--card-2);
  }
  .live {
    position: absolute;
    top: 6px;
    left: 6px;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--closed);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
</style>
