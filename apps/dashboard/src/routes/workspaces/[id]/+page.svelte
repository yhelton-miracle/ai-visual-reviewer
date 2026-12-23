<script lang="ts">
  import { enhanced } from '#lib/ui/enhance.ts';
  import {
    Users,
    UserPlus,
    Link2,
    Copy,
    Check,
    ScrollText,
    TriangleAlert,
    Pencil,
    LogOut,
    Trash2,
    Building2,
    UserRound,
  } from '@lucide/svelte';
  import type { WorkspaceRole } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import { relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const roles: Record<WorkspaceRole, () => string> = {
    owner: m.ws_role_owner,
    admin: m.ws_role_admin,
    member: m.ws_role_member,
    viewer: m.ws_role_viewer,
  };
  const isOwner = $derived(data.workspace.role === 'owner');
  let renaming = $state(false);
  let copied = $state(false);
  let confirm = $state('');
  const now = Date.now();
  const inviteUrl = $derived(form && 'inviteUrl' in form ? form.inviteUrl : null);
  const formError = $derived(form && 'error' in form ? form.error : null);

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = true;
    setTimeout(() => (copied = false), 1600);
  }
  const AUDIT_LABELS: Record<string, string> = {
    'workspace.create': '🎉 created the workspace',
    'workspace.rename': '✏️ renamed the workspace',
    'invite.create': '✉️ created an invite',
    'invite.revoke': '🚫 revoked an invite',
    'member.join': '👋 joined',
    'member.leave': '🚪 left',
    'member.remove': '➖ removed a member',
    'member.role': '🔑 changed a role',
  };
  const memberName = (id: string | null) => data.members.find((x) => x.userId === id)?.login ?? null;
</script>

