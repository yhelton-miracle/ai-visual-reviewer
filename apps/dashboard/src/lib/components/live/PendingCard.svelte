<script lang="ts">
  import { Check, X, ShieldAlert, Wand2, Lock } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { riskLabel } from '#lib/ui/format.ts';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const s = $derived(store.state);
  const a = $derived(s.pendingAction);
  const needsApproval = $derived(!!a && s.mode === 'awaiting_approval');
  let rejecting = $state(false);
  let reason = $state('');

  // Show args without the reason (already shown) and with secrets masked.
  const args = $derived.by(() => {
    if (!a) return [] as [string, string][];
    const raw = (a.args ?? {}) as Record<string, unknown>;
    return Object.entries(raw)
      .filter(([k]) => k !== 'reason' && k !== 'risk')
      .map(
        ([k, v]) =>
          [k, k === 'secret' ? `🔒 ${String(v)}` : typeof v === 'string' ? v : JSON.stringify(v)] as [
            string,
            string,
          ],
      );
  });

  function reject() {
    if (!a) return;
    store.decide(a.id, false, reason.trim() || undefined);
    rejecting = false;
    reason = '';
  }
</script>

<section
  class={[
    'card overflow-hidden transition',
    needsApproval
      ? 'animate-pop border-warn shadow-[0_0_0_4px_color-mix(in_oklch,var(--warn)_25%,transparent)]'
      : '',
  ]}
  data-testid="pending-card"
>
  <header class="flex items-center gap-2 border-b border-border px-4 py-2.5">
    {#if needsApproval}<ShieldAlert class="h-4 w-4 text-warn" />{:else}<Wand2
        class="h-4 w-4 text-brand"
      />{/if}
    <h2 class="text-sm font-semibold">{needsApproval ? m.pending_needs_approval() : m.pending_title()}</h2>
    {#if a}
      <span
        class={[
          'chip ml-auto',
          a.risk === 'high'
            ? 'bg-fail-soft text-fail'
            : a.risk === 'medium'
              ? 'bg-warn-soft'
              : 'bg-surface-3 text-muted',
        ]}
      >
        {riskLabel(a.risk)}
      </span>
    {/if}
  </header>
  {#if a}
    <div class="space-y-3 p-4">
      <div class="flex items-start gap-2">
        <code class="rounded-lg bg-brand-soft px-2 py-0.5 font-mono text-xs font-semibold text-brand-ink">
          {a.tool}
        </code>
        {#if a.targetLabel}<span class="min-w-0 truncate text-sm font-medium" title={a.targetLabel}>
            {a.targetLabel}
          </span>{/if}
      </div>
      <p class="text-sm text-muted">“{a.reason}”</p>
      {#if args.length}
        <dl
          class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-surface-2 p-2.5 font-mono text-[11px]"
        >
          {#each args as [k, v] (k)}
            <dt class="text-faint">{k}</dt>
            <dd class="truncate" title={v}>
              {#if k === 'secret'}<Lock class="mr-1 inline h-3 w-3" />{/if}{v}
            </dd>
          {/each}
        </dl>
      {/if}
      {#if needsApproval}
        {#if rejecting}
          <form class="space-y-2" onsubmit={(e) => (e.preventDefault(), reject())}>
            <!-- svelte-ignore a11y_autofocus -->
            <textarea
              class="input h-20 resize-none py-2"
              placeholder={m.pending_reject_reason()}
              bind:value={reason}
              autofocus></textarea>
            <div class="flex gap-2">
              <button type="button" class="btn-ghost flex-1" onclick={() => (rejecting = false)}>
                {m.ctl_cancel()}
              </button>
              <button class="btn flex-1 bg-fail text-white" data-testid="confirm-reject">
                <X class="h-4 w-4" />{m.pending_reject()}
              </button>
            </div>
          </form>
        {:else}
          <div class="flex gap-2">
            <button
              type="button"
              class="btn-soft flex-1"
              disabled={!store.canControl}
              onclick={() => (rejecting = true)}
              data-testid="reject"
            >
              <X class="h-4 w-4" />{m.pending_reject()}<span class="kbd">R</span>
            </button>
            <button
              type="button"
              class="btn flex-1 bg-pass text-white hover:brightness-105"
              disabled={!store.canControl}
              onclick={() => store.decide(a.id, true)}
              data-testid="approve"
            >
              <Check class="h-4 w-4" />{m.pending_approve()}<span
                class="kbd border-white/30 bg-white/15 text-white"
              >
                A
              </span>
            </button>
          </div>
        {/if}
      {/if}
    </div>
  {:else}
    <p class="px-4 py-5 text-sm text-faint">{m.pending_none()}</p>
  {/if}
</section>
