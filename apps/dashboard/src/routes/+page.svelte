<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidate } from '$app/navigation';
  import { page } from '$app/state';
  import {
    GitBranch,
    GitPullRequest,
    Radio,
    Search,
    Eye,
    CircleDollarSign,
    Clock,
    ServerCrash,
    ChevronLeft,
    ChevronRight,
    ChevronsLeft,
    UserRound,
    X,
    Rocket,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import GettingStarted from '#lib/components/onboarding/GettingStarted.svelte';
  import { money, relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  type Filter = 'all' | 'active' | 'review' | 'done' | 'failed';
  const filter = $derived<Filter>(data.filters.group ?? 'all');
  // svelte-ignore state_referenced_locally
  let q = $state(data.filters.q);
  let now = $state(Date.now());
  const runs = $derived(data.page.items);
  const filtered = $derived(
    !!(data.filters.group || data.filters.repoId || data.filters.mine || data.filters.q),
  );

  const filters: { id: Filter; label: () => string }[] = [
    { id: 'all', label: m.runs_filter_all },
    { id: 'active', label: m.runs_filter_active },
    { id: 'review', label: m.runs_filter_review },
    { id: 'done', label: m.runs_filter_done },
    { id: 'failed', label: m.runs_filter_failed },
  ];

  /** Changes filters in the URL; any filter change restarts pagination. */
  function nav(patch: Record<string, string | null>, keepPage = false) {
    const u = new URL(page.url.href);
    for (const [k, v] of Object.entries(patch)) {
      if (v) u.searchParams.set(k, v);
      else u.searchParams.delete(k);
    }
    if (!keepPage) {
      u.searchParams.delete('cursor');
      u.searchParams.delete('p');
    }
    void goto(u, { reset: keepPage, replace: !keepPage });
  }
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => nav({ q: q.trim() || null }), 300);
  }
  const next = () => nav({ cursor: data.page.nextCursor, p: String(data.filters.page + 1) }, true);

  onMount(() => {
    const poll = setInterval(() => {
      now = Date.now();
      if (document.visibilityState === 'visible') void invalidate('app:runs');
    }, 4000);
    return () => clearInterval(poll);
  });
</script>

