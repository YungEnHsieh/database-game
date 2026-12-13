/**
 * docs/SPEC-outfit-art.md: the outfit sets that have art, and which of them a player wears. An outfit piece is drawn when its set is
 * here; a piece without art (an `unlisted` set) is not, and the wizard wears the default part. docs/SPEC-outfit-slots.md: two pieces —
 * the hat, and the body (the set's robe and the cape over it, always worn together).
 */
import { COLOR_SLOTS, SHOP_BY_ID, WEAPON_IDS, fitsColor, weaponSkinOf, type ColorSlot, type Cosmetics, type OutfitData, type WeaponId } from '@typewizard/shared';
import { STAFF_SKIN_FILES } from '../staffArt.js';
import type { OutfitArt, OutfitBox } from './types.js';
import { WANDERER } from './wanderer.js';
import { BLACK } from './black.js';
import { BROWN } from './brown.js';
import { RED } from './red.js';
import { STARWEAVER } from './starweaver.js';
import { ACADEMY } from './academy.js';
import { ACADEMYWHITE } from './academywhite.js';
import { WHITE } from './white.js';
import { RIG_H, RIG_X0, RIG_X1 } from '../wizardRigData.js';

export type { OutfitArt, OutfitBox } from './types.js';

export const OUTFIT_ART: Readonly<Record<string, OutfitArt>> = { wanderer: WANDERER, white: WHITE, black: BLACK, red: RED, brown: BROWN, starweaver: STARWEAVER, academy: ACADEMY, academywhite: ACADEMYWHITE };

/**
 * The outfit pieces that can be swapped (hat, body), and the set worn on each (absent = the default); docs/SPEC-wizard-colors.md: and
 * the head-and-hands and eye colours (a WIZARD_COLORS id; absent = as painted).
 */
export type OutfitPart = OutfitData['part'];
export type Outfit = Partial<Record<OutfitPart | ColorSlot | StaffKey, string>>;
/** docs/SPEC-starry-staff.md: the staff skin worn on each weapon (only skins whose staff is painted). */
export type StaffKey = `staff_${WeaponId}`;
export const staffKey = (w: WeaponId): StaffKey => `staff_${w}`;
export const NO_OUTFIT: Readonly<Outfit> = Object.freeze({});
const PARTS: readonly OutfitPart[] = ['hat', 'body'];

/** The set worn on each part, from equipped cosmetics (only sets with art). */
export function outfitOf(c: Cosmetics | null | undefined): Outfit {
  const out: Outfit = {};
  if (!c) return out;
  for (const p of PARTS) {
    const id = c[p];
    const it = id && Object.hasOwn(SHOP_BY_ID, id) ? SHOP_BY_ID[id] : undefined;
    const d = it?.kind === 'outfit' ? (it.data as OutfitData) : undefined;
    if (d && d.part === p && Object.hasOwn(OUTFIT_ART, d.set)) out[p] = d.set;
  }
  for (const s of COLOR_SLOTS) {
    const id = c[s];
    if (id && fitsColor(s, id)) out[s] = id;
  }
  for (const w of WEAPON_IDS) {
    const id = weaponSkinOf(c, w);
    if (id && Object.hasOwn(STAFF_SKIN_FILES, id)) out[staffKey(w)] = id;
  }
  return out;
}

/** A stable key for an outfit (caches, effect dependencies). */
export const outfitKey = (o: Outfit): string => [...PARTS, ...COLOR_SLOTS, ...WEAPON_IDS.map(staffKey)].map((p) => o[p] ?? '').join('|');

/** A shop item's picture: its atlas and its layers back to front (a body: the robe, the cape, the robe seen through the cape's
 *  opening), each an atlas rect and figure-px place. null: no art. */
export function outfitItemArt(id: string): { file: string; layers: OutfitBox[] } | null {
  const it = Object.hasOwn(SHOP_BY_ID, id) ? SHOP_BY_ID[id] : undefined;
  if (it?.kind !== 'outfit') return null;
  const d = it.data as OutfitData;
  const art = Object.hasOwn(OUTFIT_ART, d.set) ? OUTFIT_ART[d.set]! : null;
  if (!art) return null;
  // docs/SPEC-cape-curl.md: a cape's curls right over it
  // docs/SPEC-outfit-academy-cape.md: the whole cape under the robe, or the robe's front over the cape
  const p = art.parts;
  const body = [...(p.capeBack ? [p.capeBack] : []), p.robe, p.cape, ...(p.capeCurl ? [p.capeCurl] : []), ...(p.robeFront ? [p.robeFront] : [])];
  // docs/SPEC-hat-charm.md: a hat's charm right over it
  const hat = [art.parts.hat, ...(art.parts.hatCharm ? [art.parts.hatCharm] : [])];
  return { file: art.file, layers: d.part === 'hat' ? hat : body };
}

/** The extent of the wizard in every set (figure px, the ground at 0), for pictures that must fit any outfit: a set's pieces and the
 *  default parts. */
export const OUTFIT_X0 = Math.min(...Object.values(OUTFIT_ART).map((a) => Math.min(a.x0, RIG_X0)));
export const OUTFIT_X1 = Math.max(...Object.values(OUTFIT_ART).map((a) => Math.max(a.x1, RIG_X1)));
export const OUTFIT_TOP = Math.min(...Object.values(OUTFIT_ART).map((a) => Math.min(a.top, -RIG_H)));
