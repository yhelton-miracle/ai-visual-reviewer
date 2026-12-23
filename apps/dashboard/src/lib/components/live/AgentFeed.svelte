<script lang="ts">
  import { tick } from 'svelte';
  import { Sparkles } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { clockTime } from '#lib/ui/format.ts';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const lines = $derived(store.state.agent);
  let box: HTMLDivElement | undefined = $state();
  let stick = true;

  $effect(() => {
    void lines.length;
    if (stick) void tick().then(() => box?.scrollTo({ top: box.scrollHeight }));
  });
</script>

<div
  bind:this={box}
  class="scroll-thin h-full space-y-2 overflow-y-auto p-3"
  onscroll={() => box && (stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40)}
  data-testid="agent-feed"
>
  {#if !lines.length}
    <div class="flex flex-col items-center gap-2 py-8 text-center text-sm text-faint">
      <Sparkles class="h-5 w-5" />{m.agent_empty()}
    </div>
  {/if}
  {#each lines as l, i (i)}
    <div
      class={[
        'animate-slide-up rounded-xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap',
        l.kind === 'think' && 'bg-transparent text-xs text-faint italic',
        l.kind === 'say' && 'bg-surface-2',
        l.kind === 'check-pass' && 'bg-pass-soft font-medium',
        l.kind === 'check-fail' && 'bg-fail-soft font-medium',
      ]}
    >
      <span class="float-right ml-2 font-mono text-[10px] text-faint">{clockTime(l.at)}</span>{l.text}
    </div>
  {/each}
</div>
