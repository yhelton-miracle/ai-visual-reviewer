import { json } from '@sveltejs/kit';
import { userRepos } from '#lib/server/github-user.ts';
import { tenancy, type Candidate } from '#lib/server/orchestrator.ts';
import { uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/** Repos to offer in "Add repository": the user's own GitHub account plus the workspace connection. */
export const GET: RequestHandler = async (event) => {
  const q = (event.url.searchParams.get('q') ?? '').slice(0, 100);
  const [mine, conn] = await Promise.all([
    event.locals.accessToken ? userRepos(event.locals.accessToken, q) : Promise.resolve([] as Candidate[]),
    tenancy
      .candidates(uid(event), event.params.id, q)
      .catch(() => ({ source: null, repos: [] as Candidate[] })),
  ]);
  const seen = new Set<string>();
  const repos = [...mine, ...conn.repos].filter((r) => !seen.has(r.fullName) && !!seen.add(r.fullName));
  return json({ repos, sources: { account: !!event.locals.accessToken, connection: !!conn.source } });
};
