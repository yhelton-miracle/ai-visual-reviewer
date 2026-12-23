<script lang="ts">
  import { enhanced } from '#lib/ui/enhance.ts';
  import { page } from '$app/state';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const roles = {
    owner: m.ws_role_owner,
    admin: m.ws_role_admin,
    member: m.ws_role_member,
    viewer: m.ws_role_viewer,
  };
</script>

<div class="mx-auto flex min-h-[70dvh] max-w-md flex-col items-center justify-center px-4 text-center">
  <div class="card w-full p-8 animate-slide-up">
    {#if data.info}
      <Mascot size={72} mood="waiting" />
      <h1 class="mt-4 text-2xl font-bold tracking-tight">{m.invite_title()}</h1>
      <p class="mt-2 text-muted">
        {m.invite_body({ name: data.info.workspaceName, role: roles[data.info.role]() })}
      </p>
      {#if form?.error}<p class="mt-4 text-sm text-fail">{form.error}</p>{/if}
      {#if data.signedIn}
        <form method="POST" {@attach enhanced()} class="mt-6">
          <button class="btn-primary w-full" data-testid="accept-invite">{m.invite_join()}</button>
        </form>
      {:else}
        <a class="btn-primary mt-6 w-full" href={`/login?next=${encodeURIComponent(page.url.pathname)}`}>
          {m.invite_signin()}
        </a>
      {/if}
    {:else}
      <Mascot size={72} mood="paused" />
      <p class="mt-4 text-muted">{m.invite_invalid()}</p>
      <a class="btn-soft mt-6" href="/">{m.nav_runs()}</a>
    {/if}
  </div>
</div>
