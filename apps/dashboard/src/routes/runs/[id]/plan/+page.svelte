<script lang="ts">
  import { Dialog } from 'bits-ui';
  import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
  import {
    ArrowLeft,
    Undo2,
    Redo2,
    Save,
    Rocket,
    Plus,
    Clock,
    CircleAlert,
    Radio,
    Lock,
    GitPullRequest,
    Sparkles,
    Loader2,
    X,
    TriangleAlert,
  } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import StatusBadge from '#lib/components/StatusBadge.svelte';
  import BriefingCard from '#lib/components/plan/BriefingCard.svelte';
  import FeatureEditor from '#lib/components/plan/FeatureEditor.svelte';
  import ChangeOverview from '#lib/components/plan/ChangeOverview.svelte';
  import { cleanPlan, PlanEditor, uncoveredFiles } from '#lib/plan/planEditor.svelte.ts';
  import { commands } from '#lib/ui/commands.svelte.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const editor = $derived(data.plan ? new PlanEditor(data.plan) : null);
  const readonly = $derived(!data.editable);
  let busy: 'save' | 'approve' | null = $state(null);
  let toast: { tone: 'ok' | 'err'; text: string } | null = $state(null);
  let previewId: string | null = $state(null);
  let version = $derived(data.version);

  // While planning, poll until the plan shows up.
  $effect(() => {
    if (data.plan) return;
    const t = setInterval(() => void invalidateAll(), 3000);
    return () => clearInterval(t);
  });

  beforeNavigate((nav) => {
    if (editor?.dirty && !readonly && busy !== 'approve' && !confirm(m.plan_unsaved())) nav.cancel();
  });

  const uncovered = $derived(editor ? uncoveredFiles(editor.plan, data.changedFiles) : []);
  const preview = $derived.by(() => {
    if (!editor || !previewId) return null;
    const index = editor.featureIndex(previewId);
    const feature = editor.plan.features[index];
    if (!feature) return null;
    const scenarios = editor.scenariosOf(feature.id);
    return {
      feature,
      index,
      scenarios,
      minutes: editor.minutes[feature.id] ?? 1,
      needsApproval: scenarios.some((s) => s.risk === 'high'),
    };
  });

  function flash(tone: 'ok' | 'err', text: string) {
    toast = { tone, text };
    setTimeout(() => {
      if (toast?.text === text) toast = null;
    }, 4000);
  }

  async function submit(approve: boolean) {
    if (!editor || busy) return;
    busy = approve ? 'approve' : 'save';
    try {
      const res = await fetch(`/api/runs/${data.run.id}/plan`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan: cleanPlan(editor.plan), approve }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        version?: number;
        status?: string;
        error?: string;
        issues?: { path: string; message: string }[];
      };
      if (!res.ok) {
        if (res.status === 409)
          flash('err', m.plan_conflict({ status: body.error?.replace('run is ', '') ?? '?' }));
        else
          flash(
            'err',
            body.issues?.[0]
              ? `${body.issues[0].path}: ${body.issues[0].message}`
              : (body.error ?? res.statusText),
          );
        return;
      }
      version = body.version ?? version;
      editor.markSaved();
      if (approve) {
        flash('ok', m.plan_approved());
        await goto(`/runs/${data.run.id}`);
      } else flash('ok', m.plan_saved({ version }));
    } finally {
      busy = null;
    }
  }

  function jumpToFirstIssue() {
    const first = editor?.issues[0];
    if (!first) return;
    const [kind, idx] = first.path.split('.');
    const id =
      kind === 'features' ? editor?.plan.features[Number(idx)]?.id : editor?.plan.scenarios[Number(idx)]?.id;
    document
      .getElementById(`${kind === 'features' ? 'feature' : 'scenario'}-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function onKey(e: KeyboardEvent) {
    if (!editor || readonly) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      const el = e.target as HTMLElement | null;
      if (el && ['INPUT', 'TEXTAREA'].includes(el.tagName)) {
        // let native undo handle in-field edits first; plan-level undo when not typing
        if (!e.shiftKey && (el as HTMLInputElement).value !== undefined) return;
      }
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void submit(false);
    }
  }

  $effect(() =>
    commands.register('plan', () => {
      if (!editor) return [];
      const g = m.plan_title();
      return [
        {
          id: 'plan-save',
          group: g,
          label: m.plan_save(),
          icon: Save,
          keys: ['⌘', 'S'],
          disabled: readonly || !editor.dirty,
          run: () => submit(false),
        },
        {
          id: 'plan-approve',
          group: g,
          label: m.plan_approve(),
          icon: Rocket,
          disabled: readonly || !editor.valid,
          run: () => submit(true),
        },
        {
          id: 'plan-undo',
          group: g,
          label: m.plan_undo(),
          icon: Undo2,
          keys: ['⌘', 'Z'],
          disabled: readonly || !editor.canUndo,
          run: () => editor.undo(),
        },
        {
          id: 'plan-add',
          group: g,
          label: m.plan_add_feature(),
          icon: Plus,
          disabled: readonly,
          run: () => editor.addFeature(m.plan_new_feature()),
        },
        ...editor.plan.features.map((f, i) => ({
          id: `plan-preview-${f.id}`,
          group: m.plan_preview_briefing(),
          label: `${i + 1}. ${f.title}`,
          icon: Sparkles,
          run: () => (previewId = f.id),
        })),
      ];
    }),
  );
</script>

<svelte:window onkeydown={onKey} />
<svelte:head><title>{m.plan_title()} · {data.run.repo}</title></svelte:head>

<div class="mx-auto max-w-[1400px] px-4 py-5 pb-28 sm:px-6">
  <!-- header -->
  <div class="flex flex-wrap items-center gap-3">
    <a href="/" class="btn-ghost h-8 px-2" aria-label={m.live_back()}><ArrowLeft class="h-4 w-4" /></a>
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-lg font-bold tracking-tight"><span class="gradient-text">{m.plan_title()}</span></h1>
        <span class="text-muted">·</span>
        <span class="truncate font-semibold">{data.run.repo}</span>
        {#if data.run.prNumber}<span class="chip bg-surface-3 text-muted">
            <GitPullRequest class="h-3 w-3" />#{data.run.prNumber}
          </span>{/if}
        <StatusBadge status={data.run.status} />
      </div>
      <p class="truncate text-xs text-muted">
        {data.prTitle ?? data.run.branch} · <code class="font-mono">{data.run.headSha.slice(0, 7)}</code>
        {#if data.version}· {m.plan_version({
            version,
            source:
              data.source === 'human'
                ? m.plan_source_human({ who: data.approvedBy ?? '—' })
                : m.plan_source_ai(),
          })}{/if}
      </p>
    </div>
    <a href="/runs/{data.run.id}" class="btn-soft ml-auto h-8 text-xs">
      <Radio class="h-3.5 w-3.5" />{m.plan_open_live()}
    </a>
  </div>

  {#each data.warnings as w (w)}
    <div class="mt-3 flex items-center gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm">
      <TriangleAlert class="h-4 w-4 shrink-0 text-warn" />{w}
    </div>
  {/each}

  {#if !editor}
    <div class="card mt-8 flex flex-col items-center gap-3 px-6 py-20 text-center" data-testid="plan-waiting">
      <Mascot size={84} mood="working" />
      <h2 class="text-lg font-semibold">{m.plan_waiting_title()}</h2>
      <p class="max-w-md text-sm text-muted">{m.plan_waiting_body()}</p>
      <Loader2 class="h-5 w-5 animate-spin text-brand" />
    </div>
  {:else}
    {#if readonly}
      <div class="mt-3 flex items-center gap-2 rounded-xl bg-info-soft px-3 py-2 text-sm text-info">
        <Lock class="h-4 w-4" />{m.plan_read_only()}
      </div>
    {/if}

    <div class="mt-5 grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
      <!-- sidebar -->
      <aside
        class="flex flex-col gap-4 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100dvh-6rem)] lg:overflow-auto lg:pb-4 scroll-thin"
      >
        <div class="card relative overflow-hidden p-4">
          <div
            class="pointer-events-none absolute -top-10 -right-10 h-32 w-32 rounded-full opacity-40 blur-2xl"
            style="background: var(--brand-2)"
          ></div>
          <div class="relative flex items-start gap-3">
            <Mascot size={44} mood="idle" />
            <div class="min-w-0">
              <h2 class="text-xs font-semibold tracking-wide text-faint uppercase">{m.plan_summary()}</h2>
              <p class="mt-1 text-sm leading-relaxed" data-testid="plan-summary">{editor.plan.summary}</p>
            </div>
          </div>
          <div class="relative mt-3 flex flex-wrap gap-1.5 text-xs">
            <span class="chip bg-surface-3 text-muted">
              {m.plan_counts({
                features: editor.plan.features.length,
                scenarios: editor.plan.scenarios.length,
              })}
            </span>
            <span class="chip bg-brand-soft text-brand-ink">
              <Clock class="h-3 w-3" />{m.plan_estimate_total({ minutes: editor.totalMinutes })}
            </span>
          </div>
        </div>

        <!-- review journey: the order features will be walked through -->
        <nav class="card p-3" aria-label={m.plan_features()}>
          <h2 class="px-1 pb-2 text-xs font-semibold tracking-wide text-faint uppercase">
            {m.plan_features()}
          </h2>
          <ol class="relative space-y-1">
            {#each editor.plan.features as f, i (f.id)}
              <li>
                <a
                  href="#feature-{f.id}"
                  class="flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-surface-2"
                >
                  <span
                    class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-soft text-xs font-bold text-brand-ink"
                  >
                    {i + 1}
                  </span>
                  <span class="min-w-0 flex-1 truncate">{f.title || '—'}</span>
                  {#if editor.issuesFor(`features.${i}`).length}<CircleAlert
                      class="h-3.5 w-3.5 text-fail"
                    />{/if}
                  <span class="text-[11px] text-faint tabular-nums">{editor.minutes[f.id]}′</span>
                </a>
              </li>
            {/each}
          </ol>
        </nav>

        <ChangeOverview
          files={data.changedFiles}
          routes={data.routeHints}
          truncated={data.truncatedFiles}
          {uncovered}
        />
      </aside>

      <!-- features -->
      <div class="flex min-w-0 flex-col gap-4" data-testid="features">
        {#each editor.plan.features as f, i (f.id)}
          <FeatureEditor
            {editor}
            feature={f}
            index={i}
            {readonly}
            routes={data.routeHints.map((r) => r.split(' ')[0] ?? '/').filter((r) => !r.includes(':'))}
            onpreview={() => (previewId = f.id)}
          />
        {/each}
        {#if !readonly}
          <button
            type="button"
            class="flex h-14 items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border text-sm font-medium text-muted transition hover:border-brand hover:bg-brand-soft/40 hover:text-brand"
            onclick={() => {
              const id = editor.addFeature(m.plan_new_feature());
              requestAnimationFrame(() =>
                document.getElementById(`feature-${id}`)?.scrollIntoView({ behavior: 'smooth' }),
              );
            }}
          >
            <Plus class="h-4 w-4" />{m.plan_add_feature()}
          </button>
        {/if}
      </div>
    </div>

    <!-- action dock -->
    {#if !readonly}
      <div class="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
        <div
          class="card flex w-full max-w-3xl flex-wrap items-center gap-2 px-3 py-2 shadow-lift backdrop-blur"
          data-testid="plan-dock"
        >
          <button
            type="button"
            class="btn-icon"
            aria-label={m.plan_undo()}
            title="{m.plan_undo()} (⌘Z)"
            disabled={!editor.canUndo}
            onclick={() => editor.undo()}
          >
            <Undo2 class="h-4 w-4" />
          </button>
          <button
            type="button"
            class="btn-icon"
            aria-label={m.plan_redo()}
            title="{m.plan_redo()} (⇧⌘Z)"
            disabled={!editor.canRedo}
            onclick={() => editor.redo()}
          >
            <Redo2 class="h-4 w-4" />
          </button>
          <div class="min-w-0 flex-1 px-1 text-xs">
            {#if !editor.valid}
              <button
                type="button"
                class="flex items-center gap-1.5 font-medium text-fail hover:underline"
                onclick={jumpToFirstIssue}
                data-testid="plan-issues"
              >
                <CircleAlert class="h-3.5 w-3.5" />{m.plan_issues({ count: editor.issues.length })}
              </button>
            {:else if editor.dirty}
              <span class="flex items-center gap-1.5 text-muted">
                <span class="h-1.5 w-1.5 rounded-full bg-warn"></span>{m.plan_unsaved()}
              </span>
            {:else}
              <span class="flex items-center gap-1.5 text-muted">
                <Clock class="h-3.5 w-3.5" />{m.plan_estimate_total({ minutes: editor.totalMinutes })}
              </span>
            {/if}
          </div>
          <button
            type="button"
            class="btn-soft"
            disabled={!editor.dirty || !editor.valid || !!busy}
            onclick={() => submit(false)}
            data-testid="plan-save"
          >
            {#if busy === 'save'}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Save
                class="h-4 w-4"
              />{/if}{m.plan_save()}
          </button>
          <button
            type="button"
            class="btn-primary"
            disabled={!editor.valid || !!busy}
            onclick={() => submit(true)}
            data-testid="plan-approve"
          >
            {#if busy === 'approve'}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Rocket
                class="h-4 w-4"
              />{/if}{m.plan_approve()}
          </button>
        </div>
      </div>
    {/if}
  {/if}

  {#if toast}
    <div
      class={[
        'animate-slide-up fixed top-20 right-4 z-50 flex items-center gap-2 rounded-xl px-3 py-2 text-sm shadow-lift',
        toast.tone === 'ok' ? 'bg-pass text-white' : 'bg-fail text-white',
      ]}
      role="status"
    >
      {toast.text}
      <button type="button" aria-label={m.close()} onclick={() => (toast = null)}>
        <X class="h-4 w-4" />
      </button>
    </div>
  {/if}
</div>

<Dialog.Root open={!!preview} onOpenChange={(o) => !o && (previewId = null)}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.45)] backdrop-blur-sm" />
    <Dialog.Content
      class="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(760px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl"
      data-testid="briefing-preview"
    >
      <Dialog.Title class="sr-only">{m.plan_preview_briefing()}</Dialog.Title>
      {#if preview && editor}
        <BriefingCard
          feature={preview.feature}
          scenarios={preview.scenarios}
          index={preview.index}
          total={editor.plan.features.length}
          minutes={preview.minutes}
          needsApproval={preview.needsApproval}
        />
      {/if}
      <Dialog.Close class="btn-icon absolute top-3 right-3 bg-surface/70" aria-label={m.close()}>
        <X class="h-4 w-4" />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
