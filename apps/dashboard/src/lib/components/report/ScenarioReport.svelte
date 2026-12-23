<script lang="ts">
  import {
    ThumbsUp,
    ThumbsDown,
    Eraser,
    Film,
    ExternalLink,
    Download,
    TerminalSquare,
    ChevronDown,
    Clock,
  } from '@lucide/svelte';
  import type { HumanVerdict, ReportScenario } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import { duration } from '#lib/ui/format.ts';
  import VerdictBadge from './VerdictBadge.svelte';
  import Filmstrip from './Filmstrip.svelte';

  let {
    scenario,
    canEdit,
    focused = false,
    onverdict,
  }: {
    scenario: ReportScenario;
    canEdit: boolean;
    focused?: boolean;
    onverdict: (verdict: HumanVerdict | null, note: string | null) => Promise<void>;
  } = $props();

  const ai = $derived(scenario.aiVerdict);
  let note = $derived(scenario.humanNote ?? '');
  let showLogs = $state(false);
  let busy = $state(false);
  const traceViewer = $derived(
    scenario.traceUrl ? `https://trace.playwright.dev/?trace=${encodeURIComponent(scenario.traceUrl)}` : null,
  );

  async function set(v: HumanVerdict | null) {
    busy = true;
    try {
      await onverdict(v, note.trim() || null);
    } finally {
      busy = false;
    }
  }
</script>

<article
  id="scenario-{scenario.id}"
  class={['card scroll-mt-24 overflow-hidden transition', focused && 'ring-4 ring-brand/25']}
  data-testid="scenario-report"
  data-verdict={ai?.verdict ?? 'none'}
