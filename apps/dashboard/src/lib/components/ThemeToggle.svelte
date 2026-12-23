<script lang="ts">
  import { Moon, Sun } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { theme } from '#lib/ui/theme.svelte.ts';
</script>

<button
  type="button"
  class="btn-icon"
  title={m.theme_toggle()}
  aria-label={m.theme_toggle()}
  onclick={() => theme.toggle()}
>
  {#if theme.dark}<Sun class="h-4 w-4" />{:else}<Moon class="h-4 w-4" />{/if}
</button>
