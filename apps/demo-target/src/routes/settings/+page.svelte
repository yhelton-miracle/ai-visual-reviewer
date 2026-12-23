<script lang="ts">
  import type { PageProps } from './$types';
  let { data, form }: PageProps = $props();
</script>

<svelte:head><title>Settings · Notely</title></svelte:head>

<h1>Settings</h1>
{#if form?.saved}<div class="status" role="status">Settings saved</div>{/if}
{#if form?.error}<div class="alert" role="alert">{form.error}</div>{/if}
<form method="post" class="card">
  <label for="displayName">Display name</label>
  <input id="displayName" name="displayName" type="text" value={data.settings.displayName} />
  <label for="theme">Theme</label>
  <select id="theme" name="theme" value={data.settings.theme}>
    <option value="light">Light</option>
    <option value="dark">Dark</option>
  </select>
  <label style="font-weight:400">
    <input type="checkbox" name="compact" checked={data.settings.compact} /> Compact layout
  </label>
  <div class="row"><button type="submit">Save settings</button></div>
</form>
