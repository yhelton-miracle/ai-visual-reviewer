<script lang="ts" module>
  export type Mood =
    'idle' | 'working' | 'waiting' | 'question' | 'paused' | 'takeover' | 'done' | 'failed' | 'offline';
</script>

<script lang="ts">
  // "Miru" (見る, "to look") — a small reviewer companion whose face mirrors what the run needs from you.
  let { mood = 'idle', size = 40, label }: { mood?: Mood; size?: number; label?: string } = $props();

  const look = $derived(
    mood === 'working' ? 'translate(2 0)' : mood === 'takeover' ? 'translate(1.5 1.5)' : 'translate(0 0)',
  );
</script>

<span
  class={['relative inline-flex shrink-0', { 'animate-float': mood !== 'offline' && mood !== 'paused' }]}
  style:width="{size}px"
  style:height="{size}px"
  role="img"
  aria-label={label ?? mood}
>
  <svg viewBox="0 0 64 64" width={size} height={size} class="overflow-visible">
    <defs>
      <linearGradient id="miru-body" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="var(--brand)" />
        <stop offset="1" stop-color="var(--brand-2)" />
      </linearGradient>
    </defs>
    <!-- antenna -->
    <line x1="32" y1="9" x2="32" y2="3" stroke="var(--brand)" stroke-width="2.5" stroke-linecap="round" />
    <circle
      cx="32"
      cy="3"
      r="3"
      class={[mood === 'waiting' || mood === 'question' ? 'fill-[var(--warn)]' : 'fill-[var(--brand-2)]']}
    >
      {#if mood === 'working' || mood === 'waiting'}
        <animate attributeName="opacity" values="1;.35;1" dur="1.2s" repeatCount="indefinite" />
      {/if}
    </circle>
    <!-- body -->
    <rect x="5" y="9" width="54" height="46" rx="18" fill="url(#miru-body)" />
    <rect x="11" y="15" width="42" height="32" rx="13" fill="white" opacity=".95" />
    <!-- cheeks -->
    <ellipse cx="17" cy="38" rx="3.5" ry="2" fill="var(--brand-2)" opacity=".35" />
    <ellipse cx="47" cy="38" rx="3.5" ry="2" fill="var(--brand-2)" opacity=".35" />
    <!-- eyes -->
    <g transform={look} style="transition: transform .4s ease">
      {#if mood === 'done'}
        <path d="M20 31 q4 -5 8 0" stroke="#2e1065" stroke-width="2.6" fill="none" stroke-linecap="round" />
        <path d="M36 31 q4 -5 8 0" stroke="#2e1065" stroke-width="2.6" fill="none" stroke-linecap="round" />
      {:else if mood === 'paused' || mood === 'offline'}
        <path d="M20 31 q4 3 8 0" stroke="#2e1065" stroke-width="2.6" fill="none" stroke-linecap="round" />
        <path d="M36 31 q4 3 8 0" stroke="#2e1065" stroke-width="2.6" fill="none" stroke-linecap="round" />
      {:else if mood === 'failed'}
        <path d="M20 27 l7 6 M27 27 l-7 6" stroke="#2e1065" stroke-width="2.6" stroke-linecap="round" />
        <path d="M37 27 l7 6 M44 27 l-7 6" stroke="#2e1065" stroke-width="2.6" stroke-linecap="round" />
      {:else}
        <g class="animate-blink" style="transform-origin: 32px 30px">
          <ellipse
            cx="24"
            cy="30"
            rx={mood === 'waiting' ? 4.4 : 3.6}
            ry={mood === 'waiting' ? 5 : 4.2}
            fill="#2e1065"
          />
          <ellipse
            cx="40"
            cy="30"
            rx={mood === 'waiting' ? 4.4 : 3.6}
            ry={mood === 'question' ? 2.6 : mood === 'waiting' ? 5 : 4.2}
            fill="#2e1065"
          />
          <circle cx="25.4" cy="28.4" r="1.3" fill="white" />
          <circle cx="41.4" cy="28.4" r="1.3" fill="white" />
        </g>
      {/if}
    </g>
    <!-- mouth -->
    {#if mood === 'done' || mood === 'idle' || mood === 'takeover'}
      <path d="M28 39 q4 3.5 8 0" stroke="#2e1065" stroke-width="2.2" fill="none" stroke-linecap="round" />
    {:else if mood === 'failed'}
      <path d="M28 41 q4 -3 8 0" stroke="#2e1065" stroke-width="2.2" fill="none" stroke-linecap="round" />
    {:else if mood === 'waiting'}
      <ellipse cx="32" cy="40" rx="2.4" ry="2" fill="#2e1065" />
    {:else}
      <path d="M29 40 h6" stroke="#2e1065" stroke-width="2.2" stroke-linecap="round" />
    {/if}
  </svg>
  {#if mood === 'question'}
    <span
      class="absolute -top-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-warn text-[10px] font-bold text-white shadow-soft"
    >
      ?
    </span>
  {:else if mood === 'offline'}
    <span class="absolute -top-1 -right-0.5 text-[10px] font-bold text-faint">z<sup>z</sup></span>
  {:else if mood === 'waiting'}
    <span class="animate-pulse-ring absolute inset-0 rounded-[40%]"></span>
  {/if}
</span>
