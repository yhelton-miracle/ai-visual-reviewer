<script lang="ts">
  import { slide } from 'svelte/transition';
  import {
    ChevronDown,
    ChevronUp,
    GripVertical,
    Eye,
    Trash2,
    Plus,
    Merge,
    Clock,
    CircleAlert,
    Layers,
  } from '@lucide/svelte';
  import type { PlanFeature } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import type { PlanEditor } from '#lib/plan/planEditor.svelte.ts';
  import ListEditor from './ListEditor.svelte';
  import ScenarioEditor from './ScenarioEditor.svelte';
  import { accepts, dragData, DND_FEATURE, DND_SCENARIO } from './dnd.ts';

  let {
    editor,
    feature,
    index,
    readonly,
    routes,
    open = $bindable(true),
    onpreview,
  }: {
    editor: PlanEditor;
    feature: PlanFeature;
    index: number;
    readonly: boolean;
    routes: string[];
    open?: boolean;
    onpreview: () => void;
  } = $props();

  const path = $derived(`features.${index}`);
  const scenarios = $derived(editor.scenariosOf(feature.id));
  const ownIssues = $derived(editor.issuesFor(path));
  const scenarioIssues = $derived(
    scenarios.reduce((n, s) => n + editor.issuesFor(`scenarios.${editor.scenarioIndex(s.id)}`).length, 0),
  );
  const issueCount = $derived(ownIssues.length + scenarioIssues);
  const bad = (field: string) => ownIssues.some((i) => i.path.startsWith(`${path}.${field}`));
  const others = $derived(editor.plan.features.filter((f) => f.id !== feature.id));
  let overHeader = $state(false);
  let overEnd = $state(false);
  const hue = $derived((index * 47 + 295) % 360);
</script>

<section
  id="feature-{feature.id}"
  class="card overflow-hidden"
  style="--feat: oklch(0.7 0.14 {hue})"
  data-testid="feature-editor"
  aria-label={feature.title}
