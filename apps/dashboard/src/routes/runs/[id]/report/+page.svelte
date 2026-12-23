<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import {
    ArrowLeft,
    Radio,
    ClipboardCheck,
    Clock,
    CircleDollarSign,
    Cpu,
    ListChecks,
    Sparkles,
    GitPullRequest,
    Keyboard,
  } from '@lucide/svelte';
  import { latestAttempts, type HumanVerdict, type ReportScenario } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import ScenarioReport from '#lib/components/report/ScenarioReport.svelte';
  import SpecsPanel from '#lib/components/report/SpecsPanel.svelte';
  import { compact, duration, money } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const r = $derived(data.report);
  const canEdit = $derived(data.role === 'reviewer');
  let filter: 'all' | 'problems' | 'unconfirmed' = $state('all');
  let toast: string | null = $state(null);
  let focusIdx = $state(0);

  const latest = $derived(latestAttempts(r.scenarios));
  const counts = $derived({
    pass: latest.filter((s) => s.aiVerdict?.verdict === 'pass').length,
    fail: latest.filter((s) => s.aiVerdict?.verdict === 'fail').length,
    blocked: latest.filter((s) => s.aiVerdict?.verdict === 'blocked').length,
    confirmed: latest.filter((s) => s.humanVerdict).length,
  });
  const progress = $derived(latest.length ? counts.confirmed / latest.length : 0);

  const keep = (s: ReportScenario) =>
    filter === 'all'
      ? true
      : filter === 'problems'
        ? (s.humanVerdict ?? s.aiVerdict?.verdict) !== 'pass'
        : !s.humanVerdict;
  const groups = $derived(
    [
      ...r.features.map((f) => ({
        id: f.id,
        title: f.title,
        items: r.scenarios.filter((s) => s.featureId === f.id && keep(s)),
      })),
      { id: 'none', title: '—', items: r.scenarios.filter((s) => !s.featureId && keep(s)) },
    ].filter((g) => g.items.length),
  );
  function stripClass(s: ReportScenario) {
    const v = s.humanVerdict ?? s.aiVerdict?.verdict;
    const c =
      v === 'pass' ? 'bg-pass' : v === 'fail' ? 'bg-fail' : v === 'blocked' ? 'bg-warn' : 'bg-surface-3';
    return !s.humanVerdict && v ? `${c} opacity-55` : c;
  }
  const flat = $derived(groups.flatMap((g) => g.items));

  async function verdict(s: ReportScenario, v: HumanVerdict | null, note: string | null) {
    const res = await fetch(`/api/runs/${r.run.id}/scenarios/${s.id}/verdict`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: v, note }),
    });
    if (res.ok) await invalidateAll();
  }
  async function acceptAi() {
    const res = await fetch(`/api/runs/${r.run.id}/verdicts/accept-ai-passed`, { method: 'POST' });
    if (res.ok) {
      const { updated } = (await res.json()) as { updated: number };
      toast = m.report_accept_ai_done({ count: updated });
      setTimeout(() => (toast = null), 3500);
      await invalidateAll();
    }
  }

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || (el && ['INPUT', 'TEXTAREA'].includes(el.tagName))) return;
    const k = e.key.toLowerCase();
    if (k === 'j' || k === 'k') {
      focusIdx = Math.max(0, Math.min(flat.length - 1, focusIdx + (k === 'j' ? 1 : -1)));
      document
        .getElementById(`scenario-${flat[focusIdx]?.id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if ((k === 'p' || k === 'f') && canEdit) {
      const cur = flat[focusIdx];
      if (cur) void verdict(cur, k === 'p' ? 'pass' : 'fail', cur.humanNote);
    }
  }
</script>

<svelte:window onkeydown={onKey} />
<svelte:head><title>{m.report_title()} · {r.run.repo}</title></svelte:head>

<div class="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
  <div class="flex flex-wrap items-center gap-3">
    <a href="/" class="btn-ghost h-8 px-2" aria-label={m.live_back()}><ArrowLeft class="h-4 w-4" /></a>
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-lg font-bold tracking-tight">
          <span class="gradient-text">{m.report_title()}</span>
        </h1>
        <span class="text-muted">·</span>
        <span class="truncate font-semibold">{r.run.repo}</span>
        {#if r.run.prNumber}<span class="chip bg-surface-3 text-muted">
            <GitPullRequest class="h-3 w-3" />#{r.run.prNumber}
          </span>{/if}
        <StatusBadge status={r.run.status} />
      </div>
      <p class="truncate text-xs text-muted">
        {r.prTitle ?? r.run.branch} · <code class="font-mono">{r.run.headSha.slice(0, 7)}</code>
      </p>
    </div>
    <div class="ml-auto flex gap-2">
      <a href="/runs/{r.run.id}" class="btn-soft h-8 text-xs">
        <Radio class="h-3.5 w-3.5" />{m.report_back_live()}
      </a>
      <a href="/runs/{r.run.id}/review" class="btn-primary h-8 text-xs">
        <ClipboardCheck class="h-3.5 w-3.5" />{m.report_go_review()}
      </a>
    </div>
  </div>

  {#if r.error}<div class="mt-3 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail">{r.error}</div>{/if}

  <!-- summary tiles -->
  <div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
    <div class="card flex items-center gap-4 p-4">
      <div class="relative h-16 w-16 shrink-0">
        <svg viewBox="0 0 36 36" class="h-16 w-16 -rotate-90">
          <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--surface-3)" stroke-width="3.2" />
          <circle
            cx="18"
            cy="18"
            r="15.9"
            fill="none"
            stroke="url(#g)"
            stroke-width="3.2"
            stroke-linecap="round"
            stroke-dasharray="{progress * 100} 100"
            pathLength="100"
          />
          <defs>
            <linearGradient id="g">
              <stop offset="0" stop-color="var(--brand)" /><stop offset="1" stop-color="var(--brand-2)" />
            </linearGradient>
          </defs>
        </svg>
        <div class="absolute inset-0 grid place-items-center">
          <Mascot size={30} mood={counts.fail || counts.blocked ? 'waiting' : 'done'} />
        </div>
      </div>
      <div class="min-w-0">
        <div class="text-xs font-semibold tracking-wide text-faint uppercase">{m.report_scenarios()}</div>
        <div class="mt-0.5 flex flex-wrap gap-1.5 text-xs">
          <span class="chip bg-pass-soft text-pass">{counts.pass} {m.verdict_pass()}</span>
          <span class="chip bg-fail-soft text-fail">{counts.fail} {m.verdict_fail()}</span>
          {#if counts.blocked}<span class="chip bg-warn-soft">
              {counts.blocked}
              {m.verdict_blocked()}
            </span>{/if}
        </div>
        <div class="mt-1 text-sm font-medium" data-testid="confirmed">
          {m.report_confirmed({ done: counts.confirmed, total: latest.length })}
        </div>
      </div>
    </div>
    <div class="card p-4">
      <div class="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
        <Clock class="h-3.5 w-3.5" />{m.report_duration()}
      </div>
      <div class="mt-1 text-2xl font-bold tabular-nums">{duration(r.run.startedAt, r.run.finishedAt)}</div>
    </div>
    <div class="card p-4">
      <div class="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
        <CircleDollarSign class="h-3.5 w-3.5" />{m.report_cost()}
      </div>
      <div class="mt-1 text-2xl font-bold tabular-nums">{money(r.run.costUsd)}</div>
    </div>
    <div class="card p-4">
      <div class="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
        <Cpu class="h-3.5 w-3.5" />{m.report_tokens()}
      </div>
      <div class="mt-1 text-2xl font-bold tabular-nums">
        {compact(r.tokensIn)} <span class="text-sm font-medium text-muted">/ {compact(r.tokensOut)}</span>
      </div>
    </div>
  </div>

  <!-- verdict strip: one segment per scenario, click to jump -->
  {#if latest.length}
    <div class="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full" data-testid="verdict-strip">
      {#each [...latest].sort((a, b) => a.ord - b.ord) as s (s.id)}
        <a
          href="#scenario-{s.id}"
          title={s.title}
          class={['flex-1 transition hover:opacity-80', stripClass(s)]}
          aria-label={s.title}
        ></a>
      {/each}
    </div>
  {/if}

  <SpecsPanel
    runId={r.run.id}
    initial={data.specs}
    {canEdit}
    finished={r.run.status === 'awaiting_review' || r.run.status === 'completed'}
  />

  <!-- toolbar -->
  <div class="mt-4 flex flex-wrap items-center gap-2">
    <div class="flex rounded-xl border border-border bg-surface p-0.5" role="tablist">
      {#each [['all', m.report_filter_all()], ['problems', m.report_filter_problems()], ['unconfirmed', m.report_filter_unconfirmed()]] as [k, label] (k)}
        <button
          type="button"
          role="tab"
          aria-selected={filter === k}
          class={[
            'h-8 rounded-lg px-3 text-sm font-medium transition',
            filter === k ? 'bg-brand-soft text-brand-ink' : 'text-muted hover:text-text',
          ]}
          onclick={() => (filter = k as typeof filter)}
        >
          {label}
        </button>
      {/each}
    </div>
    {#if canEdit && counts.pass > 0}
      <button type="button" class="btn-soft h-9" onclick={acceptAi} data-testid="accept-ai">
        <Sparkles class="h-4 w-4 text-brand" />{m.report_accept_ai()}
      </button>
    {/if}
    <span class="ml-auto hidden items-center gap-1.5 text-xs text-faint lg:flex">
      <Keyboard class="h-3.5 w-3.5" />{m.report_shortcuts()}
    </span>
  </div>

  {#if !flat.length}
    <div class="card mt-6 flex flex-col items-center gap-3 px-6 py-14 text-center">
      <Mascot size={64} mood="idle" />
      <p class="text-sm text-muted">{m.report_empty()}</p>
    </div>
  {/if}

  {#each groups as g (g.id)}
    <section class="mt-6 scroll-mt-20" id="feature-{g.id}">
      <h2 class="mb-2 flex items-center gap-2 text-sm font-semibold">
        <ListChecks class="h-4 w-4 text-brand" />{g.title}
      </h2>
      <div class="flex flex-col gap-3">
        {#each g.items as s (s.id)}
          <ScenarioReport
            scenario={s}
            {canEdit}
            focused={flat[focusIdx]?.id === s.id}
            onverdict={(v, n) => verdict(s, v, n)}
          />
        {/each}
      </div>
    </section>
  {/each}

  {#if toast}<div
      class="animate-slide-up fixed top-20 right-4 z-50 rounded-xl bg-pass px-3 py-2 text-sm text-white shadow-lift"
      role="status"
    >
      {toast}
    </div>{/if}
</div>
