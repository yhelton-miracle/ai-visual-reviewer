<script lang="ts">
  import { Bot, Check, ImageOff, Pencil, Trash2, X, Film } from '@lucide/svelte';
  import type { FeedbackKind, FeedbackPatch, FeedbackView, Severity } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import {
    KIND_ICON,
    KINDS,
    kindLabel,
    SEVERITIES,
    SEVERITY_CLASS,
    severityLabel,
  } from '#lib/review/labels.ts';

  /** One feedback row: inline edit, AI-suggestion accept/dismiss, screenshot thumbnail (§5.22–5.23). */
  let {
    feedback,
    editable = false,
    onpatch,
    ondelete,
  }: {
    feedback: FeedbackView;
    editable?: boolean;
    onpatch?: (patch: FeedbackPatch) => Promise<void> | void;
    ondelete?: () => Promise<void> | void;
  } = $props();

  const Icon = $derived(KIND_ICON[feedback.kind]);
  const draft = $derived(feedback.source === 'ai_suggestion' && feedback.state === 'draft');
  const dismissed = $derived(feedback.state === 'dismissed');
  // Always via the auth-protected dashboard route: works for presigned URLs and raw keys alike.
  const shot = $derived(
    feedback.screenshotKey
      ? `/runs/${feedback.runId}/feedback/${feedback.id}/screenshot?v=${encodeURIComponent(feedback.updatedAt)}`
      : null,
  );

  let editing = $state(false);
  let kind = $state<FeedbackKind>('bug');
  let severity = $state<Severity>('major');
  let body = $state('');
  let zoom = $state(false);
  function edit() {
    kind = feedback.kind;
    severity = feedback.severity;
    body = feedback.body;
    editing = true;
  }
  async function save() {
    await onpatch?.({ kind, severity, body: body.trim() });
    editing = false;
  }
  const ts = (ms: number) =>
    `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
</script>

<li
  class={[
    'group relative flex gap-3 rounded-xl border p-3 transition',
    draft ? 'border-dashed border-brand/40 bg-brand-soft/40' : 'border-border bg-surface',
    dismissed && 'opacity-55',
  ]}
  data-testid="feedback-item"
  data-state={feedback.state}
>
  <span
    class={[
      'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
      draft ? 'bg-brand text-white' : 'bg-surface-3 text-muted',
    ]}
  >
    {#if draft}<Bot class="h-4 w-4" />{:else}<Icon class="h-4 w-4" />{/if}
  </span>

  <div class="min-w-0 flex-1">
    {#if editing}
      <div class="space-y-2">
        <div class="flex flex-wrap gap-1.5">
          <select class="input h-8 py-0 text-xs" bind:value={kind} aria-label={m.comment_kind()}>
            {#each KINDS as k (k)}<option value={k}>{kindLabel(k)}</option>{/each}
          </select>
          <select class="input h-8 py-0 text-xs" bind:value={severity} aria-label={m.comment_severity()}>
            {#each SEVERITIES as sv (sv)}<option value={sv}>{severityLabel(sv)}</option>{/each}
          </select>
        </div>
        <textarea class="input w-full py-2 text-sm" rows="3" bind:value={body}></textarea>
        <div class="flex gap-1.5">
          <button type="button" class="btn-primary h-8 text-xs" disabled={!body.trim()} onclick={save}>
            <Check class="h-3.5 w-3.5" />{m.comment_save()}
          </button>
          <button type="button" class="btn-ghost h-8 text-xs" onclick={() => (editing = false)}>
            {m.ctl_cancel()}
          </button>
        </div>
      </div>
    {:else}
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        {#if draft}<span class="chip bg-brand text-white">{m.ai_suggestion()}</span>{/if}
        <span class={['chip', SEVERITY_CLASS[feedback.severity]]}>{severityLabel(feedback.severity)}</span>
        <span class="font-semibold">{kindLabel(feedback.kind)}</span>
        {#if feedback.checklistItem}<span class="chip bg-surface-3 text-muted">
            ☑ {feedback.checklistItem}
          </span>{/if}
        {#if feedback.videoTsMs !== null}<span class="chip bg-surface-3 text-muted tabular-nums">
            <Film class="h-3 w-3" />{ts(feedback.videoTsMs)}
          </span>{/if}
        <span class="ml-auto text-faint">{feedback.author}</span>
      </div>
      <p class={['mt-1 text-sm whitespace-pre-wrap', dismissed && 'line-through']}>{feedback.body}</p>
      {#if draft && editable}
        <div class="mt-2 flex gap-1.5">
          <button
            type="button"
            class="btn-primary h-7 px-2.5 text-xs"
            onclick={() => onpatch?.({ state: 'accepted' })}
            data-testid="ai-accept"
          >
            <Check class="h-3.5 w-3.5" />{m.ai_accept()}
          </button>
          <button
            type="button"
            class="btn-ghost h-7 px-2.5 text-xs"
            onclick={() => onpatch?.({ state: 'dismissed' })}
            data-testid="ai-dismiss"
          >
            <X class="h-3.5 w-3.5" />{m.ai_dismiss()}
          </button>
        </div>
      {/if}
    {/if}
  </div>

  {#if shot && !editing}
    <button
      type="button"
      class="relative h-16 w-24 shrink-0 overflow-hidden rounded-lg border border-border bg-surface-3"
      onclick={() => (zoom = true)}
      aria-label="screenshot"
    >
      <img src={shot} alt="" class="h-full w-full object-cover" loading="lazy" data-testid="feedback-shot" />
    </button>
  {/if}

  {#if editable && !editing && !draft}
    <div
      class="absolute -top-2 right-2 hidden gap-1 rounded-lg border border-border bg-surface p-0.5 shadow-soft group-focus-within:flex group-hover:flex"
    >
      <button type="button" class="btn-icon h-6 w-6" title={m.review_edit()} onclick={edit}>
        <Pencil class="h-3 w-3" />
      </button>
      {#if feedback.screenshotKey}
        <button
          type="button"
          class="btn-icon h-6 w-6"
          title={m.review_remove_screenshot()}
          onclick={() => onpatch?.({ removeScreenshot: true })}
        >
          <ImageOff class="h-3 w-3" />
        </button>
      {/if}
      <button
        type="button"
        class="btn-icon h-6 w-6 text-fail"
        title={m.review_delete()}
        onclick={() => ondelete?.()}
      >
        <Trash2 class="h-3 w-3" />
      </button>
    </div>
  {/if}
</li>

{#if zoom && shot}
  <button
    type="button"
    class="fixed inset-0 z-[60] grid cursor-zoom-out place-items-center bg-black/70 p-6 backdrop-blur-sm"
    onclick={() => (zoom = false)}
    aria-label={m.close()}
  >
    <img src={shot} alt="" class="max-h-full max-w-full rounded-xl shadow-lift" />
  </button>
{/if}
