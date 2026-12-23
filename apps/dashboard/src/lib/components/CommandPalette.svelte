<script lang="ts">
  import { Command, Dialog } from 'bits-ui';
  import { Search } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { commands } from '#lib/ui/commands.svelte.ts';

  const groups = $derived.by(() => {
    const byGroup: Record<string, typeof commands.all> = {};
    for (const c of commands.all) (byGroup[c.group] ??= []).push(c);
    return Object.entries(byGroup);
  });

  function onKey(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      commands.open = !commands.open;
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<Dialog.Root bind:open={commands.open}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.35)] backdrop-blur-[2px]" />
    <Dialog.Content
      class="animate-pop fixed top-[18vh] left-1/2 z-50 w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-surface shadow-lift"
    >
      <Dialog.Title class="sr-only">{m.command_palette()}</Dialog.Title>
      <Command.Root class="flex flex-col" loop>
        <div class="flex items-center gap-2 border-b border-border px-4">
          <Search class="h-4 w-4 text-faint" />
          <Command.Input
            class="h-12 w-full bg-transparent text-sm outline-none placeholder:text-faint"
            placeholder={m.command_placeholder()}
          />
          <span class="kbd">esc</span>
        </div>
        <Command.List class="scroll-thin max-h-[340px] overflow-y-auto p-2">
          <Command.Viewport>
            <Command.Empty class="px-3 py-8 text-center text-sm text-muted">
              {m.command_empty()}
            </Command.Empty>
            {#each groups as [group, items] (group)}
              <Command.Group>
                <Command.GroupHeading
                  class="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-faint uppercase"
                >
                  {group}
                </Command.GroupHeading>
                <Command.GroupItems>
                  {#each items as c (c.id)}
                    <Command.Item
                      value={`${c.group} ${c.label}`}
                      disabled={c.disabled}
                      onSelect={() => {
                        commands.open = false;
                        c.run();
                      }}
                      class="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-text data-disabled:opacity-40 data-selected:bg-brand-soft data-selected:text-brand-ink"
                    >
                      {#if c.icon}<c.icon class="h-4 w-4 opacity-70" />{/if}
                      <span class="flex-1">{c.label}</span>
                      {#each c.keys ?? [] as k (k)}<span class="kbd">{k}</span>{/each}
                    </Command.Item>
                  {/each}
                </Command.GroupItems>
              </Command.Group>
            {/each}
          </Command.Viewport>
        </Command.List>
      </Command.Root>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
