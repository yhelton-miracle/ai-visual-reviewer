import { error } from '@sveltejs/kit';
import { AiReviewConfig } from '@air/shared';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { requireRepoAdmin } from '#lib/server/repo-admin.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

/** Phase 10: set what the repository is tested on (web or a native app). Admins only: builds run repo code. */
export const PUT: RequestHandler = async (event) => {
  const { user } = await requireRepoAdmin(event, event.params.repoId);
  const b = await body(event.request);
  const t = AiReviewConfig.shape.target.safeParse(b.target);
  if (!t.success) error(400, t.error.issues[0]?.message ?? 'invalid target');
  return relay(() => orchestrator.setTarget(event.params.repoId, t.data, user.login));
};
