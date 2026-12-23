<script lang="ts">
  import { AlertDialog } from 'bits-ui';
  import {
    Star,
    CircleCheck,
    CircleAlert,
    CircleDashed,
    ExternalLink,
    Loader2,
    RefreshCw,
    Trash2,
    KeyRound,
    Eye,
    EyeOff,
    LogIn,
    Laptop,
    Link2,
    Unlink,
  } from '@lucide/svelte';
  import { invalidateAll } from '$app/navigation';
  import type { ConnectionKind } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';
  import { relativeTime } from '#lib/ui/format.ts';

  type Conn = {
    id: string;
    repoId: string | null;
    kind: ConnectionKind;
    label: string;
    method: string;
    meta: Record<string, unknown>;
    hint: string;
    verifiedAt: string | null;
    lastError: string | null;
  };
  type Kind = {
    kind: ConnectionKind;
    label: string;
    group: 'ai' | 'git' | 'delivery';
    secretLabel: string;
    helpUrl: string;
    available: boolean;
    /** Phase 9.8: a CLI account signed in on the server machine (no secret). */
    local?: boolean;
  };

  let {
    info,
    workspaceId,
    conns,
    repos,
    admin,
    member,
    oauth,
    canSave,
  }: {
    info: Kind;
    workspaceId: string;
    conns: Conn[];
    repos: { id: string; fullName: string }[];
    admin: boolean;
    member: boolean;
    oauth: 'slack' | 'clickup' | 'openrouter' | null;
    canSave: boolean;
  } = $props();

  const main = $derived(conns.find((c) => !c.repoId) ?? null);
  const overrides = $derived(conns.filter((c) => c.repoId));
  const isAi = $derived(info.group === 'ai');
  const local = $derived(!!info.local);
  const hasDefaults = $derived(info.kind === 'anthropic' || local);
  const CLI: Record<string, { cmd: string; signIn: string }> = {
    claude_cli: { cmd: 'claude', signIn: 'claude auth login' },
    codex_cli: { cmd: 'codex', signIn: 'codex login' },
    gh_cli: { cmd: 'gh', signIn: 'gh auth login' },
  };
  const cli = $derived(CLI[info.kind]);

  let editing = $state(false);
  let secret = $state('');
  let scope = $state('');
  let reveal = $state(false);
  let busy = $state<string | null>(null);
  let err = $state<string | null>(null);
  let note = $state<string | null>(null);
  let confirmDelete = $state<Conn | null>(null);

  const COLORS: Record<string, string> = {
    anthropic: 'from-[#d97757] to-[#c15f3c]',
    openai: 'from-[#10a37f] to-[#0b7a5f]',
    gemini: 'from-[#4285f4] to-[#9b72cb]',
    openrouter: 'from-[#6467f2] to-[#3b3fd1]',
    github: 'from-[#24292f] to-[#57606a]',
    bitbucket: 'from-[#2684ff] to-[#0052cc]',
    slack: 'from-[#4a154b] to-[#e01e5a]',
    clickup: 'from-[#7b68ee] to-[#fd71af]',
    claude_cli: 'from-[#d97757] to-[#8a3b1f]',
    codex_cli: 'from-[#111827] to-[#10a37f]',
    gh_cli: 'from-[#24292f] to-[#8250df]',
  };
  const repoName = (id: string | null) => repos.find((r) => r.id === id)?.fullName ?? id ?? '';
  const models = (c: Conn) => (Array.isArray(c.meta.models) ? (c.meta.models as string[]) : []);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');

  async function run<T>(key: string, fn: () => Promise<T>) {
    busy = key;
    err = null;
    note = null;
    try {
      const r = await fn();
      await invalidateAll();
      return r;
    } catch (e) {
      err = (e as Error).message;
    } finally {
      busy = null;
    }
  }
  async function save(e?: Event) {
    e?.preventDefault();
    const r = await run('save', () =>
      api<{ check?: { detail: string } }>(`/api/workspaces/${workspaceId}/connections`, 'PUT', {
        kind: info.kind,
        // CLI accounts store no secret: the server checks the CLI's sign-in instead.
        ...(local ? {} : { secret: secret.trim() }),
        ...(scope ? { repoId: scope } : {}),
      }),
    );
    if (r) {
      secret = '';
      editing = false;
      note = r.check?.detail ?? m.conn_saved({ name: info.label });
    }
  }
  async function test(c: Conn) {
    const r = await run(`test:${c.id}`, () =>
      api<{ check: { ok: boolean; detail: string } }>(
        `/api/workspaces/${workspaceId}/connections/${c.id}/test`,
        'POST',
      ),
    );
    if (r) {
      if (r.check.ok) note = r.check.detail;
      else err = r.check.detail;
    }
  }
  const patch = (c: Conn, body: object) =>
    run(`patch:${c.id}`, () => api(`/api/workspaces/${workspaceId}/connections/${c.id}`, 'PATCH', body));
  async function remove(c: Conn) {
    confirmDelete = null;
    await run(`del:${c.id}`, () => api(`/api/workspaces/${workspaceId}/connections/${c.id}`, 'DELETE'));
  }
