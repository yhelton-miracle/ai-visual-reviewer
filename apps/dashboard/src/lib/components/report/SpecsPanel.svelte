<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    FlaskConical,
    Loader2,
    CheckCircle2,
    AlertTriangle,
    GitPullRequest,
    Copy,
    Check,
    Download,
    ChevronDown,
    Wand2,
    ShieldCheck,
    Code2,
  } from '@lucide/svelte';
  import type { GeneratedSpecView, SpecsStatus, SpecsView } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import { api } from '#lib/review/labels.ts';
  import { highlightLine, TOK_CLASS } from '#lib/specs/highlight.ts';

  let {
    runId,
    initial,
    canEdit,
    finished,
  }: { runId: string; initial: SpecsView | null; canEdit: boolean; finished: boolean } = $props();

  // svelte-ignore state_referenced_locally
  let view: SpecsView | null = $state(initial);
  let busy = $state(false);
  let err: string | null = $state(null);
  let open: string | null = $state(null);
  let copied: string | null = $state(null);

  const STEPS: { k: SpecsStatus; label: () => string }[] = [
    { k: 'generating', label: m.specs_step_generate },
    { k: 'verifying', label: m.specs_step_verify },
    { k: 'delivering', label: m.specs_step_deliver },
    { k: 'done', label: m.specs_step_done },
  ];
  const ORDER: SpecsStatus[] = ['queued', 'generating', 'verifying', 'delivering', 'done'];
  const status = $derived(view?.state?.status ?? null);
  const running = $derived(
    status !== null && ['queued', 'generating', 'verifying', 'delivering'].includes(status),
  );
  const stepIdx = $derived(status ? ORDER.indexOf(status) : -1);
  const specs = $derived(view?.specs ?? []);
  const verified = $derived(specs.filter((s) => s.verified).length);

  let timer: ReturnType<typeof setInterval> | null = null;
  async function refresh() {
    try {
      view = await api<SpecsView>(`/api/runs/${runId}/specs`);
    } catch {
      /* keep the last view; the next tick retries */
    }
  }
  $effect(() => {
    if (running && !timer) timer = setInterval(() => void refresh(), 2000);
    if (!running && timer) {
      clearInterval(timer);
      timer = null;
    }
  });
  onDestroy(() => timer && clearInterval(timer));

  async function generate() {
    busy = true;
    err = null;
    try {
      await api(`/api/runs/${runId}/specs`, 'POST');
      await refresh();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function copy(s: GeneratedSpecView) {
    await navigator.clipboard.writeText(s.code);
    copied = s.id;
    setTimeout(() => (copied = null), 1500);
  }
  function download(s: GeneratedSpecView) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([s.code], { type: 'text/typescript' }));
    a.download = s.path.split('/').pop() ?? 'spec.ts';
    a.click();
    URL.revokeObjectURL(a.href);
  }
  const todoCount = (code: string) => (code.match(/\/\/ TODO:/g) ?? []).length;
  const stepCount = (code: string) => (code.match(/^\s+await /gm) ?? []).length;
</script>

