import { orchestrator } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import { relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
  await runAccess(event, event.params.id);
  return relay(() => orchestrator.destinations(event.params.id));
};
