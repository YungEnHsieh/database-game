import { createContext } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { Account } from './account/model.js';
import type { Sfx } from './audio/sfx.js';
import type { GameClient } from './client.js';
import type { Prefs } from './prefs.js';

/** The long-lived objects the pages talk to. `account` is null for ?auto=1 (no /api calls). */
export interface Services {
  client: GameClient;
  account: Account | null;
  prefs: Prefs;
  sfx: Sfx;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const s = useContext(ServicesContext);
  if (!s) throw new Error('useServices outside <ServicesContext.Provider>');
  return s;
}

/**
 * A value derived from the game every frame (server clock, room state). `compute` runs on
 * the scene's ticker; the component re-renders only when the result differs from the
 * last frame's (compared as JSON, so keep it plain data).
 */
export function useFrame<T>(compute: () => T): T {
  const { client } = useServices();
  const [value, setValue] = useState(compute);
  const latest = useRef(compute);
  latest.current = compute;
  const sig = useRef(JSON.stringify(value));
  useEffect(
    () =>
      client.onFrame(() => {
        const next = latest.current();
        const s = JSON.stringify(next);
        if (s === sig.current) return;
        sig.current = s;
        setValue(next);
      }),
    [client],
  );
  return value;
}
