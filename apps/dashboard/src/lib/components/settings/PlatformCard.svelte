<script lang="ts">
  import {
    Globe,
    Loader2,
    Monitor,
    Smartphone,
    TabletSmartphone,
    TriangleAlert,
    Check,
  } from '@lucide/svelte';
  import { invalidateAll } from '$app/navigation';
  import { m } from '#lib/paraglide/messages.js';
  import { api } from '#lib/review/labels.ts';
  import type { AppTarget } from '#lib/server/orchestrator.ts';

  let {
    repoId,
    target: initial,
    trusted,
    admin,
  }: { repoId: string; target: AppTarget; trusted: boolean; admin: boolean } = $props();

  // svelte-ignore state_referenced_locally
  let platform = $state(initial.platform);
  // svelte-ignore state_referenced_locally
  let build = $state(initial.build ?? '');
  // svelte-ignore state_referenced_locally
  let app = $state(initial.app ?? '');
  // svelte-ignore state_referenced_locally
  let appId = $state(initial.appId ?? '');
  // svelte-ignore state_referenced_locally
  let device = $state(initial.device ?? '');
  // svelte-ignore state_referenced_locally
  let ports = $state(initial.reversePorts.join(', '));
  // svelte-ignore state_referenced_locally
  let reset = $state(initial.resetBetweenScenarios);
  let busy = $state(false);
  let err = $state<string | null>(null);
  let saved = $state(false);

  const options = [
    { key: 'web', label: m.platform_web(), Icon: Globe },
    { key: 'android', label: 'Android', Icon: Smartphone },
    { key: 'ios', label: 'iOS', Icon: TabletSmartphone },
    { key: 'macos', label: 'macOS', Icon: Monitor },
  ] as const;
  const isApp = $derived(platform !== 'web');
  const portList = $derived(
    ports
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number),
  );
  const portsValid = $derived(portList.every((p) => Number.isInteger(p) && p > 0 && p < 65536));

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!portsValid) return;
    busy = true;
    err = null;
    saved = false;
    try {
      const t = (v: string) => (v.trim() ? v.trim() : undefined);
      await api(`/api/repos/${repoId}/target`, 'PUT', {
        target: {
          platform,
          build: isApp ? t(build) : undefined,
          app: isApp ? t(app) : undefined,
          appId: isApp ? t(appId) : undefined,
          device: isApp ? t(device) : undefined,
          reversePorts: platform === 'android' ? portList : [],
          resetBetweenScenarios: isApp && reset,
        },
      });
      saved = true;
      // The Security card's trust text depends on whether a build command is set.
      await invalidateAll();
    } catch (x) {
      err = (x as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="card mt-6 p-5" data-testid="platform-card">
  <h2 class="font-semibold">{m.platform_title()}</h2>
  <p class="mt-1 text-sm text-muted">{m.platform_help()}</p>
  <form class="mt-4 space-y-4" onsubmit={save}>
    <div class="flex flex-wrap gap-2" role="radiogroup" aria-label={m.platform_title()}>
      {#each options as o (o.key)}
        <button
          type="button"
          role="radio"
          aria-checked={platform === o.key}
          disabled={!admin}
          class={[
            'flex items-center gap-2 rounded-xl border px-3 py-2 text-sm transition',
            platform === o.key
              ? 'border-[var(--brand)] bg-brand-soft font-medium text-text'
              : 'border-border text-muted hover:bg-surface-2',
          ]}
          onclick={() => {
            platform = o.key;
            saved = false;
          }}
          data-testid="platform-{o.key}"
        >
          <o.Icon class="h-4 w-4" />{o.label}
        </button>
      {/each}
    </div>

    {#if isApp}
      <label class="block text-sm">
        <span class="font-medium">{m.platform_build()}</span>
        <span class="block text-xs text-muted">{m.platform_build_help()}</span>
        <textarea
          class="input mt-1 min-h-20 w-full py-2 font-mono text-xs"
          bind:value={build}
          disabled={!admin}
          placeholder={platform === 'android'
            ? 'fvm flutter build apk --debug --flavor staging'
            : platform === 'ios'
              ? 'fvm flutter build ios --simulator --debug'
              : 'npm ci && npm run tauri build -- --debug'}
          data-testid="platform-build"></textarea>
      </label>
      {#if build.trim() && !trusted}
        <p class="flex items-start gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn" role="note">
          <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" />{m.platform_untrusted()}
        </p>
      {/if}
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block text-sm">
          <span class="font-medium">{m.platform_app()}</span>
          <input
            class="input mt-1 w-full font-mono text-xs"
            bind:value={app}
            disabled={!admin}
            placeholder={platform === 'android'
              ? 'build/app/outputs/flutter-apk/app-debug.apk'
              : platform === 'ios'
                ? 'build/ios/iphonesimulator/Runner.app'
                : 'src-tauri/target/debug/bundle/macos/App.app'}
            data-testid="platform-app"
          />
        </label>
        <label class="block text-sm">
          <span class="font-medium">{m.platform_app_id()}</span>
          <input
            class="input mt-1 w-full font-mono text-xs"
            bind:value={appId}
            disabled={!admin}
            placeholder="com.example.app"
            data-testid="platform-app-id"
          />
        </label>
        <label class="block text-sm">
          <span class="font-medium">{m.platform_device()}</span>
          <input
            class="input mt-1 w-full font-mono text-xs"
            bind:value={device}
            disabled={!admin}
            placeholder={platform === 'android' ? 'emulator-5554' : platform === 'ios' ? 'iPhone 18 Pro' : ''}
            data-testid="platform-device"
          />
        </label>
        {#if platform === 'android'}
          <label class="block text-sm">
            <span class="font-medium">{m.platform_ports()}</span>
            <input
              class="input mt-1 w-full font-mono text-xs"
              bind:value={ports}
              disabled={!admin}
              placeholder="80, 8000"
              aria-invalid={!portsValid}
              data-testid="platform-ports"
            />
          </label>
        {/if}
      </div>
      <p class="text-xs text-muted">{m.platform_fields_help()}</p>
      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" class="accent-[var(--brand)]" bind:checked={reset} disabled={!admin} />
        {m.platform_reset()}
      </label>
    {/if}

    {#if admin}
      <div class="flex items-center gap-3">
        <button class="btn-primary h-9" disabled={busy || !portsValid} data-testid="platform-save">
          {#if busy}<Loader2 class="h-4 w-4 animate-spin" />{/if}{m.platform_save()}
        </button>
        {#if saved}<span class="flex items-center gap-1 text-sm text-pass" role="status">
            <Check class="h-4 w-4" />{m.platform_saved()}
          </span>{/if}
      </div>
    {:else}
      <p class="text-xs text-muted">{m.platform_admin_only()}</p>
    {/if}
    {#if err}<p class="text-sm text-fail" role="alert">{err}</p>{/if}
  </form>
</section>