</script>

{#snippet status(c: Conn | null)}
  {#if !info.available}
    <span class="chip bg-surface-3 text-muted">{m.conn_soon()}</span>
  {:else if !c}
    <span class="chip bg-surface-3 text-muted"><CircleDashed class="h-3 w-3" />{m.conn_not_connected()}</span>
  {:else if c.lastError}
    <span class="chip bg-fail-soft text-fail" title={c.lastError}>
      <CircleAlert class="h-3 w-3" />{m.conn_failing()}
    </span>
  {:else}
    <span class="chip bg-pass-soft text-pass"><CircleCheck class="h-3 w-3" />{m.conn_connected()}</span>
  {/if}
{/snippet}

{#snippet details(c: Conn)}
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
    {#if c.method === 'local'}
      <span class="flex items-center gap-1"><Laptop class="h-3 w-3" />{m.conn_local_account()}</span>
    {:else}
      <span class="flex items-center gap-1 font-mono"><KeyRound class="h-3 w-3" />{c.hint}</span>
    {/if}
    {#if c.label}<span>· {c.label}</span>{/if}
    {#if c.method === 'oauth'}<span>· {m.conn_via_oauth()}</span>{/if}
    {#if c.verifiedAt}<span>· {m.conn_verified({ when: relativeTime(c.verifiedAt, Date.now()) })}</span>{/if}
  </div>
  {#if c.lastError}<p class="mt-1 text-xs text-fail">{c.lastError}</p>{/if}
{/snippet}

{#snippet actions(c: Conn)}
  <div class="ml-auto flex shrink-0 items-center gap-1">
    {#if member}
      <button type="button" class="btn-ghost h-8 px-2 text-sm" disabled={!!busy} onclick={() => test(c)}>
        {#if busy === `test:${c.id}`}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<RefreshCw
            class="h-3.5 w-3.5"
          />{/if}
        {local ? m.conn_local_recheck() : m.conn_test()}
      </button>
    {/if}
    {#if admin}
      <button
        type="button"
        class="btn-ghost h-8 px-2 text-sm text-fail"
        disabled={!!busy}
        onclick={() => (confirmDelete = c)}
      >
        {#if local}<Unlink class="h-3.5 w-3.5" />{m.conn_local_unlink()}{:else}<Trash2
            class="h-3.5 w-3.5"
          />{m.conn_remove()}{/if}
      </button>
    {/if}
  </div>
{/snippet}

{#snippet modelPicker(c: Conn, field: 'plannerModel' | 'executorModel', label: string)}
  <label class="grid gap-1 text-xs font-medium text-muted">
    {label}
    {#if local && !models(c).length}
      <!-- No model list from this CLI: free text, empty = the CLI's own default. -->
      <input
        class="input h-8 py-0 font-mono text-sm"
        disabled={!admin || !!busy}
        value={str(c.meta[field])}
        placeholder={m.conn_local_model_default()}
        onchange={(e) => patch(c, { [field]: e.currentTarget.value.trim() || null })}
      />
    {:else}
      <select
        class="input h-8 py-0 pr-8 text-sm"
        disabled={!admin || !!busy}
        value={str(c.meta[field])}
        onchange={(e) => patch(c, { [field]: e.currentTarget.value || null })}
      >
        <option value="">{hasDefaults ? m.conn_model_default() : m.conn_model_pick()}</option>
        {#each models(c) as id (id)}<option value={id}>{id}</option>{/each}
      </select>
    {/if}
  </label>
{/snippet}

<article
  class={['card p-4 transition', !info.available ? 'opacity-60' : '']}
  data-testid={`conn-${info.kind}`}
>
  <div class="flex flex-wrap items-start gap-3">
    <span
      class={[
        'grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br text-sm font-bold text-white shadow-sm',
        COLORS[info.kind],
      ]}
    >
      {info.label.slice(0, 1)}
    </span>
    <div class="min-w-48 flex-1">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="font-semibold">{info.label}</h3>
        {@render status(main)}
        {#if isAi && main}
          {#if main.meta.primary === true}
            <span class="chip bg-brand-soft text-brand-ink">
              <Star class="h-3 w-3 fill-current" />{m.conn_primary()}
            </span>
          {:else if admin}
            <button
              type="button"
              class="chip border border-border text-muted hover:text-text"
              onclick={() => patch(main, { primary: true })}
            >
              <Star class="h-3 w-3" />{m.conn_make_primary()}
            </button>
          {/if}
        {/if}
      </div>
      {#if main}<div class="mt-1">{@render details(main)}</div>{/if}
    </div>
    {#if main}{@render actions(main)}{/if}
  </div>

  {#if isAi && main}
    <div class="mt-3 grid gap-3 sm:grid-cols-2">
      {@render modelPicker(main, 'plannerModel', m.conn_planner())}
      {@render modelPicker(main, 'executorModel', m.conn_executor())}
    </div>
    {#if !hasDefaults && main.meta.primary === true && (!main.meta.plannerModel || !main.meta.executorModel)}
      <p class="mt-2 text-xs text-warn">{m.conn_need_model()}</p>
    {/if}
  {/if}

  {#if overrides.length}
    <div class="mt-4 border-t border-border pt-3">
      <h4 class="text-xs font-semibold tracking-wide text-faint uppercase">{m.conn_overrides()}</h4>
      <ul class="mt-2 grid gap-2">
        {#each overrides as o (o.id)}
          <li class="flex flex-wrap items-center gap-3 rounded-lg bg-surface-2 px-3 py-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 text-sm font-medium">
                {repoName(o.repoId)}
                {@render status(o)}
              </div>
              {@render details(o)}
            </div>
            {@render actions(o)}
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if info.available && admin && canSave}
    <div class={['mt-4', main ? 'border-t border-border pt-3' : '']}>
      {#if local}
        <div class="grid gap-2" data-testid="local-link">
          {#if !main}
            <p class="text-xs text-muted">
              {m.conn_local_hint({ cmd: cli?.cmd ?? '' })}
              <code class="rounded bg-surface-2 px-1 font-mono">{cli?.signIn}</code>
            </p>
          {/if}
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class={main ? 'btn-ghost h-8 px-2 text-sm' : 'btn-primary h-9'}
              disabled={!!busy}
              onclick={() => save()}
            >
              {#if busy === 'save'}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Link2
                  class="h-4 w-4"
                />{/if}
              {main ? m.conn_local_relink() : m.conn_local_link()}
            </button>
            {#if repos.length}
              <label class="flex items-center gap-2 text-xs text-muted">
                {m.conn_scope()}
                <select class="input h-7 w-auto py-0 pr-7 text-xs" bind:value={scope}>
                  <option value="">{m.conn_scope_workspace()}</option>
                  {#each repos as r (r.id)}<option value={r.id}>
                      {m.conn_scope_repo({ repo: r.fullName })}
                    </option>{/each}
                </select>
              </label>
            {/if}
            <a
              class="inline-flex items-center gap-1 text-xs text-brand hover:underline"
              href={info.helpUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {m.conn_local_docs()}<ExternalLink class="h-3 w-3" />
            </a>
          </div>
        </div>
      {:else if main && !editing}
        <button type="button" class="btn-ghost h-8 px-2 text-sm" onclick={() => (editing = true)}>
          <KeyRound class="h-3.5 w-3.5" />{m.conn_replace()}
        </button>
      {:else}
        {#if oauth}
          <a
            class="btn-soft h-9"
            href={`/oauth/${oauth}/start?workspaceId=${workspaceId}${scope ? `&repoId=${scope}` : ''}`}
            data-sveltekit-reload
          >
            <LogIn class="h-4 w-4" />
            {oauth === 'slack'
              ? m.conn_oauth_slack()
              : oauth === 'clickup'
                ? m.conn_oauth_clickup()
                : m.conn_oauth_openrouter()}
          </a>
          <p class="my-2 text-xs text-faint">{m.conn_or_paste()}</p>
        {/if}
        <form class="grid gap-2 sm:grid-cols-[1fr_auto]" onsubmit={save}>
          <label class="relative">
            <span class="sr-only">{info.secretLabel}</span>
            <input
              class="input h-9 pr-9 font-mono text-sm"
              type={reveal ? 'text' : 'password'}
              autocomplete="off"
              spellcheck="false"
              placeholder={info.secretLabel}
              bind:value={secret}
              required
            />
            <button
              type="button"
              class="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-text"
              aria-label={reveal ? m.sec_hide() : m.sec_show()}
              onclick={() => (reveal = !reveal)}
            >
              {#if reveal}<EyeOff class="h-4 w-4" />{:else}<Eye class="h-4 w-4" />{/if}
            </button>
          </label>
          <button class="btn-primary h-9" disabled={!secret.trim() || !!busy}>
            {#if busy === 'save'}<Loader2 class="h-4 w-4 animate-spin" />{/if}{m.conn_save()}
          </button>
          <div class="flex flex-wrap items-center gap-3 text-xs text-muted sm:col-span-2">
            {#if repos.length}
              <label class="flex items-center gap-2">
                {m.conn_scope()}
                <select class="input h-7 w-auto py-0 pr-7 text-xs" bind:value={scope}>
                  <option value="">{m.conn_scope_workspace()}</option>
                  {#each repos as r (r.id)}<option value={r.id}>
                      {m.conn_scope_repo({ repo: r.fullName })}
                    </option>{/each}
                </select>
              </label>
            {/if}
            <a
              class="inline-flex items-center gap-1 text-brand hover:underline"
              href={info.helpUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {m.conn_get_key()}<ExternalLink class="h-3 w-3" />
            </a>
            {#if editing}<button type="button" class="hover:text-text" onclick={() => (editing = false)}>
                {m.ws_cancel()}
              </button>{/if}
          </div>
        </form>
      {/if}
    </div>
  {/if}

  {#if err}<p class="mt-3 text-sm text-fail" role="alert">{err}</p>{/if}
  {#if note}<p class="mt-3 text-sm text-pass" role="status">{note}</p>{/if}
</article>

<AlertDialog.Root open={!!confirmDelete} onOpenChange={(o) => !o && (confirmDelete = null)}>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
    <AlertDialog.Content
      class="card fixed top-1/2 left-1/2 z-50 w-[min(26rem,92vw)] -translate-x-1/2 -translate-y-1/2 p-6 shadow-lift"
    >
      <AlertDialog.Description class="text-sm">
        {(local ? m.conn_local_unlink_confirm : m.conn_remove_confirm)({
          name: confirmDelete?.repoId ? `${info.label} (${repoName(confirmDelete.repoId)})` : info.label,
        })}
      </AlertDialog.Description>
      <div class="mt-5 flex justify-end gap-2">
        <AlertDialog.Cancel class="btn-ghost">{m.ws_cancel()}</AlertDialog.Cancel>
        <AlertDialog.Action
          class="btn-primary bg-fail hover:bg-fail"
          onclick={() => confirmDelete && remove(confirmDelete)}
        >
          {local ? m.conn_local_unlink() : m.conn_remove()}
        </AlertDialog.Action>
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>
