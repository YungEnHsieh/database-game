import type { WeaponId } from '@typewizard/shared';

/**
 * v2.35.1 lobby spells: words typed anywhere on the lobby (while no text field has the focus). Every letter lights one
 * rune of the magic circle; a word below, typed in a row, casts its action. Add easter eggs here (a new action needs
 * a case in LobbyPage's spell handler).
 */
/**
 * play: start matching (= START), only while not queued; cancel (v2.36.3): stop matching (= Esc), only while queued;
 * egg: the TYPEWIZARD easter egg (placeholder, LobbyCircle fx.egg), only while not queued.
 * weapon (docs/SPEC-lobby-weapon-spell.md): equip `weapon` (a locked one only shows its lock), only while not queued.
 * No word may end with another one (matching is by the end of the typed letters).
 */
export type LobbySpellAction = 'play' | 'cancel' | 'egg' | 'weapon';

export interface LobbySpell {
  /** lower-case letters a–z */
  word: string;
  action: LobbySpellAction;
  /** action 'weapon': the weapon it equips */
  weapon?: WeaponId;
}

export const LOBBY_SPELLS: readonly LobbySpell[] = [
  { word: 'start', action: 'play' }, // = START
  { word: 'play', action: 'play' },
  // v2.36.3: typed while matching, they cancel it (like Esc)
  { word: 'stop', action: 'cancel' },
  { word: 'cancel', action: 'cancel' },
  { word: 'quit', action: 'cancel' },
  { word: 'back', action: 'cancel' },
  { word: 'typewizard', action: 'egg' },
  // docs/SPEC-lobby-weapon-spell.md: a weapon's name equips it
  { word: 'wand', action: 'weapon', weapon: 'wand' },
  { word: 'fire', action: 'weapon', weapon: 'fire' },
  { word: 'frost', action: 'weapon', weapon: 'frost' },
  { word: 'ice', action: 'weapon', weapon: 'frost' },
  { word: 'thunder', action: 'weapon', weapon: 'thunder' },
  { word: 'vine', action: 'weapon', weapon: 'vine' },
];

/** how many of the last typed letters are kept to match against (longer than the longest spell) */
export const SPELL_BUFFER = Math.max(...LOBBY_SPELLS.map((s) => s.word.length)) + 4;

/** the spell `typed` (the latest letters, lower case) ends with, if any */
export function matchSpell(typed: string): LobbySpell | null {
  return LOBBY_SPELLS.find((s) => typed.endsWith(s.word)) ?? null;
}