<div class="mx-auto max-w-6xl px-4 py-8 sm:px-6">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div class="flex items-center gap-4">
      <Mascot
        size={52}
        mood={runs.some((r) => r.status === 'awaiting_review')
          ? 'waiting'
          : runs.some((r) => r.live?.worker)
            ? 'working'
            : 'idle'}
      />
      <div>
        <h1 class="text-2xl font-bold tracking-tight">{m.runs_title()}</h1>
        <p class="text-sm text-muted">{m.runs_subtitle()}</p>
      </div>
    </div>
    <div class="flex w-full items-center gap-2 sm:w-auto">
      <label class="relative w-full sm:w-72">
        <Search class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
        <input
          class="input pl-9"
          type="search"
          placeholder={m.runs_search_full()}
          aria-label={m.runs_search_full()}
          bind:value={q}
          oninput={onSearch}
        />
      </label>
      <a class="btn-primary shrink-0" href="/runs/new" data-testid="new-run">
        <Rocket class="h-4 w-4" />{m.new_run()}
      </a>
    </div>
  </div>

  <div class="mt-6 flex flex-wrap items-center gap-2">
    <div class="flex flex-wrap gap-2" role="tablist">
      {#each filters as f (f.id)}
        <button
          type="button"
          role="tab"
          aria-selected={filter === f.id}
          class={[
            'chip h-8 border px-3 text-sm transition',
            filter === f.id
              ? 'border-transparent bg-text text-bg'
              : 'border-border bg-surface text-muted hover:text-text',
          ]}
          onclick={() => nav({ group: f.id === 'all' ? null : f.id })}
        >
          {f.label()}
        </button>
      {/each}
    </div>
    <div class="ml-auto flex flex-wrap items-center gap-2">
      <select
        class="input h-8 w-auto py-0 pr-8 text-sm"
        aria-label={m.runs_all_repos()}
        value={data.filters.repoId}
        onchange={(e) => nav({ repo: e.currentTarget.value || null })}
      >
        <option value="">{m.runs_all_repos()}</option>
        {#each data.repos as r (r.id)}<option value={r.id}>{r.fullName}</option>{/each}
      </select>
      <button
        type="button"
        aria-pressed={data.filters.mine}
        class={[
          'chip h-8 gap-1.5 border px-3 text-sm transition',
          data.filters.mine
            ? 'border-brand/40 bg-brand-soft text-brand-ink'
            : 'border-border bg-surface text-muted hover:text-text',
        ]}
        onclick={() => nav({ mine: data.filters.mine ? null : '1' })}
      >
        <UserRound class="h-3.5 w-3.5" />{m.runs_mine()}
      </button>
      <div class="flex rounded-full border border-border bg-surface p-0.5 text-sm">
        {#each [{ id: 'workspace', label: m.runs_scope_workspace }, { id: 'all', label: m.runs_scope_all }] as s (s.id)}
          <button
            type="button"
            class={[
              'h-7 rounded-full px-3 transition',
              data.filters.scope === s.id ? 'bg-surface-3 text-text' : 'text-muted hover:text-text',
            ]}
            aria-pressed={data.filters.scope === s.id}
            onclick={() => nav({ scope: s.id })}
          >
            {s.label()}
          </button>
        {/each}
      </div>
      {#if filtered}
        <button
          type="button"
          class="btn-ghost h-8 gap-1 px-2 text-sm"
          onclick={() => {
            q = '';
            nav({ group: null, repo: null, mine: null, q: null });
          }}
        >
          <X class="h-3.5 w-3.5" />{m.runs_clear()}
        </button>
      {/if}
    </div>
  </div>

  {#if data.start}<GettingStarted start={data.start} />{/if}

  {#if data.unreachable}
    <div class="card mt-6 flex items-center gap-3 border-fail/30 bg-fail-soft p-4 text-sm text-fail">
      <ServerCrash class="h-5 w-5 shrink-0" />{m.runs_unreachable({ url: data.unreachable })}
    </div>
  {/if}

  {#if runs.length === 0 && !data.unreachable}
    <div class="card mt-6 flex flex-col items-center gap-3 px-6 py-16 text-center">
      <Mascot size={72} mood="paused" />
      {#if filtered || data.filters.cursor}
        <p class="max-w-md text-sm text-muted">{m.runs_no_match()}</p>
      {:else}
        <h2 class="text-lg font-semibold">{m.runs_empty_title()}</h2>
        <p class="max-w-md text-sm text-muted">{m.runs_empty_body()}</p>
      {/if}
    </div>
  {:else if runs.length}
    <ul class="mt-6 grid gap-3" data-testid="runs">
      {#each runs as r (r.id)}
        <li class="animate-slide-up">
          <a
            href={r.status === 'awaiting_plan_approval' || r.status === 'planning'
              ? `/runs/${r.id}/plan`
              : r.status === 'awaiting_review' && !r.live?.worker
                ? `/runs/${r.id}/report`
                : `/runs/${r.id}`}
            class="card group flex flex-wrap items-center gap-x-6 gap-y-3 p-4 transition hover:-translate-y-0.5 hover:border-border-strong hover:shadow-lift"
          >
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <span
                class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-ink"
              >
                {#if r.prNumber}<GitPullRequest class="h-5 w-5" />{:else}<GitBranch class="h-5 w-5" />{/if}
              </span>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="truncate font-semibold">{r.repo}</span>
                  {#if r.prNumber}<span class="text-sm text-faint">#{r.prNumber}</span>{/if}
                  {#if r.prTitle}<span class="hidden truncate text-sm text-muted md:inline">
                      · {r.prTitle}
                    </span>{/if}
                </div>
                <div class="flex items-center gap-2 text-xs text-muted">
                  <span class="truncate">{r.branch}</span>
                  <code class="rounded bg-surface-3 px-1 font-mono text-[11px]">{r.headSha.slice(0, 7)}</code>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <StatusBadge status={r.status} />
              {#if r.live?.worker}
                <span class="chip bg-fail-soft text-fail"><Radio class="h-3 w-3" />{m.runs_live()}</span>
              {/if}
            </div>
            <div class="flex items-center gap-5 text-xs text-muted">
              {#if r.live?.viewers}<span class="flex items-center gap-1">
                  <Eye class="h-3.5 w-3.5" />{m.runs_watching({ count: r.live.viewers })}
                </span>{/if}
              <span class="flex items-center gap-1" title={r.createdAt}>
                <Clock class="h-3.5 w-3.5" />{relativeTime(r.startedAt ?? r.createdAt, now)}
              </span>
              <span class="flex items-center gap-1 tabular-nums">
                <CircleDollarSign class="h-3.5 w-3.5" />{money(r.costUsd)}
              </span>
            </div>
          </a>
        </li>
      {/each}
    </ul>
  {/if}

  {#if data.filters.cursor || data.page.nextCursor}
    <nav
      class="mt-6 flex items-center justify-between gap-3"
      aria-label="pagination"
      data-testid="pagination"
    >
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="btn-ghost h-8 gap-1 px-2 text-sm"
          disabled={!data.filters.cursor}
          onclick={() => nav({ cursor: null, p: null }, true)}
        >
          <ChevronsLeft class="h-4 w-4" />{m.runs_first()}
        </button>
        <button
          type="button"
          class="btn-ghost h-8 gap-1 px-2 text-sm"
          disabled={!data.filters.cursor}
          onclick={() => history.back()}
        >
          <ChevronLeft class="h-4 w-4" />{m.runs_prev()}
        </button>
      </div>
      <span class="text-sm text-muted tabular-nums">{m.runs_page({ page: data.filters.page })}</span>
      <button
        type="button"
        class="btn-soft h-8 gap-1 px-3 text-sm"
        disabled={!data.page.nextCursor}
        onclick={next}
      >
        {m.runs_next()}<ChevronRight class="h-4 w-4" />
      </button>
    </nav>
  {/if}
</div>