>
  <header class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
    <h3 class="min-w-0 flex-1 truncate font-semibold">{scenario.title}</h3>
    {#if scenario.attempt > 1}<span class="chip bg-surface-3 text-muted">
        {m.report_attempt({ n: scenario.attempt })}
      </span>{/if}
    {#if scenario.startedAt}<span class="chip bg-surface-3 text-muted tabular-nums">
        <Clock class="h-3 w-3" />{duration(scenario.startedAt, scenario.finishedAt)}
      </span>{/if}
    <VerdictBadge verdict={ai?.verdict ?? null} label="{m.report_ai()} · " />
    <VerdictBadge verdict={scenario.humanVerdict} label="{m.report_human()} · " />
  </header>

  {#if !ai && !scenario.actions.length}
    <p class="px-4 py-6 text-sm text-muted">{m.report_not_run()}</p>
  {:else}
    <div class="grid gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <div class="min-w-0 space-y-4">
        {#if ai}
          <p class="text-sm leading-relaxed">{ai.summary}</p>
          {#if ai.observations.length}
            <section>
              <h4 class="mb-1 text-xs font-semibold tracking-wide text-faint uppercase">
                {m.report_observations()}
              </h4>
              <ul class="space-y-0.5 text-sm text-muted">
                {#each ai.observations as o, i (i)}<li class="flex gap-2">
                    <span class="mt-2 h-1 w-1 shrink-0 rounded-full bg-faint"></span>{o}
                  </li>{/each}
              </ul>
            </section>
          {/if}
          {#if ai.checks.length}
            <section>
              <h4 class="mb-1 text-xs font-semibold tracking-wide text-faint uppercase">
                {m.report_checks()}
              </h4>
              <div class="overflow-x-auto rounded-xl border border-border">
                <table class="w-full text-left text-xs">
                  <thead class="bg-surface-2 text-faint">
                    <tr>
                      <th class="px-2 py-1.5"></th><th class="px-2 py-1.5">{m.report_check_expected()}</th><th
                        class="px-2 py-1.5"
                      >
                        {m.report_check_actual()}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each ai.checks as c, i (i)}
                      <tr class={['border-t border-border', !c.pass && 'bg-fail-soft/50']}>
                        <td class="px-2 py-1.5"><VerdictBadge verdict={c.pass ? 'pass' : 'fail'} /></td>
                        <td class="px-2 py-1.5">{c.expected}</td>
                        <td class={['px-2 py-1.5', !c.pass && 'font-medium text-fail']}>{c.actual}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </section>
          {/if}
        {/if}

        {#if scenario.actions.length}
          <section>
            <h4 class="mb-1.5 text-xs font-semibold tracking-wide text-faint uppercase">
              {m.report_timeline()} · {m.report_actions({ count: scenario.actions.length })}
            </h4>
            <Filmstrip actions={scenario.actions} />
          </section>
        {/if}

        <section>
          <button
            type="button"
            class="flex items-center gap-1 text-xs font-semibold tracking-wide text-faint uppercase hover:text-text"
            onclick={() => (showLogs = !showLogs)}
            aria-expanded={showLogs}
          >
            <ChevronDown class={['h-3.5 w-3.5 transition', !showLogs && '-rotate-90']} /><TerminalSquare
              class="h-3.5 w-3.5"
            />{m.report_logs()}
            <span
              class={[
                'chip ml-1 normal-case',
                scenario.logs.length ? 'bg-fail-soft text-fail' : 'bg-surface-3 text-muted',
              ]}
            >
              {scenario.logs.length}
            </span>
          </button>
          {#if showLogs}
            {#if scenario.logs.length}
              <ul
                class="scroll-thin mt-2 max-h-56 space-y-1 overflow-auto rounded-xl bg-surface-2 p-2 font-mono text-[11px]"
              >
                {#each scenario.logs as l, i (i)}
                  <li class="flex gap-2">
                    <span
                      class={[
                        'shrink-0 font-semibold',
                        l.kind === 'network' ? 'text-info' : l.level === 'error' ? 'text-fail' : 'text-warn',
                      ]}
                    >
                      {l.kind === 'network' ? 'NET' : (l.level ?? '').toUpperCase()}
                    </span>
                    <span class="min-w-0 break-all">
                      {l.text}{#if l.url}<span class="text-faint"> · {l.url}</span>{/if}
                    </span>
                  </li>
                {/each}
              </ul>
            {:else}<p class="mt-1 text-xs text-muted">{m.report_no_logs()}</p>{/if}
          {/if}
        </section>
      </div>

      <aside class="flex min-w-0 flex-col gap-3">
        {#if scenario.videoUrl}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video
            src={scenario.videoUrl}
            controls
            preload="metadata"
            class="w-full rounded-xl bg-black"
            aria-label={m.report_video()}
          ></video>
        {/if}
        {#if scenario.traceUrl}
          <div class="flex flex-wrap gap-2">
            <a class="btn-soft h-8 text-xs" href={traceViewer} target="_blank" rel="noreferrer">
              <Film class="h-3.5 w-3.5" />{m.report_trace()}<ExternalLink class="h-3 w-3" />
            </a>
            <a class="btn-ghost h-8 text-xs" href={scenario.traceUrl} download>
              <Download class="h-3.5 w-3.5" />{m.report_trace_download()}
            </a>
          </div>
        {/if}

        <div class="rounded-2xl border border-border bg-surface-2 p-3">
          <div class="flex gap-2">
            <button
              type="button"
              class={[
                'btn flex-1',
                scenario.humanVerdict === 'pass'
                  ? 'bg-pass text-white'
                  : 'border border-border bg-surface hover:border-pass hover:text-pass',
              ]}
              disabled={!canEdit || busy}
              onclick={() => set('pass')}
              data-testid="verdict-pass"
            >
              <ThumbsUp class="h-4 w-4" />{m.report_verdict_pass()}
            </button>
            <button
              type="button"
              class={[
                'btn flex-1',
                scenario.humanVerdict === 'fail'
                  ? 'bg-fail text-white'
                  : 'border border-border bg-surface hover:border-fail hover:text-fail',
              ]}
              disabled={!canEdit || busy}
              onclick={() => set('fail')}
              data-testid="verdict-fail"
            >
              <ThumbsDown class="h-4 w-4" />{m.report_verdict_fail()}
            </button>
            {#if scenario.humanVerdict && canEdit}
              <button
                type="button"
                class="btn-icon"
                aria-label={m.report_verdict_clear()}
                title={m.report_verdict_clear()}
                onclick={() => set(null)}
              >
                <Eraser class="h-4 w-4" />
              </button>
            {/if}
          </div>
          <textarea
            class="input mt-2 h-auto min-h-[60px] resize-y py-2 text-xs"
            placeholder={m.report_note_placeholder()}
            bind:value={note}
            disabled={!canEdit}
            onblur={() => {
              if (scenario.humanVerdict && note.trim() !== (scenario.humanNote ?? ''))
                void set(scenario.humanVerdict);
            }}></textarea>
        </div>
      </aside>
    </div>
  {/if}
</article>
