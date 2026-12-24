<script lang="ts">
  import {
    ArrowLeft,
    CircleCheck,
    CircleX,
    GitPullRequest,
    Hash,
    ListTodo,
    Loader,
    PlugZap,
    ShieldCheck,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';
  import SecurityCard from '#lib/components/settings/SecurityCard.svelte';
  import PlatformCard from '#lib/components/settings/PlatformCard.svelte';
  import type { PageProps } from './$types';

  type Check = { ok: boolean; configured: boolean; detail: string };
  let { data }: PageProps = $props();
  const r = $derived(data.repo);
  const report = $derived(
    r.report as {
      github?: { enabled?: boolean; mode?: string };
      clickup?: { enabled?: boolean; workspaceId?: string };
      slack?: { enabled?: boolean; channel?: string; threadPerFeature?: boolean };
    },
  );
  let checks = $state<{ github: Check; slack: Check; clickup: Check } | null>(null);
  let testing = $state(false);
  let error = $state<string | null>(null);
  async function test() {
    testing = true;
    error = null;
    try {
      checks = await api(`/api/repos/${r.id}/test`, 'POST');
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      testing = false;
    }
  }
  const rows = $derived([
    {
      key: 'github',
      name: 'GitHub',
      Icon: GitPullRequest,
      enabled: report.github?.enabled ?? true,
      server: r.server.github,
      detail: report.github?.mode ? `mode: ${report.github.mode}` : '',
    },
    {
      key: 'clickup',
      name: 'ClickUp',
      Icon: ListTodo,
      enabled: report.clickup?.enabled ?? false,
      server: r.server.clickup,
      detail: report.clickup?.workspaceId ? `workspace ${report.clickup.workspaceId}` : '',
    },
    {
      key: 'slack',
      name: 'Slack',
      Icon: Hash,
      enabled: report.slack?.enabled ?? false,
      server: r.server.slack,
      detail: report.slack?.channel ?? '',
    },
  ] as const);
</script>

{#snippet result(c: Check)}
  <p class={['mt-1 flex items-start gap-1.5 text-sm', c.ok ? 'text-pass' : 'text-fail']}>
    {#if c.ok}<CircleCheck class="mt-0.5 h-4 w-4 shrink-0" />{:else}<CircleX
        class="mt-0.5 h-4 w-4 shrink-0"
      />{/if}{c.detail}
  </p>
{/snippet}

<svelte:head><title>{r.fullName} · {m.settings_title()}</title></svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:px-6">
  <a href="/settings" class="btn-ghost -ml-2 h-8 px-2 text-sm">
    <ArrowLeft class="h-4 w-4" />{m.settings_title()}
  </a>
  <div class="mt-2 flex flex-wrap items-center gap-2">
    <h1 class="text-2xl font-bold tracking-tight">{r.fullName}</h1>
    <span class={['chip text-xs', r.installed ? 'bg-pass-soft text-pass' : 'bg-surface-3 text-muted']}>
      {r.installed ? m.settings_installed() : m.settings_not_installed()}
    </span>
    {#if r.trusted}<span class="chip bg-info-soft text-xs text-info">
        <ShieldCheck class="h-3 w-3" />{m.settings_trusted()}
      </span>{/if}
  </div>

  <section class="card mt-6 overflow-hidden">
    <header class="flex items-center gap-2 border-b border-border px-4 py-3">
      <div>
        <h2 class="font-semibold">{m.settings_integrations()}</h2>
        <p class="text-xs text-muted">{m.settings_report_config()}</p>
      </div>
      {#if data.role === 'reviewer'}
        <button
          type="button"
          class="btn-primary ml-auto h-9 text-sm"
          onclick={test}
          disabled={testing}
          data-testid="test-connection"
        >
          {#if testing}<Loader class="h-4 w-4 animate-spin" />{m.settings_testing()}{:else}<PlugZap
              class="h-4 w-4"
            />{m.settings_test()}{/if}
        </button>
      {/if}
    </header>
    <ul class="divide-y divide-border">
      {#each rows as row (row.key)}
        <li class="flex items-start gap-3 px-4 py-3" data-testid="integration-{row.key}">
          <span class="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-surface-3">
            <row.Icon class="h-4 w-4" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium">{row.name}</span>
              <span
                class={[
                  'chip text-[11px]',
                  row.enabled ? 'bg-brand-soft text-brand-ink' : 'bg-surface-3 text-muted',
                ]}
              >
                {row.enabled ? m.settings_enabled() : m.settings_disabled()}
              </span>
              {#if !row.server}<span class="chip bg-warn-soft text-[11px]">
                  {m.settings_server_missing()}
                </span>{/if}
              {#if row.detail}<span class="font-mono text-xs text-muted">{row.detail}</span>{/if}
            </div>
            {#if checks}
              {@render result(checks[row.key])}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if error}<p class="border-t border-border px-4 py-2 text-sm text-fail">{error}</p>{/if}
  </section>

  <PlatformCard repoId={r.id} target={r.target} trusted={r.trusted} admin={data.admin} />

  <SecurityCard
    repoId={r.id}
    trusted={r.trusted}
    secrets={r.secrets}
    expected={r.expectedSecrets}
    setupScript={r.setupScript}
    buildCommand={r.target?.build ?? null}
    admin={data.admin}
  />
</div>
