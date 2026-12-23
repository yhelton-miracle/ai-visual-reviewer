<script lang="ts">
  import { page } from '$app/state';
  import { Settings2, PlugZap, FolderGit2 } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();
  const base = $derived(`/workspaces/${data.workspace.id}`);
  const tabs = $derived([
    { href: base, label: m.ws_tab_general(), icon: Settings2 },
    { href: `${base}/repos`, label: m.ws_tab_repos(), icon: FolderGit2 },
    { href: `${base}/connections`, label: m.ws_tab_connections(), icon: PlugZap },
  ]);
</script>

<div class="mx-auto max-w-4xl px-4 pt-6 sm:px-6">
  <nav class="flex gap-1 border-b border-border" aria-label={data.workspace.name}>
    {#each tabs as t (t.href)}
      <a
        href={t.href}
        aria-current={page.url.pathname === t.href ? 'page' : undefined}
        class={[
          '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium transition',
          page.url.pathname === t.href
            ? 'border-brand text-text'
            : 'border-transparent text-muted hover:text-text',
        ]}
      >
        <t.icon class="h-4 w-4" />{t.label}
      </a>
    {/each}
  </nav>
</div>
{@render children()}
