<script lang="ts">
  import { Languages } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale, locales, setLocale, type Locale } from '#lib/paraglide/runtime.js';

  const NAMES: Record<Locale, string> = { en: 'English', ja: '日本語' };
  const current = getLocale();
</script>

<div
  class="flex items-center rounded-xl border border-border bg-surface p-0.5"
  role="group"
  aria-label={m.language()}
>
  <Languages class="mx-1.5 h-3.5 w-3.5 text-faint" aria-hidden="true" />
  {#each locales as l (l)}
    <button
      type="button"
      class={[
        'rounded-lg px-2 py-1 text-xs font-medium transition',
        l === current ? 'bg-brand-soft text-brand-ink' : 'text-muted hover:text-text',
      ]}
      aria-pressed={l === current}
      lang={l}
      title={NAMES[l]}
      onclick={() => setLocale(l)}
    >
      {l === 'ja' ? '日本語' : 'EN'}
    </button>
  {/each}
</div>
