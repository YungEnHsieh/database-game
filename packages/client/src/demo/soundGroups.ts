import type { WeaponId } from '@typewizard/shared';
import type { SfxName } from '../audio/sfx.js';

/**
 * docs/SPEC-demo-sound-mixer.md §1.1: /demo's mixer groups (the game itself has no groups). Every SfxName is in exactly
 * one; `ALL_GROUPED` below fails the typecheck when a new sound is in none.
 */
export const SOUND_GROUPS = {
  Wand: ['flight.wand', 'hit.wand', 'ultShoot.wand', 'flight.ult.wand', 'hit.ult.wand'],
  Fire: ['flight.fire', 'hit.fire', 'burn', 'ultShoot.fire', 'flight.ult.fire', 'hit.ult.fire'],
  Frost: ['flight.frost', 'hit.frost', 'freeze', 'shatter', 'ultShoot.frost', 'flight.ult.frost', 'hit.ult.frost'],
  Thunder: ['hit.thunder', 'ultShoot.thunder', 'flight.ult.thunder', 'hit.ult.thunder'],
  Vine: ['flight.vine', 'hit.vine', 'vineWake', 'ultShoot.vine', 'hit.ult.vine', 'vineGrow', 'vineBurn'],
  Casting: ['shoot.staff'],
  Typing: ['key', 'miss', 'deny'],
  Defence: ['shield', 'shieldReady', 'block', 'splash', 'teleportOut', 'teleportIn', 'teleportFail'],
  Match: ['countdown', 'go', 'ultReady', 'ultWarn', 'kill', 'death'],
  UI: ['click', 'panelOpen', 'purchase', 'levelUp', 'matchFound', 'stoneGrind', 'rune'],
} as const satisfies Record<string, readonly SfxName[]>;

export type SoundGroup = keyof typeof SOUND_GROUPS;
type Ungrouped = Exclude<SfxName, (typeof SOUND_GROUPS)[SoundGroup][number]>;
/** A type error here names the sound that has no group. */
const ALL_GROUPED: [Ungrouped] extends [never] ? true : Ungrouped = true;
void ALL_GROUPED;

export const GROUP_NAMES = Object.keys(SOUND_GROUPS) as SoundGroup[];
const GROUP_OF = new Map<SfxName, SoundGroup>(GROUP_NAMES.flatMap((g) => SOUND_GROUPS[g].map((n) => [n, g] as const)));
export const groupOf = (n: SfxName): SoundGroup => GROUP_OF.get(n)!;

/** The five staffs' groups: ▶ shot / ▶ ult. */
export const GROUP_WEAPON: Partial<Record<SoundGroup, WeaponId>> = { Wand: 'wand', Fire: 'fire', Frost: 'frost', Thunder: 'thunder', Vine: 'vine' };

/** The small role label under a sound's name. */
export function roleOf(n: SfxName): string {
  if (n.startsWith('flight.ult.')) return 'ult flight';
  if (n.startsWith('flight.')) return 'flight';
  if (n.startsWith('hit.ult.')) return 'ult hit';
  if (n.startsWith('hit.')) return 'hit';
  if (n.startsWith('ultShoot.')) return 'ult cast';
  return '';
}

/** §1.3: the level bar's hint band (dB, in game); outside it the bar turns orange. A hint only. */
export const TARGET_LOW_DB = -26;
export const TARGET_HIGH_DB = -14;
