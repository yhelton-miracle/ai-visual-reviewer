<script lang="ts">
  import { CircleCheck, CircleX, Ban, CircleDashed } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';

  let { verdict, label }: { verdict: 'pass' | 'fail' | 'blocked' | null; label?: string } = $props();
  const cls = $derived(
    verdict === 'pass'
      ? 'bg-pass-soft text-pass'
      : verdict === 'fail'
        ? 'bg-fail-soft text-fail'
        : verdict === 'blocked'
          ? 'bg-warn-soft text-[color-mix(in_oklch,var(--warn),black_35%)] dark:text-warn'
          : 'bg-surface-3 text-muted',
  );
  const text = $derived(
    verdict ? { pass: m.verdict_pass, fail: m.verdict_fail, blocked: m.verdict_blocked }[verdict]() : '—',
  );
</script>

<span class={['chip', cls]} data-verdict={verdict ?? 'none'}>
  {#if verdict === 'pass'}<CircleCheck class="h-3 w-3" />{:else if verdict === 'fail'}<CircleX
      class="h-3 w-3"
    />{:else if verdict === 'blocked'}<Ban class="h-3 w-3" />{:else}<CircleDashed class="h-3 w-3" />{/if}
  {#if label}<span class="opacity-70">{label}</span>{/if}{text}
</span>
