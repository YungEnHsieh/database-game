/**
 * Dev / QA tool (v2.18): look at accounts and set their level, coins, owned
 * items and equipped cosmetics directly. Never for a production database.
 *
 *   npm run dev:user                      list accounts
 *   npm run dev:user -- <who> [options]   change one account
 *
 * <who>: a users.id, @handle, or `last` (the most recently seen account).
 * Options (any number):
 *   --level N          set xp to the start of level N (1..LEVEL_CAP = 35)
 *                      (the level gives HP hpMaxFor(N) and attack attackFor(N): Lv30 = 1558 / 103, Lv35 = 1568 / 103)
 *   --xp N             set xp exactly
 *   --coins N          set the balance to N (writes a 'match' ledger row with ref 'dev' for the difference)
 *   --own a,b | all | none
 *                      add shop items (or every item / remove all items and unequip)
 *   --equip slot=item  equip an owned item (slot: hat | robe | cape | name; item `none` = default)
 *   --db <path>        another database file (default: data/typewizard.sqlite or MATCH_DB_FILE)
 *
 * The server re-reads the account at every join and /api/me, so no restart is
 * needed — reload the lobby. Coins / xp set here are not backed by match rows,
 * so `npm run db:rebuild` will report those accounts' invariants (by design).
 */
import { resolve } from 'node:path';
import {
  COSMETIC_SLOTS,
  LEVEL_CAP,
  LEVEL_XP,
  SHOP_BY_ID,
  SHOP_ITEMS,
  levelOf,
  sanitizeCosmetics,
  type CosmeticSlot,
} from '@typewizard/shared';
import { openDb } from '../src/db/open.js';
import { ShopQueries } from '../src/db/shop.js';
import { inTransaction } from '../src/db/store.js';
import { matchDbFile } from '../src/matchlog.js';

type Row = Record<string, unknown>;

const args = process.argv.slice(2);
const opt = (name: string): string | null => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
};
const who = args[0] && !args[0].startsWith('--') ? args[0] : null;
const file = opt('db') ? resolve(process.env.INIT_CWD ?? process.cwd(), opt('db')!) : matchDbFile();

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** Career xp at which level N starts (index LEVEL_XP cumulatively). */
function xpAtLevel(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > LEVEL_CAP) fail(`--level must be 1..${LEVEL_CAP}`);
  let xp = 0;
  for (let i = 0; i < level - 1; i++) xp += LEVEL_XP[i]!;
  return xp;
}

const db = openDb(file);
const shop = new ShopQueries(db);
const now = new Date().toISOString();

function describe(id: number): string {
  const u = db.prepare('SELECT id, kind, handle, xp, coins, last_seen_at FROM users WHERE id = ?').get(id) as Row;
  const inv = shop.inventory(id, Number(u.xp))!;
  const eq = [...COSMETIC_SLOTS.map((s) => `${s}=${inv.equipped[s] ?? '-'}`), ...Object.entries(inv.equipped.weaponSkins).map(([w, s]) => `${w}=${s}`)].join(' ');
  return (
    `user ${u.id} ${u.kind}${u.handle ? ` @${u.handle}` : ''}  Lv ${levelOf(Number(u.xp))} (xp ${u.xp})  coins ${u.coins}  ` +
    `weapons ${inv.weapons.join('/')}  owned [${inv.owned.join(', ')}]  equipped ${eq}  seen ${u.last_seen_at}`
  );
}

if (who === null) {
  const rows = db.prepare('SELECT id FROM users WHERE deleted_at IS NULL ORDER BY last_seen_at DESC LIMIT 30').all() as Row[];
  if (!rows.length) console.log(`no accounts in ${file}`);
  for (const r of rows) console.log(describe(Number(r.id)));
  console.log(`\nitems: ${SHOP_ITEMS.map((i) => `${i.id} (${i.price})`).join(', ')}`);
  db.close();
  process.exit(0);
}

let id: number;
if (who === 'last') {
  const r = db.prepare('SELECT id FROM users WHERE deleted_at IS NULL ORDER BY last_seen_at DESC LIMIT 1').get() as Row | undefined;
  if (!r) fail('no accounts');
  id = Number(r.id);
} else if (who.startsWith('@')) {
  const r = db.prepare('SELECT id FROM users WHERE handle = ? AND deleted_at IS NULL').get(who.slice(1)) as Row | undefined;
  if (!r) fail(`no account with handle ${who}`);
  id = Number(r.id);
} else {
  id = Number(who);
  if (!Number.isInteger(id) || !db.prepare('SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL').get(id)) fail(`no account ${who}`);
}

console.log('before:', describe(id));

inTransaction(db, () => {
  const level = opt('level');
  const xp = opt('xp');
  if (level !== null || xp !== null) {
    const v = level !== null ? xpAtLevel(Number(level)) : Math.max(0, Math.floor(Number(xp)));
    if (!Number.isFinite(v)) fail('--xp must be a number');
    db.prepare('UPDATE users SET xp = ? WHERE id = ?').run(v, id);
  }

  const own = opt('own');
  if (own !== null) {
    if (own === 'none') {
      db.prepare('DELETE FROM user_items WHERE user_id = ?').run(id);
      db.prepare("UPDATE users SET equipped = '{}' WHERE id = ?").run(id);
    } else {
      const ids = own === 'all' ? SHOP_ITEMS.map((i) => i.id) : own.split(',').map((s) => s.trim()).filter(Boolean);
      for (const item of ids) {
        if (!SHOP_BY_ID[item]) fail(`unknown item ${item} (see the list: npm run dev:user)`);
        db.prepare('INSERT OR IGNORE INTO user_items (user_id, item, price, bought_at) VALUES (?, ?, 0, ?)').run(id, item, now);
      }
    }
  }

  const coins = opt('coins');
  if (coins !== null) {
    const target = Math.floor(Number(coins));
    if (!Number.isFinite(target) || target < 0) fail('--coins must be a number >= 0');
    const delta = target - (shop.coins(id) ?? 0);
    if (delta !== 0) shop.addCoins(id, delta, 'match', 'dev', now);
  }

  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--equip') continue;
    const [slot, item] = (args[i + 1] ?? '').split('=');
    if (!slot || !COSMETIC_SLOTS.includes(slot as CosmeticSlot) || item === undefined) fail('--equip needs slot=item (slot: hat | robe | cape | name)');
    const r = shop.equip(id, slot as CosmeticSlot, item === 'none' ? null : item);
    if (r !== 'ok') fail(`equip ${slot}=${item}: ${r} (own it first: --own ${item})`);
  }

  // Keep equipped ⊆ owned after --own none.
  const u = db.prepare('SELECT equipped FROM users WHERE id = ?').get(id) as Row;
  const owned = new Set((db.prepare('SELECT item FROM user_items WHERE user_id = ?').all(id) as Row[]).map((r) => r.item as string));
  db.prepare('UPDATE users SET equipped = ? WHERE id = ?').run(JSON.stringify(sanitizeCosmetics(JSON.parse(String(u.equipped)), owned)), id);
});

console.log('after: ', describe(id));
db.close();
