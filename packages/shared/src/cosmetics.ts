/**
 * v2.18 shop catalog (spec v2.18 §1.2). The catalog is code, not data in the
 * database (the database only records who owns what). Colours are part of an
 * item's definition: the server validates ids, the client draws, both from here.
 */
import { isFrameId } from './frames.js';
import { WEAPON_IDS, isTrialWeapon, type WeaponId } from './weapons.js';

/**
 * docs/SPEC-wizard-locker.md: the tints and effect colours are gone; trails are only the old `unlisted` ones (no slot).
 * docs/SPEC-shop-wizard-redo.md §1: so are the name plates (`unlisted`, no slot, not drawn).
 */
export type ItemKind = 'weapon' | 'weaponSkin' | 'outfit' | 'teleport' | 'shield' | 'name' | 'trail';
/** The slots holding one item id (docs/SPEC-fx-slots.md: and the teleport and shield effects). */
export type CosmeticSlot = 'hat' | 'body' | 'teleport' | 'shield';

/** Bolt trail colour (soft-deleted, docs/SPEC-wizard-locker.md: owned, not worn, not drawn). */
export interface TrailData {
  color: number;
}
/** docs/SPEC-shop.md: one piece of an outfit set. docs/SPEC-outfit-slots.md: a hat or a body (the robe and the cape over it, one item). */
export interface OutfitData {
  part: 'hat' | 'body';
  /** The set it belongs to (items of a set share it). */
  set: string;
}
/** docs/SPEC-fx-slots.md: a teleport or shield effect — the theme it belongs to (its art is picked by the item id). */
export interface FxSetData {
  set: string;
}
/** docs/SPEC-shop.md: a weapon's other look. */
export interface WeaponSkinData {
  weapon: WeaponId;
}

export interface ShopItem {
  /** /^[a-z]+_[a-z]+$/, e.g. 'name_gold', 'weapon_frost'. */
  id: string;
  kind: ItemKind;
  // v2.33: the display name and description live in the client dictionary (`t.item.<id>.name|desc`).
  /** Coins, > 0; null = not sold for coins (docs/SPEC-shop.md: the vine staff, cash only later). */
  price: number | null;
  /** The level from which it can be bought (owners keep it whatever their level); the shop draws a lock below it. */
  level: number;
  /** Price in US$ once cash purchases open (not sold yet). */
  usd?: number;
  /**
   * Off the shop's shelves and in no slot: owners keep it (the old bolt trails, docs/SPEC-wizard-locker.md). docs/SPEC-shop-wizard-redo.md:
   * also the name plates, and what has no art yet (the dragonkin set, nine weapon skins) (docs/SPEC-vine-buff.md: the vine staff is back on sale);
   * the server refuses to sell it.
   */
  unlisted?: true;
  /** Cosmetic data; weapons and the old name plates have none. */
  data?: TrailData | OutfitData | FxSetData | WeaponSkinData;
}

