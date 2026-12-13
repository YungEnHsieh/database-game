/**
 * docs/SPEC-newcomer-lobby.md §1.4: the lobby's entries in one table — where each one sits. docs/SPEC-no-newcomer-gates.md
 * §1.1: no entry has an unlock any more; every lobby is the full lobby (a newcomer only gets START's guidance, LobbyPage).
 *
 * Rules (docs/RULES.md, the lobby):
 * 1. The lobby has only these slots (`LobbySlot`). A new feature goes into one of them; no new slot.
 * 2. At most `TOP_ICONS_MAX` icons in the top-right row (the coin count does not count). A fifth one needs a "more" menu
 *    (its own spec).
 * 3. Something new is announced with a row in the events panel, not a new lobby button.
 * 4. An entry with something waiting (a badge) is never hidden.
 */
export type LobbySlot = 'playerCard' | 'events' | 'topIcons' | 'circle' | 'modes' | 'character' | 'footer';

export interface LobbyEntry {
  slot: LobbySlot;
}

export const LOBBY_ENTRIES = {
  /** the magic circle and START (with the newcomer arrow beside it) */
  start: { slot: 'circle' },
  /** the wizard on its island (→ /wizard) */
  character: { slot: 'character' },
  /** the change-weapon plate under the wizard (→ /wizard) */
  weapon: { slot: 'character' },
  /** name, avatar, level, sign-in (→ /me) */
  playerCard: { slot: 'playerCard' },
  /** version, how to play, FAQ, privacy, terms */
  footer: { slot: 'footer' },
  /** the events panel (with the daily quests) */
  events: { slot: 'events' },
  /** the mode button and its picker (create room, join by code) */
  modes: { slot: 'modes' },
  /** the coin count (beside the icons; not one of them) */
  coins: { slot: 'topIcons' },
  // the top-right icons (components/Nav.tsx: the ids are the nav items')
  shop: { slot: 'topIcons' },
  mail: { slot: 'topIcons' },
  /** admins only */
  gm: { slot: 'topIcons' },
  settings: { slot: 'topIcons' },
} as const satisfies Record<string, LobbyEntry>;

export type LobbyEntryId = keyof typeof LOBBY_ENTRIES;

/** rule 2: the top-right row's icons (the coin count is not an icon) */
export const TOP_ICONS_MAX = 4;

/**
 * docs/SPEC-pve-open-entry-art.md §1: whether the lobby has the 副本 card. A session's own /api/me decides (its `dungeon`);
 * a visitor with no session yet has none, so /api/auth/providers' `dungeon` does (START then makes the guest account first).
 */
export const dungeonCardShown = (me: { dungeon?: unknown } | null, providersDungeon: boolean): boolean => (me ? !!me.dungeon : providersDungeon);
