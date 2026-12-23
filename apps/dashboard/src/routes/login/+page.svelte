<script lang="ts">
  import { GitBranch, MonitorPlay, Hand, Send, Sparkles } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import Mascot from '#lib/components/Mascot.svelte';
  import LocaleSwitch from '#lib/components/LocaleSwitch.svelte';
  import ThemeToggle from '#lib/components/ThemeToggle.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<div class="relative grid min-h-dvh place-items-center overflow-hidden px-4">
  <div
    class="pointer-events-none absolute -top-40 -left-40 h-[480px] w-[480px] rounded-full bg-brand/20 blur-3xl"
  ></div>
  <div
    class="pointer-events-none absolute -right-40 -bottom-40 h-[480px] w-[480px] rounded-full bg-brand-2/20 blur-3xl"
  ></div>
  <div class="absolute top-4 right-4 flex items-center gap-2"><LocaleSwitch /><ThemeToggle /></div>

  <div
    class="animate-pop relative grid w-full max-w-4xl overflow-hidden rounded-3xl border border-border bg-surface shadow-lift md:grid-cols-2"
  >
    <section
      class="relative flex flex-col justify-between gap-10 bg-[linear-gradient(150deg,var(--brand),var(--brand-2))] p-8 text-white md:p-10"
    >
      <div class="flex items-center gap-3">
        <span class="rounded-2xl bg-white/20 p-1.5 backdrop-blur"><Mascot size={44} mood="idle" /></span>
        <span class="text-lg font-semibold tracking-tight">{m.app_name()}</span>
      </div>
      <div>
        <h2 class="text-3xl leading-tight font-bold tracking-tight">{m.app_tagline()}</h2>
        <ul class="mt-6 space-y-3 text-sm text-white/90">
          <li class="flex items-center gap-2.5"><MonitorPlay class="h-4 w-4" />{m.login_feature_watch()}</li>
          <li class="flex items-center gap-2.5"><Hand class="h-4 w-4" />{m.login_feature_steer()}</li>
          <li class="flex items-center gap-2.5"><Send class="h-4 w-4" />{m.login_feature_report()}</li>
        </ul>
      </div>
      <Sparkles class="absolute right-6 bottom-6 h-16 w-16 text-white/15" />
    </section>

    <section class="flex flex-col justify-center gap-6 p-8 md:p-10">
      <div>
        <h1 class="text-2xl font-bold tracking-tight">{m.login_title()}</h1>
        <p class="mt-1 text-sm text-muted">{m.login_subtitle()}</p>
      </div>
      <div class="flex flex-col gap-3">
        {#if data.github}
          <form method="POST" action="/auth/signin/github">
            <input type="hidden" name="csrfToken" value={data.csrfToken} />
            <input type="hidden" name="callbackUrl" value={data.next} />
            <button class="btn-primary h-11 w-full text-[15px]">
              <GitBranch class="h-4 w-4" />{m.login_github()}
            </button>
          </form>
        {/if}
        {#if data.devLogin}
          <form method="POST" action="/auth/callback/dev">
            <input type="hidden" name="csrfToken" value={data.csrfToken} />
            <input type="hidden" name="callbackUrl" value={data.next} />
            <button class={[data.github ? 'btn-soft' : 'btn-primary', 'h-11 w-full']} data-testid="dev-login">
              {m.login_dev({ login: data.devLogin })}
            </button>
          </form>
        {/if}
        {#if data.deleted}
          <p class="rounded-xl bg-pass-soft p-3 text-sm text-pass" role="status">{m.login_deleted()}</p>
        {/if}
        {#if data.error}
          <p class="rounded-xl bg-fail-soft p-3 text-sm text-fail" role="alert">{data.error}</p>
        {/if}
        {#if !data.github && !data.devLogin}
          <p class="rounded-xl bg-warn-soft p-3 text-sm">{m.login_none()}</p>
        {/if}
      </div>
    </section>
  </div>
</div>
