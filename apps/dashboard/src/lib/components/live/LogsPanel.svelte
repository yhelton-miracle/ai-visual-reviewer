<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';
  import { clockTime } from '#lib/ui/format.ts';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const logs = $derived([...store.state.logs].reverse());
</script>

<ul class="scroll-thin h-full space-y-1 overflow-y-auto p-3 font-mono text-[11px]" data-testid="logs">
  {#if !logs.length}<li class="py-8 text-center font-sans text-sm text-faint">{m.logs_empty()}</li>{/if}
  {#each logs as l, i (i)}
    <li class="rounded-lg px-2 py-1.5 hover:bg-surface-2">
      <span class="text-faint">{clockTime(l.ts)}</span>
      {#if l.kind === 'console'}
        <span class={['ml-1 rounded px-1', l.level === 'error' ? 'bg-fail-soft text-fail' : 'bg-warn-soft']}>
          {l.level}
        </span>
        <span class="ml-1 break-all">{l.text}</span>
      {:else if l.kind === 'network'}
        <span class="ml-1 rounded bg-info-soft px-1 text-info">{l.method} {l.status ?? '✕'}</span>
        <span class="ml-1 break-all text-muted">{l.url}</span>
        {#if l.failure}<span class="ml-1 text-fail">{l.failure}</span>{/if}
      {:else}
        <span class="ml-1 text-muted">{l.text}</span>
      {/if}
    </li>
  {/each}
</ul>
