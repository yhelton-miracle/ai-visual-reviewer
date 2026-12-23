import type { Component } from 'svelte';
import { Ban, Bug, CircleHelp, Construction, MessageSquare, Palette } from '@lucide/svelte';
import type { ChecklistState, FeatureOutcome, FeedbackKind, FeedbackView, Severity } from '@air/shared';
import { m } from '#lib/paraglide/messages.js';

export const KINDS: FeedbackKind[] = ['not_implemented', 'insufficient', 'bug', 'ux', 'question', 'other'];
export const SEVERITIES: Severity[] = ['blocker', 'major', 'minor'];

export const kindLabel = (k: FeedbackKind) =>
  ({
    not_implemented: m.kind_not_implemented,
    insufficient: m.kind_insufficient,
    bug: m.kind_bug,
    ux: m.kind_ux,
    question: m.kind_question,
    other: m.kind_other,
  })[k]();

export const KIND_ICON: Record<FeedbackKind, Component> = {
  not_implemented: Ban,
  insufficient: Construction,
  bug: Bug,
  ux: Palette,
  question: CircleHelp,
  other: MessageSquare,
};

export const severityLabel = (s: Severity) =>
  ({ blocker: m.sev_blocker, major: m.sev_major, minor: m.sev_minor })[s]();
export const SEVERITY_CLASS: Record<Severity, string> = {
  blocker: 'bg-fail text-white',
  major: 'bg-fail-soft text-fail',
  minor: 'bg-warn-soft text-warn',
};

export const outcomeLabel = (o: FeatureOutcome) =>
  ({
    accepted: m.outcome_accepted,
    changes_requested: m.outcome_changes_requested,
    not_tested: m.outcome_not_tested,
  })[o]();
export const OUTCOME_CLASS: Record<FeatureOutcome, string> = {
  accepted: 'bg-pass-soft text-pass',
  changes_requested: 'bg-fail-soft text-fail',
  not_tested: 'bg-surface-3 text-muted',
};

export const checkLabel = (c: Exclude<ChecklistState, 'unset'>) =>
  ({ confirmed: m.check_confirmed, not_confirmed: m.check_not_confirmed, na: m.check_na })[c]();

/** Same default as the server (§5.22). */
export const defaultSeverity = (k: FeedbackKind): Severity =>
  k === 'not_implemented' || k === 'bug' ? 'major' : 'minor';

/** Changes requested is preselected when there is an accepted blocker/major item or a not-confirmed check. */
export function suggestedOutcome(
  feedback: Pick<FeedbackView, 'severity' | 'state'>[],
  checklist: { state: ChecklistState }[],
): FeatureOutcome {
  const serious = feedback.some(
    (f) => f.state === 'accepted' && (f.severity === 'blocker' || f.severity === 'major'),
  );
  return serious || checklist.some((c) => c.state === 'not_confirmed') ? 'changes_requested' : 'accepted';
}

/** Parses a ClickUp task id from an id or URL (`CU-abc`, `app.clickup.com/t/abc`, `ABC-12`). */
export function parseTaskId(input: string): string | null {
  const s = input.trim();
  const url = /clickup\.com\/t\/(?:\d+\/)?([A-Za-z0-9-]+)/.exec(s);
  if (url?.[1]) return url[1];
  const cu = /^CU-([a-z0-9]+)$/i.exec(s);
  if (cu?.[1]) return cu[1];
  return /^[A-Za-z0-9-]{3,40}$/.test(s) ? s : null;
}

/** JSON fetch for our own /api routes; throws an Error with the server's message. */
export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status === 204) return null as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      (data as { error?: string; message?: string } | null)?.error ??
      (data as { message?: string } | null)?.message ??
      res.statusText;
    throw Object.assign(new Error(msg), { status: res.status, data });
  }
  return data as T;
}
