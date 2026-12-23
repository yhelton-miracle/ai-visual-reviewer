<script lang="ts">
  import { DropdownMenu, Dialog } from 'bits-ui';
  import { ChevronsUpDown, Check, Plus, Settings2, Building2, UserRound, Loader2 } from '@lucide/svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';
  import type { WorkspaceRole } from '@air/shared';

  type Ws = { id: string; name: string; personal: boolean; role: WorkspaceRole };
  let { workspaces, current }: { workspaces: Ws[]; current: Ws | null } = $props();

  let creating = $state(false);
  let name = $state('');
  let busy = $state(false);
  let err = $state<string | null>(null);

  const roleLabel: Record<WorkspaceRole, () => string> = {
    owner: m.ws_role_owner,
    admin: m.ws_role_admin,
    member: m.ws_role_member,
    viewer: m.ws_role_viewer,
  };
  const initials = (n: string) =>
    n
      .split(/\s+/)
      .map((x) => x[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase();

  async function pick(id: string) {
    if (id === current?.id) return;
    await api('/api/workspaces/current', 'PUT', { id });
    await goto('/', { invalidateAll: true });
  }
  async function create(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    err = null;
    try {
      await api('/api/workspaces', 'POST', { name });
      creating = false;
      name = '';
      await invalidateAll();
    } catch (x) {
      err = (x as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if current}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger
      class="btn-soft h-8 max-w-[14rem] gap-2 pr-2 pl-1"
      aria-label={m.ws_switch()}
      data-testid="workspace-switcher"
    >
      <span
        class="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand to-brand-2 text-[10px] font-bold text-white"
      >
        {initials(current.name)}
      </span>
      <span class="truncate text-sm font-medium">{current.name}</span>
      <ChevronsUpDown class="h-3.5 w-3.5 shrink-0 text-faint" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        sideOffset={6}
        align="start"
        class="card z-50 w-72 p-1.5 shadow-lift animate-slide-up"
      >
        <DropdownMenu.Group>
          <DropdownMenu.GroupHeading
            class="px-2 py-1.5 text-[11px] font-semibold tracking-wide text-faint uppercase"
          >
            {m.ws_switch()}
          </DropdownMenu.GroupHeading>
          {#each workspaces as w (w.id)}
            <DropdownMenu.Item
              class="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm outline-none data-highlighted:bg-surface-3"
              onSelect={() => pick(w.id)}
            >
              <span class="grid h-7 w-7 place-items-center rounded-lg bg-brand-soft text-brand-ink">
                {#if w.personal}<UserRound class="h-3.5 w-3.5" />{:else}<Building2 class="h-3.5 w-3.5" />{/if}
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">{w.name}</span>
                <span class="block text-xs text-muted">
                  {w.personal ? m.ws_personal() : ''}{w.personal ? ' · ' : ''}{roleLabel[w.role]()}
                </span>
              </span>
              {#if w.id === current.id}<Check class="h-4 w-4 text-brand" />{/if}
            </DropdownMenu.Item>
          {/each}
        </DropdownMenu.Group>
        <DropdownMenu.Separator class="my-1.5 h-px bg-border" />
        <DropdownMenu.Item
          class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm outline-none data-highlighted:bg-surface-3"
          onSelect={() => goto(`/workspaces/${current.id}`)}
        >
          <Settings2 class="h-4 w-4 text-muted" />{m.ws_settings()}
        </DropdownMenu.Item>
        <DropdownMenu.Item
          class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm outline-none data-highlighted:bg-surface-3"
          onSelect={() => (creating = true)}
        >
          <Plus class="h-4 w-4 text-muted" />{m.ws_create()}
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>

  <Dialog.Root bind:open={creating}>
    <Dialog.Portal>
      <Dialog.Overlay class="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
      <Dialog.Content
        class="card fixed top-1/2 left-1/2 z-50 w-[min(28rem,92vw)] -translate-x-1/2 -translate-y-1/2 p-6 shadow-lift"
      >
        <Dialog.Title class="text-lg font-semibold">{m.ws_create_title()}</Dialog.Title>
        <Dialog.Description class="mt-1 text-sm text-muted">{m.ws_create_body()}</Dialog.Description>
        <form class="mt-5 grid gap-4" onsubmit={create}>
          <label class="grid gap-1.5 text-sm font-medium">
            {m.ws_name()}
            <!-- svelte-ignore a11y_autofocus -->
            <input class="input" bind:value={name} maxlength="80" required autofocus placeholder="Acme QA" />
          </label>
          {#if err}<p class="text-sm text-fail">{err}</p>{/if}
          <div class="flex justify-end gap-2">
            <Dialog.Close class="btn-ghost">{m.ws_cancel()}</Dialog.Close>
            <button class="btn-primary" disabled={busy || !name.trim()}>
              {#if busy}<Loader2 class="h-4 w-4 animate-spin" />{/if}{m.ws_create()}
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
{/if}
