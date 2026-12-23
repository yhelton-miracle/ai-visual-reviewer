import type { GateMode, Risk, RunStatus } from '@air/shared';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

export type Tone = 'brand' | 'pass' | 'fail' | 'warn' | 'info' | 'neutral';

export function relativeTime(iso: string | number | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return m.just_now();
  const min = Math.round(s / 60);
  if (min < 60) return m.minutes_ago({ n: min });
  const h = Math.round(min / 60);
  if (h < 36) return m.hours_ago({ n: h });
  return m.days_ago({ n: Math.round(h / 24) });
}

export function money(usd: number): string {
  return new Intl.NumberFormat(getLocale(), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: usd < 1 ? 3 : 2,
  }).format(usd);
}

export function clockTime(ts: number): string {
  return new Intl.DateTimeFormat(getLocale(), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(ts);
}

const STATUS_TONE: Record<RunStatus, Tone> = {
  pending_preview: 'neutral',
  planning: 'info',
  awaiting_plan_approval: 'warn',
  queued: 'neutral',
  running: 'brand',
  paused: 'warn',
  awaiting_review: 'warn',
  completed: 'pass',
  failed: 'fail',
  aborted: 'neutral',
};
export const statusTone = (s: RunStatus): Tone => STATUS_TONE[s];

export function statusLabel(s: RunStatus): string {
  const map: Record<RunStatus, () => string> = {
    pending_preview: m.status_pending_preview,
    planning: m.status_planning,
    awaiting_plan_approval: m.status_awaiting_plan_approval,
    queued: m.status_queued,
    running: m.status_running,
    paused: m.status_paused,
    awaiting_review: m.status_awaiting_review,
    completed: m.status_completed,
    failed: m.status_failed,
    aborted: m.status_aborted,
  };
  return map[s]();
}

export function modeLabel(mode: GateMode): string {
  const map: Record<GateMode, () => string> = {
    playing: m.mode_playing,
    paused: m.mode_paused,
    stepping: m.mode_stepping,
    awaiting_approval: m.mode_awaiting_approval,
    awaiting_human: m.mode_awaiting_human,
    takeover: m.mode_takeover,
    briefing: m.mode_briefing,
    feature_review: m.mode_feature_review,
    aborted: m.mode_aborted,
  };
  return map[mode]();
}

export const MODE_TONE: Record<GateMode, Tone> = {
  playing: 'brand',
  paused: 'neutral',
  stepping: 'info',
  awaiting_approval: 'warn',
  awaiting_human: 'warn',
  takeover: 'info',
  briefing: 'brand',
  feature_review: 'brand',
  aborted: 'fail',
};

export function riskLabel(r: Risk): string {
  return r === 'high' ? m.risk_high() : r === 'medium' ? m.risk_medium() : m.risk_low();
}

export const TONE_CLASS: Record<Tone, string> = {
  brand: 'bg-brand-soft text-brand-ink',
  pass: 'bg-pass-soft text-pass',
  fail: 'bg-fail-soft text-fail',
  warn: 'bg-warn-soft text-[color-mix(in_oklch,var(--warn)_70%,var(--text))]',
  info: 'bg-info-soft text-info',
  neutral: 'bg-surface-3 text-muted',
};

export const TONE_DOT: Record<Tone, string> = {
  brand: 'bg-brand',
  pass: 'bg-pass',
  fail: 'bg-fail',
  warn: 'bg-warn',
  info: 'bg-info',
  neutral: 'bg-faint',
};

/** "4m 12s" / "1h 03m" between two ISO timestamps (or until now). */
export function duration(from: string | null | undefined, to?: string | null): string {
  if (!from) return '—';
  const ms = Math.max(0, (to ? Date.parse(to) : Date.now()) - Date.parse(from));
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function compact(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}
