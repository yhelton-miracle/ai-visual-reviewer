<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Sparkles, ListChecks, FlaskConical, Ban, Clock, ShieldAlert, Tag, Info } from '@lucide/svelte';
  import type { PlanFeature, PlanScenario } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import RiskBadge from './RiskBadge.svelte';

  /**
   * The card a reviewer reads before a feature's test starts (§5.23). The plan editor shows it as a
   * preview; the guided live view shows it with real actions.
   */
  let {
    feature,
    scenarios,
    index,
    total,
    minutes,
    needsApproval = false,
    actions,
  }: {
    feature: PlanFeature;
    scenarios: Pick<PlanScenario, 'id' | 'title' | 'risk'>[];
    index: number;
    total: number;
    minutes: number;
    needsApproval?: boolean;
    actions?: Snippet;
  } = $props();
  const list = (a: string[]) => a.filter((x) => x.trim());
</script>

<article class="card animate-pop overflow-hidden shadow-lift" data-testid="briefing-card">
  <header class="relative overflow-hidden px-6 pt-6 pb-5 pr-16">
    <div
      class="pointer-events-none absolute inset-0 opacity-90"
      style="background: radial-gradient(120% 140% at 0% 0%, var(--brand-soft), transparent 60%), radial-gradient(90% 120% at 100% 0%, color-mix(in oklch, var(--brand-2) 18%, transparent), transparent 70%)"
    ></div>
    <div
      class="relative flex flex-wrap items-center gap-2 text-xs font-semibold tracking-wide text-brand-ink uppercase"
    >
      <Sparkles class="h-3.5 w-3.5" />{m.briefing_feature_of({ n: index + 1, total })}
      <span class="chip ml-auto bg-surface/70 font-medium tracking-normal text-muted normal-case">
        <Clock class="h-3 w-3" />{m.plan_estimate({ minutes })}
      </span>
    </div>
    <h2 class="relative mt-2 text-2xl font-bold tracking-tight">{feature.title || '—'}</h2>
    {#if feature.clickupTaskIds.length}
      <div class="relative mt-3 flex flex-wrap gap-1.5">
        {#each feature.clickupTaskIds as t (t)}
          <span class="chip bg-surface/80 text-muted ring-1 ring-border"><Tag class="h-3 w-3" />{t}</span>
        {/each}
      </div>
    {/if}
  </header>

  <div class="grid gap-5 px-6 pb-6 text-sm leading-relaxed md:grid-cols-2">
    <section class="md:col-span-2">
      <h3 class="mb-1 text-xs font-semibold tracking-wide text-faint uppercase">
        {m.briefing_what_it_does()}
      </h3>
      <p class="text-base">{feature.description}</p>
    </section>

    {#if list(feature.whatChanged).length}
      <section>
        <h3 class="mb-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
          {m.briefing_what_changed()}
        </h3>
        <ul class="space-y-1">
          {#each list(feature.whatChanged) as w, i (i)}
            <li class="flex gap-2">
              <span class="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-2"></span>{w}
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section>
      <h3 class="mb-1.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
        <FlaskConical class="h-3.5 w-3.5" />{m.briefing_how()}
      </h3>
      {#if feature.howWeTest}<p class="mb-2">{feature.howWeTest}</p>{/if}
      <ol class="space-y-1.5">
        {#each scenarios as s, i (s.id)}
          <li class="flex items-center gap-2">
            <span
              class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-muted"
            >
              {i + 1}
            </span>
            <span class="min-w-0 flex-1 truncate">{s.title || '—'}</span>
            <RiskBadge risk={s.risk} />
          </li>
        {/each}
      </ol>
      {#if needsApproval}
        <p class="mt-2 flex items-center gap-1.5 text-xs text-muted">
          <ShieldAlert class="h-3.5 w-3.5 text-warn" />{m.briefing_approval_note()}
        </p>
      {/if}
    </section>

    <section class="rounded-2xl border border-brand/25 bg-brand-soft/60 p-4 md:col-span-2">
      <h3 class="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-brand-ink uppercase">
        <ListChecks class="h-3.5 w-3.5" />{m.briefing_confirm()}
      </h3>
      <ul class="grid gap-1.5 sm:grid-cols-2">
        {#each list(feature.reviewerChecklist) as c, i (i)}
          <li class="flex gap-2">
            <span class="mt-0.5 h-4 w-4 shrink-0 rounded-md border-2 border-brand/50 bg-surface"></span>{c}
          </li>
        {/each}
      </ul>
    </section>

    {#if list(feature.outOfScope).length}
      <section class="md:col-span-2">
        <h3 class="mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
          <Ban class="h-3.5 w-3.5" />{m.briefing_not_covered()}
        </h3>
        <p class="text-muted">{list(feature.outOfScope).join(' · ')}</p>
      </section>
    {/if}
  </div>

  {#if actions}
    <footer class="flex flex-wrap items-center gap-2 border-t border-border bg-surface-2 px-6 py-4">
      {@render actions()}
    </footer>
  {:else}
    <footer class="flex items-center gap-2 border-t border-border bg-surface-2 px-6 py-3 text-xs text-muted">
      <Info class="h-3.5 w-3.5" />{m.briefing_preview_note()}
      <span class="ml-auto flex gap-2">
        <span class="btn-ghost pointer-events-none h-8 text-xs opacity-70">{m.briefing_skip()}</span>
        <span class="btn-primary pointer-events-none h-8 text-xs">
          {m.briefing_start()} <span class="kbd border-white/40 bg-white/20 text-white">↵</span>
        </span>
      </span>
    </footer>
  {/if}
</article>
