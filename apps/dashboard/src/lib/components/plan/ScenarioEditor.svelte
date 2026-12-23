<script lang="ts">
  import { GripVertical, Trash2, MapPin } from '@lucide/svelte';
  import type { PlanScenario, Risk } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import type { PlanEditor } from '#lib/plan/planEditor.svelte.ts';
  import ListEditor from './ListEditor.svelte';
  import { accepts, dragData, DND_SCENARIO } from './dnd.ts';

  let {
    editor,
    scenario,
    n,
    readonly,
    routes,
  }: { editor: PlanEditor; scenario: PlanScenario; n: number; readonly: boolean; routes: string[] } =
    $props();

  const path = $derived(`scenarios.${editor.scenarioIndex(scenario.id)}`);
  const issues = $derived(editor.issuesFor(path));
  const bad = (field: string) => issues.some((i) => i.path.startsWith(`${path}.${field}`));
  let over = $state(false);
  const RISKS: Risk[] = ['low', 'medium', 'high'];
  const riskLabel = (r: Risk) => ({ low: m.risk_low, medium: m.risk_medium, high: m.risk_high })[r]();
</script>

<div
  id="scenario-{scenario.id}"
  class={[
    'rounded-2xl border bg-surface-2 p-3 transition',
    over ? 'border-brand ring-4 ring-brand/15' : issues.length ? 'border-fail/40' : 'border-border',
  ]}
  data-testid="scenario-editor"
  role="group"
  aria-label={scenario.title}
  ondragover={(e) => {
    if (!readonly && accepts(e, DND_SCENARIO)) {
      e.preventDefault();
      over = true;
    }
  }}
  ondragleave={() => (over = false)}
  ondrop={(e) => {
    over = false;
    const id = dragData(e, DND_SCENARIO);
    if (id) {
      e.preventDefault();
      e.stopPropagation();
      editor.moveScenario(id, scenario.featureId, scenario.id);
    }
  }}
>
  <div class="flex items-center gap-2">
    {#if !readonly}
      <span
        class="cursor-grab text-faint hover:text-muted"
        draggable="true"
        role="button"
        tabindex="-1"
        aria-label={m.plan_drag()}
        ondragstart={(e) => {
          e.dataTransfer?.setData(DND_SCENARIO, scenario.id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
      >
        <GripVertical class="h-4 w-4" />
      </span>
    {/if}
    <span
      class="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-surface text-xs font-semibold text-muted ring-1 ring-border"
    >
      {n}
    </span>
    <input
      class={['input h-8 flex-1 font-medium', bad('title') && 'border-fail/60']}
      value={scenario.title}
      {readonly}
      aria-label={m.plan_field_title()}
      oninput={(e) => editor.updateScenario(scenario.id, { title: e.currentTarget.value })}
    />
    <div
      class="flex rounded-xl border border-border bg-surface p-0.5"
      role="radiogroup"
      aria-label={m.plan_field_risk()}
    >
      {#each RISKS as r (r)}
        <button
          type="button"
          role="radio"
          aria-checked={scenario.risk === r}
          disabled={readonly}
          class={[
            'h-7 rounded-lg px-2 text-xs font-medium transition',
            scenario.risk === r
              ? r === 'high'
                ? 'bg-fail text-white'
                : r === 'medium'
                  ? 'bg-warn text-[oklch(0.3_0.05_80)]'
                  : 'bg-pass text-white'
              : 'text-muted hover:bg-surface-3',
          ]}
          onclick={() => editor.updateScenario(scenario.id, { risk: r })}
        >
          {riskLabel(r)}
        </button>
      {/each}
    </div>
    {#if !readonly}
      <button
        type="button"
        class="btn-icon h-8 w-8 hover:text-fail"
        aria-label={m.plan_delete()}
        onclick={() => editor.deleteScenario(scenario.id)}
      >
        <Trash2 class="h-4 w-4" />
      </button>
    {/if}
  </div>

  <div class="mt-3 grid gap-3 md:grid-cols-[220px_minmax(0,1fr)]">
    <label class="block">
      <span
        class={[
          'mb-1 flex items-center gap-1 text-xs font-semibold tracking-wide uppercase',
          bad('startPath') ? 'text-fail' : 'text-faint',
        ]}
      >
        <MapPin class="h-3 w-3" />{m.plan_field_start_path()}
      </span>
      <input
        class={['input h-8 font-mono text-xs', bad('startPath') && 'border-fail/60']}
        value={scenario.startPath}
        {readonly}
        list="route-hints"
        oninput={(e) => editor.updateScenario(scenario.id, { startPath: e.currentTarget.value })}
      />
      {#if routes.length}<datalist id="route-hints">
          {#each routes as r (r)}<option value={r}></option>{/each}
        </datalist>{/if}
    </label>
    <label class="block">
      <span class="mb-1 block text-xs font-semibold tracking-wide text-faint uppercase">
        {m.plan_field_rationale()}
      </span>
      <input
        class="input h-8"
        value={scenario.rationale}
        {readonly}
        oninput={(e) => editor.updateScenario(scenario.id, { rationale: e.currentTarget.value })}
      />
    </label>
  </div>
  <div class="mt-3 grid gap-3 2xl:grid-cols-2">
    <ListEditor
      label={m.plan_field_steps()}
      numbered
      {readonly}
      invalid={bad('steps')}
      items={scenario.steps}
      onchange={(steps) => editor.updateScenario(scenario.id, { steps })}
    />
    <ListEditor
      label={m.plan_field_expected()}
      {readonly}
      invalid={bad('expected')}
      items={scenario.expected}
      onchange={(expected) => editor.updateScenario(scenario.id, { expected })}
    />
  </div>
  {#each issues as i (i.path + i.message)}
    <p class="mt-2 text-xs text-fail">{i.message}</p>
  {/each}
</div>
