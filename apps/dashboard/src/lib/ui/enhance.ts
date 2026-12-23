import { enhance, type SubmitFunction } from '$app/forms';

/** `enhance` as a Svelte attachment: `<form {@attach enhanced()}>` (actions are deprecated). */
export const enhanced =
  (submit?: SubmitFunction) =>
  (node: HTMLFormElement): (() => void) => {
    const r = enhance(node, submit);
    return () => r.destroy();
  };
