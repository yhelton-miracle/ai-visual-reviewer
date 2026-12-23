<script lang="ts">
  import type { Risk } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';

  let { risk }: { risk: Risk } = $props();
  const cls = $derived(
    {
      low: 'bg-pass-soft text-pass',
      medium: 'bg-warn-soft text-[color-mix(in_oklch,var(--warn),black_35%)] dark:text-warn',
      high: 'bg-fail-soft text-fail',
    }[risk],
  );
  const label = $derived({ low: m.risk_low, medium: m.risk_medium, high: m.risk_high }[risk]());
</script>

<span class={['chip', cls]} data-risk={risk}>{label}</span>
