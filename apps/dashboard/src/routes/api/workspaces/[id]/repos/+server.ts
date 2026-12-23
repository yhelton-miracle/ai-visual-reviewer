import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { parseRepoRef } from '@air/shared';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { userRepoAccess } from '#lib/server/github-user.ts';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/**
 * Adds a repo to the workspace. With GitHub sign-in we verify push access with the user's own token;
 * otherwise the orchestrator verifies it with the workspace's GitHub connection.
 */
export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const b = z
    .object({ repo: z.string().min(3).max(300) })
    .safeParse(await event.request.json().catch(() => null));
  const ref = b.success ? parseRepoRef(b.data.repo) : null;
  if (!ref) return json({ error: 'Use owner/name or a GitHub URL.' }, { status: 400 });
  let verified: { defaultBranch: string; private: boolean } | undefined;
  const token = event.locals.accessToken;
  if (token) {
    const a = await userRepoAccess(token, ref.owner, ref.name);
    if (a && !a.push) return json({ error: 'You need push access to this repository.' }, { status: 403 });
    if (a) verified = { defaultBranch: a.defaultBranch, private: a.private };
  }
  const r = await tenancy
    .addRepo(uid(event), event.params.id, {
      owner: ref.owner,
      name: ref.name,
      ...(verified ? { verified } : {}),
    })
    .catch(rethrow);
  return json(r);
};
