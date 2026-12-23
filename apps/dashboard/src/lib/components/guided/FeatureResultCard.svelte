<script lang="ts">
  import { AlertDialog } from 'bits-ui';
  import {
    ArrowRight,
    ExternalLink,
    MessageSquarePlus,
    RotateCcw,
    Sparkles,
    ThumbsUp,
    Wrench,
    Flag,
  } from '@lucide/svelte';
  import type {
    ChecklistItem,
    FeatureOutcome,
    FeatureResult,
    FeatureView,
    FeedbackPatch,
    FeedbackView,
  } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import VerdictBadge from '#lib/components/report/VerdictBadge.svelte';
  import { suggestedOutcome } from '#lib/review/labels.ts';
  import ChecklistToggles from './ChecklistToggles.svelte';
  import FeedbackItem from './FeedbackItem.svelte';

  /** What the reviewer sees when a feature's test ends (§5.23, state 3). */
  let {
    runId,
    feature,
    results,
    feedback,
    canControl,
    isLast,
    onchecklist,
    onoutcome,
    onaddfeedback,
    onpatchfeedback,
    ondeletefeedback,
    onrerun,
    onnext,
  }: {
    runId: string;
    feature: FeatureView;
    results: FeatureResult[];
    feedback: FeedbackView[];
    canControl: boolean;
    isLast: boolean;
    onchecklist: (items: ChecklistItem[]) => void;
    onoutcome: (o: FeatureOutcome) => void;
    onaddfeedback: (prefill: { kind?: 'insufficient'; checklistItem?: string }) => void;
    onpatchfeedback: (id: string, patch: FeedbackPatch) => void;
    ondeletefeedback: (id: string) => void;
    onrerun: (instruction: string) => void;
    onnext: () => void;
  } = $props();

  const suggestion = $derived(suggestedOutcome(feedback, feature.checklist));
  const outcome = $derived<FeatureOutcome>(feature.outcome ?? suggestion);
  const unset = $derived(feature.checklist.filter((c) => c.state === 'unset').length);
  const pass = $derived(results.filter((r) => r.aiVerdict === 'pass').length);

  let rerunOpen = $state(false);
  let instruction = $state('');
  let confirmNext = $state(false);

  function next() {
    if (!feature.outcome) onoutcome(outcome);
    if (unset > 0) confirmNext = true;
    else onnext();
  }
</script>

