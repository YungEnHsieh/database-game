import { useEffect, useState } from 'preact/hooks';

/** A value with subscribers: the bridge between the plain-class models (Lobby, Hud, …) and the Preact views. */
export class Store<T> {
  private readonly subs = new Set<(v: T) => void>();

  constructor(private value: T) {}

  get(): T {
    return this.value;
  }

  set(v: T): void {
    if (Object.is(v, this.value)) return;
    this.value = v;
    for (const fn of this.subs) fn(v);
  }

  subscribe(fn: (v: T) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
}

/** Re-render the calling component whenever the store changes. */
export function useStore<T>(store: Store<T>): T {
  const [v, setV] = useState(store.get());
  useEffect(() => {
    setV(store.get()); // a set() between the first render and this effect
    return store.subscribe(setV);
  }, [store]);
  return v;
}
