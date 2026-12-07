<script lang="ts">
  // The Refresh button's GitHub token. It's pasted here, inside the installed app (iOS keeps a
  // home-screen app's storage apart from Safari's), and stays on this phone.
  import { refresh, removeToken, type SaveResult, saveToken } from '../lib/refresh.svelte';

  const STORAGE_BLOCKED = "This browser won't let Powder save anything (private browsing?), so the token can't be stored.";
  const RESULT: Record<SaveResult, string> = {
    saved: 'Saved. GitHub accepted the token.',
    'saved-unchecked': "Saved, but couldn't check it with GitHub right now.",
    rejected: "GitHub didn't accept that token.",
    empty: 'Paste a token first.',
    'storage-blocked': STORAGE_BLOCKED,
  };

  let value = $state('');
  let saving = $state(false);
  let result = $state<string | null>(null);

  async function save(e: SubmitEvent) {
    e.preventDefault();
    saving = true;
    const r = await saveToken(value);
    saving = false;
    result = RESULT[r];
    if (r === 'saved' || r === 'saved-unchecked') value = '';
  }

  function remove() {
    removeToken();
    result = 'Token removed.';
  }
</script>

<div class="stack">
  <h1>Settings</h1>

  <section class="card">
    <h2>Refresh button</h2>
    <p class="secondary">Paste a GitHub token to get a <strong>Refresh now</strong> button on Favorites. It stays on this phone only.</p>

    {#if !refresh.storageOk}
      <p class="warn">{STORAGE_BLOCKED}</p>
    {:else if refresh.token}
      <div class="saved">
        <span>Token saved (…{refresh.token.slice(-4)})</span>
        <button class="pill" type="button" onclick={remove}>Remove</button>
      </div>
    {:else}
      <ol class="small secondary steps">
        <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a>.</li>
        <li>Name it "powder refresh" and pick the longest expiry offered.</li>
        <li>Under Repository access choose "Only select repositories", then powder.</li>
        <li>Under Permissions, set Actions to "Read and write".</li>
        <li>Generate it, copy it, and paste it below inside the installed app.</li>
      </ol>
      <form onsubmit={save}>
        <label for="token" class="small muted">GitHub token</label>
        <div class="row">
          <input id="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…" bind:value />
          <button class="pill on" type="submit" disabled={saving}>{saving ? 'Checking…' : 'Save'}</button>
        </div>
      </form>
    {/if}

    {#if result}<p class="small result" role="status">{result}</p>{/if}
  </section>
</div>

<style>
  .stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap);
  }
  .card {
    display: grid;
    gap: 12px;
  }
  h2 {
    font-size: 18px;
  }
  p {
    margin: 0;
  }
  .steps {
    margin: 0;
    padding-left: 20px;
    display: grid;
    gap: 6px;
    overflow-wrap: anywhere;
  }
  form {
    display: grid;
    gap: 6px;
  }
  .row,
  .saved {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .saved {
    justify-content: space-between;
  }
  input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 16px; /* 16px keeps iOS from zooming in on focus */
    color: var(--text);
    background: var(--card-2);
    border: 1px solid var(--hairline);
    border-radius: 10px;
    padding: 8px 10px;
  }
  .pill:disabled {
    opacity: 0.6;
  }
  .warn {
    color: var(--warning);
  }
  .result {
    color: var(--text-2);
  }
</style>