>
  <!-- header: drop target for feature reordering -->
  <div
    class={[
      'flex items-center gap-2 border-b border-transparent px-4 py-3 transition',
      overHeader && 'bg-brand-soft',
      open && 'border-border',
    ]}
    role="group"
    ondragover={(e) => {
      if (!readonly && accepts(e, DND_FEATURE)) {
        e.preventDefault();
        overHeader = true;
      } else if (!readonly && accepts(e, DND_SCENARIO)) {
        e.preventDefault();
      }
    }}
    ondragleave={() => (overHeader = false)}
    ondrop={(e) => {
      overHeader = false;
      const f = dragData(e, DND_FEATURE);
      const s = dragData(e, DND_SCENARIO);
      if (f) editor.moveFeature(f, feature.id);
      else if (s) editor.moveScenario(s, feature.id, null);
    }}
  >
    {#if !readonly}
      <span
        class="cursor-grab text-faint hover:text-muted"
        draggable="true"
        role="button"
        tabindex="-1"
        aria-label={m.plan_drag()}
        ondragstart={(e) => {
          e.dataTransfer?.setData(DND_FEATURE, feature.id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
      >
        <GripVertical class="h-4 w-4" />
      </span>
    {/if}
    <span
      class="grid h-8 w-8 shrink-0 place-items-center rounded-xl text-sm font-bold text-white shadow-soft"
      style="background: linear-gradient(135deg, var(--feat), color-mix(in oklch, var(--feat), var(--brand-2) 45%))"
    >
      {index + 1}
    </span>
    <input
      class={[
        'min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-base font-semibold hover:border-border focus:border-brand focus:outline-none',
        bad('title') && 'border-fail/60',
      ]}
      value={feature.title}
      {readonly}
      aria-label={m.plan_field_title()}
      oninput={(e) => editor.updateFeature(feature.id, { title: e.currentTarget.value })}
    />
    <span class="chip hidden bg-surface-3 text-muted sm:inline-flex">
      <Layers class="h-3 w-3" />{scenarios.length}
    </span>
    <span class="chip hidden bg-surface-3 text-muted tabular-nums sm:inline-flex">
      <Clock class="h-3 w-3" />{m.plan_estimate({ minutes: editor.minutes[feature.id] ?? 1 })}
    </span>
    {#if issueCount}<span class="chip bg-fail-soft text-fail" data-testid="feature-issues">
        <CircleAlert class="h-3 w-3" />{issueCount}
      </span>{/if}
    <button
      type="button"
      class="btn-ghost h-8 px-2 text-xs"
      onclick={onpreview}
      data-testid="preview-briefing"
    >
      <Eye class="h-3.5 w-3.5" /><span class="hidden md:inline">{m.plan_preview_briefing()}</span>
    </button>
    {#if !readonly}
      <button
        type="button"
        class="btn-icon h-8 w-8"
        aria-label={m.plan_move_up()}
        disabled={index === 0}
        onclick={() => editor.moveFeatureBy(feature.id, -1)}
      >
        <ChevronUp class="h-4 w-4" />
      </button>
      <button
        type="button"
        class="btn-icon h-8 w-8"
        aria-label={m.plan_move_down()}
        disabled={index === editor.plan.features.length - 1}
        onclick={() => editor.moveFeatureBy(feature.id, 1)}
      >
        <ChevronDown class="h-4 w-4" />
      </button>
    {/if}
    <button
      type="button"
      class="btn-icon h-8 w-8"
      aria-expanded={open}
      aria-label={feature.title}
      onclick={() => (open = !open)}
    >
      <ChevronDown class={['h-4 w-4 transition', !open && '-rotate-90']} />
    </button>
  </div>

  {#if open}
    <div
      transition:slide={{ duration: 180 }}
      class="grid gap-5 p-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
    >
      <!-- briefing -->
      <div class="flex min-w-0 flex-col gap-4">
        <label class="block">
          <span
            class={[
              'mb-1 block text-xs font-semibold tracking-wide uppercase',
              bad('description') ? 'text-fail' : 'text-faint',
            ]}
          >
            {m.plan_field_description()}
          </span>
          <textarea
            class="input h-auto min-h-[72px] resize-y py-2 leading-relaxed"
            value={feature.description}
            {readonly}
            oninput={(e) => editor.updateFeature(feature.id, { description: e.currentTarget.value })}
          ></textarea>
        </label>
        <ListEditor
          label={m.plan_field_what_changed()}
          {readonly}
          items={feature.whatChanged.length ? feature.whatChanged : ['']}
          onchange={(v) => editor.updateFeature(feature.id, { whatChanged: v })}
        />
        <label class="block">
          <span class="mb-1 block text-xs font-semibold tracking-wide text-faint uppercase">
            {m.plan_field_how_we_test()}
          </span>
          <textarea
            class="input h-auto min-h-[56px] resize-y py-2 leading-relaxed"
            value={feature.howWeTest}
            {readonly}
            oninput={(e) => editor.updateFeature(feature.id, { howWeTest: e.currentTarget.value })}
          ></textarea>
        </label>
        <div class="rounded-2xl border border-brand/25 bg-brand-soft/50 p-3">
          <ListEditor
            label={m.plan_field_checklist()}
            {readonly}
            invalid={bad('reviewerChecklist')}
            items={feature.reviewerChecklist}
            onchange={(v) => editor.updateFeature(feature.id, { reviewerChecklist: v })}
            testid="checklist"
          />
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <ListEditor
            label={m.plan_field_out_of_scope()}
            {readonly}
            items={feature.outOfScope.length ? feature.outOfScope : ['']}
            onchange={(v) => editor.updateFeature(feature.id, { outOfScope: v })}
          />
          <ListEditor
            label={m.plan_field_tasks()}
            mono
            {readonly}
            items={feature.clickupTaskIds.length ? feature.clickupTaskIds : ['']}
            onchange={(v) => editor.updateFeature(feature.id, { clickupTaskIds: v })}
          />
        </div>
        {#if feature.relatedFiles.length}
          <div>
            <span class="mb-1 block text-xs font-semibold tracking-wide text-faint uppercase">
              {m.plan_field_files()}
            </span>
            <div class="flex flex-wrap gap-1">
              {#each feature.relatedFiles as f (f)}<code
                  class="chip bg-surface-3 font-mono text-[11px] text-muted"
                >
                  {f}
                </code>{/each}
            </div>
          </div>
        {/if}
        {#if !readonly && others.length}
          <div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <label class="flex items-center gap-1.5 text-xs text-muted">
              <Merge class="h-3.5 w-3.5" />
              <select
                class="input h-8 w-auto py-0 text-xs"
                value=""
                onchange={(e) => {
                  const into = e.currentTarget.value;
                  if (into) editor.mergeFeature(feature.id, into);
                }}
              >
                <option value="" disabled>{m.plan_merge_into()}</option>
                {#each others as o (o.id)}<option value={o.id}>{o.title || o.id}</option>{/each}
              </select>
            </label>
            <button
              type="button"
              class="btn-ghost ml-auto h-8 px-2 text-xs hover:text-fail"
              onclick={() => editor.deleteFeature(feature.id)}
            >
              <Trash2 class="h-3.5 w-3.5" />{m.plan_delete()}
            </button>
          </div>
        {/if}
      </div>

      <!-- scenarios -->
      <div class="flex min-w-0 flex-col gap-2">
        {#each scenarios as s, i (s.id)}
          <ScenarioEditor {editor} scenario={s} n={i + 1} {readonly} {routes} />
        {/each}
        {#if !readonly}
          <button
            type="button"
            class={[
              'flex h-11 items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed text-sm text-muted transition hover:border-brand hover:text-brand',
              overEnd ? 'border-brand bg-brand-soft text-brand' : 'border-border',
            ]}
            ondragover={(e) => {
              if (accepts(e, DND_SCENARIO)) {
                e.preventDefault();
                overEnd = true;
              }
            }}
            ondragleave={() => (overEnd = false)}
            ondrop={(e) => {
              overEnd = false;
              const id = dragData(e, DND_SCENARIO);
              if (id) editor.moveScenario(id, feature.id, null);
            }}
            onclick={() => editor.addScenario(feature.id)}
          >
            <Plus class="h-4 w-4" />{m.plan_add_scenario()}
          </button>
        {/if}
        {#each ownIssues as i (i.path + i.message)}
          <p class="text-xs text-fail">{i.message}</p>
        {/each}
      </div>
    </div>
  {/if}
</section>
