<script lang="ts">
  import { ChevronRight, FolderGit2, ShieldCheck } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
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
</div>
