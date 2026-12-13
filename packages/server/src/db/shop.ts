/**
 * v2.18 shop queries (spec v2.18 §3.1): coin balance, owned items, equipped
 * cosmetics. Every coin change goes through `addCoins` (or `buy`), which writes
 * the ledger in the same statement group, so users.coins = SUM(coin_ledger.delta).
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  SHOP_BY_ID,
  fitsSlot,
  levelOf,
  sanitizeCosmetics,
  unlockedWeapons,
  withEquipped,
  fitsColor,
  isColorSlot,
  isFrameId,
  type EquipSlot,
  type Inventory,
  type ShopItem,
  type WeaponId,
} from '@typewizard/shared';
import { inTransaction } from './store.js';

type Row = Record<string, unknown>;

function parseJson(s: unknown): unknown {
  if (typeof s !== 'string') return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export type BuyResult = 'ok' | 'insufficient' | 'owned' | 'gone';
export type EquipResult = 'ok' | 'not_owned' | 'gone';
export type GrantResult = 'ok' | 'owned' | 'gone';

export class ShopQueries {
  private readonly st: Record<'user' | 'items' | 'owns' | 'add' | 'ledger' | 'addGems' | 'gemLedger' | 'pay' | 'insertItem' | 'setEquipped', StatementSync>;

  constructor(readonly db: DatabaseSync) {
    this.st = {
      user: db.prepare('SELECT coins, gems, equipped FROM users WHERE id = ? AND deleted_at IS NULL'),
      items: db.prepare('SELECT item FROM user_items WHERE user_id = ? ORDER BY bought_at, item'),
      owns: db.prepare('SELECT 1 FROM user_items WHERE user_id = ? AND item = ?'),
      add: db.prepare('UPDATE users SET coins = coins + ? WHERE id = ? AND deleted_at IS NULL'),
      ledger: db.prepare('INSERT INTO coin_ledger (user_id, delta, kind, ref, at) VALUES (?, ?, ?, ?, ?)'),
      addGems: db.prepare('UPDATE users SET gems = gems + ? WHERE id = ? AND deleted_at IS NULL'),
      gemLedger: db.prepare('INSERT INTO gem_ledger (user_id, delta, kind, ref, at) VALUES (?, ?, ?, ?, ?)'),
      pay: db.prepare('UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ? AND deleted_at IS NULL'),
      insertItem: db.prepare('INSERT INTO user_items (user_id, item, price, bought_at) VALUES (?, ?, ?, ?)'),
      setEquipped: db.prepare('UPDATE users SET equipped = ? WHERE id = ? AND deleted_at IS NULL'),
    };
  }

  /** The account's coins / items / cosmetics / weapons; null = unknown or deleted. */
  inventory(userId: number, xp: number): Inventory | null {
    const u = this.st.user.get(userId) as Row | undefined;
    if (!u) return null;
    // docs/SPEC-wizard-locker.md: ids no longer in the catalog (the old tints and effect colours) stay in the table, unlisted here;
    // docs/SPEC-avatar-frames.md: frames are listed too
    const owned = (this.st.items.all(userId) as Row[]).map((r) => r.item as string).filter((id) => Object.hasOwn(SHOP_BY_ID, id) || isFrameId(id));
    const set = new Set(owned);
    return {
      coins: Number(u.coins),
      gems: Number(u.gems),
      owned,
      equipped: sanitizeCosmetics(parseJson(u.equipped), set),
      weapons: unlockedWeapons(levelOf(xp), set),
    };
  }

  /** The current balance; null = unknown or deleted. */
  coins(userId: number): number | null {
    const u = this.st.user.get(userId) as Row | undefined;
    return u ? Number(u.coins) : null;
  }

  /**
   * users.coins += delta and one ledger row (not for deleted accounts → false).
   * No transaction of its own: the caller provides one.
   */
  addCoins(userId: number, delta: number, kind: 'match' | 'buy' | 'mail' | 'dungeon', ref: string, at: string): boolean {
    if (Number(this.st.add.run(delta, userId).changes) !== 1) return false;
    this.st.ledger.run(userId, delta, kind, ref, at);
    return true;
  }

  /** SPEC-settings-page §1.6: users.gems += delta and one gem_ledger row, like `addCoins`; a debit's caller checks the balance first (in its transaction). */
  addGems(userId: number, delta: number, kind: 'rename' | 'mail', ref: string, at: string): boolean {
    if (Number(this.st.addGems.run(delta, userId).changes) !== 1) return false;
    this.st.gemLedger.run(userId, delta, kind, ref, at);
    return true;
  }

  /** Buys `item` (its own BEGIN IMMEDIATE transaction). An item not sold for coins (price null) is the caller's to refuse. */
  buy(userId: number, item: ShopItem & { price: number }, at: string): BuyResult {
    try {
      return inTransaction(this.db, (): BuyResult => {
        const u = this.st.user.get(userId) as Row | undefined;
        if (!u) return 'gone';
        if (this.st.owns.get(userId, item.id)) return 'owned';
        if (Number(u.coins) < item.price) return 'insufficient';
        // The conditional UPDATE must hit exactly one row, else roll back.
        if (Number(this.st.pay.run(item.price, userId, item.price).changes) !== 1) throw new InsufficientRace();
        this.st.insertItem.run(userId, item.id, item.price, at);
        this.st.ledger.run(userId, -item.price, 'buy', item.id, at);
        return 'ok';
      });
    } catch (err) {
      if (err instanceof InsufficientRace) return 'insufficient';
      throw err;
    }
  }

  /**
   * Equips `item` in `slot` (null = default); rewrites the whole equipped JSON. docs/SPEC-wizard-locker.md §1.2: a weapon look goes
   * under its own weapon; taking one off (null) names the weapon.
   */
  equip(userId: number, slot: EquipSlot, item: string | null, weapon?: WeaponId): EquipResult {
    const u = this.st.user.get(userId) as Row | undefined;
    if (!u) return 'gone';
    // docs/SPEC-wizard-colors.md: a colour is free (the route checked it is one of the slot's)
    if (isColorSlot(slot)) {
      if (item !== null && !fitsColor(slot, item)) return 'not_owned';
    } else if (slot === 'frame') {
      // docs/SPEC-avatar-frames.md: an owned frame
      if (item !== null && (!isFrameId(item) || !this.st.owns.get(userId, item))) return 'not_owned';
    } else if (item !== null && (!this.st.owns.get(userId, item) || !fitsSlot(slot, item))) return 'not_owned';
    const owned = new Set((this.st.items.all(userId) as Row[]).map((r) => r.item as string));
    const next = withEquipped(sanitizeCosmetics(parseJson(u.equipped), owned), slot, item, weapon);
    return Number(this.st.setEquipped.run(JSON.stringify(next), userId).changes) === 1 ? 'ok' : 'gone';
  }

  /**
   * Gives the account `item` (a user_items row at price 0; no coins move): docs/SPEC-avatar-frames.md a frame (achievements and ranked
   * seasons, later), docs/SPEC-mail-ops.md §1.4 a mail attachment (already owned: skipped, nothing paid out). The caller checks the id.
   * No transaction of its own (like `addCoins`): a mail claim runs it inside its own.
   */
  grantItem(userId: number, item: string, at: string): GrantResult {
    if (!this.st.user.get(userId)) return 'gone';
    if (this.st.owns.get(userId, item)) return 'owned';
    this.st.insertItem.run(userId, item, 0, at);
    return 'ok';
  }
}

/** The conditional UPDATE lost a race (balance dropped meanwhile): rolled back, reported as insufficient. */
class InsufficientRace extends Error {}
