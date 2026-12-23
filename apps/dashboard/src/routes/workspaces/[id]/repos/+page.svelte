<script lang="ts">
  import { AlertDialog } from 'bits-ui';
  import { FolderGit2, Lock, Trash2, Play, ChevronRight, BadgeCheck, KeyRound, Unplug } from '@lucide/svelte';
  import { invalidate } from '$app/navigation';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import AddRepository from '#lib/components/repos/AddRepository.svelte';
  import { api } from '#lib/review/labels.ts';
  import { relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let removing = $state<{ id: string; fullName: string } | null>(null);
  let err = $state<string | null>(null);
  const now = Date.now();

  async function remove() {
    const r = removing;
    removing = null;
    if (!r) return;
    try {
      await api(`/api/workspaces/${data.workspace.id}/repos/${r.id}`, 'DELETE');
      await invalidate('app:repos');
    } catch (e) {
      err = (e as Error).message;
    }
  }
</script>

<div class="mx-auto grid max-w-4xl gap-6 px-4 py-6 sm:px-6">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
        <FolderGit2 class="h-6 w-6 text-brand" />{m.repos_title()}
      </h1>
      <p class="mt-1 text-sm text-muted">{m.repos_subtitle()}</p>
    </div>
    {#if data.member && data.repos.length}
      <a class="btn-primary" href="/runs/new"><Play class="h-4 w-4" />{m.new_run()}</a>
    {/if}
  </div>

  {#if err}<div class="card border-fail/30 bg-fail-soft p-3 text-sm text-fail" role="alert">{err}</div>{/if}

  {#if data.repos.length === 0}
    <div class="card flex flex-col items-center gap-3 px-6 py-12 text-center">
      <Mascot size={64} mood="waiting" />
      <h2 class="text-lg font-semibold">{m.repos_empty_title()}</h2>
      <p class="max-w-md text-sm text-muted">{m.repos_empty_body()}</p>
    </div>
  {:else}
    <ul class="grid gap-3" data-testid="repos">
      {#each data.repos as r (r.id)}
        <li class="card group flex flex-wrap items-center gap-4 p-4 transition hover:border-border-strong">
          <a
            href={`/workspaces/${data.workspace.id}/repos/${r.id}`}
            class="flex min-w-0 flex-1 items-center gap-3"
          >
            <span class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-ink">
              <FolderGit2 class="h-5 w-5" />
            </span>
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="truncate font-semibold">{r.fullName}</span>
                {#if r.private}<span class="chip bg-surface-3 text-muted">
                    <Lock class="h-3 w-3" />{m.repos_private()}
                  </span>{/if}
              </div>
              <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
                {#if r.access === 'app'}
                  <span class="flex items-center gap-1">
                    <BadgeCheck class="h-3 w-3" />{m.repos_access_app()}
                  </span>
                {:else if r.access === 'token'}
                  <span class="flex items-center gap-1">
                    <KeyRound class="h-3 w-3" />{m.repos_access_token()}
                  </span>
                {:else}
                  <span class="flex items-center gap-1 text-warn">
                    <Unplug class="h-3 w-3" />{m.repos_access_none()}
                  </span>
                {/if}
                <span>·</span>
                {#if r.lastRun}
                  <span>{m.repos_last_run({ when: relativeTime(r.lastRun.createdAt, now) })}</span>
                {:else}
                  <span>{m.repos_never()}</span>
                {/if}
              </div>
            </div>
          </a>
          {#if r.lastRun}<StatusBadge status={r.lastRun.status} />{/if}
          <div class="flex items-center gap-1">
            {#if data.admin}
              <button
                type="button"
                class="btn-icon text-fail opacity-60 group-hover:opacity-100"
                title={m.repos_remove()}
                aria-label={m.repos_remove()}
                onclick={() => (removing = { id: r.id, fullName: r.fullName })}
              >
                <Trash2 class="h-4 w-4" />
              </button>
            {/if}
            <a
              class="btn-icon"
              href={`/workspaces/${data.workspace.id}/repos/${r.id}`}
              aria-label={m.repos_open()}
            >
              <ChevronRight class="h-4 w-4" />
            </a>
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if data.admin}
    <AddRepository workspaceId={data.workspace.id} existing={data.repos.map((r) => r.fullName)} />
  {/if}
</div>

<AlertDialog.Root open={!!removing} onOpenChange={(o) => !o && (removing = null)}>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
    <AlertDialog.Content
      class="card fixed top-1/2 left-1/2 z-50 w-[min(26rem,92vw)] -translate-x-1/2 -translate-y-1/2 p-6 shadow-lift"
    >
      <AlertDialog.Description class="text-sm">
        {m.repos_remove_confirm({ repo: removing?.fullName ?? '' })}
      </AlertDialog.Description>
      <div class="mt-5 flex justify-end gap-2">
        <AlertDialog.Cancel class="btn-ghost">{m.ws_cancel()}</AlertDialog.Cancel>
        <AlertDialog.Action class="btn-primary bg-fail hover:bg-fail" onclick={remove}>
          {m.repos_remove()}
        </AlertDialog.Action>
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>
