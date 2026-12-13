/**
 * Account handles (spec v2.15 §4): one global name per full account, unique
 * case-insensitively, shared by the server (validation) and the client (live hints).
 */
import { NICK_MAX_LEN } from './constants.js';

export const HANDLE_MIN = 2;
/** = NICK_MAX_LEN, so the HUD layout does not change. */
export const HANDLE_MAX = NICK_MAX_LEN;
export const HANDLE_RESERVED: readonly string[] = ['anon', 'bot', 'admin', 'system', 'typewizard', 'guest', 'mod', 'staff'];
/**
 * SPEC-guest-name-and-pages §1.1: a guest plays as `Guest_` + hex digits picked by the server, so the prefix is nobody else's.
 * SPEC-launch-fixes §1.2: 6 hex digits (`Guest_XXXXXX`, 12 = NICK_MAX_LEN); older guests keep their 4-digit names.
 */
export const GUEST_HANDLE_PREFIX = 'Guest_';
export const GUEST_HANDLE_HEX = 6;

export type HandleProblem = 'length' | 'chars' | 'reserved';
/** SPEC-name-moderation §1.3: 'blocked' = the server's name blocklist (the client does not have it). */
export type HandleUnavailable = HandleProblem | 'taken' | 'blocked';

const HANDLE_CHARS = /^[A-Za-z0-9_]+$/;

/** null when `h` is a valid handle; otherwise why not. */
export function validateHandle(h: string): HandleProblem | null {
  if (typeof h !== 'string' || h.length < HANDLE_MIN || h.length > HANDLE_MAX) return 'length';
  if (!HANDLE_CHARS.test(h) || !/[A-Za-z]/.test(h)) return 'chars';
  if (HANDLE_RESERVED.includes(h.toLowerCase()) || h.toLowerCase().startsWith(GUEST_HANDLE_PREFIX.toLowerCase())) return 'reserved';
  return null;
}

/** A provider display name turned into a handle candidate ('' when nothing valid is left). */
export function handleFromName(name: string | null | undefined): string {
  const h = String(name ?? '')
    .normalize('NFKD')
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, HANDLE_MAX);
  return validateHandle(h) === null ? h : '';
}
