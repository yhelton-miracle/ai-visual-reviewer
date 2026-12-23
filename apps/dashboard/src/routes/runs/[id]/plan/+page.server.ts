import { error } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import type { PageServerLoad } from './$types';

interface Meta {
  changedFiles?: { path: string; status: string; kind?: string }[];
  routeHints?: string[];
  truncatedFiles?: string[];
  warnings?: string[];
  prTitle?: string;
  clickupTaskIds?: string[];
}

export const load: PageServerLoad = async (event) => {
  const { run, meta, role } = await runAccess(event, event.params.id);
  const plan = await orchestrator.getPlan(run.id);
  if (!plan.plan && !['pending_preview', 'planning'].includes(run.status))
    error(404, 'This run has no plan.');
  const m = meta as Meta;
  return {
    run,
    role,
    plan: plan.plan,
    version: plan.version,
    source: plan.source ?? null,
    approvedBy: plan.approvedBy ?? null,
    editable: !!plan.editable && role === 'reviewer',
    changedFiles: m.changedFiles ?? [],
    routeHints: m.routeHints ?? [],
    truncatedFiles: m.truncatedFiles ?? [],
    warnings: m.warnings ?? [],
    prTitle: m.prTitle ?? null,
    taskIds: m.clickupTaskIds ?? [],
  };
};
