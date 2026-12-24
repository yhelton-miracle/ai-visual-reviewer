<script lang="ts">
  import { AlertDialog } from 'bits-ui';
  import {
    KeyRound,
    Lock,
    ShieldAlert,
    ShieldCheck,
    Trash2,
    Plus,
    Loader2,
    Eye,
    EyeOff,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';

  let {
    repoId,
    trusted: initialTrusted,
    secrets: initialSecrets,
    expected,
    setupScript,
    buildCommand = null,
    admin,
  }: {
    repoId: string;
    trusted: boolean;
    secrets: string[];
    expected: string[];
    setupScript: string | null;
    /** Phase 10: the app build command (target.build), which also needs trust. */
    buildCommand?: string | null;
    admin: boolean;
  } = $props();

  // svelte-ignore state_referenced_locally
  let trusted = $state(initialTrusted);
  // svelte-ignore state_referenced_locally
  let secrets = $state(initialSecrets);
  let confirmTrust = $state(false);
  let busy = $state<string | null>(null);
  let err = $state<string | null>(null);
  let name = $state('');
  let value = $state('');
  let reveal = $state(false);

  const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
  const missing = $derived(expected.filter((n) => !secrets.includes(n)));
  const all = $derived([...new Set([...expected, ...secrets])].sort());

  async function run<T>(key: string, fn: () => Promise<T>) {
    busy = key;
    err = null;
    try {
      return await fn();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      busy = null;
    }
  }
  async function setTrust(next: boolean) {
    confirmTrust = false;
    const r = await run('trust', () =>
      api<{ trusted: boolean }>(`/api/repos/${repoId}`, 'PATCH', { trusted: next }),
    );
    if (r) trusted = r.trusted;
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!NAME.test(name) || !value) return;
    const r = await run('save', () =>
      api<{ secrets: string[] }>(`/api/repos/${repoId}/secrets/${name}`, 'PUT', { value }),
    );
    if (r) {
      secrets = r.secrets;
      name = '';
      value = ''; // never kept in the page after saving
      reveal = false;
    }
  }
  async function remove(n: string) {
    const r = await run(`del:${n}`, () =>
      api<{ secrets: string[] }>(`/api/repos/${repoId}/secrets/${n}`, 'DELETE'),
    );
    if (r) secrets = r.secrets;
  }
</script>

