<script lang="ts">
  import { CircleCheck, CircleX, CircleDashed, LoaderCircle, Ban, CircleSlash } from '@lucide/svelte';
  import type { ScenarioView } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const s = $derived(store.state);

  // Latest attempt per plan scenario, grouped by feature (features keep plan order).
  const groups = $derived.by(() => {
    const latest: Record<string, ScenarioView> = {};
    for (const sc of s.scenarios) {
      const k = `${sc.featureId}:${sc.planScenarioId}`;
      const cur = latest[k];
      if (!cur || cur.attempt <= sc.attempt) latest[k] = sc;
    }
    const list = Object.values(latest).sort((a, b) => a.ord - b.ord);
    const features = [...s.features].sort((a, b) => a.ord - b.ord);
    if (!features.length) return [{ id: 'all', title: '', items: list }];
    return features.map((f) => ({
      id: f.id,
      title: f.title,
      items: list.filter((x) => x.featureId === f.id),
    }));
  });
</script>

{#snippet icon(st: ScenarioView['status'])}
  {#if st === 'passed'}<CircleCheck class="h-4 w-4 text-pass" />
  {:else if st === 'failed'}<CircleX class="h-4 w-4 text-fail" />
  {:else if st === 'running'}<LoaderCircle class="h-4 w-4 animate-spin text-brand" />
  {:else if st === 'blocked'}<Ban class="h-4 w-4 text-warn" />
  {:else if st === 'skipped'}<CircleSlash class="h-4 w-4 text-faint" />
  {:else}<CircleDashed class="h-4 w-4 text-faint" />{/if}
{/snippet}

{#if !s.scenarios.length && !s.features.length}
  <p class="p-4 text-sm text-faint">{m.scenarios_empty()}</p>
{:else}
  <div class="space-y-4 p-3" data-testid="scenario-list">
    {#each groups as g (g.id)}
      <div>
        {#if g.title}<h3 class="px-2 pb-1.5 text-[11px] font-semibold tracking-wide text-faint uppercase">
            {g.title}
          </h3>{/if}
        <ul class="space-y-1">
          {#each g.items as sc (sc.id)}
            <li
              class={[
                'flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-sm transition',
                sc.id === s.currentScenarioId && sc.status === 'running'
                  ? 'bg-brand-soft'
                  : 'hover:bg-surface-2',
              ]}
              data-status={sc.status}
            >
              <span class="mt-0.5">{@render icon(sc.status)}</span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="truncate font-medium">{sc.title}</span>
                  {#if sc.attempt > 1}<span class="chip bg-surface-3 text-[10px] text-muted">
                      {m.attempt({ n: sc.attempt })}
                    </span>{/if}
                </div>
                {#if sc.aiVerdict}<p class="mt-0.5 line-clamp-2 text-xs text-muted">
                    {sc.aiVerdict.summary}
                  </p>{/if}
              </div>
            </li>
          {/each}
        </ul>
      </div>
    {/each}
  </div>
{/if}
