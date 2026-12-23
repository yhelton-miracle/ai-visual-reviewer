<script lang="ts">
  import { SendHorizontal, MessageSquareText } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store, input = $bindable() }: { store: RunStore; input?: HTMLInputElement } = $props();
  let text = $state('');
  let sent = $state(false);

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t || !store.instruct(t)) return;
    text = '';
    sent = true;
    setTimeout(() => (sent = false), 1800);
  }
</script>

<form class="card flex items-center gap-2 p-2 pl-3" onsubmit={submit} data-testid="instruct">
  <MessageSquareText class="h-4 w-4 shrink-0 text-brand" />
  <input
    bind:this={input}
    class="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
    placeholder={m.instruct_placeholder()}
    bind:value={text}
    maxlength={2000}
    disabled={!store.canControl}
  />
  {#if sent}<span class="chip animate-pop bg-pass-soft text-pass">{m.instruct_sent()}</span>{/if}
  <span class="kbd hidden sm:inline-flex">I</span>
  <button class="btn-primary" disabled={!store.canControl || !text.trim()}>
    <SendHorizontal class="h-4 w-4" />{m.instruct_send()}
  </button>
</form>