export const SHOP_ITEMS: readonly ShopItem[] = [
  { id: 'trail_gold', kind: 'trail', unlisted: true, price: 200, level: 5, data: { color: 0xffd34d } },
  { id: 'trail_violet', kind: 'trail', unlisted: true, price: 200, level: 5, data: { color: 0xb48cff } },
  { id: 'trail_rose', kind: 'trail', unlisted: true, price: 200, level: 5, data: { color: 0xff8ac2 } },
  // docs/SPEC-shop-wizard-redo.md §1: the name plates, soft-deleted (owners keep them, nothing draws them)
  { id: 'name_gold', kind: 'name', unlisted: true, price: 300, level: 1 },
  { id: 'name_frost', kind: 'name', unlisted: true, price: 300, level: 1 },
  { id: 'name_star', kind: 'name', unlisted: true, price: 1000, level: 5 },
  { id: 'name_spark', kind: 'name', unlisted: true, price: 1000, level: 5 },
  // docs/SPEC-shop.md: frost 588 at Lv 10, thunder 2888 at Lv 15, vine cash only at Lv 20 (all 300 at any level before)
  // docs/SPEC-shop-wizard-redo.md §2: the vine staff is off the shelves (its owners keep it); docs/SPEC-vine-buff.md §4: back, 3888 at Lv 20
  // docs/SPEC-staff-price-588.md: frost and thunder 500 at Lv 5 (with the fire staff), vine 700 at Lv 10 (with the epic looks); were 588 / 2888 / 3888 at Lv 10 / 15 / 20
  { id: 'weapon_frost', kind: 'weapon', price: 500, level: 5 },
  { id: 'weapon_thunder', kind: 'weapon', price: 500, level: 5 },
  { id: 'weapon_vine', kind: 'weapon', price: 700, level: 10 },
  // docs/SPEC-shop.md: three outfit sets (docs/SPEC-outfit-slots.md: a hat and a body each; Lv 5 / 15 / 25, the body at twice the hat: 300 / 1000 / 2000) and two skins per weapon
  // (1000 each; from the weapon's own level + 5 and + 10: fire 5, frost 10, thunder 15, vine 20; the wand's at Lv 5 and 10), listed before their art exists
  // docs/SPEC-outfit-art.md: the wanderer set (森林旅人) has its art and is on sale; docs/SPEC-shop-wizard-redo.md: what has no art is `unlisted`
  // docs/SPEC-outfit-white.md: the basic robes (white, black, red, brown), the default clothes recoloured — common pieces at Lv 1
  // docs/SPEC-tier-prices.md: outfit prices by tier — common 100 / 200, rare 350 / 600 (docs/SPEC-rare-prices.md), epic 800 / 1600, legendary 1500 / 3000 (hat / body)
  // docs/SPEC-staff-price-588.md: three shop levels by tier — common Lv 1, rare Lv 7 (outfits and staff skins), epic Lv 10 (and the vine staff); the unlisted keep theirs
  { id: 'hat_white', kind: 'outfit', price: 70, level: 1, data: { part: 'hat', set: 'white' } },
  { id: 'body_white', kind: 'outfit', price: 120, level: 1, data: { part: 'body', set: 'white' } },
  { id: 'hat_black', kind: 'outfit', price: 70, level: 1, data: { part: 'hat', set: 'black' } },
  { id: 'body_black', kind: 'outfit', price: 120, level: 1, data: { part: 'body', set: 'black' } },
  { id: 'hat_red', kind: 'outfit', price: 70, level: 1, data: { part: 'hat', set: 'red' } },
  { id: 'body_red', kind: 'outfit', price: 120, level: 1, data: { part: 'body', set: 'red' } },
  { id: 'hat_brown', kind: 'outfit', price: 70, level: 1, data: { part: 'hat', set: 'brown' } },
  { id: 'body_brown', kind: 'outfit', price: 120, level: 1, data: { part: 'body', set: 'brown' } },
  { id: 'hat_wanderer', kind: 'outfit', price: 250, level: 7, data: { part: 'hat', set: 'wanderer' } },
  { id: 'body_wanderer', kind: 'outfit', price: 400, level: 7, data: { part: 'body', set: 'wanderer' } },
  // docs/SPEC-outfit-academy.md: the academy set (魔法學院), rare like the wanderer's
  { id: 'hat_academy', kind: 'outfit', price: 250, level: 7, data: { part: 'hat', set: 'academy' } },
  { id: 'body_academy', kind: 'outfit', price: 400, level: 7, data: { part: 'body', set: 'academy' } },
  // docs/SPEC-outfit-academy-white.md: the academy set recoloured (ivory cloth, light blue front), rare too
  { id: 'hat_academywhite', kind: 'outfit', price: 250, level: 7, data: { part: 'hat', set: 'academywhite' } },
  { id: 'body_academywhite', kind: 'outfit', price: 400, level: 7, data: { part: 'body', set: 'academywhite' } },
  // docs/SPEC-outfit-starweaver.md: the starweaver set has its art and is on sale
  { id: 'hat_starweaver', kind: 'outfit', price: 600, level: 10, data: { part: 'hat', set: 'starweaver' } },
  { id: 'body_starweaver', kind: 'outfit', price: 1200, level: 10, data: { part: 'body', set: 'starweaver' } },
  { id: 'hat_dragonkin', kind: 'outfit', price: 1500, level: 25, unlisted: true, data: { part: 'hat', set: 'dragonkin' } },
  { id: 'body_dragonkin', kind: 'outfit', price: 3000, level: 25, unlisted: true, data: { part: 'body', set: 'dragonkin' } },
  // docs/SPEC-teleport-starweaver.md, docs/SPEC-shield-starweaver.md: the starweaver's teleport and shield effects (docs/SPEC-fx-slots.md;
  // the other themes' come when their art does, docs/SPEC-shop-wizard-redo.md: nothing is listed before it is made)
  { id: 'tele_starweaver', kind: 'teleport', price: 1000, level: 10, data: { set: 'starweaver' } },
  { id: 'shield_starweaver', kind: 'shield', price: 1000, level: 10, data: { set: 'starweaver' } },
  // docs/SPEC-fx-recolor.md: the default swirl and dome recoloured — common effects (250) at Lv 1
  { id: 'tele_white', kind: 'teleport', price: 100, level: 1, data: { set: 'white' } },
  { id: 'shield_white', kind: 'shield', price: 100, level: 1, data: { set: 'white' } },
  { id: 'tele_black', kind: 'teleport', price: 100, level: 1, data: { set: 'black' } },
  { id: 'shield_black', kind: 'shield', price: 100, level: 1, data: { set: 'black' } },
  { id: 'tele_gold', kind: 'teleport', price: 100, level: 1, data: { set: 'gold' } },
  { id: 'shield_gold', kind: 'shield', price: 100, level: 1, data: { set: 'gold' } },
  { id: 'tele_red', kind: 'teleport', price: 100, level: 1, data: { set: 'red' } },
  { id: 'shield_red', kind: 'shield', price: 100, level: 1, data: { set: 'red' } },
  { id: 'wskin_mithril', kind: 'weaponSkin', price: 1000, level: 5, unlisted: true, data: { weapon: 'wand' } },
  // docs/SPEC-default-staff-recolor.md: the painted staffs that were the defaults of fire / frost / thunder / vine, now their rare skins (on sale; rare skins at Lv 10; 700, docs/SPEC-rare-prices.md)
  { id: 'wskin_moltencore', kind: 'weaponSkin', price: 400, level: 7, data: { weapon: 'fire' } },
  { id: 'wskin_everfrost', kind: 'weaponSkin', price: 400, level: 7, data: { weapon: 'frost' } },
  { id: 'wskin_skywrath', kind: 'weaponSkin', price: 400, level: 7, data: { weapon: 'thunder' } },
  { id: 'wskin_worldtree', kind: 'weaponSkin', price: 400, level: 7, data: { weapon: 'vine' } },
  // docs/SPEC-amethyst-staff.md: the amethyst staff (the wand's rare skin, its orb floating and turning)
  { id: 'wskin_amethyst', kind: 'weaponSkin', price: 400, level: 7, data: { weapon: 'wand' } },
  // docs/SPEC-starry-staff.md: the starry wand (the starweaver set's) has its staff and effects and is on sale
  // docs/SPEC-starry-staff-price.md: an epic skin (the starweaver theme's), 2000
  { id: 'wskin_voidstar', kind: 'weaponSkin', price: 1600, level: 10, data: { weapon: 'wand' } },
  { id: 'wskin_phoenix', kind: 'weaponSkin', price: 1000, level: 15, unlisted: true, data: { weapon: 'fire' } },
  { id: 'wskin_frostqueen', kind: 'weaponSkin', price: 1000, level: 20, unlisted: true, data: { weapon: 'frost' } },
  { id: 'wskin_stormlord', kind: 'weaponSkin', price: 1000, level: 25, unlisted: true, data: { weapon: 'thunder' } },
  { id: 'wskin_groveheart', kind: 'weaponSkin', price: 1000, level: 30, unlisted: true, data: { weapon: 'vine' } },
];

