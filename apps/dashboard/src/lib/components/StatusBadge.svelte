<script lang="ts">
  import type { RunStatus } from '@air/shared';
  import { statusLabel, statusTone, TONE_CLASS, TONE_DOT } from '#lib/ui/format.ts';

  let { status, size = 'sm' }: { status: RunStatus; size?: 'sm' | 'md' } = $props();
  const tone = $derived(statusTone(status));
  const live = $derived(status === 'running' || status === 'planning');
</script>

<span class={['chip', TONE_CLASS[tone], { 'px-2.5 py-1 text-sm': size === 'md' }]} data-status={status}>
  <span class="relative flex h-1.5 w-1.5">
    {#if live}<span
        class={['absolute inline-flex h-full w-full animate-ping rounded-full opacity-70', TONE_DOT[tone]]}
      ></span>{/if}
    <span class={['relative inline-flex h-1.5 w-1.5 rounded-full', TONE_DOT[tone]]}></span>
  </span>
  {statusLabel(status)}
</span>
