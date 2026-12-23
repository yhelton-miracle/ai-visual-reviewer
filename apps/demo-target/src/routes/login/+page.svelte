<script lang="ts">
  import type { PageProps } from './$types';
  let { form }: PageProps = $props();
</script>

<svelte:head><title>Log in · Notely</title></svelte:head>

<div class="card" style="max-width:380px;margin:4rem auto">
  <h1>Log in to Notely</h1>
  {#if form?.error}<div class="alert" role="alert">{form.error}</div>{/if}
  <form method="post">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="username" value={form?.email ?? ''} required />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required />
    <div class="row"><button type="submit">Log in</button></div>
  </form>
  <p class="muted" style="font-size:.85rem">Demo account: demo@example.com / demo1234</p>
</div>
