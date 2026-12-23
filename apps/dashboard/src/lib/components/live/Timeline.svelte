<script lang="ts">
  import { Check, X, LoaderCircle, Clock3 } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { clockTime } from '#lib/ui/format.ts';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const items = $derived([...store.state.timeline].reverse());
</script>

<ol class="scroll-thin h-full space-y-1 overflow-y-auto p-3" data-testid="timeline">
  {#if !items.length}<li class="py-8 text-center text-sm text-faint">{m.timeline_empty()}</li>{/if}
  {#each items as t (t.action.id)}
    <li class="flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm hover:bg-surface-2">
      <span class="mt-0.5">
        {#if t.state === 'ok'}<Check class="h-4 w-4 text-pass" />
        {:else if t.state === 'error'}<X class="h-4 w-4 text-fail" />
        {:else if t.state === 'running'}<LoaderCircle class="h-4 w-4 animate-spin text-brand" />
        {:else}<Clock3 class="h-4 w-4 text-faint" />{/if}
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <code class="font-mono text-xs font-semibold text-brand-ink">{t.action.tool}</code>
          <span class="truncate text-xs text-muted">{t.action.targetLabel ?? ''}</span>
          <span class="ml-auto font-mono text-[10px] text-faint">{clockTime(t.at)}</span>
        </div>
        <p class="truncate text-xs text-faint">{t.action.reason}</p>
        {#if t.error}<p class="mt-0.5 text-xs text-fail">{t.error}</p>{/if}
      </div>
    </li>
  {/each}
</ol>
