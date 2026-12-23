<script lang="ts">
  import type { Line, Seg } from '#lib/review/preview.ts';

  /** Renders preview lines as escaped text nodes (never {@html}). */
  let { lines, tone = 'github' }: { lines: Line[]; tone?: 'github' | 'slack' } = $props();
  const quoteCls = $derived(
    tone === 'slack'
      ? 'border-l-4 border-[#dddddd] pl-3 dark:border-white/20'
      : 'border-l-4 border-border pl-3 text-muted',
  );
</script>

{#snippet segs(list: Seg[])}
  {#each list as s, i (i)}
    {#if s.t === 'bold'}<strong class="font-semibold">{s.v}</strong>
    {:else if s.t === 'em'}<em class="text-muted">{s.v}</em>
    {:else if s.t === 'code'}<code class="rounded bg-surface-3 px-1 font-mono text-[0.85em]">{s.v}</code>
    {:else if s.t === 'link'}<a
        class="text-[#1264a3] hover:underline dark:text-[#4aa3ff]"
        href={s.href}
        target="_blank"
        rel="noreferrer"
      >
        {s.v}
      </a>
    {:else if s.t === 'mention'}<span
        class="rounded bg-[#e8f5fa] px-0.5 text-[#1264a3] dark:bg-[#1d3a4f] dark:text-[#64b5ff]"
      >
        {s.v}
      </span>
    {:else if s.v === '\n'}<br />
    {:else}{s.v}{/if}
  {/each}
{/snippet}

<div class="space-y-1 text-sm leading-relaxed">
  {#each lines as l, i (i)}
    {#if l.kind === 'blank'}<div class="h-1.5"></div>
    {:else if l.kind === 'h2'}<h3 class="border-b border-border pb-1 text-lg font-semibold">
        {@render segs(l.segs)}
      </h3>
    {:else if l.kind === 'h3'}<h4 class="pt-1 text-base font-semibold">{@render segs(l.segs)}</h4>
    {:else if l.kind === 'li'}<div class="flex gap-2 pl-1">
        <span class="text-faint">•</span><span class="min-w-0">{@render segs(l.segs)}</span>
      </div>
    {:else if l.kind === 'task'}<div class="flex gap-2 pl-1">
        <span class="mt-1 h-3.5 w-3.5 shrink-0 rounded border border-border-strong"></span><span>
          {@render segs(l.segs)}
        </span>
      </div>
    {:else if l.kind === 'quote'}<div class={quoteCls}>{@render segs(l.segs)}</div>
    {:else if l.kind === 'sub'}<div class="text-xs text-faint">{@render segs(l.segs)}</div>
    {:else}<p class="min-h-[1em] whitespace-pre-wrap">{@render segs(l.segs)}</p>{/if}
  {/each}
</div>
