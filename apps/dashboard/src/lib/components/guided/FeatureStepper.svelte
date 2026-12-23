<script lang="ts">
  import { Check, SkipForward, Wrench, RotateCcw } from '@lucide/svelte';
  import type { FeatureView } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';

  /** `A ✓ · B ● · C ○` — where the review is (§5.23). Finished features open their summary. */
  let {
    features,
    currentId,
    onselect,
  }: { features: FeatureView[]; currentId: string | null; onselect?: (id: string) => void } = $props();

  const sorted = $derived([...features].sort((a, b) => a.ord - b.ord));
  const doneCount = $derived(
    sorted.filter((f) => ['done', 'skipped', 'not_tested'].includes(f.status)).length,
  );
  const finished = (f: FeatureView) => ['done', 'skipped', 'not_tested'].includes(f.status);
  const isCurrent = (f: FeatureView) => f.id === currentId && !finished(f);
</script>

{#if sorted.length}
  <nav
    class="card flex items-center gap-1 overflow-x-auto p-1.5"
    aria-label={m.guided_stepper()}
    data-testid="feature-stepper"
  >
    <span class="shrink-0 px-2 text-[11px] font-semibold tracking-wide text-faint uppercase tabular-nums">
      {doneCount}/{sorted.length}
    </span>
    {#each sorted as f, i (f.id)}
      {@render step(f, i)}
      {#if i < sorted.length - 1}
        <span class={['h-0.5 w-4 shrink-0 rounded-full', finished(f) ? 'bg-brand/60' : 'bg-border']}></span>
      {/if}
    {/each}
  </nav>
{/if}

{#snippet step(f: FeatureView, i: number)}
  <button
    type="button"
    class={[
      'flex max-w-56 shrink-0 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium transition',
      isCurrent(f)
        ? 'bg-brand-soft text-brand-ink shadow-glow'
        : 'text-muted hover:bg-surface-2 hover:text-text',
      !finished(f) && !isCurrent(f) && 'cursor-default',
    ]}
    disabled={!finished(f)}
    onclick={() => onselect?.(f.id)}
    data-testid="step-{i}"
    data-status={f.status}
    aria-current={isCurrent(f) ? 'step' : undefined}
  >
    <span
      class={[
        'relative grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px] font-bold',
        f.status === 'done' && f.outcome === 'changes_requested'
          ? 'bg-fail text-white'
          : f.status === 'done'
            ? 'bg-pass text-white'
            : f.status === 'skipped' || f.status === 'not_tested'
              ? 'bg-surface-3 text-muted'
              : isCurrent(f)
                ? 'animate-pulse-ring bg-brand text-white'
                : 'border-2 border-border-strong text-faint',
      ]}
    >
      {#if f.status === 'done' && f.outcome === 'changes_requested'}<Wrench class="h-3 w-3" />
      {:else if f.status === 'done'}<Check class="h-3 w-3" />
      {:else if f.status === 'skipped' || f.status === 'not_tested'}<SkipForward class="h-3 w-3" />
      {:else}{i + 1}{/if}
    </span>
    <span class="truncate">{f.title}</span>
    {#if f.attempts > 1}
      <span class="chip shrink-0 bg-surface-3 px-1.5 text-[10px] text-muted">
        <RotateCcw class="h-2.5 w-2.5" />{f.attempts}
      </span>
    {/if}
  </button>
{/snippet}
