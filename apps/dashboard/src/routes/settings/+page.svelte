<script lang="ts">
  import { ChevronRight, FolderGit2, ShieldCheck, TriangleAlert, Trash2, UserRound } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import { enhanced } from '#lib/ui/enhance.ts';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  let confirm = $state('');
</script>

<svelte:head><title>{m.settings_title()} · {m.app_name()}</title></svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:px-6">
  <h1 class="text-2xl font-bold tracking-tight"><span class="gradient-text">{m.settings_title()}</span></h1>
  <h2 class="mt-6 mb-2 text-xs font-semibold tracking-wide text-faint uppercase">{m.settings_repos()}</h2>
  {#if !data.repos}
    <p class="card p-4 text-sm text-fail">{m.runs_unreachable({ url: 'ORCHESTRATOR_URL' })}</p>
  {:else if !data.repos.length}
    <div class="card flex items-center gap-4 p-6">
      <Mascot size={56} mood="idle" />
      <p class="text-sm text-muted">{m.settings_no_repos()}</p>
    </div>
  {:else}
    <ul class="card divide-y divide-border overflow-hidden">
      {#each data.repos as r (r.id)}
        <li>
          <a
            href="/settings/repos/{r.id}"
            class="flex items-center gap-3 px-4 py-3 transition hover:bg-surface-2"
            data-testid="repo-row"
          >
            <FolderGit2 class="h-5 w-5 text-brand" />
            <span class="min-w-0 flex-1 truncate font-medium">{r.fullName}</span>
            {#if r.trusted}<span class="chip bg-info-soft text-[11px] text-info">
                <ShieldCheck class="h-3 w-3" />trusted
              </span>{/if}
            <span
              class={['chip text-[11px]', r.installed ? 'bg-pass-soft text-pass' : 'bg-surface-3 text-muted']}
            >
              {r.installed ? m.settings_installed() : m.settings_not_installed()}
            </span>
            <ChevronRight class="h-4 w-4 text-faint" />
          </a>
        </li>
      {/each}
    </ul>
  {/if}

  {#if data.deletion}
    <h2 class="mt-10 mb-2 text-xs font-semibold tracking-wide text-faint uppercase">{m.account_title()}</h2>
    <section class="card border-fail/30 p-5" data-testid="account-danger">
      <div class="flex items-center gap-2 text-fail">
        <TriangleAlert class="h-5 w-5" />
        <h3 class="font-semibold">{m.account_delete()}</h3>
      </div>
      <p class="mt-2 text-sm text-muted">{m.account_delete_body()}</p>
      <ul class="mt-3 grid gap-1.5 text-sm">
        {#each data.deletion.deletes as w (w.id)}
          <li class="flex items-center gap-2">
            <Trash2 class="h-4 w-4 text-fail" />{m.account_will_delete({ name: w.name })}
          </li>
        {/each}
        {#each data.deletion.leaves as w (w.id)}
          <li class="flex items-center gap-2">
            <UserRound class="h-4 w-4 text-muted" />{m.account_will_leave({ name: w.name })}
          </li>
        {/each}
        {#each data.deletion.blocked as w (w.id)}
          <li class="flex items-center gap-2 text-warn">
            <TriangleAlert class="h-4 w-4" />
            <a class="underline" href="/workspaces/{w.id}">{m.account_blocked({ name: w.name })}</a>
          </li>
        {/each}
      </ul>
      <form method="POST" action="?/deleteAccount" {@attach enhanced()} class="mt-4 grid gap-2">
        <label class="grid max-w-sm gap-1.5 text-sm">
          {m.account_delete_confirm({ login: data.login })}
          <input
            class="input"
            name="confirm"
            bind:value={confirm}
            placeholder={data.login}
            autocomplete="off"
          />
        </label>
        {#if form?.error}<p class="text-sm text-fail" role="alert">{form.error}</p>{/if}
        <button
          class="btn-primary w-fit bg-fail hover:bg-fail"
          disabled={confirm !== data.login || data.deletion.blocked.length > 0}
        >
          <Trash2 class="h-4 w-4" />{m.account_delete()}
        </button>
      </form>
    </section>
  {/if}
</div>
