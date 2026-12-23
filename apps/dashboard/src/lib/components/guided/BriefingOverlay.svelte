<script lang="ts">
  import { SkipForward, RotateCcw } from '@lucide/svelte';
  import type { BriefingPayload } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import BriefingCard from '#lib/components/plan/BriefingCard.svelte';

  /** The briefing shown over the dimmed start page before each feature's test (§5.23, state 1). */
  let {
    briefing,
    canControl,
    onstart,
    onskip,
  }: {
    briefing: BriefingPayload;
    canControl: boolean;
    onstart: () => void;
    onskip: (reason: string) => void;
  } = $props();

  let skipping = $state(false);
  let reason = $state('');
  let startBtn: HTMLButtonElement | undefined = $state();
  let reasonInput: HTMLInputElement | undefined = $state();

  // Autofocus OK so Enter starts the test; re-focus when a new briefing arrives.
  $effect(() => {
    void briefing.featureRowId;
    skipping = false;
    reason = '';
    queueMicrotask(() => startBtn?.focus());
  });
  $effect(() => {
    if (skipping) queueMicrotask(() => reasonInput?.focus());
  });
</script>

<div
  class="absolute inset-0 z-20 grid place-items-center overflow-y-auto bg-[oklch(0.2_0.04_290/0.55)] p-3 backdrop-blur-[3px] sm:p-6"
  data-testid="briefing-overlay"
>
  <div class="w-full max-w-3xl">
    {#if briefing.attempt > 1}
      <div class="mb-2 flex justify-center">
        <span class="chip animate-pop bg-brand text-white shadow-glow">
          <RotateCcw class="h-3 w-3" />{m.guided_rerun_banner({ n: briefing.attempt })}
        </span>
      </div>
    {/if}
    <BriefingCard
      feature={briefing.feature}
      scenarios={briefing.scenarios}
      index={briefing.index}
      total={briefing.total}
      minutes={briefing.estimatedMinutes}
      needsApproval={briefing.scenarios.some((s) => s.risk === 'high')}
    >
      {#snippet actions()}
        {#if skipping}
          <form
            class="flex w-full flex-wrap items-center gap-2"
            onsubmit={(e) => {
              e.preventDefault();
              if (reason.trim()) onskip(reason.trim());
            }}
          >
            <label class="sr-only" for="skip-reason">{m.guided_skip_reason()}</label>
            <input
              id="skip-reason"
              bind:this={reasonInput}
              bind:value={reason}
              class="input h-9 min-w-56 flex-1"
              placeholder={m.guided_skip_placeholder()}
              data-testid="skip-reason"
            />
            <button type="button" class="btn-ghost h-9 text-sm" onclick={() => (skipping = false)}>
              {m.ctl_cancel()}
            </button>
            <button
              type="submit"
              class="btn-danger h-9 text-sm"
              disabled={!reason.trim()}
              data-testid="skip-confirm"
            >
              <SkipForward class="h-4 w-4" />{m.guided_skip_confirm()}
            </button>
          </form>
        {:else}
          <button
            type="button"
            class="btn-ghost h-10 text-sm"
            disabled={!canControl}
            onclick={() => (skipping = true)}
            data-testid="briefing-skip"
          >
            {m.briefing_skip()}
          </button>
          <button
            type="button"
            bind:this={startBtn}
            class="btn-primary ml-auto h-10 px-5 text-sm"
            disabled={!canControl}
            onclick={onstart}
            data-testid="briefing-start"
          >
            {m.briefing_start()}<span class="kbd border-white/40 bg-white/20 text-white">↵</span>
          </button>
        {/if}
      {/snippet}
    </BriefingCard>
  </div>
</div>
