<script lang="ts">
  import { Dialog } from 'bits-ui';
  import { ThumbsUp, ThumbsDown, SendHorizontal } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import type { RunStore } from '#lib/run/runStore.svelte.ts';

  let { store }: { store: RunStore } = $props();
  const q = $derived(store.state.question);
  let open = $derived(!!q && store.state.role === 'reviewer');
  let answer = $state('');

  function send(text: string) {
    if (!q || !text.trim()) return;
    store.answer(q.questionId, text.trim());
    answer = '';
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-[oklch(0.2_0.05_290/0.35)] backdrop-blur-[2px]" />
    <Dialog.Content
      class="card animate-pop fixed top-1/2 left-1/2 z-50 w-[min(520px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-6 shadow-lift"
      data-testid="question-dialog"
    >
      <div class="flex items-start gap-3">
        <Mascot size={44} mood="question" />
        <div class="min-w-0 flex-1">
          <Dialog.Title class="text-xs font-semibold tracking-wide text-faint uppercase">
            {m.question_title()}
          </Dialog.Title>
          <Dialog.Description class="mt-1 text-base font-medium whitespace-pre-wrap">
            {q?.question}
          </Dialog.Description>
        </div>
      </div>
      <div class="mt-5 flex gap-2">
        <button type="button" class="btn-soft flex-1" onclick={() => send(m.question_looks_right())}>
          <ThumbsUp class="h-4 w-4 text-pass" />{m.question_looks_right()}
        </button>
        <button type="button" class="btn-soft flex-1" onclick={() => send(m.question_looks_wrong())}>
          <ThumbsDown class="h-4 w-4 text-fail" />{m.question_looks_wrong()}
        </button>
      </div>
      <form class="mt-3 flex gap-2" onsubmit={(e) => (e.preventDefault(), send(answer))}>
        <input
          class="input flex-1"
          placeholder={m.question_placeholder()}
          bind:value={answer}
          maxlength={4000}
        />
        <button class="btn-primary" disabled={!answer.trim()}>
          <SendHorizontal class="h-4 w-4" />{m.question_send()}
        </button>
      </form>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