<section class="card mt-6 overflow-hidden" data-testid="security-card">
  <header class="flex items-center gap-2 border-b border-border px-4 py-3">
    <div>
      <h2 class="font-semibold">{m.sec_title()}</h2>
      <p class="text-xs text-muted">{m.sec_subtitle()}</p>
    </div>
    {#if !admin}<span class="chip ml-auto bg-surface-3 text-[11px] text-muted">
        <Lock class="h-3 w-3" />{m.sec_admin_only()}
      </span>{/if}
  </header>

  <!-- trust -->
  <div class="flex items-start gap-3 px-4 py-4">
    <span
      class={[
        'grid h-9 w-9 shrink-0 place-items-center rounded-xl',
        trusted ? 'bg-info-soft text-info' : 'bg-surface-3 text-muted',
      ]}
    >
      {#if trusted}<ShieldCheck class="h-4 w-4" />{:else}<ShieldAlert class="h-4 w-4" />{/if}
    </span>
    <div class="min-w-0 flex-1">
      <div class="font-medium">{trusted ? m.sec_trusted() : m.sec_untrusted()}</div>
      <p class="mt-0.5 text-sm text-muted">
        {setupScript
          ? m.sec_trust_detail({ script: setupScript })
          : buildCommand
            ? m.sec_trust_build_only()
            : m.sec_trust_no_script()}
      </p>
    </div>
    {#if admin}
      <button
        type="button"
        role="switch"
        aria-checked={trusted}
        aria-label={m.sec_trust_toggle()}
        data-testid="trust-toggle"
        disabled={busy === 'trust'}
        class={['relative h-6 w-11 shrink-0 rounded-full transition', trusted ? 'bg-brand' : 'bg-surface-3']}
        onclick={() => (trusted ? setTrust(false) : (confirmTrust = true))}
      >
        <span
          class={[
            'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-soft transition-all',
            trusted ? 'left-5.5' : 'left-0.5',
          ]}
        ></span>
      </button>
    {/if}
  </div>

  <!-- secrets -->
  <div class="border-t border-border px-4 py-4">
    <div class="flex items-center gap-2">
      <KeyRound class="h-4 w-4 text-brand" />
      <h3 class="text-sm font-semibold">{m.sec_secrets()}</h3>
      {#if missing.length}<span class="chip bg-warn-soft text-[11px]">
          {m.sec_missing({ count: missing.length })}
        </span>{/if}
    </div>
    <p class="mt-1 text-xs text-muted">{m.sec_secrets_hint()}</p>

    {#if all.length}
      <ul class="mt-3 flex flex-col gap-1.5" data-testid="secret-list">
        {#each all as n (n)}
          <li class="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
            <code class="font-mono text-sm">{n}</code>
            {#if secrets.includes(n)}
              <span class="chip bg-pass-soft text-[11px] text-pass">{m.sec_set()}</span>
              <span class="font-mono text-xs tracking-widest text-faint" aria-hidden="true">••••••••</span>
            {:else}
              <span class="chip bg-warn-soft text-[11px]">{m.sec_not_set()}</span>
            {/if}
            {#if admin}
              <div class="ml-auto flex gap-1">
                <button type="button" class="btn-ghost h-7 px-2 text-xs" onclick={() => (name = n)}>
                  {secrets.includes(n) ? m.sec_replace() : m.sec_add()}
                </button>
                {#if secrets.includes(n)}
                  <button
                    type="button"
                    class="btn-ghost h-7 px-2 text-xs text-fail"
                    aria-label={m.sec_delete({ name: n })}
                    disabled={busy === `del:${n}`}
                    onclick={() => remove(n)}
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if admin}
      <form class="mt-3 flex flex-wrap items-center gap-2" onsubmit={save} autocomplete="off">
        <input
          class="input h-9 w-48 font-mono text-sm uppercase"
          placeholder="TEST_USER_EMAIL"
          aria-label={m.sec_name()}
          bind:value={name}
          oninput={() => (name = name.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
          data-testid="secret-name"
        />
        <div class="relative min-w-48 flex-1">
          <input
            class="input h-9 w-full pr-9 text-sm"
            type={reveal ? 'text' : 'password'}
            placeholder={m.sec_value()}
            aria-label={m.sec_value()}
            autocomplete="new-password"
            bind:value
            data-testid="secret-value"
          />
          <button
            type="button"
            class="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-text"
            aria-label={reveal ? m.sec_hide() : m.sec_show()}
            onclick={() => (reveal = !reveal)}
          >
            {#if reveal}<EyeOff class="h-4 w-4" />{:else}<Eye class="h-4 w-4" />{/if}
          </button>
        </div>
        <button
          type="submit"
          class="btn-primary h-9 text-sm"
          disabled={!NAME.test(name) || !value || busy === 'save'}
          data-testid="secret-save"
        >
          {#if busy === 'save'}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Plus
              class="h-4 w-4"
            />{/if}{m.sec_save()}
        </button>
      </form>
    {/if}
  </div>
  {#if err}<p class="border-t border-border px-4 py-2 text-sm text-fail" role="alert">{err}</p>{/if}
</section>

<AlertDialog.Root bind:open={confirmTrust}>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.45)] backdrop-blur-sm" />
    <AlertDialog.Content
      class="card fixed top-1/2 left-1/2 z-50 w-[min(460px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-5 shadow-lift"
    >
      <AlertDialog.Title class="flex items-center gap-2 text-base font-bold">
        <ShieldAlert class="h-5 w-5 text-warn" />{m.sec_confirm_title()}
      </AlertDialog.Title>
      <AlertDialog.Description class="mt-2 text-sm text-muted">
        {m.sec_confirm_body()}
      </AlertDialog.Description>
      <div class="mt-4 flex justify-end gap-2">
        <AlertDialog.Cancel class="btn-ghost h-9 text-sm">{m.ctl_cancel()}</AlertDialog.Cancel>
        <AlertDialog.Action
          class="btn-primary h-9 text-sm"
          onclick={() => setTrust(true)}
          data-testid="confirm-trust"
        >
          {m.sec_confirm_ok()}
        </AlertDialog.Action>
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>