export const SHOP_BY_ID: Readonly<Record<string, ShopItem>> = Object.fromEntries(SHOP_ITEMS.map((i) => [i.id, i]));

export const COSMETIC_SLOTS: readonly CosmeticSlot[] = ['hat', 'body', 'teleport', 'shield'];

export function isCosmeticSlot(v: unknown): v is CosmeticSlot {
  return typeof v === 'string' && (COSMETIC_SLOTS as readonly string[]).includes(v);
}

/**
 * docs/SPEC-wizard-colors.md: the colour of the head and hands (`tone`) and of the eyes (`eyes`), free for everyone — not shop items,
 * nothing to own. A colour is the one the painted part's middle tone becomes (the client keeps the shading); null = as painted.
 * Ids /^[a-z]+$/; the order is the picker's.
 */
export const COLOR_SLOTS = ['tone', 'eyes'] as const;
export type ColorSlot = (typeof COLOR_SLOTS)[number];
export const WIZARD_COLORS: Readonly<Record<ColorSlot, Readonly<Record<string, number>>>> = {
  // as painted: #50435c (night plum)
  tone: { ink: 0x33333d, navy: 0x2c3f66, forest: 0x2f5238, wine: 0x63283a, cocoa: 0x5e4030, slate: 0x59606e },
  // as painted: #fce6bb (warm gold)
  eyes: { ice: 0xa8eeff, jade: 0xb4f7b0, ruby: 0xffb0a8, violet: 0xdcc0ff, snow: 0xf4f7ff },
};
/** The painted colours (the picker's first swatch, "default"). */
export const WIZARD_COLOR_DEFAULT: Readonly<Record<ColorSlot, number>> = { tone: 0x50435c, eyes: 0xfce6bb };

