import type { Component } from 'svelte';

export interface Command {
  id: string;
  label: string;
  group: string;
  icon?: Component;
  keys?: string[];
  disabled?: boolean;
  run: () => void;
}

/** Commands contributed by whatever is on screen (the palette lists them; pages register/unregister). */
class CommandRegistry {
  private sources = $state<Record<string, () => Command[]>>({});
  open = $state(false);

  register(source: string, provide: () => Command[]): () => void {
    this.sources[source] = provide;
    return () => {
      delete this.sources[source];
    };
  }

  get all(): Command[] {
    return Object.values(this.sources).flatMap((p) => p());
  }
}
export const commands = new CommandRegistry();
