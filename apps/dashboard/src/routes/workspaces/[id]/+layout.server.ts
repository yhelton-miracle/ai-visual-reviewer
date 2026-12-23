import { requireWorkspace } from '#lib/server/workspace.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async (event) => {
  const { workspace } = await requireWorkspace(event, event.params.id);
  return { workspace };
};
