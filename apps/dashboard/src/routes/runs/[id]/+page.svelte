<script lang="ts">
  import { onMount } from 'svelte';
  import { Tabs } from 'bits-ui';
  import {
    ArrowLeft,
    Eye,
    CircleDollarSign,
    Wifi,
    WifiOff,
    Maximize2,
    Minimize2,
    Bell,
    Play,
    Pause,
    StepForward,
    Hand,
    Check,
    X,
    Square,
    Keyboard,
    Lock,
    GitPullRequest,
    MessageSquarePlus,
    ListChecks,
    ChevronDown,
    ClipboardCheck,
  } from '@lucide/svelte';
  import { Dialog } from 'bits-ui';
  import type { ChecklistItem, FeatureOutcome, FeedbackPatch, FeedbackView } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot, { type Mood } from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import LiveCanvas from '#lib/components/live/LiveCanvas.svelte';
  import ControlBar from '#lib/components/live/ControlBar.svelte';
  import PendingCard from '#lib/components/live/PendingCard.svelte';
  import ScenarioList from '#lib/components/live/ScenarioList.svelte';
  import AgentFeed from '#lib/components/live/AgentFeed.svelte';
  import Timeline from '#lib/components/live/Timeline.svelte';
  import LogsPanel from '#lib/components/live/LogsPanel.svelte';
  import InstructBox from '#lib/components/live/InstructBox.svelte';
  import QuestionDialog from '#lib/components/live/QuestionDialog.svelte';
  import FeatureStepper from '#lib/components/guided/FeatureStepper.svelte';
  import BriefingOverlay from '#lib/components/guided/BriefingOverlay.svelte';
  import FeatureResultCard from '#lib/components/guided/FeatureResultCard.svelte';
  import ChecklistToggles from '#lib/components/guided/ChecklistToggles.svelte';
  import FeedbackItem from '#lib/components/guided/FeedbackItem.svelte';
  import CommentDrawer, { type CommentPrefill } from '#lib/components/guided/CommentDrawer.svelte';
  import { api, outcomeLabel, OUTCOME_CLASS } from '#lib/review/labels.ts';
  import { createRunStore, type TokenResponse } from '#lib/run/runStore.svelte.ts';
  import { commands } from '#lib/ui/commands.svelte.ts';
  import { askNotificationPermission, needAttention } from '#lib/ui/attention.ts';
  import { money } from '#lib/ui/format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  // The store lives for the page; it is recreated if the user navigates to another run.
  const store = $derived.by(() => {
    const id = data.run.id;
    return createRunStore(id, async (): Promise<TokenResponse> => {
      const res = await fetch(`/api/runs/${id}/token`, { method: 'POST' });
      if (!res.ok) throw res;
      return (await res.json()) as TokenResponse;
    });
  });
  $effect(() => {
    const st = store;
    st.start();
    const online = () => st.reconnect();
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('online', online);
      st.stop();
    };
  });

  const s = $derived(store.state);
  $effect(() => {
    store.setFeedback(data.feedback);
  });
  let focus = $state(false);

  // ── guided review (§5.21–5.23) ──
  const sortedFeatures = $derived([...s.features].sort((a, b) => a.ord - b.ord));
  const currentFeature = $derived(s.features.find((f) => f.id === s.currentFeatureId) ?? null);
  const featureFeedback = (id: string | null) =>
    s.feedback.filter((f) => f.featureId === id && f.state !== 'dismissed');
  const isLastFeature = $derived(
    !!currentFeature &&
      sortedFeatures.findIndex((f) => f.id === currentFeature.id) === sortedFeatures.length - 1,
  );
  let checklistOpen = $state(true);
  let summaryId = $state<string | null>(null);
  const summaryFeature = $derived(s.features.find((f) => f.id === summaryId) ?? null);
  let toast = $state<string | null>(null);
  function flash(t: string) {
    toast = t;
    setTimeout(() => (toast = null), 2200);
  }
  function report(e: unknown) {
    flash(e instanceof Error ? e.message : String(e));
  }

  async function patchFeature(id: string, body: { outcome?: FeatureOutcome; checklist?: ChecklistItem[] }) {
    const prev = s.features.find((f) => f.id === id);
    if (prev) store.upsertFeature({ ...prev, ...body });
    try {
      store.upsertFeature(await api(`/api/runs/${data.run.id}/features/${id}`, 'PATCH', body));
    } catch (e) {
      if (prev) store.upsertFeature(prev);
      report(e);
    }
  }
  async function patchFeedback(id: string, patch: FeedbackPatch) {
    try {
      store.upsertFeedback(
        await api<FeedbackView>(`/api/runs/${data.run.id}/feedback/${id}`, 'PATCH', patch),
      );
    } catch (e) {
      report(e);
    }
  }
  async function deleteFeedback(id: string) {
    try {
      await api(`/api/runs/${data.run.id}/feedback/${id}`, 'DELETE');
      store.removeFeedback(id);
    } catch (e) {
      report(e);
    }
  }

  // ── comment drawer: pauses while open and restores the previous mode (§5.22) ──
  let commentOpen = $state(false);
  let commentPrefill = $state<CommentPrefill>({ featureId: null });
  let commentFrame = $state<Blob | null>(null);
  let commentTs = $state<number | null>(null);
  let resumeAfterComment = $state(false);
  function openComment(extra: Partial<CommentPrefill> = {}) {
    if (s.role !== 'reviewer') return;
    const f = currentFeature;
    commentPrefill = {
      featureId: f?.id ?? null,
      featureTitle: f?.title ?? null,
      attempt: f?.attempts || 1,
      scenarioId: s.currentScenarioId,
      actionId: s.pendingAction?.id ?? s.timeline.at(-1)?.action.id ?? null,
      ...extra,
    };
    commentFrame = store.currentFrame();
    commentTs = store.videoOffsetMs();
    resumeAfterComment = false;
    if (
      data.review.pauseWhileCommenting !== false &&
      (s.mode === 'playing' || s.mode === 'stepping') &&
      store.canControl
    ) {
      store.control('pause');
      resumeAfterComment = true;
    }
    commentOpen = true;
  }
  $effect(() => {
    if (!commentOpen && resumeAfterComment) {
      resumeAfterComment = false;
      if (s.mode === 'paused') store.control('play');
    }
  });
  let tab = $state('scenarios');
  let instructInput: HTMLInputElement | undefined = $state();
  let notify = $state(false);

  const mood: Mood = $derived.by(() => {
    if (!s.workerOnline && !['awaiting_review', 'completed', 'failed', 'aborted'].includes(s.status))
      return 'offline';
    if (s.status === 'failed') return 'failed';
    if (s.status === 'awaiting_review' || s.status === 'completed') return 'done';
    if (s.mode === 'awaiting_approval') return 'waiting';
    if (s.mode === 'awaiting_human') return 'question';
    if (s.mode === 'takeover') return 'takeover';
    if (s.mode === 'paused' || s.mode === 'aborted') return 'paused';
    if (s.mode === 'playing' || s.mode === 'stepping') return 'working';
    return 'idle';
  });
  const moodText = $derived(
    {
      idle: m.mood_idle,
      working: m.mood_working,
      waiting: m.mood_waiting,
      question: m.mood_question,
      paused: m.mood_paused,
      takeover: m.mood_takeover,
      done: m.mood_done,
      failed: m.mood_failed,
      offline: m.mood_offline,
    }[mood](),
  );

  // background-tab attention
  $effect(() => {
    if (s.mode === 'awaiting_approval' && s.pendingAction)
      needAttention(m.notify_approval({ label: s.pendingAction.targetLabel ?? s.pendingAction.tool }));
    else if (s.mode === 'awaiting_human') needAttention(m.notify_question());
  });
  onMount(() => {
    notify = 'Notification' in window && Notification.permission === 'granted';
  });

  // Keyboard shortcuts (ignored while typing or during takeover — those keys go to the page).
  function onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
    if (s.mode === 'takeover' && el?.tagName === 'CANVAS') return;
    const k = e.key.toLowerCase();
    const pending = s.pendingAction;
    if (k === ' ') {
      e.preventDefault();
      store.control(s.mode === 'playing' ? 'pause' : 'play');
    } else if (k === 'n') store.control('step');
    else if (k === 't') store.control(s.mode === 'takeover' ? 'takeover_end' : 'takeover_start');
    else if (k === 'a' && pending && s.mode === 'awaiting_approval') store.decide(pending.id, true);
    else if (k === 'r' && pending && s.mode === 'awaiting_approval') store.decide(pending.id, false);
    else if (k === 'f') focus = !focus;
    else if (k === 'c') {
      e.preventDefault();
      openComment();
    } else if (e.key === 'Enter' && s.mode === 'briefing' && store.canControl && !commentOpen) {
      e.preventDefault();
      store.control('start_feature');
    } else if (k === 'i') {
      e.preventDefault();
      instructInput?.focus();
    } else return;
  }

  $effect(() =>
    commands.register('run', () => {
      const can = store.canControl;
      const pending = s.pendingAction;
      const g = m.nav_runs() + ' · ' + data.run.repo;
      return [
        {
          id: 'play',
          group: g,
          label: m.ctl_play(),
          icon: Play,
          keys: ['␣'],
          disabled: !can,
          run: () => store.control('play'),
        },
        {
          id: 'pause',
          group: g,
          label: m.ctl_pause(),
          icon: Pause,
          keys: ['␣'],
          disabled: !can,
          run: () => store.control('pause'),
        },
        {
          id: 'step',
          group: g,
          label: m.ctl_step(),
          icon: StepForward,
          keys: ['N'],
          disabled: !can,
          run: () => store.control('step'),
        },
        {
          id: 'takeover',
          group: g,
          label: s.mode === 'takeover' ? m.ctl_handback() : m.ctl_takeover(),
          icon: Hand,
          keys: ['T'],
          disabled: !can,
          run: () => store.control(s.mode === 'takeover' ? 'takeover_end' : 'takeover_start'),
        },
        {
          id: 'approve',
          group: g,
          label: m.pending_approve(),
          icon: Check,
          keys: ['A'],
          disabled: !can || !pending || s.mode !== 'awaiting_approval',
          run: () => pending && store.decide(pending.id, true),
        },
        {
          id: 'reject',
          group: g,
          label: m.pending_reject(),
          icon: X,
          keys: ['R'],
          disabled: !can || !pending || s.mode !== 'awaiting_approval',
          run: () => pending && store.decide(pending.id, false),
        },
        {
          id: 'focus',
          group: g,
          label: m.live_focus(),
          icon: Maximize2,
          keys: ['F'],
          run: () => (focus = !focus),
        },
        {
          id: 'comment',
          group: g,
          label: m.comment_add(),
          icon: MessageSquarePlus,
          keys: ['C'],
          disabled: s.role !== 'reviewer',
          run: () => openComment(),
        },
        {
          id: 'abort',
          group: g,
          label: m.ctl_abort(),
          icon: Square,
          disabled: !can,
          run: () => store.control('abort'),
        },
      ];
    }),
  );
