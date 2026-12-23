<script lang="ts">
  import { Tabs } from 'bits-ui';
  import { MessagesSquare } from '@lucide/svelte';
  import type { ReviewPreview } from '@air/shared';
  import { m } from '#lib/paraglide/messages.js';
  import { githubLines, slackView } from '#lib/review/preview.ts';
  import RichLines from './RichLines.svelte';

  /** Exactly what each destination will receive, rendered as text (§5.23 "Preview"). */
  let { preview }: { preview: ReviewPreview | null } = $props();
  let tab = $state('github');

  const gh = $derived(preview ? githubLines(preview.github) : []);
  const parent = $derived(preview ? slackView(preview.slack.parent) : null);
  const replies = $derived(
    preview ? preview.slack.replies.map((r) => slackView((r as { message?: unknown }).message)) : [],
  );
</script>

<section class="card overflow-hidden" data-testid="preview">
  <Tabs.Root bind:value={tab}>
    <Tabs.List class="flex items-center gap-1 border-b border-border p-1.5">
      <span class="px-2 text-xs font-semibold tracking-wide text-faint uppercase">{m.review_preview()}</span>
      {#each [{ v: 'github', l: 'GitHub' }, { v: 'slack', l: 'Slack' }, { v: 'clickup', l: 'ClickUp' }] as t (t.v)}
        <Tabs.Trigger
          value={t.v}
          class="rounded-lg px-2.5 py-1 text-xs font-medium text-muted transition hover:text-text data-[state=active]:bg-brand-soft data-[state=active]:text-brand-ink"
          data-testid="preview-tab-{t.v}"
        >
          {t.l}
        </Tabs.Trigger>
      {/each}
    </Tabs.List>
    <div class="scroll-thin max-h-[440px] overflow-y-auto p-4">
      {#if !preview}
        <div class="space-y-2">
          {#each [0, 1, 2, 3] as i (i)}<div
              class="h-4 animate-pulse rounded bg-surface-3"
              style="width: {90 - i * 15}%"
            ></div>{/each}
        </div>
      {:else}
        <Tabs.Content value="github" data-testid="preview-github">
          <div class="rounded-xl border border-border bg-surface p-4"><RichLines lines={gh} /></div>
        </Tabs.Content>
        <Tabs.Content value="slack" data-testid="preview-slack">
          {#if parent}
            <div class="flex gap-3 rounded-xl border border-border bg-surface p-4">
              <span
                class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand to-brand-2 text-white"
              >
                <MessagesSquare class="h-4 w-4" />
              </span>
              <div class="min-w-0 flex-1 space-y-2">
                <div class="text-sm">
                  <strong>AI Visual Reviewer</strong>
                  <span class="rounded bg-surface-3 px-1 text-[10px] text-muted">APP</span>
                </div>
                {#if parent.header}<div class="text-base font-bold">{parent.header}</div>{/if}
                {#each parent.sections as sec, i (i)}<RichLines lines={sec} tone="slack" />{/each}
                {#each parent.buttons as b (b.href)}
                  <span class="inline-flex rounded-md border border-border px-3 py-1 text-xs font-semibold">
                    {b.label}
                  </span>
                {/each}
                {#if replies.length}
                  <div class="mt-3 space-y-2 border-l-2 border-border pl-3">
                    {#each replies as r, i (i)}
                      {#each r.sections as sec, j (j)}<div class="rounded-lg bg-surface-2 p-2">
                          <RichLines lines={sec} tone="slack" />
                        </div>{/each}
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          {/if}
        </Tabs.Content>
        <Tabs.Content value="clickup" data-testid="preview-clickup">
          {#if preview.clickup.length}
            <div class="space-y-3">
              {#each preview.clickup as c (c.taskId)}
                <div class="rounded-xl border border-border bg-surface">
                  <div class="border-b border-border px-3 py-1.5 font-mono text-xs text-muted">
                    #{c.taskId}
                  </div>
                  <pre class="p-3 font-sans text-sm leading-relaxed whitespace-pre-wrap">{c.body}</pre>
                </div>
              {/each}
            </div>
          {:else}
            <p class="text-sm text-muted">—</p>
          {/if}
        </Tabs.Content>
      {/if}
    </div>
  </Tabs.Root>
</section>
