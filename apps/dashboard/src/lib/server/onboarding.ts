// Phase 9.7: the getting-started checklist for the current workspace.
import { isAiKind } from '@air/shared';
import { tenancy } from './orchestrator.ts';

export interface Onboarding {
  workspaceId: string;
  steps: { id: 'ai' | 'git' | 'repo' | 'run'; done: boolean; href: string }[];
  done: number;
}

export const HIDE_COOKIE = 'air_hide_start';

export async function onboarding(o: {
  uid: string;
  workspaceId: string;
  provider: string | undefined;
  repoCount: number;
  anyAppInstalled: boolean;
}): Promise<Onboarding | null> {
  const ws = `/workspaces/${o.workspaceId}`;
  const [conns, runs] = await Promise.all([
    tenancy.connections(o.uid, o.workspaceId).catch(() => null),
    tenancy
      .runsPage(o.uid, new URLSearchParams({ workspaceId: o.workspaceId, limit: '1' }))
      .catch(() => null),
  ]);
  if (!conns || !runs) return null;
  const steps: Onboarding['steps'] = [
    {
      id: 'ai',
      done: conns.platformFallback || conns.connections.some((c) => isAiKind(c.kind)),
      href: `${ws}/connections`,
    },
    {
      id: 'git',
      done:
        o.provider === 'github' || o.anyAppInstalled || conns.connections.some((c) => c.kind === 'github'),
      href: `${ws}/connections`,
    },
    { id: 'repo', done: o.repoCount > 0, href: `${ws}/repos` },
    { id: 'run', done: runs.items.length > 0, href: '/runs/new' },
  ];
  return { workspaceId: o.workspaceId, steps, done: steps.filter((s) => s.done).length };
}