<div class="mx-auto grid max-w-4xl gap-6 px-4 py-6 sm:px-6">
  <div class="flex flex-wrap items-center gap-4">
    <span
      class="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand to-brand-2 text-white shadow-lift"
    >
      {#if data.workspace.personal}<UserRound class="h-6 w-6" />{:else}<Building2 class="h-6 w-6" />{/if}
    </span>
    <div class="min-w-0 flex-1">
      {#if renaming}
        <form
          method="POST"
          action="?/rename"
          class="flex gap-2"
          {@attach enhanced(() => async ({ update }) => {
            await update({ reset: false });
            renaming = false;
          })}
        >
          <input class="input h-9 max-w-xs" name="name" value={data.workspace.name} maxlength="80" required />
          <button class="btn-primary h-9">{m.ws_save()}</button>
          <button type="button" class="btn-ghost h-9" onclick={() => (renaming = false)}>
            {m.ws_cancel()}
          </button>
        </form>
      {:else}
        <h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
          {data.workspace.name}
          {#if data.admin}
            <button
              class="btn-icon"
              title={m.ws_rename()}
              aria-label={m.ws_rename()}
              onclick={() => (renaming = true)}
            >
              <Pencil class="h-4 w-4" />
            </button>
          {/if}
        </h1>
      {/if}
      <p class="text-sm text-muted">
        {data.workspace.personal ? `${m.ws_personal()} · ` : ''}{roles[data.workspace.role]()}
      </p>
    </div>
  </div>

  {#if formError}
    <div class="card border-fail/30 bg-fail-soft p-3 text-sm text-fail" role="alert">{formError}</div>
  {/if}

  <!-- Members -->
  <section class="card p-5">
    <div class="flex items-center gap-2">
      <Users class="h-5 w-5 text-brand" />
      <h2 class="font-semibold">{m.ws_members()}</h2>
      <span class="chip bg-surface-3 text-muted">{data.members.length}</span>
    </div>
    <p class="mt-1 text-sm text-muted">{m.ws_members_hint()}</p>
    <ul class="mt-4 divide-y divide-border" data-testid="members">
      {#each data.members as mem (mem.userId)}
        <li class="flex flex-wrap items-center gap-3 py-3">
          {#if mem.avatarUrl}
            <img src={mem.avatarUrl} alt="" class="h-9 w-9 rounded-full ring-2 ring-brand-soft" />
          {:else}
            <span
              class="grid h-9 w-9 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand-ink uppercase"
            >
              {mem.login.slice(0, 2)}
            </span>
          {/if}
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium">
              {mem.name ?? mem.login}
              {#if mem.userId === data.me}<span class="text-xs text-faint">({m.ws_you()})</span>{/if}
            </div>
            <div class="text-xs text-muted">@{mem.login}</div>
          </div>
          {#if data.admin && mem.userId !== data.me && (isOwner || mem.role !== 'owner')}
            <form method="POST" action="?/role" {@attach enhanced()}>
              <input type="hidden" name="userId" value={mem.userId} />
              <select
                class="input h-8 w-auto py-0 pr-8 text-sm"
                name="role"
                value={mem.role}
                onchange={(e) => e.currentTarget.form?.requestSubmit()}
              >
                {#each ['viewer', 'member', 'admin', ...(isOwner ? ['owner'] : [])] as r (r)}
                  <option value={r}>{roles[r as WorkspaceRole]()}</option>
                {/each}
              </select>
            </form>
            <form method="POST" action="?/remove" {@attach enhanced()}>
              <input type="hidden" name="userId" value={mem.userId} />
              <button class="btn-ghost h-8 px-2 text-sm text-fail">{m.ws_remove()}</button>
            </form>
          {:else}
            <span class="chip bg-surface-3 text-muted">{roles[mem.role]()}</span>
          {/if}
        </li>
      {/each}
    </ul>
  </section>

  <!-- Invites -->
  {#if data.admin}
    <section class="card p-5">
      <div class="flex items-center gap-2">
        <UserPlus class="h-5 w-5 text-brand" />
        <h2 class="font-semibold">{m.ws_invite()}</h2>
      </div>
      <form method="POST" action="?/invite" {@attach enhanced()} class="mt-4 flex flex-wrap items-end gap-3">
        <label class="grid gap-1.5 text-sm font-medium">
          {m.ws_invite_role()}
          <select class="input h-9 w-auto pr-8" name="role">
            <option value="member" selected>{m.ws_role_member()}</option>
            <option value="viewer">{m.ws_role_viewer()}</option>
            <option value="admin">{m.ws_role_admin()}</option>
          </select>
        </label>
        <button class="btn-primary h-9" data-testid="create-invite">
          <Link2 class="h-4 w-4" />{m.ws_invite_create()}
        </button>
      </form>
      {#if inviteUrl}
        <div class="mt-4 rounded-xl border border-brand/30 bg-brand-soft/50 p-3 animate-slide-up">
          <p class="text-sm text-muted">{m.ws_invite_link()}</p>
          <div class="mt-2 flex gap-2">
            <input
              class="input h-9 font-mono text-xs"
              readonly
              value={inviteUrl}
              data-testid="invite-url"
              onfocus={(e) => e.currentTarget.select()}
            />
            <button type="button" class="btn-soft h-9" onclick={() => copy(inviteUrl)}>
              {#if copied}<Check class="h-4 w-4 text-pass" />{m.ws_copied()}{:else}<Copy
                  class="h-4 w-4"
                />{m.ws_copy()}{/if}
            </button>
          </div>
        </div>
      {/if}
      {#if data.invites.length}
        <h3 class="mt-5 text-sm font-semibold">{m.ws_pending()}</h3>
        <ul class="mt-2 divide-y divide-border text-sm">
          {#each data.invites as inv (inv.id)}
            <li class="flex items-center gap-3 py-2">
              <span class="chip bg-surface-3">{roles[inv.role]()}</span>
              <span class="flex-1 text-muted">
                {m.ws_expires({ when: new Date(inv.expiresAt).toLocaleDateString() })}
              </span>
              <form method="POST" action="?/revoke" {@attach enhanced()}>
                <input type="hidden" name="inviteId" value={inv.id} />
                <button class="btn-ghost h-8 px-2 text-sm">{m.ws_revoke()}</button>
              </form>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <!-- Audit -->
    <section class="card p-5">
      <div class="flex items-center gap-2">
        <ScrollText class="h-5 w-5 text-brand" />
        <h2 class="font-semibold">{m.ws_audit()}</h2>
      </div>
      <p class="mt-1 text-sm text-muted">{m.ws_audit_hint()}</p>
      {#if data.audit.length === 0}
        <p class="mt-4 text-sm text-faint">{m.ws_audit_empty()}</p>
      {:else}
        <ol class="mt-4 grid gap-2 text-sm" data-testid="audit">
          {#each data.audit as ev (ev.id)}
            <li class="flex items-baseline gap-2">
              <span class="w-24 shrink-0 text-xs text-faint tabular-nums" title={ev.at}>
                {relativeTime(ev.at, now)}
              </span>
              <span>
                <b>@{ev.actorLogin}</b>
                {AUDIT_LABELS[ev.action] ?? ev.action}
                {#if ev.target}<span class="text-muted">· {memberName(ev.target) ?? ev.target}</span>{/if}
              </span>
            </li>
          {/each}
        </ol>
      {/if}
    </section>
  {/if}

  <!-- Danger zone -->
  {#if !data.workspace.personal}
    <section class="card border-fail/30 p-5">
      <div class="flex items-center gap-2 text-fail">
        <TriangleAlert class="h-5 w-5" />
        <h2 class="font-semibold">{m.ws_danger()}</h2>
      </div>
      <div class="mt-4 flex flex-wrap items-center gap-3">
        <form method="POST" action="?/remove" {@attach enhanced()}>
          <input type="hidden" name="userId" value={data.me} />
          <button class="btn-soft"><LogOut class="h-4 w-4" />{m.ws_leave()}</button>
        </form>
      </div>
      {#if isOwner}
        <form
          method="POST"
          action="?/delete"
          {@attach enhanced()}
          class="mt-5 grid gap-2 border-t border-border pt-4"
        >
          <p class="text-sm text-muted">{m.ws_delete_body()}</p>
          <label class="grid max-w-sm gap-1.5 text-sm">
            {m.ws_delete_confirm()}
            <input
              class="input"
              name="confirm"
              bind:value={confirm}
              placeholder={data.workspace.name}
              autocomplete="off"
            />
          </label>
          <button class="btn-primary w-fit bg-fail hover:bg-fail" disabled={confirm !== data.workspace.name}>
            <Trash2 class="h-4 w-4" />{m.ws_delete()}
          </button>
        </form>
      {/if}
    </section>
  {/if}
</div>
