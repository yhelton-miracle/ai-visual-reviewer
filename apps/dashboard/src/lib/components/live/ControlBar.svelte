<script lang="ts">
  import { AlertDialog, Slider } from 'bits-ui';
  import { Play, Pause, StepForward, Hand, Undo2, SkipForward, Square, Turtle, Rabbit } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const s = $derived(store.state);
  const can = $derived(store.canControl);
  // approval / questions happen while the run is playing, so offer Pause there too
  const playing = $derived(
    s.mode === 'playing' ||
      s.mode === 'stepping' ||
      s.mode === 'awaiting_approval' ||
      s.mode === 'awaiting_human',
  );
  const featureMode = $derived(s.mode === 'briefing' || s.mode === 'feature_review');
  const finished = $derived(['awaiting_review', 'completed', 'failed', 'aborted'].includes(s.status));

  // local slider value; sent to the worker when released
  let speed = $state(0);
  let dragging = $state(false);
  $effect(() => {
    if (!dragging) speed = s.speedMs;
  });
  const speedName = $derived(
    speed <= 250 ? m.ctl_speed_fast() : speed <= 1200 ? m.ctl_speed_normal() : m.ctl_speed_careful(),
  );
  let confirmAbort = $state(false);
</script>

<div class="card flex flex-wrap items-center gap-2 p-2" data-testid="control-bar">
  {#if playing}
    <button
      type="button"
      class="btn-soft w-28"
      disabled={!can || finished}
      onclick={() => store.control('pause')}
      data-testid="ctl-pause"
    >
      <Pause class="h-4 w-4" />{m.ctl_pause()}<span class="kbd ml-1">␣</span>
    </button>
  {:else}
    <button
      type="button"
      class="btn-primary w-28"
      disabled={!can || finished || featureMode || s.mode === 'takeover'}
      onclick={() => store.control('play')}
      data-testid="ctl-play"
    >
      <Play class="h-4 w-4" />{m.ctl_play()}<span class="kbd ml-1 border-white/30 bg-white/15 text-white">
        ␣
      </span>
    </button>
  {/if}
  <button
    type="button"
    class="btn-soft"
    disabled={!can || finished || featureMode || s.mode === 'takeover'}
    onclick={() => store.control('step')}
    data-testid="ctl-step"
  >
    <StepForward class="h-4 w-4" />{m.ctl_step()}<span class="kbd">N</span>
  </button>

  <div class="mx-1 flex min-w-[200px] flex-1 items-center gap-3 rounded-xl bg-surface-2 px-3 py-1.5">
    <Rabbit class="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
    <Slider.Root
      type="single"
      bind:value={speed}
      min={0}
      max={3000}
      step={100}
      disabled={!can || finished}
      onValueChange={() => (dragging = true)}
      onValueCommit={(v) => {
        dragging = false;
        store.control('set_speed', { speedMs: v });
      }}
      class="relative flex h-5 w-full touch-none items-center select-none data-disabled:opacity-50"
      aria-label={m.ctl_speed()}
    >
      {#snippet children({ thumbItems })}
        <span class="relative h-1.5 w-full grow overflow-hidden rounded-full bg-surface-3">
          <Slider.Range class="absolute h-full bg-[linear-gradient(90deg,var(--brand),var(--brand-2))]" />
        </span>
        {#each thumbItems as { index } (index)}
          <Slider.Thumb
            {index}
            class="block h-4 w-4 cursor-grab rounded-full border-2 border-white bg-brand shadow-soft focus-visible:ring-4 focus-visible:ring-brand/30 focus-visible:outline-none active:cursor-grabbing"
          />
        {/each}
      {/snippet}
    </Slider.Root>
    <Turtle class="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
    <span class="w-24 shrink-0 text-right text-xs text-muted tabular-nums">
      {speedName} · {(speed / 1000).toFixed(1)}s
    </span>
  </div>

  {#if s.mode === 'takeover'}
    <button
      type="button"
      class="btn bg-info text-white hover:brightness-110"
      disabled={!can}
      onclick={() => store.control('takeover_end')}
      data-testid="ctl-handback"
    >
      <Undo2 class="h-4 w-4" />{m.ctl_handback()}<span class="kbd border-white/30 bg-white/15 text-white">
        T
      </span>
    </button>
  {:else}
    <button
      type="button"
      class="btn-soft"
      disabled={!can || finished || featureMode}
      onclick={() => store.control('takeover_start')}
      data-testid="ctl-takeover"
    >
      <Hand class="h-4 w-4" />{m.ctl_takeover()}<span class="kbd">T</span>
    </button>
  {/if}
  <button
    type="button"
    class="btn-ghost"
    disabled={!can || finished || featureMode}
    onclick={() => store.control('skip_scenario')}
    title={m.ctl_skip()}
  >
    <SkipForward class="h-4 w-4" /><span class="hidden xl:inline">{m.ctl_skip()}</span>
  </button>

  <AlertDialog.Root bind:open={confirmAbort}>
    <AlertDialog.Trigger class="btn-danger" disabled={!can || finished}>
      <Square class="h-3.5 w-3.5" />{m.ctl_abort()}
    </AlertDialog.Trigger>
    <AlertDialog.Portal>
      <AlertDialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.35)] backdrop-blur-[2px]" />
      <AlertDialog.Content
        class="card animate-pop fixed top-1/2 left-1/2 z-50 w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-6 shadow-lift"
      >
        <AlertDialog.Title class="text-lg font-semibold">{m.ctl_abort_confirm_title()}</AlertDialog.Title>
        <AlertDialog.Description class="mt-1 text-sm text-muted">
          {m.ctl_abort_confirm_body()}
        </AlertDialog.Description>
        <div class="mt-6 flex justify-end gap-2">
          <AlertDialog.Cancel class="btn-soft">{m.ctl_cancel()}</AlertDialog.Cancel>
          <AlertDialog.Action
            class="btn bg-fail text-white hover:brightness-110"
            onclick={() => store.control('abort')}
          >
            {m.ctl_abort_confirm()}
          </AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>
</div>
