<script lang="ts">
  import { FileCode2, Route, Scissors, ShieldCheck, TriangleAlert, ChevronDown } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';

  let {
    files,
    routes,
    truncated,
    uncovered,
  }: {
    files: { path: string; status: string; kind?: string | undefined }[];
    routes: string[];
    truncated: string[];
    uncovered: string[];
  } = $props();

  const KINDS = ['ui', 'api', 'style', 'other'] as const;
  const kindLabel = (k: string) =>
    ({ ui: m.plan_kind_ui, api: m.plan_kind_api, style: m.plan_kind_style, other: m.plan_kind_other })[
      k as (typeof KINDS)[number]
    ]?.() ?? k;
  const KIND_CLS: Record<string, string> = {
    ui: 'bg-brand-soft text-brand-ink',
    api: 'bg-info-soft text-info',
    style: 'bg-[color-mix(in_oklch,var(--brand-2)_16%,var(--surface))] text-brand-2',
    other: 'bg-surface-3 text-muted',
  };
  const STATUS_CLS: Record<string, string> = {
    A: 'text-pass',
    M: 'text-warn',
    D: 'text-fail',
    R: 'text-info',
  };
  const counts = $derived(
    Object.fromEntries(KINDS.map((k) => [k, files.filter((f) => (f.kind ?? 'other') === k).length])),
  );
  const total = $derived(files.length || 1);
  let showFiles = $state(false);
</script>

<div class="card p-4" data-testid="change-overview">
  <h2 class="flex items-center gap-2 text-sm font-semibold">
    <FileCode2 class="h-4 w-4 text-brand" />{m.plan_changes()}
  </h2>

  <!-- composition bar -->
  <div class="mt-3 flex h-2 overflow-hidden rounded-full bg-surface-3">
    {#each KINDS as k (k)}
      {#if counts[k]}<div
          class={['h-full', KIND_CLS[k]?.split(' ')[0]]}
          style="width: {((counts[k] ?? 0) / total) * 100}%; background-color: {k === 'ui'
            ? 'var(--brand)'
            : k === 'api'
              ? 'var(--info)'
              : k === 'style'
                ? 'var(--brand-2)'
                : 'var(--border-strong)'}"
        ></div>{/if}
    {/each}
  </div>
  <div class="mt-2 flex flex-wrap gap-1.5 text-xs">
    {#each KINDS as k (k)}
      {#if counts[k]}<span class={['chip', KIND_CLS[k]]}>{kindLabel(k)} · {counts[k]}</span>{/if}
    {/each}
  </div>

  <button
    type="button"
    class="mt-3 flex w-full items-center gap-1 text-xs font-medium text-muted hover:text-text"
    onclick={() => (showFiles = !showFiles)}
    aria-expanded={showFiles}
  >
    <ChevronDown class={['h-3.5 w-3.5 transition', !showFiles && '-rotate-90']} />{m.plan_changed_files({
      count: files.length,
    })}
  </button>
  {#if showFiles}
    <ul class="scroll-thin mt-2 max-h-64 space-y-0.5 overflow-auto font-mono text-[11px]">
      {#each files as f (f.path)}
        <li class="flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-surface-2">
          <span class={['w-3 font-bold', STATUS_CLS[f.status] ?? 'text-muted']}>{f.status}</span>
          <span class="min-w-0 flex-1 truncate" title={f.path}>{f.path}</span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if routes.length}
    <h3
      class="mt-4 mb-1.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase"
    >
      <Route class="h-3.5 w-3.5" />{m.plan_route_hints()}
    </h3>
    <ul class="space-y-1 text-xs">
      {#each routes as r (r)}
        <li class="flex items-center gap-2">
          <code class="rounded-md bg-surface-3 px-1.5 py-0.5 font-mono">{r.split(' ')[0]}</code><span
            class="truncate text-faint"
          >
            {r.split(' ').slice(1).join(' ')}
          </span>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="mt-4 border-t border-border pt-3">
    {#if uncovered.length}
      <h3 class="flex items-center gap-1.5 text-xs font-semibold text-warn" data-testid="uncovered">
        <TriangleAlert class="h-3.5 w-3.5" />{m.plan_uncovered()}
      </h3>
      <p class="mt-1 text-xs text-muted">{m.plan_uncovered_hint()}</p>
      <ul class="mt-1.5 space-y-0.5 font-mono text-[11px] text-muted">
        {#each uncovered as u (u)}<li class="truncate" title={u}>{u}</li>{/each}
      </ul>
    {:else if files.length}
      <p class="flex items-center gap-1.5 text-xs font-medium text-pass">
        <ShieldCheck class="h-3.5 w-3.5" />{m.plan_all_covered()}
      </p>
    {/if}
    {#if truncated.length}
      <p class="mt-2 flex items-start gap-1.5 text-xs text-faint">
        <Scissors class="mt-0.5 h-3 w-3 shrink-0" />{m.plan_truncated({ files: truncated.join(', ') })}
      </p>
    {/if}
  </div>
</div>
