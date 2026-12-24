<script lang="ts">
  import { onMount } from 'svelte';
  import { Camera, Hand, MousePointerClick } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot, { type Mood } from '#lib/components/Mascot.svelte';
  import { MODE_TONE, modeLabel, TONE_CLASS, TONE_DOT } from '#lib/ui/format.ts';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store, mood }: { store: RunStore; mood: Mood } = $props();
  const s = $derived(store.state);
  const takeover = $derived(s.mode === 'takeover');

  let canvas: HTMLCanvasElement | undefined = $state();
  let latest: Blob | null = null;
  let drawing = false;

  onMount(() => {
    const off = store.onFrame((jpeg) => {
      latest = new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
      if (!drawing) void draw();
    });
    return () => {
      off();
    };
  });

  // Draw only the newest frame; drop any that arrived while decoding.
  async function draw() {
    drawing = true;
    while (latest && canvas) {
      const blob = latest;
      latest = null;
      try {
        const bmp = await createImageBitmap(blob);
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width;
          canvas.height = bmp.height;
        }
        canvas.getContext('2d')?.drawImage(bmp, 0, 0);
        bmp.close();
      } catch {}
    }
    drawing = false;
  }

  // ── takeover input (§5.11) ────────────────────────────────────────────────
  function toPage(e: MouseEvent | WheelEvent) {
    const rect = canvas!.getBoundingClientRect();
    const meta = s.frameMeta ?? { deviceWidth: 1280, deviceHeight: 800, offsetTop: 0, pageScaleFactor: 1 };
    return {
      x: ((e.clientX - rect.left) / rect.width) * meta.deviceWidth,
      y: ((e.clientY - rect.top) / rect.height) * meta.deviceHeight - (meta.offsetTop ?? 0),
    };
  }
  const BUTTONS = ['left', 'middle', 'right'] as const;
  let lastMove = 0;
  function mouse(kind: 'move' | 'down' | 'up', e: MouseEvent) {
    if (!takeover || !canvas) return;
    if (kind === 'move') {
      const t = performance.now();
      if (t - lastMove < 33) return; // ≤ 30/s
      lastMove = t;
    }
    if (kind === 'down') canvas.focus();
    const { x, y } = toPage(e);
    store.send({
      type: 'input.mouse',
      kind,
      x,
      y,
      button: kind === 'move' ? (e.buttons & 1 ? 'left' : 'none') : (BUTTONS[e.button] ?? 'left'),
      clickCount: kind === 'move' ? 0 : Math.min(3, Math.max(1, e.detail || 1)),
    });
  }
  function wheel(e: WheelEvent) {
    if (!takeover) return;
    e.preventDefault();
    const { x, y } = toPage(e);
    store.send({ type: 'input.wheel', x, y, deltaX: e.deltaX, deltaY: e.deltaY });
  }
  function key(kind: 'down' | 'up', e: KeyboardEvent) {
    if (!takeover) return;
    e.preventDefault();
    e.stopPropagation();
    const modifiers = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    const text =
      kind === 'down'
        ? e.key === 'Enter'
          ? '\r'
          : e.key.length === 1 && !e.ctrlKey && !e.metaKey
            ? e.key
            : undefined
        : undefined;
    store.send({ type: 'input.key', kind, key: e.key, code: e.code, modifiers, ...(text ? { text } : {}) });
  }

  function saveFrame() {
    canvas?.toBlob((b) => {
      if (!b) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = `air-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, 'image/png');
  }

  const aspect = $derived(
    s.frameMeta ? `${s.frameMeta.deviceWidth} / ${s.frameMeta.deviceHeight}` : '1280 / 800',
  );
  // A phone screen is tall: fit it to the viewport height instead of the panel width,
  // so the whole screen stays visible.
  const frameWidth = $derived(
    s.frameMeta ? `min(100%, calc(78vh * ${s.frameMeta.deviceWidth} / ${s.frameMeta.deviceHeight}))` : '100%',
  );
</script>

<div
  class={[
    'relative overflow-hidden rounded-2xl border bg-surface shadow-lift transition-[box-shadow,border-color]',
    takeover
      ? 'border-info shadow-[0_0_0_4px_color-mix(in_oklch,var(--info)_35%,transparent)]'
      : 'border-border',
    s.mode === 'awaiting_approval' &&
      'border-warn shadow-[0_0_0_4px_color-mix(in_oklch,var(--warn)_35%,transparent)]',
  ]}
>
  <!-- toolbar (like a browser window) -->
  <div class="flex h-10 items-center gap-2 border-b border-border bg-surface-2 px-3">
    <span class="mr-1 flex gap-1.5" aria-hidden="true">
      <span class="h-2.5 w-2.5 rounded-full bg-[oklch(0.75_0.15_25)]"></span>
      <span class="h-2.5 w-2.5 rounded-full bg-[oklch(0.85_0.14_85)]"></span>
      <span class="h-2.5 w-2.5 rounded-full bg-[oklch(0.78_0.14_150)]"></span>
    </span>
    <span class={['chip', TONE_CLASS[MODE_TONE[s.mode]]]} data-testid="mode-badge" data-mode={s.mode}>
      <span
        class={[
          'h-1.5 w-1.5 rounded-full',
          TONE_DOT[MODE_TONE[s.mode]],
          { 'animate-pulse': s.mode === 'playing' },
        ]}
      ></span>
      {modeLabel(s.mode)}
    </span>
    {#if s.pendingAction && s.mode !== 'takeover'}
      <span class="chip min-w-0 animate-slide-up truncate bg-surface text-muted ring-1 ring-border">
        <MousePointerClick class="h-3 w-3 shrink-0 text-brand" />
        <span class="truncate">
          {s.pendingAction.tool} · {s.pendingAction.targetLabel ?? s.pendingAction.reason}
        </span>
      </span>
    {/if}
    <span class="ml-auto flex shrink-0 items-center gap-2">
      {#if s.hasFrame}<span class="font-mono text-[10px] text-faint">{m.live_fps({ fps: s.fps })}</span>{/if}
      <button
        type="button"
        class="btn-icon h-7 w-7"
        title={m.live_snapshot_frame()}
        aria-label={m.live_snapshot_frame()}
        onclick={saveFrame}
        disabled={!s.hasFrame}
      >
        <Camera class="h-3.5 w-3.5" />
      </button>
    </span>
  </div>
  <div class="flex justify-center bg-[oklch(0.16_0.02_290)]">
    <div class="relative w-full" style:aspect-ratio={aspect} style:width={frameWidth}>
      <canvas
        bind:this={canvas}
        class={[
          'block h-full w-full object-contain',
          takeover ? 'cursor-crosshair' : 'cursor-default',
          { invisible: !s.hasFrame },
        ]}
        tabindex={takeover ? 0 : -1}
        data-testid="live-canvas"
        onmousemove={(e) => mouse('move', e)}
        onmousedown={(e) => mouse('down', e)}
        onmouseup={(e) => mouse('up', e)}
        oncontextmenu={(e) => takeover && e.preventDefault()}
        onwheel={wheel}
        onkeydown={(e) => key('down', e)}
        onkeyup={(e) => key('up', e)}
      ></canvas>

      {#if !s.hasFrame}
        <div class="absolute inset-0 grid place-items-center">
          <div class="flex flex-col items-center gap-3 text-center text-white/70">
            <Mascot size={64} {mood} />
            <p class="max-w-xs text-sm">{s.workerOnline ? m.live_no_frame() : m.mood_offline()}</p>
          </div>
        </div>
      {/if}

      {#if takeover}
        <div class="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <span class="chip animate-pop bg-info px-3 py-1 text-sm text-white shadow-lift">
            <Hand class="h-3.5 w-3.5" />{m.mood_takeover()}
          </span>
        </div>
      {/if}
    </div>
  </div>
</div>
