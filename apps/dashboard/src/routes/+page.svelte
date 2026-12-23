<script lang="ts">
  import { onMount } from 'svelte';
  import { invalidate } from '$app/navigation';
  import {
    GitBranch,
    GitPullRequest,
    Radio,
    Search,
    Eye,
    CircleDollarSign,
    Clock,
    ServerCrash,
  } from '@lucide/svelte';
  import type { RunStatus } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import { money, relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  type Filter = 'all' | 'active' | 'review' | 'done';
  let filter = $state<Filter>('all');
  let q = $state('');
  let now = $state(Date.now());

  const GROUPS: Record<Exclude<Filter, 'all'>, RunStatus[]> = {
    active: ['pending_preview', 'planning', 'awaiting_plan_approval', 'queued', 'running', 'paused'],
    review: ['awaiting_review'],
    done: ['completed', 'failed', 'aborted'],
  };
  const counts = $derived({
    all: data.runs.length,
    active: data.runs.filter((r) => GROUPS.active.includes(r.status)).length,
    review: data.runs.filter((r) => GROUPS.review.includes(r.status)).length,
    done: data.runs.filter((r) => GROUPS.done.includes(r.status)).length,
  });
  const shown = $derived(
    data.runs.filter(
      (r) =>
        (filter === 'all' || GROUPS[filter].includes(r.status)) &&
        (!q || `${r.repo} ${r.branch} ${r.prNumber ?? ''}`.toLowerCase().includes(q.toLowerCase())),
    ),
  );
  const filters: { id: Filter; label: () => string }[] = [
    { id: 'all', label: m.runs_filter_all },
    { id: 'active', label: m.runs_filter_active },
    { id: 'review', label: m.runs_filter_review },
    { id: 'done', label: m.runs_filter_done },
  ];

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
      <Mascot size={52} mood={counts.review ? 'waiting' : counts.active ? 'working' : 'idle'} />
      <div>
        <h1 class="text-2xl font-bold tracking-tight">{m.runs_title()}</h1>
        <p class="text-sm text-muted">{m.runs_subtitle()}</p>
      </div>
    </div>
    <label class="relative w-full sm:w-72">
      <Search class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
      <input class="input pl-9" placeholder={m.runs_search()} bind:value={q} />
    </label>
  </div>

  <div class="mt-6 flex flex-wrap gap-2" role="tablist">
    {#each filters as f (f.id)}
      <button
        type="button"
        role="tab"
        aria-selected={filter === f.id}
        class={[
          'chip h-8 gap-2 border px-3 text-sm transition',
          filter === f.id
            ? 'border-transparent bg-text text-bg'
            : 'border-border bg-surface text-muted hover:text-text',
        ]}
        onclick={() => (filter = f.id)}
      >
        {f.label()}
        <span class={['rounded-full px-1.5 text-[11px]', filter === f.id ? 'bg-bg/20' : 'bg-surface-3']}>
          {counts[f.id]}
        </span>
      </button>
    {/each}
  </div>

  {#if data.unreachable}
    <div class="card mt-6 flex items-center gap-3 border-fail/30 bg-fail-soft p-4 text-sm text-fail">
      <ServerCrash class="h-5 w-5 shrink-0" />{m.runs_unreachable({ url: data.unreachable })}
    </div>
  {/if}

  {#if shown.length === 0 && !data.unreachable}
    <div class="card mt-6 flex flex-col items-center gap-3 px-6 py-16 text-center">
      <Mascot size={72} mood="paused" />
      <h2 class="text-lg font-semibold">{m.runs_empty_title()}</h2>
      <p class="max-w-md text-sm text-muted">{m.runs_empty_body()}</p>
    </div>
  {:else if shown.length}
    <ul class="mt-6 grid gap-3" data-testid="runs">
      {#each shown as r (r.id)}
        <li class="animate-slide-up">
          <a
            href={r.status === 'awaiting_plan_approval' || r.status === 'planning'
              ? `/runs/${r.id}/plan`
              : r.status === 'awaiting_review' && !r.live.worker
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
                </div>
                <div class="flex items-center gap-2 text-xs text-muted">
                  <span class="truncate">{r.branch}</span>
                  <code class="rounded bg-surface-3 px-1 font-mono text-[11px]">{r.headSha.slice(0, 7)}</code>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <StatusBadge status={r.status} />
              {#if r.live.worker}
                <span class="chip bg-fail-soft text-fail"><Radio class="h-3 w-3" />{m.runs_live()}</span>
              {/if}
            </div>
            <div class="flex items-center gap-5 text-xs text-muted">
              {#if r.live.viewers}<span class="flex items-center gap-1">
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
</div>
