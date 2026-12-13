import { useServices } from '../services.js';
import { useStore } from './store.js';

/**
 * docs/SPEC-match-lock-panels.md §1.1: the panel pages, closed once a match is found (the GM inbox too; not the rooms).
 * docs/SPEC-pve-entrance.md: the chapter pages too — a START there with a public match of this account under way takes the
 * tab back to that match, and the lobby takes it on to /play.
 */
export const LOCKED_PATH = /^\/(?:me|shop|wizard|settings|mail|gm|chapter)$|^\/(?:mail|chapter)\//;

/** docs/SPEC-match-lock-panels.md §1.2: a match is found (its intro may still be playing in the lobby): no panel may be opened. */
export function useMatchLocked(): boolean {
  const { client } = useServices();
  return useStore(client.session).phase === 'match';
}
