import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { requireWorkspace, setCurrentWorkspace } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

export const PUT: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const b = z.object({ id: z.uuid() }).safeParse(await event.request.json().catch(() => null));
  if (!b.success) return json({ error: 'invalid workspace' }, { status: 400 });
  await requireWorkspace(event, b.data.id); // membership check
  setCurrentWorkspace(event, b.data.id);
  return json({ ok: true });
};
