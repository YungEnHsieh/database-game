/**
 * docs/SPEC-asset-tiers.md §1.5: the art of the players met in a match or a private room — their outfit and staff skin
 * (scene/wizardRig.ts ensureWizardArt), their staff's effect sheets and their teleport / shield skins (load.ts) — started as
 * soon as they are known: the match's `welcome`, a player joining, a room's member list. Each file loads once; until it is
 * in, the default is drawn and swapped when it arrives (nothing waits for it but the client's `ready`, client.ts).
 */
import type { Cosmetics, WeaponId } from '@typewizard/shared';
import { ensureWizardArt } from '../scene/wizardRig.js';
import { outfitOf } from '../scene/outfits/index.js';
import { shieldArtOf, teleportArtOf } from '../scene/fxSkins.js';
import { loadSkinFx, loadWeaponFx } from './load.js';
import { loader } from './loader.js';
import { SPRITE_DIR } from './manifest.js';
import { SHIELD_STARWEAVER_FILE } from './shieldStarweaverArt.js';

export interface ArtOf {
  /** Absent: not revealed yet (another human's pick in a room): the outfit only. */
  weapon?: WeaponId;
  cosmetics?: Cosmetics | null;
}

/** Start loading what these players are drawn with; resolves when all of it is in (or failed). Never rejects. */
export function loadPlayersArt(players: readonly ArtOf[]): Promise<void> {
  const all: Promise<unknown>[] = [];
  const weapons = new Set<WeaponId>();
  for (const p of players) {
    const outfit = outfitOf(p.cosmetics);
    all.push(ensureWizardArt(p.weapon ?? 'wand', outfit));
    if (p.weapon) weapons.add(p.weapon);
    const tele = teleportArtOf(p.cosmetics?.teleport);
    const shield = shieldArtOf(p.cosmetics?.shield);
    if (tele.sheet) all.push(loadSkinFx(tele.sheet));
    if (shield.sheet) all.push(loadSkinFx(shield.sheet));
    // scene/diamondShield.ts draws from its own <img> of this sheet: the same URL, so it comes from the cache
    if (shield.diamond) all.push(loader.need([SPRITE_DIR + SHIELD_STARWEAVER_FILE]));
  }
  if (weapons.size) all.push(loadWeaponFx(weapons));
  return Promise.all(all).then(() => undefined);
}
