/**
 * This browser, as the server's logs see it: the random clientId (v2.10, moved here from client.ts by
 * docs/SPEC-ref-tracking.md §1.2 so visit.ts can send it too) and the touch-primary media query (v2.34.1, from app.tsx).
 */

/** v2.34.1: touch-primary devices (phones, tablets) — the closest the web gets to "no physical keyboard". */
export const TOUCH = '(hover: none) and (pointer: coarse)';

let createdThisLoad = false;

/** Random 16-hex id kept in localStorage: links this browser's matches in the server's match log (v2.10). */
export function clientId(): string | undefined {
  try {
    let id = localStorage.getItem('tw.clientId');
    if (!id || !/^[0-9a-f]{16}$/.test(id)) {
      const b = new Uint8Array(8);
      crypto.getRandomValues(b);
      id = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('tw.clientId', id);
      createdThisLoad = true;
    }
    return id;
  } catch {
    return undefined;
  }
}

/**
 * docs/SPEC-ref-tracking.md §1.2 `n`: true when some clientId() call of this page load created the id (a new browser) —
 * and it stays true for the rest of the load, whichever call came first (client.ts calls it at import time).
 */
export function clientIdIsNew(): boolean {
  return createdThisLoad;
}
