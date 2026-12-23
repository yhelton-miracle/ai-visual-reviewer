<script lang="ts">
  import { invalidate } from '$app/navigation';
  import { ArrowRight, Check, Sparkles, X } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';

  interface Props {
    start: {
      workspaceId: string;
      steps: { id: 'ai' | 'git' | 'repo' | 'run'; done: boolean; href: string }[];
      done: number;
    };
  }
  let { start }: Props = $props();

  const copy: Record<Props['start']['steps'][number]['id'], { title: () => string; body: () => string }> = {
    ai: { title: m.start_ai_title, body: m.start_ai_body },
    git: { title: m.start_git_title, body: m.start_git_body },
    repo: { title: m.start_repo_title, body: m.start_repo_body },
    run: { title: m.start_run_title, body: m.start_run_body },
  };
  const next = $derived(start.steps.find((s) => !s.done));
  const pct = $derived(Math.round((start.done / start.steps.length) * 100));

  /** Hides the checklist for this workspace (one year, per browser). */
  function dismiss() {
    const prev = document.cookie.match(/(?:^|; )air_hide_start=([^;]*)/)?.[1];
    const ids = (prev ? decodeURIComponent(prev).split(',') : []).filter(
      (id) => id && id !== start.workspaceId,
    );
    ids.push(start.workspaceId);
    document.cookie = `air_hide_start=${encodeURIComponent(ids.join(','))}; path=/; max-age=31536000; samesite=lax`;
    void invalidate('app:runs');
  }
</script>

<section class="card relative mt-6 overflow-hidden p-5" data-testid="getting-started">
  <div
    class="pointer-events-none absolute -top-16 -right-16 h-48 w-48 rounded-full bg-brand-soft blur-3xl"
  ></div>
  <button
    class="btn-icon absolute top-3 right-3 z-10"
    onclick={dismiss}
    aria-label={m.start_dismiss()}
    title={m.start_dismiss()}
  >
    <X class="h-4 w-4" />
  </button>
  <div class="relative flex flex-wrap items-center gap-4">
    <Mascot size={48} mood="waiting" />
    <div class="min-w-0 flex-1">
      <h2 class="flex items-center gap-2 font-semibold">
        <Sparkles class="h-4 w-4 text-brand" />{m.start_title()}
      </h2>
      <p class="text-sm text-muted">{m.start_subtitle({ done: start.done, total: start.steps.length })}</p>
      <div class="mt-2 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-surface-3">
        <div
          class="h-full rounded-full bg-gradient-to-r from-brand to-brand-2 transition-all"
          style:width="{pct}%"
        ></div>
      </div>
    </div>
  </div>
  <ol class="relative mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {#each start.steps as s, i (s.id)}
      <li>
        <a
          href={s.href}
          class={[
            'group flex h-full flex-col gap-1.5 rounded-xl border p-3 transition',
            s.done
              ? 'border-transparent bg-pass-soft/60'
              : s === next
                ? 'border-brand/40 bg-brand-soft/50 hover:border-brand'
                : 'border-border hover:bg-surface-2',
          ]}
          data-testid="start-step-{s.id}"
          data-done={s.done}
        >
          <span class="flex items-center gap-2 text-sm font-medium">
            <span
              class={[
                'grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold',
                s.done ? 'bg-pass text-white' : 'bg-surface-3 text-muted',
              ]}
            >
              {#if s.done}<Check class="h-3.5 w-3.5" />{:else}{i + 1}{/if}
            </span>
            {copy[s.id].title()}
          </span>
          <span class="text-xs text-muted">{copy[s.id].body()}</span>
          {#if !s.done && s === next}
            <span class="mt-auto flex items-center gap-1 pt-1 text-xs font-medium text-brand-ink">
              {m.start_go()}<ArrowRight class="h-3 w-3 transition group-hover:translate-x-0.5" />
            </span>
          {/if}
        </a>
      </li>
    {/each}
  </ol>
</section>