export function isColorSlot(v: unknown): v is ColorSlot {
  return typeof v === 'string' && (COLOR_SLOTS as readonly string[]).includes(v);
}
/** Whether `id` is one of `slot`'s colours. */
export function fitsColor(slot: ColorSlot, id: string): boolean {
  return Object.hasOwn(WIZARD_COLORS[slot], id);
}

/** Equipped cosmetics (an item id per slot, null = default). Goes into PlayerState and /api/me. */
export interface Cosmetics {
  hat: string | null;
  /** docs/SPEC-outfit-slots.md: the robe and the cape over it, one item (`body_<set>`). */
  body: string | null;
  /** docs/SPEC-fx-slots.md: the teleport effect (a `tele_<set>` item), null = the default purple swirl. Every weapon shares it. */
  teleport: string | null;
  /** docs/SPEC-fx-slots.md: the shield effect (a `shield_<set>` item), null = the default violet hexagons. Every weapon shares it. */
  shield: string | null;
  /** docs/SPEC-wizard-locker.md: a look per weapon; no key = the default. */
  weaponSkins: Partial<Record<WeaponId, string>>;
  /** docs/SPEC-wizard-colors.md: the head and hands' colour (a WIZARD_COLORS.tone id), null = as painted. */
  tone: string | null;
  /** docs/SPEC-wizard-colors.md: the eyes' colour (a WIZARD_COLORS.eyes id), null = as painted. */
  eyes: string | null;
  /** docs/SPEC-avatar-frames.md: the avatar frame (an owned AVATAR_FRAMES id), null = none. */
  frame: string | null;
}
export const NO_COSMETICS: Readonly<Cosmetics> = Object.freeze({ hat: null, body: null, teleport: null, shield: null, weaponSkins: Object.freeze({}), tone: null, eyes: null, frame: null });

/**
 * docs/SPEC-wizard-locker.md §1.1: /wizard's slots, in order, and the shop's sections come from this one table. Every listed item
 * falls in exactly one slot, an `unlisted` one in none (npm test): it cannot be worn. A new item needs no change here; a new slot does (and
 * `Cosmetics`, `t.shop.section`).
 */
export type SlotId = 'weapon' | 'weaponSkin' | CosmeticSlot;
/**
 * What `/api/me/equip` takes (the weapon itself is a client preference, not a cosmetic); docs/SPEC-wizard-colors.md: and the two colours;
 * docs/SPEC-avatar-frames.md: and the avatar frame (not a shop slot: frames are not sold).
 */
