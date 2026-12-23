<script lang="ts">
  import { page } from '$app/state';
  import './app.css';
  import type { LayoutProps } from './$types';
  let { children, data }: LayoutProps = $props();
</script>

<div class={['shell', { dark: data.settings.theme === 'dark', compact: data.settings.compact }]}>
  {#if data.user}
    <header class="topbar">
      <a class="brand" href="/notes">📝 Notely</a>
      <nav aria-label="Main">
        <a href="/notes" aria-current={page.url.pathname.startsWith('/notes') ? 'page' : undefined}>Notes</a>
        <a href="/settings" aria-current={page.url.pathname === '/settings' ? 'page' : undefined}>Settings</a>
      </nav>
      <span class="who">Hi, {data.settings.displayName}</span>
      <form method="post" action="/logout"><button class="ghost" type="submit">Log out</button></form>
    </header>
  {/if}
  {#if data.bug}<div class="bugflag" title="Intentional bug mode (?bug=1)">bug mode</div>{/if}
  <main>{@render children()}</main>
</div>
