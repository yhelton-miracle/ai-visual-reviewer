<script lang="ts" module>
  import type { FeedbackKind } from '@air/shared';

  export interface CommentPrefill {
    featureId: string | null;
    featureTitle?: string | null;
    attempt?: number | null;
    scenarioId?: string | null;
    actionId?: string | null;
    kind?: FeedbackKind;
    checklistItem?: string | null;
    body?: string;
  }
</script>

<script lang="ts">
  import { Dialog } from 'bits-ui';
  import { Camera, Eraser, PenLine, PauseCircle, X, Sparkles } from '@lucide/svelte';
  import type { FeedbackView, Severity } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import {
    api,
    defaultSeverity,
    KIND_ICON,
    KINDS,
    kindLabel,
    SEVERITIES,
    SEVERITY_CLASS,
    severityLabel,
  } from '#lib/review/labels.ts';

  /**
   * "+ Comment" drawer (§5.22). Opens prefilled with the current feature/attempt/scenario/action, attaches the
   * newest canvas frame by default and lets the reviewer draw on it before saving.
   */
  let {
    open = $bindable(false),
    runId,
    prefill,
    frame,
    videoTsMs = null,
    checklistItems = [],
    paused = false,
    onsaved,
  }: {
    open?: boolean;
    runId: string;
    prefill: CommentPrefill;
    frame: Blob | null;
    videoTsMs?: number | null;
    checklistItems?: string[];
    paused?: boolean;
    onsaved?: (f: FeedbackView) => void;
  } = $props();

  let kind = $state<FeedbackKind>('bug');
  let severity = $state<Severity>('major');
  let severityTouched = $state(false);
  let body = $state('');
  let checklistItem = $state<string>('');
  let attach = $state(true);
  let markup = $state(false);
  let hasInk = $state(false);
  let saving = $state(false);
  let err = $state<string | null>(null);
  let canvas: HTMLCanvasElement | undefined = $state();
  let textarea: HTMLTextAreaElement | undefined = $state();
  let img: ImageBitmap | null = null;

  // Reset the form every time the drawer opens.
  $effect(() => {
    if (!open) return;
    kind = prefill.kind ?? 'bug';
    severity = defaultSeverity(kind);
    severityTouched = false;
    body = prefill.body ?? '';
    checklistItem = prefill.checklistItem ?? '';
    attach = !!frame;
    markup = false;
    hasInk = false;
    err = null;
    queueMicrotask(() => textarea?.focus());
  });
  $effect(() => {
    if (!severityTouched) severity = defaultSeverity(kind);
  });

  // Paint the frame whenever the canvas or the frame changes.
  $effect(() => {
    const c = canvas;
    const f = frame;
    if (!c || !f || !attach) return;
    let cancelled = false;
    void createImageBitmap(f).then((bmp) => {
      if (cancelled) return bmp.close();
      img?.close();
      img = bmp;
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d')?.drawImage(bmp, 0, 0);
      hasInk = false;
    });
    return () => {
      cancelled = true;
    };
  });

  // ── markup (pointer drawing) ──
  let drawing = false;
  let last: { x: number; y: number } | null = null;
  function pos(e: PointerEvent) {
    const r = canvas!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * canvas!.width,
      y: ((e.clientY - r.top) / r.height) * canvas!.height,
    };
  }
  function down(e: PointerEvent) {
    if (!markup || !canvas) return;
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    last = pos(e);
  }
  function move(e: PointerEvent) {
    if (!drawing || !canvas || !last) return;
    const p = pos(e);
    const ctx = canvas.getContext('2d')!;
    ctx.strokeStyle = '#ff2d78';
    ctx.lineWidth = Math.max(3, canvas.width / 260);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last = p;
    hasInk = true;
  }
  function up() {
    drawing = false;
    last = null;
  }
  function clearInk() {
    if (!canvas || !img) return;
    canvas.getContext('2d')?.drawImage(img, 0, 0);
    hasInk = false;
  }

  async function screenshotBase64(): Promise<string | undefined> {
    if (!attach || !frame) return undefined;
    if (canvas && hasInk) return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    const buf = new Uint8Array(await frame.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  const KIND_OPTS = KINDS.map((k) => ({ k, Icon: KIND_ICON[k] }));

  const QUICK: Record<FeedbackKind, string[]> = {
    not_implemented: ['Missing: ', 'The ticket asks for … but it is not there.'],
    insufficient: ['Only partly done: ', 'Works, but not for '],
    bug: ['Clicking … does nothing.', 'An error appears: ', 'Data is lost after '],
    ux: ['Text is cut off.', 'Hard to find.', 'Spacing/alignment looks off.'],
    question: ['Is it intended that '],
    other: [],
  };

  async function save() {
    if (!body.trim() || saving) return;
    saving = true;
    err = null;
    try {
      const shot = await screenshotBase64();
      const fb = await api<FeedbackView>(`/api/runs/${runId}/feedback`, 'POST', {
        featureId: prefill.featureId,
        scenarioId: prefill.scenarioId ?? null,
        actionId: prefill.actionId ?? null,
        attempt: prefill.attempt ?? null,
        kind,
        severity,
        body: body.trim(),
        checklistItem: checklistItem || null,
        ...(shot ? { screenshotJpegBase64: shot, videoTsMs } : {}),
      });
      onsaved?.(fb);
      open = false;
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  function onKey(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void save();
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.35)] backdrop-blur-[2px]" />
    <Dialog.Content
      class="animate-slide-in fixed top-0 right-0 z-50 flex h-dvh w-[min(520px,100vw)] flex-col border-l border-border bg-surface shadow-lift"
      data-testid="comment-drawer"
      onkeydown={onKey}
    >
      <header class="flex items-start gap-3 border-b border-border px-5 py-4">
        <div class="min-w-0 flex-1">
          <Dialog.Title class="text-lg font-bold tracking-tight">{m.comment_title()}</Dialog.Title>
          {#if prefill.featureTitle}
            <p class="truncate text-xs text-muted">
              {m.comment_context({ feature: prefill.featureTitle, attempt: prefill.attempt ?? 1 })}
            </p>
          {/if}
        </div>
        <Dialog.Close class="btn-icon" aria-label={m.close()}><X class="h-4 w-4" /></Dialog.Close>
      </header>

      <div class="scroll-thin flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {#if paused}
          <p class="flex items-center gap-2 rounded-xl bg-info-soft px-3 py-2 text-xs text-info">
            <PauseCircle class="h-4 w-4" />{m.comment_paused_note()}
          </p>
        {/if}

        <fieldset>
          <legend class="mb-2 text-xs font-semibold tracking-wide text-faint uppercase">
            {m.comment_kind()}
          </legend>
          <div class="grid grid-cols-3 gap-1.5" role="radiogroup">
            {#each KIND_OPTS as { k, Icon } (k)}
              <button
                type="button"
                role="radio"
                aria-checked={kind === k}
                class={[
                  'flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-xs font-medium transition',
                  kind === k
                    ? 'border-brand bg-brand-soft text-brand-ink shadow-glow'
                    : 'border-border text-muted hover:border-border-strong hover:text-text',
                ]}
                onclick={() => (kind = k)}
                data-testid="kind-{k}"
              >
                <Icon class="h-4 w-4" />{kindLabel(k)}
              </button>
            {/each}
          </div>
        </fieldset>

        <fieldset>
          <legend class="mb-2 text-xs font-semibold tracking-wide text-faint uppercase">
            {m.comment_severity()}
          </legend>
          <div class="flex gap-1.5">
            {#each SEVERITIES as sv (sv)}
              <button
                type="button"
                class={[
                  'chip px-3 py-1 text-xs ring-1 transition',
                  severity === sv
                    ? `${SEVERITY_CLASS[sv]} ring-transparent`
                    : 'bg-surface ring-border text-muted',
                ]}
                aria-pressed={severity === sv}
                onclick={() => {
                  severity = sv;
                  severityTouched = true;
                }}
              >
                {severityLabel(sv)}
              </button>
            {/each}
          </div>
        </fieldset>

        <div>
          <label
            for="comment-body"
            class="mb-2 block text-xs font-semibold tracking-wide text-faint uppercase"
          >
            {m.comment_body()}
          </label>
          <textarea
            id="comment-body"
            bind:this={textarea}
            bind:value={body}
            rows="4"
            class="input min-h-24 w-full resize-y py-2"
            placeholder={m.comment_body_placeholder()}
            data-testid="comment-body"></textarea>
          {#if QUICK[kind].length}
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <span class="flex items-center gap-1 text-[11px] text-faint">
                <Sparkles class="h-3 w-3" />{m.comment_quick()}
              </span>
              {#each QUICK[kind] as q (q)}
                <button
                  type="button"
                  class="chip bg-surface-2 text-[11px] text-muted ring-1 ring-border hover:text-text"
                  onclick={() => {
                    body = body ? `${body.trimEnd()} ${q}` : q;
                    textarea?.focus();
                  }}
                >
                  {q}
                </button>
              {/each}
            </div>
          {/if}
        </div>

        {#if checklistItems.length}
          <div>
            <label
              for="comment-check"
              class="mb-2 block text-xs font-semibold tracking-wide text-faint uppercase"
            >
              {m.comment_checklist_item()}
            </label>
            <select id="comment-check" class="input w-full" bind:value={checklistItem}>
              <option value="">{m.comment_none()}</option>
              {#each checklistItems as c (c)}<option value={c}>{c}</option>{/each}
            </select>
          </div>
        {/if}

        {#if frame}
          <div>
            <div class="mb-2 flex items-center gap-2">
              <label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  class="accent-[var(--brand)]"
                  bind:checked={attach}
                  data-testid="comment-attach"
                />
                <Camera class="h-4 w-4 text-muted" />{m.comment_attach()}
              </label>
              {#if attach}
                <span class="ml-auto flex gap-1">
                  <button
                    type="button"
                    class={['btn-ghost h-7 px-2 text-xs', markup && 'bg-brand-soft text-brand-ink']}
                    aria-pressed={markup}
                    onclick={() => (markup = !markup)}
                  >
                    <PenLine class="h-3.5 w-3.5" />{m.comment_markup()}
                  </button>
                  {#if hasInk}
                    <button type="button" class="btn-ghost h-7 px-2 text-xs" onclick={clearInk}>
                      <Eraser class="h-3.5 w-3.5" />{m.comment_clear_markup()}
                    </button>
                  {/if}
                </span>
              {/if}
            </div>
            {#if attach}
              <canvas
                bind:this={canvas}
                class={[
                  'w-full touch-none rounded-xl border border-border bg-surface-3',
                  markup ? 'cursor-crosshair ring-2 ring-brand/50' : '',
                ]}
                onpointerdown={down}
                onpointermove={move}
                onpointerup={up}
                onpointercancel={up}
                data-testid="comment-frame"
              ></canvas>
            {/if}
          </div>
        {/if}
      </div>

      <footer class="flex items-center gap-2 border-t border-border bg-surface-2 px-5 py-3">
        {#if err}<p class="min-w-0 flex-1 truncate text-xs text-fail" role="alert">{err}</p>{:else}<span
            class="flex-1"
          ></span>{/if}
        <Dialog.Close class="btn-ghost h-9 text-sm">{m.ctl_cancel()}</Dialog.Close>
        <button
          type="button"
          class="btn-primary h-9 text-sm"
          disabled={!body.trim() || saving}
          onclick={save}
          data-testid="comment-save"
        >
          {m.comment_save()}<span class="kbd border-white/30 bg-white/15 text-white">⌘↵</span>
        </button>
      </footer>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