</script>

<svelte:window onkeydown={onKey} />
<svelte:head><title>{data.run.repo} · {m.app_name()}</title></svelte:head>

<div class="mx-auto max-w-[1600px] px-4 py-5 sm:px-6">
  <!-- header -->
  <div class="flex flex-wrap items-center gap-3">
    <a href="/" class="btn-ghost h-8 px-2" aria-label={m.live_back()}><ArrowLeft class="h-4 w-4" /></a>
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <h1 class="truncate text-lg font-bold tracking-tight">{data.run.repo}</h1>
        {#if data.run.prNumber}<span class="chip bg-surface-3 text-muted">
            <GitPullRequest class="h-3 w-3" />#{data.run.prNumber}
          </span>{/if}
        <StatusBadge status={s.connection === 'connecting' ? data.run.status : s.status} />
      </div>
      <p class="truncate text-xs text-muted">
        {data.run.branch} · <code class="font-mono">{data.run.headSha.slice(0, 7)}</code>
        {#if data.run.previewUrl}· <a
            class="hover:text-brand hover:underline"
            href={data.run.previewUrl}
            target="_blank"
            rel="noreferrer"
          >
            {data.run.previewUrl}
          </a>{/if}
      </p>
    </div>

    <!-- companion -->
    <div class="ml-auto flex items-center gap-2">
      <div class="relative hidden items-center md:flex">
        <span
          class="animate-pop rounded-2xl rounded-br-sm border border-border bg-surface px-3 py-1.5 text-sm shadow-soft"
          data-testid="mood-text"
        >
          {moodText}
        </span>
      </div>
      <Mascot size={42} {mood} label={moodText} />
    </div>
  </div>

  <!-- status strip -->
  <div class="mt-4 flex flex-wrap items-center gap-2 text-xs">
    <span
      class={['chip', s.connection === 'open' ? 'bg-pass-soft text-pass' : 'bg-warn-soft']}
      data-testid="connection"
      data-state={s.connection}
    >
      {#if s.connection === 'open'}<Wifi class="h-3 w-3" />{:else}<WifiOff class="h-3 w-3" />{/if}
      {s.connection === 'open'
        ? s.workerOnline
          ? 'Live'
          : m.live_worker_offline()
        : s.connection === 'denied'
          ? m.live_denied()
          : s.connection === 'reconnecting'
            ? m.live_reconnecting()
            : m.live_connecting()}
    </span>
    <span class="chip bg-surface-3 text-muted" data-testid="viewers">
      <Eye class="h-3 w-3" />{m.live_viewers({ count: s.viewers })}
    </span>
    <span class="chip bg-surface-3 text-muted tabular-nums">
      <CircleDollarSign class="h-3 w-3" />{money(s.costUsd)}
    </span>
    {#if s.role !== 'reviewer'}
      <span class="chip bg-info-soft text-info"><Lock class="h-3 w-3" />{m.live_read_only()}</span>
    {/if}
    <span class="ml-auto flex items-center gap-1">
      {#if !notify}
        <button
          type="button"
          class="btn-ghost h-7 px-2 text-xs"
          onclick={async () => (notify = await askNotificationPermission())}
        >
          <Bell class="h-3.5 w-3.5" />{m.notify_enable()}
        </button>
      {/if}
      <span class="hidden items-center gap-1 text-faint lg:flex">
        <Keyboard class="h-3.5 w-3.5" /><span class="kbd">␣</span><span class="kbd">N</span><span class="kbd">
          T
        </span><span class="kbd">A</span><span class="kbd">R</span><span class="kbd">F</span>
      </span>
      <button
        type="button"
        class="btn-ghost h-7 px-2 text-xs"
        onclick={() => (focus = !focus)}
        title={m.live_focus()}
      >
        {#if focus}<Minimize2 class="h-3.5 w-3.5" />{:else}<Maximize2 class="h-3.5 w-3.5" />{/if}
      </button>
    </span>
  </div>

  {#if s.lastError}
    <div
      class="animate-slide-up mt-3 flex items-center gap-2 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail"
      role="alert"
    >
      {s.lastError.message}
      <button type="button" class="ml-auto" onclick={() => store.dismissError()} aria-label="dismiss">
        <X class="h-4 w-4" />
      </button>
    </div>
  {/if}
  {#if ['pending_preview', 'planning', 'awaiting_plan_approval'].includes(s.connection === 'open' && s.status !== 'pending_preview' ? s.status : data.run.status)}
    <a
      href="/runs/{data.run.id}/plan"
      class="card animate-slide-up mt-3 flex items-center gap-3 border-brand/30 bg-brand-soft/60 px-4 py-3 text-sm transition hover:shadow-glow"
      data-testid="plan-banner"
    >
      <Mascot size={32} mood={data.run.status === 'awaiting_plan_approval' ? 'waiting' : 'working'} />
      <span class="font-medium">
        {data.run.status === 'awaiting_plan_approval' ? m.plan_ready_banner() : m.plan_waiting_title()}
      </span>
      <span class="btn-primary ml-auto h-8 text-xs">{m.plan_ready_cta()}</span>
    </a>
  {/if}
  {#if ['awaiting_review', 'completed'].includes(s.connection === 'open' ? s.status : data.run.status)}
    <div
      class="card animate-slide-up mt-3 flex flex-wrap items-center gap-3 border-pass/30 bg-pass-soft/60 px-4 py-3 text-sm"
      data-testid="report-banner"
    >
      <Mascot size={32} mood="done" />
      <span class="font-medium">{m.report_review_banner()}</span>
      <a href="/runs/{data.run.id}/report" class="btn-ghost ml-auto h-8 text-xs">{m.report_title()}</a>
      <a href="/runs/{data.run.id}/review" class="btn-primary h-8 text-xs" data-testid="go-review">
        <ClipboardCheck class="h-3.5 w-3.5" />{m.review_title()}
      </a>
    </div>
  {/if}
  {#if data.runError}
    <div class="mt-3 rounded-xl bg-fail-soft px-3 py-2 text-sm text-fail">{data.runError}</div>
  {/if}

  {#if s.features.length > 1 || s.briefing}
    <div class="mt-4">
      <FeatureStepper
        features={s.features}
        currentId={s.currentFeatureId}
        onselect={(id) => (summaryId = id)}
      />
    </div>
  {/if}

  <!-- main -->
  <div class={['mt-4 grid gap-4', focus ? 'grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_400px]']}>
    <div class="flex min-w-0 flex-col gap-3">
      {#if s.mode === 'feature_review' && s.featureResults && currentFeature}
        <FeatureResultCard
          runId={data.run.id}
          feature={currentFeature}
          results={s.featureResults}
          feedback={featureFeedback(currentFeature.id)}
          canControl={store.canControl}
          isLast={isLastFeature}
          onchecklist={(items) => patchFeature(currentFeature.id, { checklist: items })}
          onoutcome={(o) => patchFeature(currentFeature.id, { outcome: o })}
          onaddfeedback={(p) => openComment(p)}
          onpatchfeedback={patchFeedback}
          ondeletefeedback={deleteFeedback}
          onrerun={(instruction) => store.control('rerun_feature', instruction ? { instruction } : {})}
          onnext={() => store.control('next_feature')}
        />
      {/if}
      <div class="relative">
        <LiveCanvas {store} {mood} />
        {#if s.mode === 'briefing' && s.briefing}
          <BriefingOverlay
            briefing={s.briefing}
            canControl={store.canControl}
            onstart={() => store.control('start_feature')}
            onskip={(reason) => store.control('skip_feature', { reason })}
          />
        {/if}
      </div>
      <ControlBar {store} />
      <InstructBox {store} bind:input={instructInput} />
    </div>

    {#if !focus}
      <aside class="flex min-w-0 flex-col gap-3 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100dvh-5.5rem)]">
        {#if currentFeature && currentFeature.checklist.length && ['testing', 'reviewing'].includes(currentFeature.status) && s.mode !== 'feature_review'}
          <section
            class="card animate-slide-up overflow-hidden border-brand/25"
            data-testid="checklist-panel"
          >
            <button
              type="button"
              class="flex w-full items-center gap-2 bg-brand-soft/50 px-3 py-2 text-left text-xs font-semibold tracking-wide text-brand-ink uppercase"
              onclick={() => (checklistOpen = !checklistOpen)}
              aria-expanded={checklistOpen}
            >
              <ListChecks class="h-3.5 w-3.5" />{m.guided_checklist()}
              <span class="ml-1 font-normal tracking-normal text-muted normal-case">
                · {currentFeature.title}
              </span>
              <ChevronDown class={['ml-auto h-3.5 w-3.5 transition', checklistOpen && 'rotate-180']} />
            </button>
            {#if checklistOpen}
              <div class="p-2.5">
                <ChecklistToggles
                  items={currentFeature.checklist}
                  compact
                  editable={s.role === 'reviewer'}
                  onchange={(items) => patchFeature(currentFeature.id, { checklist: items })}
                  onnotconfirmed={(item) => openComment({ kind: 'insufficient', checklistItem: item })}
                />
                <p class="mt-2 text-[11px] text-faint">{m.guided_checklist_hint()}</p>
              </div>
            {/if}
          </section>
        {/if}
        <PendingCard {store} />
        <Tabs.Root bind:value={tab} class="card flex min-h-[360px] flex-1 flex-col overflow-hidden">
          <Tabs.List class="flex gap-1 border-b border-border p-1.5">
            {#each [{ v: 'scenarios', label: m.tab_scenarios() }, { v: 'agent', label: m.tab_agent() }, { v: 'timeline', label: m.tab_timeline() }, { v: 'logs', label: m.tab_logs() }] as { v, label } (v)}
              <Tabs.Trigger
                value={v}
                class="relative flex-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted transition hover:text-text data-[state=active]:bg-brand-soft data-[state=active]:text-brand-ink"
              >
                {label}
                {#if v === 'logs' && s.logs.length}<span
                    class="ml-1 rounded-full bg-fail-soft px-1.5 text-[10px] text-fail"
                  >
                    {s.logs.length}
                  </span>{/if}
                {#if v === 'agent' && s.agent.length}<span
                    class="ml-1 rounded-full bg-surface-3 px-1.5 text-[10px]"
                  >
                    {s.agent.length}
                  </span>{/if}
              </Tabs.Trigger>
            {/each}
          </Tabs.List>
          <div class="min-h-0 flex-1">
            <Tabs.Content value="scenarios" class="scroll-thin h-full overflow-y-auto">
              <ScenarioList {store} />
            </Tabs.Content>
            <Tabs.Content value="agent" class="h-full"><AgentFeed {store} /></Tabs.Content>
            <Tabs.Content value="timeline" class="h-full"><Timeline {store} /></Tabs.Content>
            <Tabs.Content value="logs" class="h-full"><LogsPanel {store} /></Tabs.Content>
          </div>
        </Tabs.Root>
      </aside>
    {/if}
  </div>
</div>

<QuestionDialog {store} />

{#if s.role === 'reviewer' && !['completed', 'aborted', 'failed'].includes(s.status)}
  <button
    type="button"
    class="btn-primary animate-pop fixed right-5 bottom-5 z-40 h-12 rounded-full px-5 shadow-glow"
    onclick={() => openComment()}
    data-testid="comment-fab"
  >
    <MessageSquarePlus class="h-5 w-5" />{m.comment_add()}<span
      class="kbd border-white/30 bg-white/15 text-white"
    >
      C
    </span>
  </button>
{/if}

<CommentDrawer
  bind:open={commentOpen}
  runId={data.run.id}
  prefill={commentPrefill}
  frame={commentFrame}
  videoTsMs={commentTs}
  paused={resumeAfterComment}
  checklistItems={(s.features.find((f) => f.id === commentPrefill.featureId)?.checklist ?? []).map(
    (c) => c.item,
  )}
  onsaved={(f) => {
    store.upsertFeedback(f);
    flash(m.comment_saved());
  }}
/>

<Dialog.Root open={!!summaryFeature} onOpenChange={(o) => !o && (summaryId = null)}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.45)] backdrop-blur-sm" />
    <Dialog.Content
      class="card fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-auto p-5 shadow-lift"
      data-testid="feature-summary"
    >
      {#if summaryFeature}
        <div class="flex items-center gap-2">
          <Dialog.Title class="text-lg font-bold tracking-tight">{summaryFeature.title}</Dialog.Title>
          <span class={['chip ml-auto', OUTCOME_CLASS[summaryFeature.outcome ?? 'not_tested']]}>
            {outcomeLabel(summaryFeature.outcome ?? 'not_tested')}
          </span>
        </div>
        {#if summaryFeature.skipReason}<p class="mt-1 text-sm text-muted">
            {m.review_skip_reason({ reason: summaryFeature.skipReason })}
          </p>{/if}
        {#if summaryFeature.checklist.length}
          <div class="mt-4"><ChecklistToggles items={summaryFeature.checklist} /></div>
        {/if}
        <ul class="mt-4 space-y-2">
          {#each featureFeedback(summaryFeature.id) as f (f.id)}<FeedbackItem feedback={f} />{/each}
        </ul>
        <Dialog.Close class="btn-icon absolute top-3 right-3" aria-label={m.close()}>
          <X class="h-4 w-4" />
        </Dialog.Close>
      {/if}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

{#if toast}
  <div
    class="animate-slide-up fixed bottom-20 left-1/2 z-[70] -translate-x-1/2 rounded-full bg-text px-4 py-2 text-sm text-bg shadow-lift"
    role="status"
  >
    {toast}
  </div>
{/if}