export type EquipSlot = Exclude<SlotId, 'weapon'> | ColorSlot | 'frame';
const part = (i: ShopItem, p: OutfitData['part']) => !i.unlisted && i.kind === 'outfit' && (i.data as OutfitData).part === p;
export const SLOTS: readonly { id: SlotId; of: (i: ShopItem) => boolean }[] = [
  { id: 'weapon', of: (i) => !i.unlisted && i.kind === 'weapon' },
  { id: 'weaponSkin', of: (i) => !i.unlisted && i.kind === 'weaponSkin' },
  { id: 'hat', of: (i) => part(i, 'hat') },
  { id: 'body', of: (i) => part(i, 'body') },
  // docs/SPEC-fx-slots.md
  { id: 'teleport', of: (i) => i.kind === 'teleport' },
  { id: 'shield', of: (i) => i.kind === 'shield' },
];

/** Whether catalog item `id` goes in `slot` (an unknown id: no). */
export function fitsSlot(slot: SlotId, id: string): boolean {
  const it = Object.hasOwn(SHOP_BY_ID, id) ? SHOP_BY_ID[id] : undefined;
  return !!it && SLOTS.some((s) => s.id === slot && s.of(it));
}

/** `c` with `item` in `slot` (null = the default). A weapon look goes under its own weapon; taking one off names `weapon`. */
export function withEquipped(c: Cosmetics, slot: EquipSlot, item: string | null, weapon?: WeaponId): Cosmetics {
  if (slot !== 'weaponSkin') return { ...c, [slot]: item };
  const w = item ? (SHOP_BY_ID[item]?.data as WeaponSkinData | undefined)?.weapon : weapon;
  if (!w) return c;
  const weaponSkins = { ...c.weaponSkins };
  if (item) weaponSkins[w] = item;
  else delete weaponSkins[w];
  return { ...c, weaponSkins };
}

/** The look worn on weapon `w` (null = the default, or an id no longer in the catalog). */
export function weaponSkinOf(c: Cosmetics, w: WeaponId): string | null {
  const id = c.weaponSkins?.[w];
  return id && Object.hasOwn(SHOP_BY_ID, id) ? id : null;
}

/** What an account has (`/api/me` inventory block, shop responses). */
export interface Inventory {
  coins: number;
  /** SPEC-settings-page §1.6: the gem balance (users.gems = SUM(gem_ledger.delta)). */
  gems: number;
  /** Owned item ids. */
  owned: string[];
  equipped: Cosmetics;
  /** Weapons this account may join with. */
  weapons: WeaponId[];
}

/** docs/SPEC-tier-prices.md: a look's tier. */
export type Tier = 'common' | 'rare' | 'epic' | 'legendary';
const TIER_ORDER: readonly Tier[] = ['common', 'rare', 'epic', 'legendary'];
/** docs/SPEC-tier-prices.md §1 (rare body 600, rare weapon skin 700: docs/SPEC-rare-prices.md): the coin price of each tier (common, rare, epic, legendary), by slot. */
// docs/SPEC-staff-price-588.md: common 70 / 120 / – / 100, rare 250 / 400 / 400 / 300, epic 600 / 1200 / 1600 / 1000 (hat / body / staff skin / effect); legendary unchanged
const TIER_PRICES: Readonly<Record<'hat' | 'body' | 'weaponSkin' | 'teleport' | 'shield', readonly number[]>> = {
  hat: [70, 250, 600, 1500],
  body: [120, 400, 1200, 3000],
  weaponSkin: [300, 400, 1600, 4000],
  teleport: [100, 300, 1000, 2000],
  shield: [100, 300, 1000, 2000],
};
/**
 * docs/SPEC-default-staff-recolor.md §10: an item's tier, read off its price (SPEC-tier-prices: every tier has one price per slot);
 * null = not a tiered look (weapons, name plates, trails) or a price off the table.
 */
export function tierOf(item: ShopItem): Tier | null {
  const slot = item.kind === 'outfit' ? (item.data as OutfitData).part : item.kind;
  if (!Object.hasOwn(TIER_PRICES, slot) || item.price === null) return null;
  const i = TIER_PRICES[slot as keyof typeof TIER_PRICES].indexOf(item.price);
  return i < 0 ? null : TIER_ORDER[i]!;
}

