<script lang="ts">
  import {
    AlertTriangle,
    CheckCircle2,
    GitPullRequest,
    Hash,
    ListTodo,
    Loader2,
    XCircle,
  } from '@lucide/svelte';
  import type { DestinationToggles, Destinations } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';

  /** One toggle per destination with its resolved target and warnings (§5.23). */
  let {
    destinations,
    toggles = $bindable(),
    disabled = false,
  }: { destinations: Destinations | null; toggles: DestinationToggles; disabled?: boolean } = $props();

  const rows = $derived(
    destinations
      ? ([
          { key: 'github', name: 'GitHub', Icon: GitPullRequest, d: destinations.github },
          { key: 'clickup', name: 'ClickUp', Icon: ListTodo, d: destinations.clickup },
          { key: 'slack', name: 'Slack', Icon: Hash, d: destinations.slack },
        ] as const)
      : [],
  );
</script>

<section class="card p-4" data-testid="destinations">
  <h2 class="mb-3 text-xs font-semibold tracking-wide text-faint uppercase">{m.review_destinations()}</h2>
  {#if !destinations}
    <p class="flex items-center gap-2 text-sm text-muted">
      <Loader2 class="h-4 w-4 animate-spin" />{m.review_loading_destinations()}
    </p>
  {:else}
    <ul class="space-y-2.5">
      {#each rows as { key, name, Icon, d } (key)}
        <li
          class={[
            'rounded-xl border p-3 transition',
            toggles[key] && d.available ? 'border-brand/40 bg-brand-soft/30' : 'border-border',
          ]}
        >
          <label
            class={[
              'flex items-center gap-3',
              d.available && !disabled ? 'cursor-pointer' : 'cursor-not-allowed',
            ]}
          >
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-3">
              <Icon class="h-4 w-4" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-semibold">{name}</span>
              <span class="block truncate text-xs text-muted" data-testid="dest-{key}-label">{d.label}</span>
            </span>
            <span class="relative inline-flex h-6 w-11 shrink-0 items-center">
              <input
                type="checkbox"
                class="peer sr-only"
                bind:checked={toggles[key]}
                disabled={!d.available || disabled}
                data-testid="dest-{key}"
              />
              <span
                class="absolute inset-0 rounded-full bg-surface-3 transition peer-checked:bg-brand peer-disabled:opacity-50"
              ></span>
              <span
                class="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5"
              ></span>
            </span>
          </label>
          {#if key === 'clickup' && destinations.clickup.tasks.length}
            <div class="mt-2 flex flex-wrap gap-1.5 pl-11">
              {#each destinations.clickup.tasks as t (t.id)}
                <a
                  href={t.url ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  class={[
                    'chip max-w-full text-[11px] ring-1',
                    t.ok ? 'bg-surface ring-border' : 'bg-fail-soft text-fail ring-fail/30',
                  ]}
                  title={t.error ?? t.status ?? ''}
                >
                  {#if t.ok}<CheckCircle2 class="h-3 w-3 text-pass" />{:else}<XCircle class="h-3 w-3" />{/if}
                  <span class="font-mono">{t.id}</span>
                  {#if t.name}<span class="truncate">· {t.name}</span>{/if}
                  {#if t.status}<span class="text-faint">· {t.status}</span>{/if}
                </a>
              {/each}
            </div>
          {/if}
          {#each d.warnings as w (w)}
            <p
              class="mt-1.5 flex items-start gap-1.5 pl-11 text-xs text-[color-mix(in_oklch,var(--warn),black_30%)] dark:text-warn"
            >
              <AlertTriangle class="mt-0.5 h-3 w-3 shrink-0" />{w}
            </p>
          {/each}
        </li>
      {/each}
    </ul>
  {/if}
</section>