<section class="card mt-6 overflow-hidden" data-testid="specs-panel">
  <div class="flex flex-wrap items-center gap-3 bg-linear-to-r from-brand-soft/70 to-transparent px-4 py-3">
    <div class="grid h-9 w-9 place-items-center rounded-xl bg-surface shadow-soft">
      <FlaskConical class="h-4.5 w-4.5 text-brand" />
    </div>
    <div class="min-w-0">
      <h2 class="text-sm font-semibold">{m.specs_title()}</h2>
      <p class="text-xs text-muted">{m.specs_subtitle()}</p>
    </div>
    <div class="ml-auto flex items-center gap-2">
      {#if view?.state?.prUrl}
        <a
          href={view.state.prUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="btn-soft h-8 text-xs"
          data-testid="specs-pr"
        >
          <GitPullRequest class="h-3.5 w-3.5" />{m.specs_open_pr()}
        </a>
      {/if}
      {#if canEdit}
        <button
          type="button"
          class="btn-primary h-8 text-xs"
          disabled={busy || running || !finished || (view?.eligible ?? 0) === 0}
          onclick={generate}
          data-testid="generate-specs"
          title={!finished
            ? m.specs_wait_finish()
            : (view?.eligible ?? 0) === 0
              ? m.specs_none_eligible()
              : ''}
        >
          {#if busy || running}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Wand2
              class="h-3.5 w-3.5"
            />{/if}
          {specs.length ? m.specs_regenerate() : m.specs_generate()}
          {#if (view?.eligible ?? 0) > 0}<span class="rounded-md bg-white/20 px-1.5 tabular-nums">
              {view?.eligible}
            </span>{/if}
        </button>
      {/if}
    </div>
  </div>

  {#if err}<div class="mx-4 mt-3 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail" role="alert">
      {err}
    </div>{/if}

  {#if status}
    <!-- pipeline stepper -->
    <ol class="flex items-center gap-1 px-4 pt-4 text-xs" aria-label={m.specs_title()}>
      {#each STEPS as st, i (st.k)}
        {@render step(
          st.label(),
          stepIdx > i + 1 || status === 'done',
          stepIdx === i + 1 && status !== 'done',
          status === 'failed' && i === 0,
        )}
        {#if i < STEPS.length - 1}<li
            aria-hidden="true"
            class={[
              'h-0.5 flex-1 rounded-full',
              stepIdx > i + 1 || status === 'done' ? 'bg-brand' : 'bg-surface-3',
            ]}
          ></li>{/if}
      {/each}
    </ol>
    {#if status === 'failed'}
      <div
        class="mx-4 mt-3 flex items-start gap-2 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail"
        data-testid="specs-error"
      >
        <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />{view?.state?.error ?? m.specs_failed()}
      </div>
    {:else if status === 'done'}
      <div class="mx-4 mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="specs-summary">
        <span class="chip bg-pass-soft text-pass">
          <ShieldCheck class="h-3.5 w-3.5" />{m.specs_verified({ done: verified, total: specs.length })}
        </span>
        {#if view?.state?.prSkipped}<span class="chip bg-surface-3 text-muted">
            {m.specs_no_pr({ reason: view.state.prSkipped })}
          </span>{/if}
        {#if view?.state?.configSuggested}<span class="chip bg-info-soft text-info">
            {m.specs_config_suggested()}
          </span>{/if}
      </div>
    {/if}
  {/if}

  {#if specs.length}
    <ul class="mt-3 divide-y divide-border border-t border-border">
      {#each specs as s (s.id)}
        <li>
          <button
            type="button"
            class="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-surface-2"
            aria-expanded={open === s.id}
            onclick={() => (open = open === s.id ? null : s.id)}
          >
            {#if s.verified}<CheckCircle2 class="h-4 w-4 shrink-0 text-pass" />{:else}<AlertTriangle
                class="h-4 w-4 shrink-0 text-warn"
              />{/if}
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">{s.title}</div>
              <div class="truncate font-mono text-[11px] text-faint">{s.path}</div>
            </div>
            <span class="hidden text-xs text-muted sm:inline">
              {m.specs_steps({ count: stepCount(s.code) })}
            </span>
            {#if todoCount(s.code)}<span class="chip bg-warn-soft text-xs">
                {m.specs_todos({ count: todoCount(s.code) })}
              </span>{/if}
            {#if s.prUrl}<GitPullRequest class="h-3.5 w-3.5 text-brand" aria-label={m.specs_in_pr()} />{/if}
            <ChevronDown class={['h-4 w-4 text-faint transition', { 'rotate-180': open === s.id }]} />
          </button>
          {#if open === s.id}
            <div class="animate-slide-up px-4 pb-4">
              {#if !s.verified && s.verifyOutput}
                <pre
                  class="scroll-thin mb-2 max-h-40 overflow-auto rounded-xl bg-fail-soft p-3 text-xs whitespace-pre-wrap text-fail">{s.verifyOutput}</pre>
              {/if}
              <div class="overflow-hidden rounded-xl border border-border bg-surface-2">
                <div class="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted">
                  <Code2 class="h-3.5 w-3.5" /><span class="font-mono">{s.path.split('/').pop()}</span>
                  <button type="button" class="btn-ghost ml-auto h-7 px-2 text-xs" onclick={() => copy(s)}>
                    {#if copied === s.id}<Check class="h-3.5 w-3.5 text-pass" />{m.specs_copied()}{:else}<Copy
                        class="h-3.5 w-3.5"
                      />{m.specs_copy()}{/if}
                  </button>
                  <button type="button" class="btn-ghost h-7 px-2 text-xs" onclick={() => download(s)}>
                    <Download class="h-3.5 w-3.5" />{m.specs_download()}
                  </button>
                </div>
                <pre
                  class="scroll-thin max-h-96 overflow-auto py-2 font-mono text-[12px] leading-5"
                  data-testid="spec-code"><code
                    >{#each s.code.trimEnd().split('\n') as line, n (n)}<span
                        class="grid grid-cols-[3rem_1fr]"
                        ><span class="pr-3 text-right text-faint select-none">{n + 1}</span><span class="pr-4"
                          >{#each highlightLine(line) as seg, j (j)}<span class={TOK_CLASS[seg.t]}
                              >{seg.s}</span
                            >{/each}</span
                        ></span
                      >{/each}</code
                  ></pre>
              </div>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if !status}
    <div class="flex items-center gap-3 px-4 py-4 text-sm text-muted">
      <Mascot size={36} mood="idle" />
      <p>
        {(view?.eligible ?? 0) > 0
          ? m.specs_empty_ready({ count: view?.eligible ?? 0 })
          : m.specs_none_eligible()}
      </p>
    </div>
  {:else}
    <div class="h-4"></div>
  {/if}
</section>

{#snippet step(label: string, done: boolean, active: boolean, failed: boolean)}
  <li class="flex items-center gap-1.5 whitespace-nowrap">
    <span
      class={[
        'grid h-5 w-5 place-items-center rounded-full text-[10px] font-bold',
        failed
          ? 'bg-fail text-white'
          : done
            ? 'bg-brand text-white'
            : active
              ? 'animate-pulse-ring bg-brand-soft text-brand-ink'
              : 'bg-surface-3 text-faint',
      ]}
    >
      {#if done}<Check class="h-3 w-3" />{:else if active}<Loader2
          class="h-3 w-3 animate-spin"
        />{:else}·{/if}
    </span>
    <span class={done || active ? 'font-medium' : 'text-faint'}>{label}</span>
  </li>
{/snippet}
