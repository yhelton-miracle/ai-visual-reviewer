<script lang="ts">
  import { onMount } from 'svelte';
  import { AlertDialog } from 'bits-ui';
  import {
    ArrowLeft,
    GitPullRequest,
    Send,
    Bot,
    ThumbsUp,
    Wrench,
    SkipForward,
    RotateCcw,
    Tag,
    Plus,
    X,
    ExternalLink,
    RefreshCw,
    PartyPopper,
    Pencil,
    CircleAlert,
    Play,
    MessageSquareText,
    Loader,
  } from '@lucide/svelte';
  import {
    reviewResult,
    type ChecklistItem,
    type DeliveryView,
    type Destinations,
    type DestinationToggles,
    type FeatureOutcome,
    type FeatureView,
    type FeedbackPatch,
    type FeedbackView,
    type ReviewPreview,
    type ReviewState,
    type SubmitIssue,
  } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import VerdictBadge from '#lib/components/report/VerdictBadge.svelte';
  import ChecklistToggles from '#lib/components/guided/ChecklistToggles.svelte';
  import FeedbackItem from '#lib/components/guided/FeedbackItem.svelte';
  import DestinationsPanel from '#lib/components/review/DestinationsPanel.svelte';
  import PreviewTabs from '#lib/components/review/PreviewTabs.svelte';
  import { createRunStore, type TokenResponse } from '#lib/run/runStore.svelte.ts';
  import {
    api,
    OUTCOME_CLASS,
    outcomeLabel,
    parseTaskId,
    SEVERITY_CLASS,
    severityLabel,
  } from '#lib/review/labels.ts';
  import { relativeTime } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const runId = $derived(data.report.run.id);
  const canEdit = $derived(data.role === 'reviewer');

  // Local, editable copies (written through to the API, kept in sync by the WebSocket).
  let features = $state<FeatureView[]>([]);
  let feedback = $state<FeedbackView[]>([]);
  let review = $state<ReviewState>({ submission: null, deliveries: [], feedback: [] });
  $effect.pre(() => {
    features = [...data.report.features].sort((a, b) => a.ord - b.ord);
    feedback = data.review.feedback;
    review = data.review;
  });

  let editing = $state(false);
  const submitted = $derived(!!review.submission);
  const readOnly = $derived(!canEdit || (submitted && !editing));
  let overall = $state('');
  let toggles = $state<DestinationToggles>({ github: true, clickup: true, slack: true });
  let destinations = $state<Destinations | null>(null);
  let preview = $state<ReviewPreview | null>(null);
  let issues = $state<SubmitIssue[]>([]);
  let confirmOpen = $state(false);
  let submitting = $state(false);
  let celebrate = $state(false);
  let error = $state<string | null>(null);

  // ── derived numbers ──
  const tested = (f: FeatureView) => ['testing', 'reviewing', 'done'].includes(f.status);
  const outcomeOf = (f: FeatureView): FeatureOutcome =>
    tested(f) ? (f.outcome ?? 'not_tested') : 'not_tested';
  const totals = $derived({
    accepted: features.filter((f) => outcomeOf(f) === 'accepted').length,
    changes: features.filter((f) => outcomeOf(f) === 'changes_requested').length,
    notTested: features.filter((f) => outcomeOf(f) === 'not_tested').length,
  });
  const active = $derived(feedback.filter((f) => f.state === 'accepted'));
  const drafts = $derived(feedback.filter((f) => f.state === 'draft'));
  const bySeverity = $derived({
    blocker: active.filter((f) => f.severity === 'blocker').length,
    major: active.filter((f) => f.severity === 'major').length,
    minor: active.filter((f) => f.severity === 'minor').length,
  });
  const result = $derived(reviewResult(features.map((f) => ({ outcome: outcomeOf(f) }))));
  const featureIds = $derived(new Set(features.map((f) => f.id)));
  const itemsFor = (id: string) => feedback.filter((f) => f.featureId === id && f.state !== 'dismissed');
  const general = $derived(
    feedback.filter((f) => (!f.featureId || !featureIds.has(f.featureId)) && f.state !== 'dismissed'),
  );
  const latestFor = (id: string) => {
    const list = data.report.scenarios.filter((s) => s.featureId === id);
    const max = Math.max(0, ...list.map((s) => s.attempt));
    return list.filter((s) => s.attempt === max);
  };
  const selected = $derived(
    (['github', 'clickup', 'slack'] as const).filter((k) => toggles[k] && destinations?.[k].available),
  );

  // ── live updates over the run WebSocket (delivery.updated, feedback.updated) ──
  const store = $derived.by(() => {
    const id = runId;
    return createRunStore(id, async (): Promise<TokenResponse> => {
      const res = await fetch(`/api/runs/${id}/token`, { method: 'POST' });
      if (!res.ok) throw res;
      return (await res.json()) as TokenResponse;
    });
  });
  $effect(() => {
    const st = store;
    st.start();
    return () => st.stop();
  });
  $effect(() => {
    for (const d of store.state.deliveries) upsertDelivery(d);
  });
  function upsertDelivery(d: DeliveryView) {
    if (review.submission && d.submissionId !== review.submission.id) return;
    const i = review.deliveries.findIndex((x) => x.id === d.id);
    if (i >= 0) review.deliveries[i] = d;
    else review.deliveries.push(d);
  }
  // Fallback poll while anything is still sending (e.g. the socket is down).
  $effect(() => {
    if (!review.deliveries.some((d) => d.status === 'pending')) return;
    const t = setInterval(async () => {
      const s = await api<ReviewState>(`/api/runs/${runId}/review`).catch(() => null);
      if (s) review = { ...review, deliveries: s.deliveries };
    }, 2500);
    return () => clearInterval(t);
  });

  onMount(() => {
    overall = data.review.submission?.overallComment ?? '';
    void api<Destinations>(`/api/runs/${runId}/review/destinations`)
      .then((d) => {
        destinations = d;
        toggles = { github: d.github.enabled, clickup: d.clickup.enabled, slack: d.slack.enabled };
      })
      .catch((e: unknown) => (error = e instanceof Error ? e.message : String(e)));
  });

  // Debounced preview refresh whenever the content changes.
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    void JSON.stringify([
      overall,
      features.map((f) => [f.outcome, f.checklist, f.clickupTaskIds]),
      feedback.map((f) => [f.state, f.body, f.kind, f.severity, f.screenshotKey]),
    ]);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      const p = await api<ReviewPreview>(`/api/runs/${runId}/review/preview`, 'POST', {
        overallComment: overall,
      }).catch(() => null);
      if (p) {
        preview = p;
        issues = p.issues;
      }
    }, 450);
    return () => clearTimeout(previewTimer);
  });

  // ── mutations ──
  async function patchFeature(
    f: FeatureView,
    body: { outcome?: FeatureOutcome | null; checklist?: ChecklistItem[]; clickupTaskIds?: string[] },
  ) {
    const i = features.findIndex((x) => x.id === f.id);
    const prev = features[i];
    if (i >= 0 && prev) features[i] = { ...prev, ...body } as FeatureView;
    try {
      const next = await api<FeatureView>(`/api/runs/${runId}/features/${f.id}`, 'PATCH', body);
      if (i >= 0) features[i] = next;
    } catch (e) {
      if (i >= 0 && prev) features[i] = prev;
      error = e instanceof Error ? e.message : String(e);
    }
  }
  async function patchFeedback(id: string, patch: FeedbackPatch) {
    try {
      const next = await api<FeedbackView>(`/api/runs/${runId}/feedback/${id}`, 'PATCH', patch);
      feedback = feedback.map((f) => (f.id === id ? next : f));
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  async function deleteFeedback(id: string) {
    await api(`/api/runs/${runId}/feedback/${id}`, 'DELETE').catch((e: unknown) => (error = String(e)));
    feedback = feedback.filter((f) => f.id !== id);
  }
  async function dismissRemaining() {
    await api(`/api/runs/${runId}/feedback/dismiss-drafts`, 'POST');
    feedback = feedback.map((f) => (f.state === 'draft' ? { ...f, state: 'dismissed' } : f));
  }
  let taskInput = $state<Record<string, string>>({});
  function addTask(f: FeatureView) {
    const id = parseTaskId(taskInput[f.id] ?? '');
    if (!id) return;
    taskInput[f.id] = '';
    void patchFeature(f, { clickupTaskIds: [...new Set([...f.clickupTaskIds, id])] });
  }
  async function resume(f: FeatureView) {
    try {
      await api(`/api/runs/${runId}/resume`, 'POST', { featureId: f.id });
      location.href = `/runs/${runId}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  async function submit() {
    submitting = true;
    error = null;
    try {
      const first = !review.submission;
      review = await api<ReviewState>(`/api/runs/${runId}/submit`, 'POST', {
        overallComment: overall || null,
        destinations: toggles,
      });
      feedback = review.feedback;
      editing = false;
      confirmOpen = false;
      if (first) {
        celebrate = true;
        setTimeout(() => (celebrate = false), 2600);
      }
    } catch (e) {
      const d = (e as { data?: { issues?: SubmitIssue[] } }).data;
      if (d?.issues) issues = d.issues;
      error = e instanceof Error ? e.message : String(e);
      confirmOpen = false;
    } finally {
      submitting = false;
    }
  }
  async function retry(d: DeliveryView) {
    const next = await api<DeliveryView>(`/api/runs/${runId}/deliveries/${d.id}/retry`, 'POST').catch(
      (e: unknown) => {
        error = String(e);
        return null;
      },
    );
    if (next) upsertDelivery(next);
  }

  const DELIVERY_NAME = { github: 'GitHub', clickup: 'ClickUp', slack: 'Slack' } as const;
  const deliveryLabel = (d: DeliveryView) =>
    d.target === 'clickup'
      ? `#${d.targetRef.split('|')[0]}`
      : d.target === 'github'
        ? d.targetRef.replace('pr#', 'PR #').replace('commit:', 'commit ').slice(0, 20)
        : d.targetRef;
  const statusText = (s: DeliveryView['status']) =>
    ({
      pending: m.review_delivery_pending,
      sent: m.review_delivery_sent,
      failed: m.review_delivery_failed,
      skipped: m.review_delivery_skipped,
    })[s]();
  const RESULT = $derived(
    {
      approved: { label: m.result_approved(), cls: 'bg-pass text-white', Icon: ThumbsUp },
      changes_requested: { label: m.outcome_changes_requested(), cls: 'bg-fail text-white', Icon: Wrench },
      not_tested: { label: m.result_nothing(), cls: 'bg-surface-3 text-muted', Icon: SkipForward },
    }[result],
  );
  const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
    dx: `${Math.cos((i / 28) * Math.PI * 2) * (120 + (i % 5) * 30)}px`,
    dy: `${Math.sin((i / 28) * Math.PI * 2) * (90 + (i % 4) * 30) - 60}px`,
    rot: `${(i * 47) % 360}deg`,
    color: ['var(--brand)', 'var(--brand-2)', 'var(--pass)', 'var(--warn)', 'var(--info)'][i % 5],
  }));
</script>

<svelte:head><title>{m.review_title()} · {data.report.run.repo}</title></svelte:head>

<div class="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
  <!-- header -->
  <div class="flex flex-wrap items-center gap-3">
    <a href="/runs/{runId}/report" class="btn-ghost h-8 px-2" aria-label={m.live_back()}>
      <ArrowLeft class="h-4 w-4" />
    </a>
    <div class="min-w-0">
      <h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
        <span class="gradient-text">{m.review_title()}</span>
        <span class={['chip text-xs', RESULT.cls]} data-testid="review-result">
          <RESULT.Icon class="h-3.5 w-3.5" />{RESULT.label}
        </span>
      </h1>
      <p class="truncate text-xs text-muted">
        {data.report.run.repo}
        {#if data.report.run.prNumber}· <GitPullRequest class="inline h-3 w-3" /> #{data.report.run
            .prNumber}{/if}
        {#if data.report.prTitle}· {data.report.prTitle}{/if}
        · {data.report.run.branch} · <code class="font-mono">{data.report.run.headSha.slice(0, 7)}</code>
      </p>
    </div>
    <div class="ml-auto hidden items-center gap-2 md:flex">
      <span class="rounded-2xl rounded-br-sm border border-border bg-surface px-3 py-1.5 text-sm shadow-soft">
        {submitted && !editing ? m.review_submitted() : m.review_subtitle()}
      </span>
      <Mascot
        size={42}
        mood={submitted && !editing ? 'done' : drafts.length || issues.length ? 'waiting' : 'idle'}
      />
    </div>
  </div>

  <!-- totals -->
  <div class="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
    <div class="card flex items-center gap-3 p-4">
      <span class="grid h-10 w-10 place-items-center rounded-xl bg-pass-soft text-pass">
        <ThumbsUp class="h-5 w-5" />
      </span>
      <div>
        <div class="text-2xl font-bold tabular-nums" data-testid="total-accepted">{totals.accepted}</div>
        <div class="text-xs text-muted">{m.review_totals_accepted()}</div>
      </div>
    </div>
    <div class="card flex items-center gap-3 p-4">
      <span class="grid h-10 w-10 place-items-center rounded-xl bg-fail-soft text-fail">
        <Wrench class="h-5 w-5" />
      </span>
      <div>
        <div class="text-2xl font-bold tabular-nums" data-testid="total-changes">{totals.changes}</div>
        <div class="text-xs text-muted">{m.review_totals_changes()}</div>
      </div>
    </div>
    <div class="card flex items-center gap-3 p-4">
      <span class="grid h-10 w-10 place-items-center rounded-xl bg-surface-3 text-muted">
        <SkipForward class="h-5 w-5" />
      </span>
      <div>
        <div class="text-2xl font-bold tabular-nums">{totals.notTested}</div>
        <div class="text-xs text-muted">{m.review_totals_not_tested()}</div>
      </div>
    </div>
    <div class="card flex flex-col justify-center gap-1.5 p-4">
      <div class="flex items-center gap-1.5 text-xs text-muted">
        <MessageSquareText class="h-3.5 w-3.5" />{active.length}
      </div>
      <div class="flex flex-wrap gap-1">
        {#each ['blocker', 'major', 'minor'] as const as sv (sv)}
          <span class={['chip text-[11px]', bySeverity[sv] ? SEVERITY_CLASS[sv] : 'bg-surface-3 text-faint']}>
            {bySeverity[sv]}
            {severityLabel(sv)}
          </span>
        {/each}
      </div>
    </div>
  </div>

  {#if error}
    <div
      class="animate-slide-up mt-4 flex items-center gap-2 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail"
      role="alert"
    >
      <CircleAlert class="h-4 w-4" />{error}
      <button type="button" class="ml-auto" onclick={() => (error = null)} aria-label={m.close()}>
        <X class="h-4 w-4" />
      </button>
    </div>
  {/if}

  <!-- submitted summary -->
  {#if submitted && review.submission}
    <section class="card relative mt-5 overflow-hidden p-5" data-testid="submitted">
      <div
        class="pointer-events-none absolute inset-0"
        style="background: radial-gradient(100% 140% at 100% 0%, var(--pass-soft), transparent 60%)"
      ></div>
      <div class="relative flex flex-wrap items-center gap-3">
        <span class="grid h-10 w-10 place-items-center rounded-xl bg-pass text-white">
          <PartyPopper class="h-5 w-5" />
        </span>
        <div>
          <h2 class="text-base font-bold">{m.review_submitted()}</h2>
          <p class="text-xs text-muted">
            {m.review_submitted_by({
              version: review.submission.version,
              who: review.submission.submittedBy,
              when: relativeTime(review.submission.submittedAt),
            })}
          </p>
        </div>
        {#if canEdit && !editing}
          <button
            type="button"
            class="btn-soft ml-auto h-9 text-sm"
            onclick={() => (editing = true)}
            data-testid="edit-resubmit"
          >
            <Pencil class="h-4 w-4" />{m.review_resubmit()}
          </button>
        {/if}
      </div>
      {#if !review.deliveries.length}<p class="relative mt-3 text-sm text-muted">
          {m.review_submit_none()}
        </p>{/if}
      <ul class="relative mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="deliveries">
        {#each review.deliveries as d (d.id)}
          <li
            class="flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2"
            data-testid="delivery"
            data-target={d.target}
            data-status={d.status}
          >
            <span
              class={[
                'h-2.5 w-2.5 shrink-0 rounded-full',
                d.status === 'sent'
                  ? 'bg-pass'
                  : d.status === 'failed'
                    ? 'bg-fail'
                    : d.status === 'skipped'
                      ? 'bg-surface-3'
                      : 'animate-pulse bg-warn',
              ]}
            ></span>
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-semibold">
                {DELIVERY_NAME[d.target]} <span class="font-normal text-muted">{deliveryLabel(d)}</span>
              </div>
              <div
                class={['truncate text-xs', d.status === 'failed' ? 'text-fail' : 'text-muted']}
                title={d.lastError ?? ''}
              >
                {#if d.status === 'pending'}<Loader class="inline h-3 w-3 animate-spin" />{/if}
                {statusText(d.status)}{#if d.lastError}
                  · {d.lastError}{/if}
              </div>
            </div>
            {#if d.externalUrl}
              <a
                href={d.externalUrl}
                target="_blank"
                rel="noreferrer"
                class="btn-icon h-7 w-7"
                title={m.review_open_link()}
              >
                <ExternalLink class="h-3.5 w-3.5" />
              </a>
            {/if}
            {#if d.status === 'failed' && canEdit}
              <button
                type="button"
                class="btn-soft h-7 px-2 text-xs"
                onclick={() => retry(d)}
                data-testid="retry"
              >
                <RefreshCw class="h-3 w-3" />{m.review_retry()}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if editing && review.submission}
    <div
      class="animate-slide-up mt-4 flex flex-wrap items-center gap-2 rounded-xl bg-info-soft px-3 py-2 text-sm text-info"
    >
      <Pencil class="h-4 w-4" />{m.review_editing_banner({ version: review.submission.version })}
      <button type="button" class="btn-ghost ml-auto h-7 text-xs" onclick={() => (editing = false)}>
        {m.review_cancel_edit()}
      </button>
    </div>
  {/if}

  <div class="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
    <!-- features -->
    <div class="min-w-0 space-y-4">
      {#if drafts.length && !readOnly}
        <div
          class="card flex flex-wrap items-center gap-3 border-brand/30 bg-brand-soft/50 px-4 py-3 text-sm"
          data-testid="drafts-banner"
        >
          <Bot class="h-5 w-5 text-brand" />
          <span class="font-medium">{m.review_pending_ai({ count: drafts.length })}</span>
          <button
            type="button"
            class="btn-ghost ml-auto h-8 text-xs"
            onclick={dismissRemaining}
            data-testid="dismiss-remaining"
          >
            {m.review_dismiss_remaining()}
          </button>
        </div>
      {/if}

      {#each features as f, idx (f.id)}
        <section class="card overflow-hidden" id="feature-{f.id}" data-testid="review-feature">
          <header class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
            <span
              class="grid h-6 w-6 place-items-center rounded-full bg-surface-3 text-xs font-bold text-muted"
            >
              {idx + 1}
            </span>
            <h2 class="min-w-0 flex-1 truncate font-semibold">{f.title}</h2>
            {#if f.attempts > 1}<span class="chip bg-surface-3 text-[11px] text-muted">
                <RotateCcw class="h-3 w-3" />{f.attempts}
              </span>{/if}
            <span class="flex gap-1">
              {#each tested(f) ? latestFor(f.id) : [] as sc (sc.id)}<VerdictBadge
                  verdict={sc.aiVerdict?.verdict ?? null}
                />{/each}
            </span>
          </header>
          <div class="space-y-4 p-4">
            {#if !tested(f)}
              <div
                class="flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted"
              >
                <SkipForward class="h-4 w-4" />
                {f.skipReason ? m.review_skip_reason({ reason: f.skipReason }) : outcomeLabel('not_tested')}
                {#if canEdit && data.report.run.status === 'awaiting_review' && f.status === 'not_tested'}
                  <button type="button" class="btn-soft ml-auto h-8 text-xs" onclick={() => resume(f)}>
                    <Play class="h-3.5 w-3.5" />{m.review_resume()}
                  </button>
                {/if}
              </div>
            {:else}
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-semibold tracking-wide text-faint uppercase">
                  {m.result_outcome()}
                </span>
                {#each ['accepted', 'changes_requested'] as const as o (o)}
                  <button
                    type="button"
                    disabled={readOnly}
                    class={[
                      'chip px-3 py-1 text-xs ring-1 transition',
                      outcomeOf(f) === o
                        ? `${OUTCOME_CLASS[o]} ring-current`
                        : 'bg-surface text-muted ring-border',
                    ]}
                    aria-pressed={outcomeOf(f) === o}
                    onclick={() => patchFeature(f, { outcome: o })}
                    data-testid="review-outcome-{o}"
                  >
                    {#if o === 'accepted'}<ThumbsUp class="h-3 w-3" />{:else}<Wrench
                        class="h-3 w-3"
                      />{/if}{outcomeLabel(o)}
                  </button>
                {/each}
                {#if !f.outcome}<span class="text-xs text-fail">{m.result_need_outcome()}</span>{/if}
              </div>
              {#if f.checklist.length}
                <ChecklistToggles
                  items={f.checklist}
                  editable={!readOnly}
                  onchange={(items) => patchFeature(f, { checklist: items })}
                />
              {/if}
            {/if}

            {#if itemsFor(f.id).length}
              <ul class="space-y-2">
                {#each itemsFor(f.id) as fb (fb.id)}
                  <FeedbackItem
                    feedback={fb}
                    editable={!readOnly}
                    onpatch={(p) => patchFeedback(fb.id, p)}
                    ondelete={() => deleteFeedback(fb.id)}
                  />
                {/each}
              </ul>
            {:else}
              <p class="text-sm text-faint">{m.review_no_items()}</p>
            {/if}

            {#if !readOnly || f.clickupTaskIds.length}<div
                class="flex flex-wrap items-center gap-1.5 border-t border-border pt-3"
              >
                <Tag class="h-3.5 w-3.5 text-faint" />
                {#each f.clickupTaskIds as t (t)}
                  <span class="chip bg-surface-3 font-mono text-[11px]">
                    {t}
                    {#if !readOnly}
                      <button
                        type="button"
                        aria-label="remove {t}"
                        onclick={() =>
                          patchFeature(f, { clickupTaskIds: f.clickupTaskIds.filter((x) => x !== t) })}
                      >
                        <X class="h-3 w-3" />
                      </button>
                    {/if}
                  </span>
                {/each}
                {#if !readOnly}
                  <form
                    class="flex items-center gap-1"
                    onsubmit={(e) => {
                      e.preventDefault();
                      addTask(f);
                    }}
                  >
                    <input
                      class="input h-7 w-48 py-0 text-xs"
                      placeholder={m.review_add_task()}
                      bind:value={taskInput[f.id]}
                    />
                    <button type="submit" class="btn-icon h-7 w-7" aria-label={m.review_add_task()}>
                      <Plus class="h-3.5 w-3.5" />
                    </button>
                  </form>
                {/if}
              </div>{/if}
          </div>
        </section>
      {/each}

      {#if general.length}
        <section class="card p-4">
          <h2 class="mb-3 font-semibold">{m.review_general()}</h2>
          <ul class="space-y-2">
            {#each general as fb (fb.id)}
              <FeedbackItem
                feedback={fb}
                editable={!readOnly}
                onpatch={(p) => patchFeedback(fb.id, p)}
                ondelete={() => deleteFeedback(fb.id)}
              />
            {/each}
          </ul>
        </section>
      {/if}
    </div>

    <!-- submit rail -->
    <aside
      class="space-y-4 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100dvh-5.5rem)] lg:overflow-y-auto lg:pb-4"
    >
      <section class="card p-4">
        <label for="overall" class="mb-2 block text-xs font-semibold tracking-wide text-faint uppercase">
          {m.review_overall()}
        </label>
        <textarea
          id="overall"
          class="input min-h-24 w-full py-2"
          rows="3"
          placeholder={m.review_overall_placeholder()}
          bind:value={overall}
          disabled={readOnly}
          data-testid="overall"></textarea>
      </section>

      <DestinationsPanel {destinations} bind:toggles disabled={readOnly} />

      {#if !readOnly}
        {#if issues.length}
          <section class="card border-warn/40 p-4" data-testid="issues">
            <h2
              class="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-faint uppercase"
            >
              <CircleAlert class="h-3.5 w-3.5 text-warn" />{m.review_issues()}
            </h2>
            <ul class="space-y-1 text-sm">
              {#each issues as i (i.code + (i.featureId ?? ''))}
                <li>
                  {#if i.featureId}<a class="hover:underline" href="#feature-{i.featureId}">
                      {i.message}
                    </a>{:else}{i.message}{/if}
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        <button
          type="button"
          class="btn-primary h-12 w-full text-base shadow-glow"
          disabled={issues.length > 0 || submitting}
          onclick={() => (confirmOpen = true)}
          data-testid="submit"
        >
          <Send class="h-5 w-5" />{editing ? m.review_resubmit() : m.review_submit()}
        </button>
      {/if}

      <PreviewTabs {preview} />
    </aside>
  </div>
</div>

<AlertDialog.Root bind:open={confirmOpen}>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.45)] backdrop-blur-sm" />
    <AlertDialog.Content
      class="card fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-5 shadow-lift"
      data-testid="submit-confirm"
    >
      <AlertDialog.Title class="text-lg font-bold">{m.review_submit_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description class="mt-1 text-sm text-muted">
        {selected.length ? m.review_submit_confirm_body() : m.review_submit_none()}
      </AlertDialog.Description>
      {#if selected.length && destinations}
        <ul class="mt-3 space-y-1.5">
          {#each selected as k (k)}
            <li class="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5 text-sm">
              <strong>{DELIVERY_NAME[k]}</strong><span class="truncate text-muted">
                {destinations[k].label}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="mt-5 flex justify-end gap-2">
        <AlertDialog.Cancel class="btn-ghost h-9 text-sm">{m.ctl_cancel()}</AlertDialog.Cancel>
        <AlertDialog.Action
          class="btn-primary h-9 text-sm"
          disabled={submitting}
          onclick={submit}
          data-testid="submit-go"
        >
          <Send class="h-4 w-4" />{editing ? m.review_resubmit() : m.review_submit()}
        </AlertDialog.Action>
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>

{#if celebrate}
  <div class="pointer-events-none fixed inset-0 z-[80] grid place-items-center" aria-hidden="true">
    <div class="relative">
      {#each CONFETTI as c, i (i)}
        <span
          class="animate-confetti absolute top-0 left-0 h-2.5 w-1.5 rounded-sm"
          style="--dx:{c.dx};--dy:{c.dy};--rot:{c.rot};background:{c.color}"
        ></span>
      {/each}
      <div class="animate-pop"><Mascot size={96} mood="done" /></div>
    </div>
  </div>
{/if}
