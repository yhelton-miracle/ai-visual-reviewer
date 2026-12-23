<script lang="ts">
  import type { PageProps } from './$types';
  let { form }: PageProps = $props();
</script>

<svelte:head><title>New note · Notely</title></svelte:head>

<h1>New note</h1>
<form method="post" class="card">
  {#if form?.error}<div class="alert" role="alert">{form.error}</div>{/if}
  <label for="title">Title</label>
  <input id="title" name="title" type="text" value={form?.title ?? ''} placeholder="Give it a name" />
  <label for="body">Body</label>
  <textarea id="body" name="body" placeholder="Write something…">{form?.body ?? ''}</textarea>
  <label style="font-weight:400"><input type="checkbox" name="pinned" /> Pin to top</label>
  <div class="row">
    <button type="submit">Save note</button>
    <a class="btn ghost" href="/notes">Cancel</a>
  </div>
</form>
