<script lang="ts">
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
  const flashText: Record<string, string> = {
    created: 'Note created',
    saved: 'Note saved',
    deleted: 'Note deleted',
  };
</script>

<svelte:head><title>Notes · Notely</title></svelte:head>

<div class="row" style="justify-content:space-between;margin-top:0">
  <h1 style="margin:0">Your notes</h1>
  <a class="btn" href="/notes/new" data-testid="new-note">+ New note</a>
</div>

{#if data.flash && flashText[data.flash]}
  <div class="status" role="status">{flashText[data.flash]}</div>
{/if}

<form method="get" role="search" style="margin-top:1rem">
  <label for="q" class="muted">Search</label>
  <input id="q" name="q" type="search" placeholder="Search notes" value={data.q} />
</form>

{#if data.notes.length === 0}
  <p class="muted">{data.q ? `No notes match “${data.q}”.` : 'No notes yet. Create your first one!'}</p>
{:else}
  <ul class="notes" aria-label="Notes">
    {#each data.notes as n (n.id)}
      <li>
        <a href="/notes/{n.id}">
          <div class="title">
            {n.title || 'Untitled'}{#if n.pinned}<span class="pin" aria-label="pinned">📌</span>{/if}
          </div>
          <div class="excerpt">{n.body.slice(0, 90)}</div>
        </a>
      </li>
    {/each}
  </ul>
{/if}
