<script lang="ts">
  import './layout.css';
  import { page } from '$app/state';
  import {
    LayoutList,
    LogOut,
    Command as CommandIcon,
    Moon,
    Languages,
    Rocket,
    PlugZap,
    FolderGit2,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { setLocale, getLocale } from '#lib/paraglide/runtime.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import LocaleSwitch from '#lib/components/LocaleSwitch.svelte';
  import ThemeToggle from '#lib/components/ThemeToggle.svelte';
  import CommandPalette from '#lib/components/CommandPalette.svelte';
  import WorkspaceSwitcher from '#lib/components/workspace/WorkspaceSwitcher.svelte';
  import { commands } from '#lib/ui/commands.svelte.ts';
  import { theme } from '#lib/ui/theme.svelte.ts';
  import { goto } from '$app/navigation';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();
  const bare = $derived(page.route.id?.startsWith('/login') ?? false);
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  let signOutForm: HTMLFormElement | undefined = $state();
  const signOut = () => signOutForm?.requestSubmit();

  $effect(() =>
    commands.register('app', () => [
      { id: 'go-runs', group: m.nav_runs(), label: m.nav_runs(), icon: LayoutList, run: () => goto('/') },
      { id: 'new-run', group: m.nav_runs(), label: m.new_run(), icon: Rocket, run: () => goto('/runs/new') },
      ...(data.currentWorkspace
        ? [
            {
              id: 'repos',
              group: m.ws_settings(),
              label: m.ws_tab_repos(),
              icon: FolderGit2,
              run: () => goto(`/workspaces/${data.currentWorkspace!.id}/repos`),
            },
            {
              id: 'connections',
              group: m.ws_settings(),
              label: m.ws_tab_connections(),
              icon: PlugZap,
              run: () => goto(`/workspaces/${data.currentWorkspace!.id}/connections`),
            },
          ]
        : []),
      {
        id: 'theme',
        group: m.nav_settings(),
        label: m.theme_toggle(),
        icon: Moon,
        run: () => theme.toggle(),
      },
      {
        id: 'lang',
        group: m.nav_settings(),
        label: `${m.language()}: ${getLocale() === 'ja' ? 'English' : '日本語'}`,
        icon: Languages,
        run: () => setLocale(getLocale() === 'ja' ? 'en' : 'ja'),
      },
      { id: 'signout', group: m.nav_settings(), label: m.sign_out(), icon: LogOut, run: signOut },
    ]),
  );
</script>

<svelte:head><title>{m.app_name()}</title></svelte:head>

{#if bare}
  {@render children()}
{:else}
  <div class="flex min-h-dvh flex-col">
    <header
      class="sticky top-0 z-40 border-b border-border/70 bg-[color-mix(in_oklch,var(--bg)_82%,transparent)] backdrop-blur-md"
    >
      <div class="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-4 sm:px-6">
        <a href="/" class="group flex items-center gap-2.5 font-semibold tracking-tight">
          <Mascot size={30} mood="idle" label={m.app_name()} />
          <span class="hidden sm:inline">AI <span class="gradient-text">Visual Reviewer</span></span>
        </a>
        <WorkspaceSwitcher workspaces={data.workspaces} current={data.currentWorkspace} />
        <nav class="ml-2 flex items-center gap-1">
          <a href="/" class={['btn-ghost h-8 px-3', { 'bg-surface-3 text-text': page.url.pathname === '/' }]}>
            {m.nav_runs()}
          </a>
          <a
            href="/settings"
            class={[
              'btn-ghost h-8 px-3',
              { 'bg-surface-3 text-text': page.url.pathname.startsWith('/settings') },
            ]}
          >
            {m.nav_settings()}
          </a>
        </nav>
        <div class="ml-auto flex items-center gap-2">
          <button
            type="button"
            class="btn-soft hidden h-8 gap-2 pr-1.5 text-muted md:inline-flex"
            onclick={() => (commands.open = true)}
          >
            <CommandIcon class="h-3.5 w-3.5" />
            <span class="text-xs">{m.command_palette()}</span>
            <span class="kbd">{isMac ? '⌘' : 'Ctrl'} K</span>
          </button>
          <LocaleSwitch />
          <ThemeToggle />
          {#if data.user}
            <div class="flex items-center gap-2 pl-1">
              {#if data.user.image}
                <img src={data.user.image} alt="" class="h-8 w-8 rounded-full ring-2 ring-brand-soft" />
              {:else}
                <span
                  class="grid h-8 w-8 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand-ink uppercase"
                >
                  {data.user.login.slice(0, 2)}
                </span>
              {/if}
              <span class="hidden text-sm text-muted lg:inline">{data.user.login}</span>
              <form method="POST" action="/auth/signout" bind:this={signOutForm}>
                <input type="hidden" name="csrfToken" value={data.csrfToken} />
                <input type="hidden" name="callbackUrl" value="/login" />
                <button class="btn-icon" title={m.sign_out()} aria-label={m.sign_out()}>
                  <LogOut class="h-4 w-4" />
                </button>
              </form>
            </div>
          {/if}
        </div>
      </div>
    </header>
    <main class="flex-1">{@render children()}</main>
  </div>
{/if}
<CommandPalette />
