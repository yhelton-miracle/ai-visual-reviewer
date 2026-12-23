/** Drag payload types for the plan editor (kept out of text/plain so drops into inputs do nothing odd). */
export const DND_FEATURE = 'application/x-air-feature';
export const DND_SCENARIO = 'application/x-air-scenario';

export function dragData(e: DragEvent, type: string): string | null {
  return e.dataTransfer?.types.includes(type) ? e.dataTransfer.getData(type) || null : null;
}
export function accepts(e: DragEvent, type: string): boolean {
  return !!e.dataTransfer?.types.includes(type);
}
