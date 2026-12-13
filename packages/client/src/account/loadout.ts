import { useEffect, useMemo } from 'preact/hooks';
import { NO_COSMETICS, SHOP_BY_ID, WEAPON_UNLOCK, levelOf, type Cosmetics, type WeaponId } from '@typewizard/shared';
import type { Me } from '../auth.js';
import { useT, type Dict } from '../i18n/index.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { NO_ACCOUNT } from './model.js';

/**
 * v2.18: a locked weapon's state — the line shown for it, and whether a click opens the shop. docs/SPEC-shop-wizard-redo.md §2:
 * `hidden`, a weapon off the shelves the player does not have (not offered at all).
 */
export type WeaponLocks = Partial<Record<WeaponId, { text: string; shop: boolean; hidden?: boolean }>>;

/**
 * v2.18 §5.2: which weapon cards are locked. Without the account API nothing is; with it but
 * no session yet (a guest is made at the first PLAY) fire and frost are; with a session it
 * follows `me.inventory.weapons` (an older server without inventory: nothing locked).
 */
export function weaponLocks(t: Dict, enabled: boolean, me: Me | null): WeaponLocks {
  if (!enabled) return {};
  if (me && !me.inventory) return {};
  const unlocked = new Set<WeaponId>(me?.inventory?.weapons ?? ['wand']);
  const level = me?.progression?.level ?? levelOf(0);
  const out: WeaponLocks = {};
  for (const [w, gate] of Object.entries(WEAPON_UNLOCK) as [WeaponId, (typeof WEAPON_UNLOCK)[WeaponId]][]) {
    if (!gate || unlocked.has(w)) continue;
    if ('level' in gate) {
      out[w] = { text: t.weapon.lockLevel(gate.level, level), shop: false };
      continue;
    }
    // docs/SPEC-shop.md: a shop weapon has a level; docs/SPEC-shop-wizard-redo.md §2: one off the shelves (the vine staff) is hidden
    const item = SHOP_BY_ID[gate.item];
    if (!item || item.unlisted) {
      out[w] = { text: t.weapon.locked, shop: false, hidden: true };
      continue;
    }
    const price = String(item.price ?? '?');
    out[w] = { text: level < item.level ? t.weapon.lockShopLevel(item.level, price) : t.weapon.lockShop(price), shop: true };
  }
  return out;
}

export interface Loadout {
  weapon: WeaponId;
  locks: WeaponLocks;
  setWeapon: (w: WeaponId) => void;
  /** Equipped cosmetics (none without a session / account API). */
  equipped: Cosmetics;
  /** The name the wizard plays under: the session's handle (a guest's is Guest_XXXX), else the nickname field. */
  name: string;
  /** null: no progression (no session, account API off). */
  level: number | null;
}

/**
 * v2.18.5: the player's wizard as the lobby's character card and /wizard show it — the weapon
 * (a locked one falls back to the wand, v2.18), the equipped cosmetics, the name and level.
 */
export function useLoadout(): Loadout {
  const { account, prefs, client } = useServices();
  const p = useStore(prefs.lobby);
  const { me, enabled } = useStore(account?.state ?? NO_ACCOUNT);
  const t = useT();
  const locks = useMemo(() => weaponLocks(t, enabled, me), [t, enabled, me]);

  // v2.18: a remembered weapon that is locked for this account falls back to the wand.
  useEffect(() => {
    if (locks[p.weapon]) prefs.resetWeapon();
  }, [locks, p.weapon]);

  const equipped = me?.inventory?.equipped ?? NO_COSMETICS;
  const name = me?.user.handle ?? (p.nick.trim() || 'anon');
  return {
    weapon: locks[p.weapon] ? 'wand' : p.weapon,
    locks,
    // docs/SPEC-queue-weapon.md: while queued, the ticket takes the new weapon too
    setWeapon: (w) => {
      prefs.setWeapon(w);
      client.queueWeapon(w);
    },
    equipped,
    name,
    level: me?.progression?.level ?? null,
  };
}
