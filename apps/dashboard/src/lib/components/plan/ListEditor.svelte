<script lang="ts">
  import { Plus, X, GripVertical } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';

  /** Editable list of short strings. Enter adds a row below, Backspace on an empty row removes it. */
  let {
    items,
    onchange,
    label,
    numbered = false,
    readonly = false,
    mono = false,
    invalid = false,
    testid,
  }: {
    items: string[];
    onchange: (next: string[]) => void;
    label: string;
    numbered?: boolean;
    readonly?: boolean;
    mono?: boolean;
    invalid?: boolean;
    testid?: string;
  } = $props();

  let inputs: HTMLInputElement[] = $state([]);
  let dragFrom: number | null = $state(null);

  function set(i: number, v: string) {
    const next = [...items];
    next[i] = v;
    onchange(next);
  }
  async function insertAfter(i: number) {
    const next = [...items];
    next.splice(i + 1, 0, '');
    onchange(next);
    await Promise.resolve();
    requestAnimationFrame(() => inputs[i + 1]?.focus());
  }
  function remove(i: number) {
    onchange(items.filter((_, j) => j !== i));
    requestAnimationFrame(() => inputs[Math.max(0, i - 1)]?.focus());
  }
  function drop(to: number) {
    if (dragFrom === null || dragFrom === to) return;
    const next = [...items];
    const [x] = next.splice(dragFrom, 1);
    next.splice(to, 0, x ?? '');
    dragFrom = null;
    onchange(next);
  }
</script>

<fieldset class="min-w-0" data-testid={testid}>
  <legend
    class={['mb-1 text-xs font-semibold tracking-wide uppercase', invalid ? 'text-fail' : 'text-faint']}
  >
    {label}
  </legend>
  <ul class="space-y-1">
    {#each items as item, i (i)}
      <li
        class="group flex items-center gap-1"
        ondragover={(e) => {
          if (dragFrom !== null) e.preventDefault();
        }}
        ondrop={() => drop(i)}
      >
        {#if !readonly}
          <span
            class="cursor-grab text-faint opacity-0 transition group-hover:opacity-100"
            draggable="true"
            role="button"
            tabindex="-1"
            aria-label={m.plan_drag()}
            ondragstart={() => (dragFrom = i)}
          >
            <GripVertical class="h-3.5 w-3.5" />
          </span>
        {/if}
        {#if numbered}<span class="w-5 shrink-0 text-right text-xs text-faint tabular-nums">
            {i + 1}.
          </span>{/if}
        <input
          bind:this={inputs[i]}
          class={[
            'input h-8 flex-1',
            mono && 'font-mono text-xs',
            !item.trim() && invalid && 'border-fail/60',
          ]}
          value={item}
          {readonly}
          placeholder={m.plan_item_placeholder()}
          aria-label="{label} {i + 1}"
          oninput={(e) => set(i, e.currentTarget.value)}
          onkeydown={(e) => {
            if (readonly) return;
            if (e.key === 'Enter' && !e.isComposing) {
              e.preventDefault();
              void insertAfter(i);
            } else if (e.key === 'Backspace' && !item && items.length > 1) {
              e.preventDefault();
              remove(i);
            }
          }}
        />
        {#if !readonly}
          <button
            type="button"
            class="btn-icon h-7 w-7 opacity-0 group-hover:opacity-100 focus:opacity-100"
            aria-label={m.plan_delete()}
            onclick={() => remove(i)}
          >
            <X class="h-3.5 w-3.5" />
          </button>
        {/if}
      </li>
    {/each}
  </ul>
  {#if !readonly}
    <button
      type="button"
      class="btn-ghost mt-1 h-7 px-2 text-xs"
      onclick={() => insertAfter(items.length - 1)}
    >
      <Plus class="h-3.5 w-3.5" />{m.plan_add_item()}
    </button>
  {/if}
</fieldset>
