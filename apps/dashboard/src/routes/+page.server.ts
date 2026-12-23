import { ORCHESTRATOR_URL } from '$app/env/private';
import { orchestrator, tenancy, type RunPage } from '#lib/server/orchestrator.ts';
import { repoRole } from '#lib/server/permissions.ts';
import { workspaceContext } from '#lib/server/workspace.ts';
import { HIDE_COOKIE, onboarding, type Onboarding } from '#lib/server/onboarding.ts';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 25;
const GROUPS = ['active', 'review', 'done', 'failed'] as const;
type Group = (typeof GROUPS)[number];

export const load: PageServerLoad = async (event) => {
  const { locals, depends, url } = event;
  depends('app:runs');
  const user = locals.user!;
  const sp = url.searchParams;
  const scopeParam = sp.get('scope');
  const group = (GROUPS as readonly string[]).includes(sp.get('group') ?? '')
    ? (sp.get('group') as Group)
    : null;
  const filters = {
    scope: (scopeParam === 'all' ? 'all' : 'workspace') as 'all' | 'workspace',
    group,
    repoId: sp.get('repo') ?? '',
    mine: sp.get('mine') === '1',
    q: (sp.get('q') ?? '').slice(0, 100),
    cursor: sp.get('cursor') ?? '',
    page: Math.max(1, Number(sp.get('p') ?? '1') || 1),
  };
  const empty = { items: [] as RunPage['items'], nextCursor: null as string | null };
  const start = null as Onboarding | null;
  if (!user.id)
    return { page: empty, filters, repos: [], unreachable: ORCHESTRATOR_URL, pageSize: PAGE_SIZE, start };

  const [ctx, allRepos] = await Promise.all([
    workspaceContext(event),
    orchestrator.listRepos().catch(() => null),
  ]);
  if (!allRepos)
    return { page: empty, filters, repos: [], unreachable: ORCHESTRATOR_URL, pageSize: PAGE_SIZE, start };
  // Phase 9.7: getting-started checklist for the current workspace, until done or dismissed.
  const cur = ctx.current;
  const hidden = event.cookies.get(HIDE_COOKIE)?.split(',') ?? [];
  const startP =
    cur && !hidden.includes(cur.id)
      ? onboarding({
          uid: user.id,
          workspaceId: cur.id,
          provider: user.provider,
          repoCount: allRepos.filter((r) => r.workspaceId === cur.id).length,
          anyAppInstalled: allRepos.some((r) => r.workspaceId === cur.id && r.installed),
        }).then((o) => (o && o.done < o.steps.length ? o : null))
      : Promise.resolve(null);
  const mine = new Set(ctx.workspaces.map((w) => w.id));
  // No explicit scope: the current workspace when it has repositories, otherwise everything visible.
  if (!scopeParam && !allRepos.some((r) => r.workspaceId === ctx.current?.id)) filters.scope = 'all';
  const wsId = filters.scope === 'workspace' ? ctx.current?.id : undefined;

  // Legacy repos (installed before workspaces): visible through GitHub permission, in the "all" scope.
  const legacy: string[] = [];
  if (!wsId) {
    for (const r of allRepos.filter((x) => !x.workspaceId).slice(0, 50))
      if (await repoRole(user, r.fullName, locals.accessToken)) legacy.push(r.fullName);
  }
  const repos = allRepos
    .filter((r) =>
      r.workspaceId ? (wsId ? r.workspaceId === wsId : mine.has(r.workspaceId)) : legacy.includes(r.fullName),
    )
    .map((r) => ({ id: r.id, fullName: r.fullName }));

  const q = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (wsId) q.set('workspaceId', wsId);
  if (legacy.length) q.set('legacy', legacy.join(','));
  if (filters.group) q.set('group', filters.group);
  if (filters.repoId && repos.some((r) => r.id === filters.repoId)) q.set('repoId', filters.repoId);
  if (filters.mine) q.set('mine', '1');
  if (filters.q) q.set('q', filters.q);
  if (filters.cursor) q.set('cursor', filters.cursor);
  try {
    const [page, start] = await Promise.all([tenancy.runsPage(user.id, q), startP]);
    return { page, filters, repos, unreachable: null, pageSize: PAGE_SIZE, start };
  } catch {
    return { page: empty, filters, repos, unreachable: ORCHESTRATOR_URL, pageSize: PAGE_SIZE, start };
  }
};
