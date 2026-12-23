<script lang="ts">
  import { Sparkles, GitPullRequest, Send, ShieldCheck, TriangleAlert, Info, Laptop } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import ConnectionCard from '#lib/components/connections/ConnectionCard.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const groups = [
    { id: 'ai', title: m.conn_group_ai, hint: m.conn_group_ai_hint, icon: Sparkles },
    { id: 'git', title: m.conn_group_git, hint: m.conn_group_git_hint, icon: GitPullRequest },
    { id: 'delivery', title: m.conn_group_delivery, hint: m.conn_group_delivery_hint, icon: Send },
  ] as const;
  const oauthFor = (k: string) =>
    k === 'slack' && data.oauth.slack
      ? 'slack'
      : k === 'clickup' && data.oauth.clickup
        ? 'clickup'
        : k === 'openrouter'
          ? 'openrouter'
          : null;
</script>

<div class="mx-auto grid max-w-4xl gap-6 px-4 py-6 sm:px-6">
  <div>
    <h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
      <ShieldCheck class="h-6 w-6 text-brand" />{m.conn_title()}
    </h1>
    <p class="mt-1 max-w-2xl text-sm text-muted">{m.conn_subtitle()}</p>
  </div>

  {#if data.flash.connected}
    <div class="card border-pass/30 bg-pass-soft p-3 text-sm text-pass" role="status">
      {m.conn_saved({
        name: data.kinds.find((k) => k.kind === data.flash.connected)?.label ?? data.flash.connected,
      })}
    </div>
  {/if}
  {#if data.flash.error}
    <div class="card border-fail/30 bg-fail-soft p-3 text-sm text-fail" role="alert">{data.flash.error}</div>
  {/if}
  {#if !data.encryption}
    <div class="card flex items-center gap-2 border-fail/30 bg-fail-soft p-3 text-sm text-fail">
      <TriangleAlert class="h-4 w-4" />{m.conn_no_encryption()}
    </div>
  {/if}
  {#if !data.admin}
    <div class="card flex items-center gap-2 p-3 text-sm text-muted">
      <Info class="h-4 w-4" />{m.conn_admin_only()}
    </div>
  {/if}
  {#if data.platformFallback}
    <div class="card flex items-center gap-2 p-3 text-sm text-muted">
      <Info class="h-4 w-4" />{m.conn_fallback_on()}
    </div>
  {/if}

  {#each groups as g (g.id)}
    <section class="grid gap-3">
      <div>
        <h2 class="flex items-center gap-2 font-semibold">
          <g.icon class="h-4 w-4 text-brand" />{g.title()}
        </h2>
        <p class="text-sm text-muted">{g.hint()}</p>
      </div>
      {#if g.id === 'ai' && data.kinds.some((k) => k.group === 'ai' && k.local)}
        <!-- Phase 9.8: your own subscription, through a CLI signed in on this machine. -->
        <div
          class="rounded-2xl border border-dashed border-brand/30 bg-brand-soft/30 p-3"
          data-testid="local-accounts"
        >
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <Laptop class="h-4 w-4 text-brand" />{m.conn_local_title()}
          </h3>
          <p class="mb-3 text-xs text-muted">{m.conn_local_subtitle()}</p>
          <div class="grid gap-3 md:grid-cols-2">
            {#each data.kinds.filter((k) => k.group === 'ai' && k.local) as k (k.kind)}
              <ConnectionCard
                info={k}
                workspaceId={data.workspace.id}
                conns={data.connections.filter((c) => c.kind === k.kind)}
                repos={data.repos}
                admin={data.admin}
                member={data.member}
                oauth={null}
                canSave={data.encryption}
              />
            {/each}
          </div>
        </div>
        <p class="text-xs font-semibold tracking-wide text-faint uppercase">{m.conn_api_keys_title()}</p>
      {/if}
      <div class={['grid gap-3', g.id === 'ai' ? 'md:grid-cols-2' : '']}>
        {#each data.kinds.filter((k) => k.group === g.id && (g.id !== 'ai' || !k.local)) as k (k.kind)}
          <ConnectionCard
            info={k}
            workspaceId={data.workspace.id}
            conns={data.connections.filter((c) => c.kind === k.kind)}
            repos={data.repos}
            admin={data.admin}
            member={data.member}
            oauth={oauthFor(k.kind)}
            canSave={data.encryption}
          />
        {/each}
      </div>
    </section>
  {/each}
</div>
