<script lang="ts">
  import { Check, Minus, X } from '@lucide/svelte';
  import type { ChecklistItem, ChecklistState } from '@air/shared';
  import { checkLabel } from '#lib/review/labels.ts';

  /** Confirmed / Not confirmed / N/A per checklist item (§5.23). Clicking the active state clears it. */
  let {
    items,
    editable = false,
    compact = false,
    onchange,
    onnotconfirmed,
  }: {
    items: ChecklistItem[];
    editable?: boolean;
    compact?: boolean;
    onchange?: (next: ChecklistItem[]) => void;
    onnotconfirmed?: (item: string) => void;
  } = $props();

  const STATES = [
    { v: 'confirmed', Icon: Check, on: 'bg-pass text-white', hover: 'hover:bg-pass-soft hover:text-pass' },
    { v: 'not_confirmed', Icon: X, on: 'bg-fail text-white', hover: 'hover:bg-fail-soft hover:text-fail' },
    { v: 'na', Icon: Minus, on: 'bg-surface-3 text-text', hover: 'hover:bg-surface-3' },
  ] as const;

  function set(i: number, v: Exclude<ChecklistState, 'unset'>) {
    const cur = items[i];
    if (!cur) return;
    const state: ChecklistState = cur.state === v ? 'unset' : v;
    onchange?.(items.map((x, j) => (j === i ? { ...x, state } : x)));
    if (state === 'not_confirmed') onnotconfirmed?.(cur.item);
  }
</script>

<ul class={compact ? 'space-y-1' : 'space-y-1.5'} data-testid="checklist">
  {#each items as c, i (i)}
    <li
      class={[
        'flex items-center gap-2 rounded-xl transition',
        compact ? 'px-1 py-0.5 text-xs' : 'border border-border bg-surface px-2.5 py-1.5 text-sm',
        c.state === 'not_confirmed' && !compact && 'border-fail/30 bg-fail-soft/40',
        c.state === 'confirmed' && !compact && 'border-pass/30 bg-pass-soft/40',
      ]}
      data-state={c.state}
    >
      <span class={['min-w-0 flex-1', c.state === 'na' && 'text-muted line-through']}>{c.item}</span>
      <span class="flex shrink-0 gap-0.5 rounded-lg bg-surface-2 p-0.5" role="group" aria-label={c.item}>
        {#each STATES as st (st.v)}
          <button
            type="button"
            class={[
              'grid place-items-center rounded-md transition disabled:cursor-default',
              compact ? 'h-5 w-5' : 'h-6 w-6',
              c.state === st.v ? st.on : editable ? `text-faint ${st.hover}` : 'text-faint/40',
            ]}
            disabled={!editable}
            aria-pressed={c.state === st.v}
            title={checkLabel(st.v)}
            onclick={() => set(i, st.v)}
            data-testid="check-{st.v}"
          >
            <st.Icon class={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        {/each}
      </span>
    </li>
  {/each}
</ul>
