import { COLOR_SLOTS, NO_COSMETICS, SHOP_ITEMS, WEAPON_IDS, WIZARD_COLORS, fitsSlot, type Cosmetics, type OutfitData, type ShopItem, type WeaponSkinData } from '@typewizard/shared';

/**
 * docs/SPEC-bot-looks.md §3: what a fill bot wears, by its level — only listed items it could have bought (`level` ≤ its level).
 * The chances per level band: a hat or robe, a weapon look (each weapon), a teleport / shield effect (each).
 */
const BANDS: readonly { below: number; outfit: number; skin: number; fx: number }[] = [
  { below: 5, outfit: 0, skin: 0, fx: 0 },
  { below: 10, outfit: 0.1, skin: 0.05, fx: 0.05 },
  { below: 20, outfit: 0.6, skin: 0.3, fx: 0.2 },
  { below: Infinity, outfit: 0.9, skin: 0.5, fx: 0.4 },
];
/** The colours cost nothing: at any level this share of bots changes them (both, or the head / hands' or the eyes' alone). */
const RECOLOR = 0.6;
/** When dressed, the share wearing one set's hat and robe together (else each drawn on its own). */
const FULL_SET = 0.75;

const pick = <T>(a: readonly T[], rng: () => number): T | null => (a.length ? a[Math.floor(rng() * a.length)]! : null);

/** A fill bot's looks at `level` (docs/SPEC-bot-looks.md §3). */
export function randomBotLooks(level: number, rng: () => number = Math.random): Cosmetics {
  const out: Cosmetics = { ...NO_COSMETICS, weaponSkins: {} };
  const band = BANDS.find((b) => level < b.below)!;
  const can = (i: ShopItem) => !i.unlisted && i.price !== null && i.level <= level;
  const of = (slot: 'hat' | 'body' | 'teleport' | 'shield' | 'weaponSkin') => SHOP_ITEMS.filter((i) => can(i) && fitsSlot(slot, i.id));
  if (rng() < band.outfit) {
    const hats = of('hat');
    const bodies = of('body');
    const sets = hats.map((h) => [h, bodies.find((b) => (b.data as OutfitData).set === (h.data as OutfitData).set)] as const).filter(([, b]) => b);
    const set = rng() < FULL_SET ? pick(sets, rng) : null;
    if (set) {
      out.hat = set[0].id;
      out.body = set[1]!.id;
    } else {
      // each on its own, at least one of the two
      const both = rng();
      if (both < 0.7 || !bodies.length) out.hat = pick(hats, rng)?.id ?? null;
      if (both >= 0.4 || !out.hat) out.body = pick(bodies, rng)?.id ?? null;
    }
  }
  for (const w of WEAPON_IDS) {
    if (rng() >= band.skin) continue;
    const skin = pick(of('weaponSkin').filter((i) => (i.data as WeaponSkinData).weapon === w), rng);
    if (skin) out.weaponSkins[w] = skin.id;
  }
  for (const slot of ['teleport', 'shield'] as const) if (rng() < band.fx) out[slot] = pick(of(slot), rng)?.id ?? null;
  if (rng() < RECOLOR) {
    const r = rng();
    for (const slot of COLOR_SLOTS) if (slot === 'tone' ? r < 0.75 : r >= 0.25) out[slot] = pick(Object.keys(WIZARD_COLORS[slot]), rng);
  }
  return out;
}
