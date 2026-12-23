<script lang="ts">
  import { Dialog } from 'bits-ui';
  import { ChevronLeft, ChevronRight, X, ShieldCheck, ShieldX, Hand, TriangleAlert } from '@lucide/svelte';
  import type { ReportAction } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';

  /** Action timeline as a filmstrip of "after" frames; click opens a before/after lightbox (← → to browse). */
  let { actions }: { actions: ReportAction[] } = $props();
  let open: number | null = $state(null);
  const cur = $derived(open === null ? null : actions[open]);
  const label = (a: ReportAction) =>
    a.targetLabel ??
    (typeof a.args === 'object' && a.args && 'url' in a.args ? String((a.args as { url: unknown }).url) : '');

  function onKey(e: KeyboardEvent) {
    if (open === null) return;
    if (e.key === 'ArrowRight') open = Math.min(actions.length - 1, open + 1);
    else if (e.key === 'ArrowLeft') open = Math.max(0, open - 1);
  }
</script>

<svelte:window onkeydown={onKey} />

<ol class="scroll-thin flex gap-2 overflow-x-auto pb-2" data-testid="filmstrip">
  {#each actions as a, i (a.id)}
    <li class="w-36 shrink-0">
      <button
        type="button"
        class={[
          'group block w-full overflow-hidden rounded-xl border bg-surface-2 text-left transition hover:-translate-y-0.5 hover:shadow-lift',
          a.ok === false ? 'border-fail/50' : 'border-border',
        ]}
        onclick={() => (open = i)}
      >
        <div class="relative aspect-[16/10] bg-surface-3">
          {#if a.shotAfter ?? a.shotBefore}
            <img
              src={a.shotAfter ?? a.shotBefore}
              alt=""
              loading="lazy"
              class="h-full w-full object-cover object-top"
            />
          {:else}
            <div class="grid h-full place-items-center font-mono text-[10px] text-faint">{a.tool}</div>
          {/if}
          <span class="absolute top-1 left-1 rounded-md bg-black/55 px-1 font-mono text-[10px] text-white">
            {a.seq}
          </span>
          {#if a.decision === 'rejected'}<ShieldX
              class="absolute top-1 right-1 h-4 w-4 rounded bg-fail p-0.5 text-white"
            />{:else if a.decision === 'approved'}<ShieldCheck
              class="absolute top-1 right-1 h-4 w-4 rounded bg-pass p-0.5 text-white"
            />{/if}
          {#if a.duringTakeover}<Hand
              class="absolute right-1 bottom-1 h-4 w-4 rounded bg-info p-0.5 text-white"
            />{/if}
        </div>
        <div class="px-2 py-1.5">
          <div class="flex items-center gap-1 font-mono text-[11px] font-semibold">
            {#if a.ok === false}<TriangleAlert class="h-3 w-3 text-fail" />{/if}{a.tool}
          </div>
          <div class="truncate text-[11px] text-muted" title={label(a)}>{label(a) || a.reason}</div>
        </div>
      </button>
    </li>
  {/each}
</ol>

<Dialog.Root open={open !== null} onOpenChange={(o) => !o && (open = null)}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.15_0.03_290/0.8)] backdrop-blur-sm" />
    <Dialog.Content class="fixed inset-4 z-50 flex flex-col gap-3 outline-none" data-testid="lightbox">
      {#if cur && open !== null}
        <div class="flex items-center gap-3 text-white">
          <Dialog.Title class="font-mono text-sm font-semibold">#{cur.seq} {cur.tool}</Dialog.Title>
          <span class="truncate text-sm opacity-80">{label(cur)} — {cur.reason}</span>
          {#if cur.decision === 'approved' && cur.decidedBy}<span class="chip bg-pass text-white">
              {m.report_approved({ who: cur.decidedBy })}
            </span>{/if}
          {#if cur.decision === 'rejected' && cur.decidedBy}<span class="chip bg-fail text-white">
              {m.report_rejected({ who: cur.decidedBy })}{cur.rejectReason ? `: ${cur.rejectReason}` : ''}
            </span>{/if}
          {#if cur.duringTakeover}<span class="chip bg-info text-white">{m.report_takeover()}</span>{/if}
          <span class="ml-auto text-xs opacity-70">{open + 1} / {actions.length}</span>
          <Dialog.Close class="btn-icon text-white hover:bg-white/10" aria-label={m.close()}>
            <X class="h-5 w-5" />
          </Dialog.Close>
        </div>
        {#if cur.error}<p class="rounded-xl bg-fail px-3 py-2 text-sm text-white">{cur.error}</p>{/if}
        <div class="grid min-h-0 flex-1 gap-3 md:grid-cols-2">
          {#each [[m.report_before(), cur.shotBefore], [m.report_after(), cur.shotAfter]] as [title, src] (title)}
            <figure class="flex min-h-0 flex-col gap-1">
              <figcaption class="text-xs font-semibold tracking-wide text-white/70 uppercase">
                {title}
              </figcaption>
              {#if src}<img
                  {src}
                  alt={title}
                  class="min-h-0 flex-1 rounded-xl bg-white/5 object-contain"
                />{:else}<div
                  class="grid flex-1 place-items-center rounded-xl bg-white/5 text-sm text-white/50"
                >
                  —
                </div>{/if}
            </figure>
          {/each}
        </div>
        <div class="flex justify-center gap-2">
          <button
            type="button"
            class="btn-icon text-white hover:bg-white/10"
            disabled={open === 0}
            onclick={() => open !== null && (open = Math.max(0, open - 1))}
            aria-label="previous"
          >
            <ChevronLeft class="h-5 w-5" />
          </button>
          <button
            type="button"
            class="btn-icon text-white hover:bg-white/10"
            disabled={open === actions.length - 1}
            onclick={() => open !== null && (open = Math.min(actions.length - 1, open + 1))}
            aria-label="next"
          >
            <ChevronRight class="h-5 w-5" />
          </button>
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