<section class="card animate-pop overflow-hidden shadow-lift" data-testid="feature-result">
  <header class="relative overflow-hidden px-5 pt-5 pb-4">
    <div
      class="pointer-events-none absolute inset-0"
      style="background: radial-gradient(120% 140% at 0% 0%, var(--brand-soft), transparent 60%)"
    ></div>
    <div class="relative flex flex-wrap items-center gap-2">
      <Flag class="h-4 w-4 text-brand" />
      <h2 class="text-lg font-bold tracking-tight">{m.result_title({ title: feature.title })}</h2>
      <span class="chip bg-surface/80 text-muted ring-1 ring-border">
        {m.result_attempt({ n: Math.max(1, feature.attempts) })}
      </span>
      <span class="ml-auto text-sm text-muted tabular-nums">{pass}/{results.length} ✓</span>
    </div>
  </header>

  <div class="grid gap-5 px-5 pb-5 lg:grid-cols-2">
    <!-- AI results -->
    <div class="space-y-2">
      {#each results as r (r.scenarioId)}
        <article class="rounded-xl border border-border bg-surface p-3" data-testid="result-scenario">
          <div class="flex items-center gap-2">
            <VerdictBadge verdict={r.aiVerdict} />
            <h3 class="min-w-0 flex-1 truncate text-sm font-semibold">{r.title}</h3>
            <a
              href="/runs/{runId}/report#scenario-{r.scenarioId}"
              target="_blank"
              rel="noreferrer"
              class="btn-ghost h-7 shrink-0 px-2 text-xs"
            >
              <ExternalLink class="h-3.5 w-3.5" />{m.result_open_evidence()}
            </a>
          </div>
          {#if r.summary}<p class="mt-1.5 text-sm text-muted">{r.summary}</p>{/if}
          {#each r.failedChecks as c, i (i)}
            <div class="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-fail-soft/60 p-2 text-xs">
              <div><span class="block text-faint">{m.report_check_expected()}</span>{c.expected}</div>
              <div><span class="block text-faint">{m.report_check_actual()}</span>{c.actual}</div>
            </div>
          {/each}
        </article>
      {/each}
    </div>

    <!-- human side -->
    <div class="space-y-4">
      {#if feature.checklist.length}
        <div>
          <h3 class="mb-2 text-xs font-semibold tracking-wide text-faint uppercase">
            {m.briefing_confirm()}
          </h3>
          <ChecklistToggles
            items={feature.checklist}
            editable={canControl}
            onchange={onchecklist}
            onnotconfirmed={(item) => onaddfeedback({ kind: 'insufficient', checklistItem: item })}
          />
        </div>
      {/if}

      <div>
        <h3 class="mb-2 text-xs font-semibold tracking-wide text-faint uppercase">{m.result_feedback()}</h3>
        {#if feedback.length}
          <ul class="space-y-2">
            {#each feedback as f (f.id)}
              <FeedbackItem
                feedback={f}
                editable={canControl}
                onpatch={(p) => onpatchfeedback(f.id, p)}
                ondelete={() => ondeletefeedback(f.id)}
              />
            {/each}
          </ul>
        {:else}
          <p class="rounded-xl border border-dashed border-border px-3 py-4 text-center text-sm text-muted">
            {m.result_no_feedback()}
          </p>
        {/if}
      </div>

      <div>
        <h3 class="mb-2 flex items-center gap-2 text-xs font-semibold tracking-wide text-faint uppercase">
          {m.result_outcome()}
          {#if !feature.outcome}<span
              class="chip bg-brand-soft text-[10px] tracking-normal text-brand-ink normal-case"
            >
              <Sparkles class="h-3 w-3" />{m.result_suggested()}
            </span>{/if}
        </h3>
        <div class="grid grid-cols-2 gap-2" role="radiogroup" aria-label={m.result_outcome()}>
          <button
            type="button"
            role="radio"
            aria-checked={outcome === 'accepted'}
            disabled={!canControl}
            class={[
              'flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-semibold transition',
              outcome === 'accepted'
                ? 'border-pass bg-pass-soft text-pass'
                : 'border-border text-muted hover:border-pass/50',
            ]}
            onclick={() => onoutcome('accepted')}
            data-testid="outcome-accepted"
          >
            <ThumbsUp class="h-4 w-4" />{m.result_accept()}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={outcome === 'changes_requested'}
            disabled={!canControl}
            class={[
              'flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-semibold transition',
              outcome === 'changes_requested'
                ? 'border-fail bg-fail-soft text-fail'
                : 'border-border text-muted hover:border-fail/50',
            ]}
            onclick={() => onoutcome('changes_requested')}
            data-testid="outcome-changes_requested"
          >
            <Wrench class="h-4 w-4" />{m.result_changes()}
          </button>
        </div>
      </div>
    </div>
  </div>

  {#if rerunOpen}
    <form
      class="animate-slide-up flex flex-wrap items-center gap-2 border-t border-border bg-brand-soft/40 px-5 py-3"
      onsubmit={(e) => {
        e.preventDefault();
        onrerun(instruction.trim());
        rerunOpen = false;
        instruction = '';
      }}
    >
      <label for="rerun-instruction" class="w-full text-xs font-medium text-muted">
        {m.result_rerun_instruction()}
      </label>
      <input
        id="rerun-instruction"
        class="input h-9 min-w-60 flex-1"
        bind:value={instruction}
        placeholder={m.result_rerun_placeholder()}
        data-testid="rerun-instruction"
      />
      <button type="button" class="btn-ghost h-9 text-sm" onclick={() => (rerunOpen = false)}>
        {m.ctl_cancel()}
      </button>
      <button type="submit" class="btn-primary h-9 text-sm" data-testid="rerun-go">
        <RotateCcw class="h-4 w-4" />{m.result_rerun_go()}
      </button>
    </form>
  {/if}

  <footer class="flex flex-wrap items-center gap-2 border-t border-border bg-surface-2 px-5 py-3">
    <button
      type="button"
      class="btn-soft h-9 text-sm"
      disabled={!canControl}
      onclick={() => (rerunOpen = !rerunOpen)}
      data-testid="rerun"
    >
      <RotateCcw class="h-4 w-4" />{m.result_rerun()}
    </button>
    <button
      type="button"
      class="btn-soft h-9 text-sm"
      disabled={!canControl}
      onclick={() => onaddfeedback({})}
      data-testid="add-feedback"
    >
      <MessageSquarePlus class="h-4 w-4" />{m.result_add_feedback()}<span class="kbd">C</span>
    </button>
    <button
      type="button"
      class="btn-primary ml-auto h-10 px-5 text-sm"
      disabled={!canControl}
      onclick={next}
      data-testid="next-feature"
    >
      {isLast ? m.result_final() : m.result_next()}<ArrowRight class="h-4 w-4" />
    </button>
  </footer>
</section>

<AlertDialog.Root bind:open={confirmNext}>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.45)] backdrop-blur-sm" />
    <AlertDialog.Content
      class="card fixed top-1/2 left-1/2 z-50 w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-5 shadow-lift"
    >
      <AlertDialog.Title class="text-base font-bold">
        {m.result_unchecked({ count: unset })}
      </AlertDialog.Title>
      <div class="mt-4 flex justify-end gap-2">
        <AlertDialog.Cancel class="btn-ghost h-9 text-sm">{m.ctl_cancel()}</AlertDialog.Cancel>
        <AlertDialog.Action
          class="btn-primary h-9 text-sm"
          onclick={() => {
            confirmNext = false;
            onnext();
          }}
          data-testid="confirm-next"
        >
          {m.result_continue()}
        </AlertDialog.Action>
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>
