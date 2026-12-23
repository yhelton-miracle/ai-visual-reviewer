<script lang="ts">
  import { Search, Plus, Lock, Loader2, FolderGit2 } from '@lucide/svelte';
  import { invalidate } from '$app/navigation';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';
  import { relativeTime } from '#lib/ui/format.ts';

  let { workspaceId, existing }: { workspaceId: string; existing: string[] } = $props();

  type Cand = { fullName: string; private: boolean; description: string | null; pushedAt: string | null };
  let q = $state('');
  let list = $state<Cand[]>([]);
  let sources = $state<{ account: boolean; connection: boolean } | null>(null);
  let loading = $state(false);
  let adding = $state<string | null>(null);
  let err = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const looksLikeRef = $derived(/^[\w.-]+\/[\w.-]+$|github\.com\//.test(q.trim()));

  async function load() {
    loading = true;
    try {
      const r = await api<{ repos: Cand[]; sources: { account: boolean; connection: boolean } }>(
        `/api/workspaces/${workspaceId}/candidates?q=${encodeURIComponent(q.trim())}`,
      );
      list = r.repos;
      sources = r.sources;
    } catch (e) {
      err = (e as Error).message;
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });
  function onInput() {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  }
  async function add(repo: string) {
    adding = repo;
    err = null;
    try {
      await api(`/api/workspaces/${workspaceId}/repos`, 'POST', { repo });
      q = '';
      await invalidate('app:repos');
      await load();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      adding = null;
    }
  }
</script>

<section class="card p-5" data-testid="add-repo">
  <h2 class="flex items-center gap-2 font-semibold"><Plus class="h-4 w-4 text-brand" />{m.repos_add()}</h2>
  <p class="mt-1 text-sm text-muted">{m.repos_add_hint()}</p>
  <form
    class="mt-4 flex gap-2"
    onsubmit={(e) => {
      e.preventDefault();
      if (looksLikeRef) void add(q.trim());
    }}
  >
    <label class="relative flex-1">
      <Search class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
      <input
        class="input pl-9"
        placeholder={m.repos_search()}
        bind:value={q}
        oninput={onInput}
        aria-label={m.repos_search()}
      />
    </label>
    <button class="btn-primary" disabled={!looksLikeRef || !!adding}>
      {#if adding === q.trim()}<Loader2 class="h-4 w-4 animate-spin" />{/if}{m.repos_add_btn()}
    </button>
  </form>
  {#if err}<p class="mt-3 text-sm text-fail" role="alert">{err}</p>{/if}
  {#if sources && !sources.account && !sources.connection}
    <p class="mt-3 text-sm text-muted">{m.repos_no_source()}</p>
  {/if}
  {#if list.length}
    <ul class="mt-4 max-h-80 divide-y divide-border overflow-auto rounded-xl border border-border">
      {#each list as c (c.fullName)}
        <li class="flex items-center gap-3 px-3 py-2.5">
          <FolderGit2 class="h-4 w-4 shrink-0 text-faint" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 truncate text-sm font-medium">
              {c.fullName}
              {#if c.private}<Lock class="h-3 w-3 text-faint" />{/if}
            </div>
            <div class="truncate text-xs text-muted">
              {c.description ?? ''}{c.description && c.pushedAt ? ' · ' : ''}{c.pushedAt
                ? relativeTime(c.pushedAt, Date.now())
                : ''}
            </div>
          </div>
          {#if existing.includes(c.fullName)}
            <span class="chip bg-pass-soft text-pass">✓</span>
          {:else}
            <button
              type="button"
              class="btn-soft h-8 px-3 text-sm"
              disabled={!!adding}
              onclick={() => add(c.fullName)}
            >
              {#if adding === c.fullName}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}{m.repos_add_btn()}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if loading}
    <p class="mt-4 flex items-center gap-2 text-sm text-muted"><Loader2 class="h-4 w-4 animate-spin" /></p>
  {/if}
</section>
