<script lang="ts">
  // Weather alerts failed to load, so the lack of a storm banner means nothing. Say so.
  interface Props {
    /** Resorts affected, when it isn't all of the ones on screen. */
    names?: string[];
    /** Where to look instead. */
    href?: string;
  }

  let { names = [], href = 'https://www.weather.gov/' }: Props = $props();
</script>

<section class="card gap" aria-label="Weather alerts unavailable">
  <strong><span class="dot"></span>Weather alerts unavailable</strong>
  <p class="small secondary">
    They didn't load in the last update{names.length ? ` for ${names.join(', ')}` : ''}, so a storm warning could be missing here.
    <a {href} target="_blank" rel="noopener">Check {new URL(href).host.replace(/^www\./, '')} ↗</a>
  </p>
</section>

<style>
  .gap {
    display: grid;
    gap: 4px;
    border-color: color-mix(in srgb, var(--serious) 55%, transparent);
  }
  strong {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--serious);
  }
  p {
    margin: 0;
  }
  a {
    white-space: nowrap;
  }
</style>
