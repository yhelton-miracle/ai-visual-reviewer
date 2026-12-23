<script lang="ts">
  import {
    GitPullRequest,
    GitBranch,
    Play,
    RotateCcw,
    ExternalLink,
    Unplug,
    ArrowLeft,
    Lock,
    Settings,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import { relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  // svelte-ignore state_referenced_locally
  let branch = $state(data.repo.defaultBranch ?? data.branches[0] ?? '');
  const now = Date.now();
  const newRun = (q: string) => `/runs/new?repo=${data.repo.id}&${q}`;
</script>

<div class="mx-auto grid max-w-4xl gap-6 px-4 py-6 sm:px-6">
  <div>
    <a
      href={`/workspaces/${data.workspace.id}/repos`}
      class="inline-flex items-center gap-1 text-sm text-muted hover:text-text"
    >
      <ArrowLeft class="h-4 w-4" />{m.repos_title()}
    </a>
    <div class="mt-2 flex flex-wrap items-center gap-3">
      <h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
        {data.repo.fullName}
        {#if data.repo.private}<Lock class="h-4 w-4 text-faint" />{/if}
      </h1>
      <!-- Login secrets, trust and integrations live on the repository settings page. -->
      <a
        href={`/settings/repos/${data.repo.id}`}
        class="btn-ghost ml-auto h-8 px-2 text-sm"
        data-testid="repo-settings-link"
      >
        <Settings class="h-4 w-4" />{m.repo_settings_link()}
      </a>
    </div>
  </div>

  {#if !data.connected}
    <div class="card flex items-center gap-3 border-warn/30 bg-warn-soft p-4 text-sm">
      <Unplug class="h-5 w-5 text-warn" />{m.repo_not_connected()}
    </div>
  {:else}
    <section class="card p-5">
      <h2 class="flex items-center gap-2 font-semibold">
        <GitPullRequest class="h-4 w-4 text-brand" />{m.repo_pulls()}
      </h2>
      {#if data.pulls.length === 0}
        <p class="mt-3 text-sm text-muted">{m.repo_no_pulls()}</p>
      {:else}
        <ul class="mt-3 divide-y divide-border" data-testid="pulls">
          {#each data.pulls as pr (pr.number)}
            <li class="flex flex-wrap items-center gap-3 py-3">
              {#if pr.authorAvatar}<img src={pr.authorAvatar} alt="" class="h-8 w-8 rounded-full" />{/if}
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="text-faint">#{pr.number}</span>
                  <span class="truncate font-medium">{pr.title}</span>
                  {#if pr.draft}<span class="chip bg-surface-3 text-muted">{m.repo_draft()}</span>{/if}
                  <a
                    href={pr.htmlUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    class="text-faint hover:text-text"
                    aria-label="GitHub"
                  >
                    <ExternalLink class="h-3.5 w-3.5" />
                  </a>
                </div>
                <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <span class="flex items-center gap-1">
                    <GitBranch class="h-3 w-3" />{pr.headRef} → {pr.baseRef}
                  </span>
                  {#if pr.author}<span>· {m.repo_by({ author: pr.author })}</span>{/if}
                  <span>· {relativeTime(pr.updatedAt, now)}</span>
                </div>
              </div>
              {#if pr.lastRun}
                <a href={`/runs/${pr.lastRun.id}`}><StatusBadge status={pr.lastRun.status} /></a>
              {/if}
              {#if data.member}
                <a
                  class={pr.lastRun ? 'btn-soft h-8 px-3 text-sm' : 'btn-primary h-8 px-3 text-sm'}
                  href={newRun(`pr=${pr.number}`)}
                  data-testid={`test-pr-${pr.number}`}
                >
                  {#if pr.lastRun}<RotateCcw class="h-3.5 w-3.5" />{m.repo_retest()}{:else}<Play
                      class="h-3.5 w-3.5"
                    />{m.repo_test_pr()}{/if}
                </a>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    {#if data.member && data.branches.length}
      <section class="card p-5">
        <h2 class="flex items-center gap-2 font-semibold">
          <GitBranch class="h-4 w-4 text-brand" />{m.repo_test_branch()}
        </h2>
        <div class="mt-3 flex flex-wrap gap-2">
          <select
            class="input h-9 w-auto min-w-60 pr-8"
            bind:value={branch}
            aria-label={m.new_run_pick_branch()}
          >
            {#each data.branches as b (b)}<option value={b}>{b}</option>{/each}
          </select>
          <a class="btn-soft h-9" href={newRun(`branch=${encodeURIComponent(branch)}`)}>
            <Play class="h-4 w-4" />{m.new_run()}
          </a>
        </div>
      </section>
    {/if}
  {/if}
</div>