/** Weapon gates: null = always, { level } = unlocked at that level, { item } = bought in the shop. */
export const WEAPON_UNLOCK: Readonly<Record<WeaponId, { level: number } | { item: string } | null>> = {
  wand: null,
  fire: { level: 3 }, // 300 XP ≈ 2–3 matches
  frost: { item: 'weapon_frost' },
  thunder: { item: 'weapon_thunder' },
  vine: { item: 'weapon_vine' },
  // docs/SPEC-star-staff.md: a trial weapon — free for everyone where it is enabled (STAR_STAFF=1), else not in WEAPON_IDS
  star: null,
  // docs/SPEC-wind-staff.md: the same for the wind staff (WIND_STAFF=1)
  wind: null,
};

/**
 * docs/SPEC-mail-ops.md §1.4: what a GM may attach — what some /wizard slot can show (an `unlisted` item has no art yet and fits no slot:
 * the dragonkin set, the art-less weapon looks) or a weapon an item unlocks; not the soft-deleted name plates and trails.
 */
const MAIL_ITEMS: ReadonlySet<string> = new Set([
  ...SHOP_ITEMS.filter((i) => SLOTS.some((s) => s.of(i))).map((i) => i.id),
  ...Object.values(WEAPON_UNLOCK).flatMap((g) => (g && 'item' in g ? [g.item] : [])),
]);
export function isMailItem(id: unknown): id is string {
  return typeof id === 'string' && MAIL_ITEMS.has(id);
}

/**
 * The weapons a fill bot of this level may get (docs/SPEC-shop.md §1.4): the wand and fire staff always, a shop weapon from
 * its item's level on — a new player meets only weapons they can get themselves soon.
 */
export function botWeapons(level: number): WeaponId[] {
  return WEAPON_IDS.filter((w) => {
    const gate = WEAPON_UNLOCK[w];
    // docs/SPEC-star-staff.md: never a trial weapon
    if (isTrialWeapon(w)) return false;
    return gate === null || 'level' in gate || level >= (SHOP_BY_ID[gate.item]?.level ?? 1);
  });
}

/** The weapons a player with a session may pick. */
export function unlockedWeapons(level: number, owned: ReadonlySet<string> | readonly string[]): WeaponId[] {
  const has = (id: string) => (owned instanceof Set ? owned.has(id) : (owned as readonly string[]).includes(id));
  return WEAPON_IDS.filter((w) => {
    const gate = WEAPON_UNLOCK[w];
    if (gate === null) return true;
    if ('level' in gate) return level >= gate.level;
    return has(gate.item);
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Any value → valid Cosmetics: only owned ids that fit their slot survive (the rest null); a weapon look only under its own
 * weapon; a colour (docs/SPEC-wizard-colors.md) when it is one of its slot's. Old keys (`skin`, `trail`, `fx`, docs/SPEC-wizard-locker.md;
 * `name`, docs/SPEC-shop-wizard-redo.md §1) are dropped.
 */
export function sanitizeCosmetics(raw: unknown, owned: ReadonlySet<string>): Cosmetics {
  const out: Cosmetics = { ...NO_COSMETICS, weaponSkins: {} };
  if (!isRecord(raw)) return out;
  for (const slot of COSMETIC_SLOTS) {
    const id = raw[slot];
    if (typeof id === 'string' && owned.has(id) && fitsSlot(slot, id)) out[slot] = id;
  }
  // docs/SPEC-avatar-frames.md: an owned frame
  if (isFrameId(raw.frame) && owned.has(raw.frame)) out.frame = raw.frame;
  // docs/SPEC-wizard-colors.md: a colour needs no owning, only to be one of the slot's
  for (const slot of COLOR_SLOTS) {
    const id = raw[slot];
    if (typeof id === 'string' && fitsColor(slot, id)) out[slot] = id;
  }
  if (isRecord(raw.weaponSkins)) {
    for (const w of WEAPON_IDS) {
      const id = raw.weaponSkins[w];
      if (typeof id === 'string' && owned.has(id) && fitsSlot('weaponSkin', id) && (SHOP_BY_ID[id]!.data as WeaponSkinData).weapon === w) out.weaponSkins[w] = id;
    }
  }
  return out;
}
