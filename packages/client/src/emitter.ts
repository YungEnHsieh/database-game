/** Event name → listener arguments. */
export type EventMap = Record<string, unknown[]>;

/** A tiny typed event emitter: any number of listeners per event, each with its own unsubscribe. */
export class Emitter<E extends EventMap> {
  private readonly subs: { [K in keyof E]?: Set<(...args: E[K]) => void> } = {};

  /** Listeners run in subscription order; returns the unsubscribe function. */
  on<K extends keyof E>(name: K, fn: (...args: E[K]) => void): () => void {
    const set = (this.subs[name] ??= new Set());
    set.add(fn);
    return () => set.delete(fn);
  }

  emit<K extends keyof E>(name: K, ...args: E[K]): void {
    const set = this.subs[name];
    if (set) for (const fn of set) fn(...args);
  }
}
