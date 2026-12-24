<script lang="ts">
  import { goto } from '$app/navigation';
  import {
    FolderGit2,
    GitPullRequest,
    GitBranch,
    Rocket,
    Loader2,
    Lock,
    Check,
    Sparkles,
    Globe,
    Smartphone,
    TriangleAlert,
    CircleCheck,
    CircleAlert,
    ArrowLeft,
    Unplug,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import { api } from '#lib/review/labels.ts';
  import { relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  type Pull = {
    number: number;
    title: string;
    headRef: string;
    author: string | null;
    draft: boolean;
    updatedAt: string;
  };
  type Pre = {
    repo: string;
    branch: string;
    headSha: string;
    prNumber: number | null;
    prState: 'open' | 'closed' | 'merged' | null;
    title: string;
    previewUrl: string | null;
    previewSource: string | null;
    /** Phase 10: web, or a native app built and driven on a device. */
    platform: 'web' | 'android' | 'ios' | 'macos';
    target: {
      build: string | null;
      app: string | null;
      appId: string | null;
      device: string | null;
      problem: string | null;
    } | null;
    warnings: string[];
    ai: {
      ready: boolean;
      provider: string | null;
      source: string | null;
      model: string | null;
      problem: string | null;
    };
    access: 'app' | 'token';
  };

  // svelte-ignore state_referenced_locally
  let repoId = $state<string | null>(data.initial.repoId);
  // svelte-ignore state_referenced_locally
  let mode = $state<'pr' | 'branch'>(data.initial.branch ? 'branch' : 'pr');
  // svelte-ignore state_referenced_locally
  let pr = $state<number | null>(data.initial.pr);
  // svelte-ignore state_referenced_locally
  let branch = $state<string>(data.initial.branch ?? '');
  // svelte-ignore state_referenced_locally
  let step = $state<1 | 2 | 3>(data.initial.repoId ? (data.initial.pr || data.initial.branch ? 3 : 2) : 1);

  let pulls = $state<Pull[]>([]);
  let branches = $state<string[]>([]);
  let connected = $state(true);
  let loadingTargets = $state(false);
  let pre = $state<Pre | null>(null);
  let previewUrl = $state('');
  let checking = $state(false);
  let starting = $state(false);
  let err = $state<{ msg: string; code?: string } | null>(null);

  const repo = $derived(data.repos.find((r) => r.id === repoId) ?? null);
  const steps = [m.new_run_step_repo, m.new_run_step_target, m.new_run_step_check];

  async function loadTargets() {
    if (!repo) return;
    loadingTargets = true;
    try {
      const r = await api<{
        connected: boolean;
        pulls: Pull[];
        branches: string[];
        repo: { defaultBranch: string | null };
      }>(`/api/workspaces/${repo.workspaceId}/repos/${repo.id}/pulls`);
      pulls = r.pulls;
      branches = r.branches;
      connected = r.connected;
      if (!branch) branch = r.repo.defaultBranch ?? r.branches[0] ?? '';
      if (!pulls.length && mode === 'pr' && !pr) mode = 'branch';
    } catch (e) {
      err = { msg: (e as Error).message };
    } finally {
      loadingTargets = false;
    }
  }
  async function check() {
    if (!repo) return;
    checking = true;
    err = null;
    pre = null;
    try {
      pre = await api<Pre>('/api/runs/preflight', 'POST', {
        repoId: repo.id,
        ...(mode === 'pr' && pr ? { prNumber: pr } : { branch }),
      });
      previewUrl = pre.previewUrl ?? '';
    } catch (e) {
      err = { msg: (e as Error).message };
    } finally {
      checking = false;
    }
  }
  $effect(() => {
    if (step >= 2 && repo && !pulls.length && !branches.length) void loadTargets();
  });
  $effect(() => {
    if (step === 3 && repo && !pre && !checking && !err) void check();
  });

  function pickRepo(id: string) {
    repoId = id;
    pulls = [];
    branches = [];
    pr = null;
    branch = '';
    pre = null;
    err = null;
    step = 2;
  }
  function toCheck() {
    pre = null;
    err = null;
    step = 3;
  }
  async function start() {
    if (!repo || !pre) return;
    starting = true;
    err = null;
    try {
      const r = await api<{ runId: string }>('/api/runs/start', 'POST', {
        repoId: repo.id,
        ...(pre.prNumber ? { prNumber: pre.prNumber } : { branch: pre.branch }),
        ...(previewUrl.trim() && !isApp ? { previewUrl: previewUrl.trim() } : {}),
        report,
      });
      await goto(`/runs/${r.runId}/plan`);
    } catch (e) {
      const x = e as Error & { data?: { code?: string } };
      err = { msg: x.message, ...(x.data?.code ? { code: x.data.code } : {}) };
    } finally {
      starting = false;
    }
  }
  const canNext = $derived(mode === 'pr' ? !!pr : !!branch);
  /** Phase 9.8: write commit status + review to GitHub. Off by default for closed/merged PRs. */
  let report = $state(true);
  let reportTouched = $state(false);
  $effect(() => {
    if (pre && !reportTouched) report = !pre.prState || pre.prState === 'open';
  });
  let prInput = $state('');
  const isApp = $derived(!!pre && pre.platform !== 'web');
  const urlOk = $derived(isApp ? !pre?.target?.problem : /^https?:\/\/\S+$/.test(previewUrl.trim()));
  const PLATFORM_LABEL = { web: 'Web', android: 'Android', ios: 'iOS', macos: 'macOS' } as const;
</script>

<div class="mx-auto grid max-w-3xl gap-6 px-4 py-8 sm:px-6">
  <div class="flex items-center gap-4">
    <Mascot size={52} mood={starting ? 'working' : 'idle'} />
    <div>
      <h1 class="text-2xl font-bold tracking-tight">{m.new_run_title()}</h1>
      <p class="text-sm text-muted">{m.new_run_subtitle()}</p>
    </div>
  </div>

  <!-- stepper -->
  <ol class="flex items-center gap-2 text-sm" aria-label="steps">
    {#each steps as label, i (i)}
      <li class="flex flex-1 items-center gap-2">
        <button
          type="button"
          class={[
            'grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold transition',
            step > i + 1
              ? 'bg-pass text-white'
              : step === i + 1
                ? 'bg-brand text-white shadow-lift'
                : 'bg-surface-3 text-muted',
          ]}
          disabled={i + 1 > step}
          onclick={() => (step = (i + 1) as 1 | 2 | 3)}
          aria-current={step === i + 1 ? 'step' : undefined}
        >
          {#if step > i + 1}<Check class="h-3.5 w-3.5" />{:else}{i + 1}{/if}
        </button>
        <span class={['truncate', step === i + 1 ? 'font-medium text-text' : 'text-muted']}>{label()}</span>
        {#if i < steps.length - 1}<span class="h-px flex-1 bg-border"></span>{/if}
      </li>
    {/each}
  </ol>

  {#if step === 1}
    {#if data.repos.length === 0}
      <div class="card flex flex-col items-center gap-3 p-10 text-center">
        <p class="text-muted">{m.new_run_no_repos()}</p>
        {#if data.currentWorkspaceId}<a
            class="btn-primary"
            href={`/workspaces/${data.currentWorkspaceId}/repos`}
          >
            {m.repos_add()}
          </a>{/if}
      </div>
    {:else}
      <ul class="grid gap-2 sm:grid-cols-2">
        {#each data.repos as r (r.id)}
          <li>
            <button
              type="button"
              class={[
                'card flex w-full items-center gap-3 p-3 text-left transition hover:-translate-y-0.5 hover:border-brand/40',
                repoId === r.id ? 'border-brand ring-2 ring-brand-soft' : '',
              ]}
              onclick={() => pickRepo(r.id)}
            >
              <span class="grid h-9 w-9 place-items-center rounded-lg bg-brand-soft text-brand-ink">
                <FolderGit2 class="h-4 w-4" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5 truncate font-medium">
                  {r.fullName}{#if r.private}<Lock class="h-3 w-3 text-faint" />{/if}
                </span>
                <span class="block truncate text-xs text-muted">
                  {r.workspaceName}{r.access ? '' : ` · ${m.repos_access_none()}`}
                </span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if step === 2 && repo}
    <section class="card p-5">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2 font-semibold">
          <FolderGit2 class="h-4 w-4 text-brand" />{repo.fullName}
        </div>
        <div class="flex rounded-full border border-border bg-surface p-0.5 text-sm">
          <button
            type="button"
            class={[
              'flex h-7 items-center gap-1 rounded-full px-3',
              mode === 'pr' ? 'bg-surface-3 text-text' : 'text-muted',
            ]}
            onclick={() => (mode = 'pr')}
          >
            <GitPullRequest class="h-3.5 w-3.5" />{m.new_run_pr()}
          </button>
          <button
            type="button"
            class={[
              'flex h-7 items-center gap-1 rounded-full px-3',
              mode === 'branch' ? 'bg-surface-3 text-text' : 'text-muted',
            ]}
            onclick={() => (mode = 'branch')}
          >
            <GitBranch class="h-3.5 w-3.5" />{m.new_run_branch()}
          </button>
        </div>
      </div>
      {#if loadingTargets}
        <p class="mt-6 flex items-center gap-2 text-sm text-muted">
          <Loader2 class="h-4 w-4 animate-spin" />
        </p>
      {:else if !connected}
        <p class="mt-4 flex items-center gap-2 text-sm text-warn">
          <Unplug class="h-4 w-4" />{m.repo_not_connected()}
        </p>
      {:else if mode === 'pr'}
        <!-- Any PR by number, including closed or merged ones (the list shows open PRs only). -->
        <label class="mt-4 flex items-center gap-2 text-sm text-muted">
          {m.new_run_pr_number()}
          <span class="relative">
            <span class="absolute top-1/2 left-2.5 -translate-y-1/2 text-faint">#</span>
            <input
              class="input h-9 w-32 pl-6 font-mono"
              inputmode="numeric"
              placeholder="1234"
              bind:value={prInput}
              oninput={() => {
                const n = Number(prInput.replace(/\D/g, ''));
                if (n > 0) pr = n;
              }}
              data-testid="pr-number"
            />
          </span>
        </label>
        {#if pulls.length === 0}
          <p class="mt-4 text-sm text-muted">{m.repo_no_pulls()}</p>
        {:else}
          <ul class="mt-4 grid max-h-96 gap-1.5 overflow-auto">
            {#each pulls as p (p.number)}
              <li>
                <label
                  class={[
                    'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition',
                    pr === p.number ? 'border-brand bg-brand-soft/40' : 'border-border hover:bg-surface-2',
                  ]}
                >
                  <input
                    type="radio"
                    name="pr"
                    class="accent-[var(--brand)]"
                    value={p.number}
                    checked={pr === p.number}
                    onchange={() => (pr = p.number)}
                  />
                  <span class="text-faint">#{p.number}</span>
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-medium">{p.title}</span>
                    <span class="block truncate text-xs text-muted">
                      {p.headRef}{p.author ? ` · ${m.repo_by({ author: p.author })}` : ''} · {relativeTime(
                        p.updatedAt,
                        Date.now(),
                      )}
                    </span>
                  </span>
                  {#if p.draft}<span class="chip bg-surface-3 text-muted">{m.repo_draft()}</span>{/if}
                </label>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <select class="input mt-4" bind:value={branch} aria-label={m.new_run_pick_branch()}>
          {#each branches as b (b)}<option value={b}>{b}</option>{/each}
        </select>
      {/if}
      <div class="mt-5 flex justify-between">
        <button type="button" class="btn-ghost" onclick={() => (step = 1)}>
          <ArrowLeft class="h-4 w-4" />{m.new_run_back()}
        </button>
        <button type="button" class="btn-primary" disabled={!canNext || !connected} onclick={toCheck}>
          {m.new_run_next()}
        </button>
      </div>
    </section>
  {:else if step === 3 && repo}
    <section class="card p-5" data-testid="preflight">
      {#if checking}
        <p class="flex items-center gap-2 text-sm text-muted">
          <Loader2 class="h-4 w-4 animate-spin" />{m.new_run_checking()}
        </p>
      {:else if pre}
        <div class="grid gap-4">
          <div class="flex items-start gap-3">
            <span class="grid h-10 w-10 place-items-center rounded-xl bg-brand-soft text-brand-ink">
              {#if pre.prNumber}<GitPullRequest class="h-5 w-5" />{:else}<GitBranch class="h-5 w-5" />{/if}
            </span>
            <div class="min-w-0">
              <div class="font-semibold">{pre.repo}{pre.prNumber ? ` #${pre.prNumber}` : ''}</div>
              {#if pre.title}<div class="truncate text-sm">{pre.title}</div>{/if}
              <div class="text-xs text-muted">
                {pre.branch} · {m.new_run_commit()} <code class="font-mono">{pre.headSha.slice(0, 7)}</code>
              </div>
            </div>
          </div>

          {#if isApp && pre.target}
            <div class="grid gap-1.5 rounded-xl bg-surface-2 px-3 py-2.5 text-sm" data-testid="app-target">
              <span class="flex items-center gap-1.5 font-medium">
                <Smartphone class="h-4 w-4 text-brand" />{m.new_run_app({
                  platform: PLATFORM_LABEL[pre.platform],
                })}
              </span>
              <span class="font-mono text-xs break-all text-muted">
                {pre.target.appId ?? pre.target.app ?? ''}{pre.target.device ? ` · ${pre.target.device}` : ''}
              </span>
              {#if pre.target.build}
                <span class="text-xs text-muted">
                  {m.new_run_app_build()} <code class="font-mono">{pre.target.build}</code>
                </span>
              {/if}
              {#if pre.target.problem}
                <span class="text-xs text-fail" role="alert">{pre.target.problem}</span>
              {/if}
            </div>
          {:else}
            <label class="grid gap-1.5 text-sm font-medium">
              <span class="flex items-center gap-1.5">
                <Globe class="h-4 w-4 text-brand" />{m.new_run_preview()}
              </span>
              <input
                class="input font-mono text-sm"
                type="url"
                placeholder="https://…"
                bind:value={previewUrl}
                data-testid="preview-url"
              />
              {#if pre.previewSource && pre.previewSource !== 'manual' && previewUrl === pre.previewUrl}
                <span class="flex items-center gap-1 text-xs font-normal text-pass">
                  <CircleCheck class="h-3.5 w-3.5" />{m.new_run_preview_detected({
                    source: pre.previewSource,
                  })}
                </span>
              {:else if !previewUrl}
                <span class="text-xs font-normal text-warn">{m.new_run_preview_missing()}</span>
              {/if}
            </label>
          {/if}

          <div class="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
            <span class="flex items-center gap-2">
              <Sparkles class="h-4 w-4 text-brand" />{m.new_run_ai()}
            </span>
            {#if pre.ai.ready}
              <span class="flex items-center gap-1 text-pass">
                <CircleCheck class="h-4 w-4" />{pre.ai.provider}{pre.ai.source === 'repo' ? ' (repo)' : ''}
                {#if pre.ai.model}<span class="chip font-mono text-[11px]">{pre.ai.model}</span>{/if}
              </span>
            {:else}
              <span class="flex items-center gap-2 text-fail">
                <CircleAlert class="h-4 w-4" />{pre.ai.problem === 'no_models'
                  ? m.new_run_ai_models()
                  : m.new_run_ai_missing()}
                <a class="underline" href={`/workspaces/${repo.workspaceId}/connections`}>
                  {m.new_run_connect_ai()}
                </a>
              </span>
            {/if}
          </div>

          {#if pre.warnings.length}
            <ul class="grid gap-1 text-xs text-warn">
              {#each pre.warnings as w (w)}<li class="flex items-start gap-1.5">
                  <TriangleAlert class="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}
                </li>{/each}
            </ul>
          {/if}

          <div class="rounded-xl border border-dashed border-border p-3 text-xs text-muted">
            <div class="mb-1 font-semibold text-text">{m.new_run_how()}</div>
            <ol class="list-inside list-decimal space-y-0.5">
              <li>{m.new_run_how_1()}</li>
              <li>{m.new_run_how_2()}</li>
              <li>{m.new_run_how_3()}</li>
            </ol>
          </div>
        </div>
      {/if}
      <label
        class="mt-4 flex items-start gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-sm"
        class:opacity-60={!pre}
        data-testid="report-toggle"
      >
        <!-- Waits for the preflight: a closed PR turns reporting off, so don't show "on" before we know. -->
        <input
          type="checkbox"
          class="mt-0.5 accent-[var(--brand)]"
          checked={pre ? report : false}
          disabled={!pre}
          onchange={(e) => {
            report = e.currentTarget.checked;
            reportTouched = true;
          }}
        />
        <span>
          <span class="font-medium">{m.new_run_report()}</span>
          <span class="block text-xs text-muted">
            {#if !pre}{m.new_run_checking()}{:else}{report
                ? m.new_run_report_on()
                : m.new_run_report_off()}{/if}
            {#if pre?.prState && pre.prState !== 'open'}{m.new_run_report_closed({ state: pre.prState })}{/if}
          </span>
        </span>
      </label>
      {#if err}
        <p class="mt-4 text-sm text-fail" role="alert">
          {err.msg}
          {#if err.code === 'no_ai'}<a
              class="ml-1 underline"
              href={`/workspaces/${repo.workspaceId}/connections`}
            >
              {m.new_run_connect_ai()}
            </a>{/if}
        </p>
      {/if}
      <div class="mt-5 flex justify-between">
        <button type="button" class="btn-ghost" onclick={() => (step = 2)}>
          <ArrowLeft class="h-4 w-4" />{m.new_run_back()}
        </button>
        <button
          type="button"
          class="btn-primary"
          disabled={!pre || !pre.ai.ready || !urlOk || starting}
          onclick={start}
          data-testid="start-run"
        >
          {#if starting}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Rocket
              class="h-4 w-4"
            />{/if}{m.new_run_start()}
        </button>
      </div>
    </section>
  {/if}
</div>
