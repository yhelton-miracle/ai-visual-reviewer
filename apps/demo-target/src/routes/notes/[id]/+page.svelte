<script lang="ts">
  import type { PageProps } from './$types';
  let { data, form }: PageProps = $props();
  let dialog: HTMLDialogElement | undefined = $state();
</script>

<svelte:head><title>{data.note.title || 'Untitled'} · Notely</title></svelte:head>

<h1>Edit note</h1>
<form method="post" action="?/save" class="card">
  {#if form?.error}<div class="alert" role="alert">{form.error}</div>{/if}
  <label for="title">Title</label>
  <input id="title" name="title" type="text" value={data.note.title} />
  <label for="body">Body</label>
  <textarea id="body" name="body">{data.note.body}</textarea>
  <label style="font-weight:400">
    <input type="checkbox" name="pinned" checked={data.note.pinned} /> Pin to top
  </label>
  <div class="row">
    <button type="submit">Save changes</button>
    <a class="btn ghost" href="/notes">Back</a>
    <button type="button" class="danger" style="margin-left:auto" onclick={() => dialog?.showModal()}>
      Delete note
    </button>
  </div>
</form>

<dialog bind:this={dialog} aria-labelledby="del-title">
  <h2 id="del-title" style="margin-top:0">Delete this note?</h2>
  <p class="muted">This can't be undone.</p>
  <form method="post" action="?/delete" class="row">
    <button type="button" class="ghost" onclick={() => dialog?.close()}>Keep it</button>
    <button type="submit" class="danger">Yes, delete</button>
  </form>
</dialog>
