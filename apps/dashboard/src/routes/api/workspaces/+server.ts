import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, setCurrentWorkspace, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const b = z
    .object({ name: z.string().trim().min(1).max(80) })
    .safeParse(await event.request.json().catch(() => null));
  if (!b.success) return json({ error: 'Name is required (max 80 characters)' }, { status: 400 });
  const w = await tenancy.createWorkspace(uid(event), b.data.name).catch(rethrow);
  setCurrentWorkspace(event, w.id);
  return json(w);
};
