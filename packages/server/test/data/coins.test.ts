/** Coins, the shop catalog, weapon unlocks, cosmetics. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import {
  COIN_MAX_PER_MATCH,
  QUEST_HITS,
  COSMETIC_SLOTS,
  NO_COSMETICS,
  SHOP_BY_ID,
  SHOP_ITEMS,
  SLOTS,
  botWeapons,
  WEAPON_UNLOCK,
  COIN_TAG_COINS,
  coinsForMatch,
  sanitizeCosmetics,
  tierOf,
  type OutfitData,
  weaponSkinOf,
  type CoinBreakdown,
  type CoinContext,
  type CoinTag,
  type PlayerAward,
  unlockedWeapons,
  type Cosmetics,
  type MatchRecord,
  type PlayerRecord,
  TRIAL_WEAPONS,
  isTrialWeapon,
} from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { coinMismatches } from '../../src/db/read.js';
import { SqliteSink } from '../../src/db/store.js';
import { Room } from '../../src/Room.js';
import { NO_SINK, botDuel, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';

/** v2.18 (spec §7.1): coins, the shop catalog, weapon unlocks, cosmetics sanitizing, cosmetics in PlayerState. */
test('coins, shop, weapon unlocks, cosmetics', () => {
  // coins (spec coin-highlights §5): a neutral 50%-HP, 60 s match; each case switches one thing on.
  const base = botDuel(5).record.players[0]!;
  // neutral: took damage, 25% hit rate, 50% typing accuracy, no attacks faced (docs/SPEC-coin-highlights-v2.md)
  const N: Partial<PlayerRecord> = { hpMax: 1500, finalHp: 750, accuracy: 0.5, submits: 20, shots: 20, hits: 5, dmgTaken: 750, incoming: 0, ignoreRate: null, ultsBlocked: 0, shieldBlocks: 0, ultKills: 0, result: 'loss', leftEarly: false };
  const P = (o: Partial<PlayerRecord> = {}): PlayerRecord => ({ ...base, ...N, pid: 'a', ...o });
  const O = (o: Partial<PlayerRecord> = {}): PlayerRecord => ({ ...base, ...N, pid: 'b', ...o });
  // today: already won, no other quest near (a NEW day pays daily on a win)
  const ctx0: CoinContext = { durationMs: 60_000, hpTimeline: [], players: [], winStreakBefore: 0, today: { won: true, matches: 0, hits: 0 } };
  const NEW = { won: false, matches: 0, hits: 0 };
  const coins = (me: Partial<PlayerRecord>, ctx: Partial<CoinContext> = {}, opp: Partial<PlayerRecord> = {}) => {
    const p = P(me);
    return coinsForMatch(p, { ...ctx0, players: [p, O(opp)], ...ctx });
  };
  const tags = (c: CoinBreakdown) => c.tags.map((g) => g.tag).join();
  const W: Partial<PlayerRecord> = { result: 'win' };
  // 1. leaving early
  deepStrictEqual(coins({ ...W, leftEarly: true, finalHp: 1500 }, { today: { won: false, matches: 2, hits: 24 }, winStreakBefore: 2 }), { total: 0, base: 0, outcome: 0, tags: [] }, 'left early: all 0');
  // 2. no highlights
  assert(coins({}).total === 10 && coins(W).total === 20 && coins({ result: 'draw' }).total === 15, 'loss 10 / win 20 / draw 15');
  assert(tags(coins({})) === '' && tags(coins(W)) === '', 'neutral match: no tags');
  // 3. each highlight: hit and the boundary miss
  const one = (c: CoinBreakdown, tag: string, total: number, what: string) => assert(tags(c) === tag && c.total === total, `${what}: ${tag} ${total} (${JSON.stringify(c)})`);
  const UNTOUCHED: Partial<PlayerRecord> = { ...W, finalHp: 1500, dmgTaken: 0, incoming: 6 };
  one(coins(UNTOUCHED), 'flawless', 30, 'no damage over 6 attacks');
  one(coins({ ...UNTOUCHED, incoming: 5 }), 'dominant', 24, 'no damage, only 5 attacks: dominant instead');
  one(coins({ ...UNTOUCHED, dmgTaken: 1 }), 'dominant', 24, 'healed back to full: not flawless');
  one(coins({ ...UNTOUCHED, result: 'loss' }), '', 10, 'flawless is for wins only');
  one(coins({ ...W, finalHp: 1200 }), 'dominant', 24, '80% win');
  one(coins({ ...W, finalHp: 1199 }), '', 20, '80% − 1 HP');
  one(coins({ ...W, finalHp: 300 }), 'close', 26, '20% win');
  one(coins({ ...W, finalHp: 301 }), '', 20, '20% + 1 HP');
  one(coins({}, { durationMs: 600_000 }), '', 10, 'a long match pays nothing more (long is gone)');
  one(coins({ shots: 10, hits: 9 }), 'deadeye', 14, '90% hit rate, 10 shots');
  one(coins({ shots: 10, hits: 8 }), '', 10, '80% hit rate');
  one(coins({ shots: 9, hits: 9 }), '', 10, '100%, 9 shots');
  one(coins({ shots: 0, hits: 0 }), '', 10, 'no shots');
  one(coins({ accuracy: 0.95, submits: 15 }), 'sharp', 14, '95% typing, 15 submits');
  one(coins({ accuracy: 0.95, submits: 14 }), '', 10, '95% typing, 14 submits');
  one(coins({ accuracy: null, submits: 15 }), '', 10, 'no accuracy');
  one(coins({ incoming: 10, ignoreRate: 0.3 }), 'nimble', 14, '70% dodged of 10');
  one(coins({ incoming: 10, ignoreRate: 0.31 }), '', 10, '69% dodged');
  one(coins({ incoming: 9, ignoreRate: 0 }), '', 10, 'all dodged of 9');
  one(coins({}, {}, { finalHp: 435 }), 'valiant', 15, 'loss, opponent at 29%');
  one(coins({ ultsBlocked: 1, shieldBlocks: 1 }), 'parry', 16, 'blocked an ultimate');
  one(coins({ shieldBlocks: 3 }), 'guard', 14, '3 blocks');
  one(coins({ shieldBlocks: 2 }), '', 10, '2 blocks');
  one(coins({ ultsBlocked: 1, shieldBlocks: 3 }), 'parry,guard', 20, 'one ultimate among 3 blocks: both');
  one(coins({ ...W, ultKills: 1 }), 'finisher', 24, 'an ultimate took the last HP');
  one(coins({ ultKills: 1 }), '', 10, 'finisher is for wins only');
  one(coins({ ...W, ultKills: undefined }), '', 20, 'records from before ultKills');
  one(coins({}, {}, { finalHp: 450 }), '', 10, 'loss, opponent at 30%');
  one(coins(W, {}, { finalHp: 0 }), '', 20, 'valiant is for losses only');
  // 4. comeback (my share ≤ the opponent's − 0.3 at some sample)
  one(coins(W, { hpTimeline: [[5000, 1500, 1500], [10_000, 300, 750], [15_000, 750, 0]] }), 'comeback', 26, '30% behind');
  one(coins(W, { hpTimeline: [[10_000, 315, 750]] }), '', 20, '29% behind');
  one(coins(W, { hpTimeline: [[10_000, null, 1500]] }), '', 20, 'null HP is skipped');
  {
    const p = P(W);
    const o = O();
    one(coinsForMatch(p, { ...ctx0, players: [o, p], hpTimeline: [[10_000, 750, 300]] }), 'comeback', 26, 'second seat: column 2');
    one(coinsForMatch(p, { ...ctx0, players: [p, o, O({ pid: 'c' })], hpTimeline: [[10_000, 300, 750, 750]] }), '', 20, 'three players: comeback not judged');
    one(coinsForMatch(P(), { ...ctx0, players: [P(), O({ finalHp: 0 }), O({ pid: 'c' })] }), '', 10, 'three players: valiant not judged');
  }
  // 5. at most three highlights, in COIN_TAG_ORDER
  const ALL4: Partial<PlayerRecord> = { shots: 10, hits: 10, accuracy: 1, submits: 20, incoming: 10, ignoreRate: 0 };
  one(coins(ALL4, {}, { finalHp: 0 }), 'valiant,deadeye,sharp', 23, 'a loss with four: valiant is not crowded out');
  one(coins({ ...W, ...ALL4, finalHp: 300 }, { hpTimeline: [[10_000, 300, 750]] }), 'comeback,close,deadeye', 36, 'a win with five');
  one(coins({ ...W, ...ALL4, finalHp: 1500, dmgTaken: 0 }), 'flawless,deadeye,sharp', 38, 'flawless with three more');
  one(coins({ ...W, ...ALL4, finalHp: 1500, dmgTaken: 0, ultsBlocked: 2, shieldBlocks: 4, ultKills: 1 }), 'flawless,parry,finisher', 40, 'the best three');
  // 6. streak milestones, once
  for (const [before, tag] of [[2, 'streak3'], [4, 'streak5'], [9, 'streak10'], [3, ''], [10, ''], [0, '']] as const) {
    one(coins(W, { winStreakBefore: before }), tag, 20 + (tag ? COIN_TAG_COINS[tag] : 0), `win after a ${before}-win streak`);
  }
  one(coins({}, { winStreakBefore: 2 }), '', 10, 'loss after 2 wins');
  // 7. first win today
  one(coins(W, { today: NEW }), 'daily', 50, 'first win today');
  one(coins({}, { today: NEW }), '', 10, 'loss: no daily');
  one(coins({ ...W, finalHp: 300 }, { today: NEW, winStreakBefore: 4 }), 'close,streak5,daily', 61, 'order: highlights, streak, daily');
  // 7b. daily quests (docs/SPEC-daily-quests.md): paid in the match that crosses the threshold, never again
  one(coins({}, { today: { won: false, matches: 2, hits: 0 } }), 'questMatches', 25, 'third match today');
  one(coins({}, { today: { won: false, matches: 3, hits: 0 } }), '', 10, 'fourth match: matches quest already paid');
  one(coins({ hits: 1 }, { today: { won: false, matches: 0, hits: QUEST_HITS - 1 } }), 'questHits', 25, 'hits cross 25');
  one(coins({ hits: 0 }, { today: { won: false, matches: 0, hits: QUEST_HITS - 1 } }), '', 10, 'hits 24: not yet');
  one(coins({ hits: 9 }, { today: { won: false, matches: 0, hits: QUEST_HITS } }), '', 10, 'hits quest already paid');
  one(coins(W, { today: { won: false, matches: 5, hits: 99 } }), 'daily,questAll', 80, 'first win completes the last quest: all-complete bonus');
  one(coins(W, { today: { won: true, matches: 5, hits: 99 } }), '', 20, 'all done before: nothing more');
  one(coins({}, { today: { won: true, matches: 2, hits: QUEST_HITS - 5 } }), 'questMatches,questHits,questAll', 70, 'two quests in one match, then the bonus');
  // 8. the cap, over every combination
  let top = 0;
  for (const result of ['win', 'loss', 'draw'] as const) {
    for (const finalHp of [1500, 1200, 750, 300]) {
      for (const hpTimeline of [[], [[10_000, 300, 750]]] as CoinContext['hpTimeline'][]) {
        for (const [dmgTaken, ultsBlocked, ultKills] of [[0, 0, 0], [750, 0, 0], [0, 1, 1], [750, 1, 0]]) {
          for (const incoming of [0, 10]) {
            for (const accuracy of [0.5, 1]) {
              for (const hits of [5, 10]) {
                for (const oppHp of [0, 750]) {
                  for (let winStreakBefore = 0; winStreakBefore <= 10; winStreakBefore++) {
                    for (const today of [ctx0.today, NEW, { won: false, matches: 2, hits: QUEST_HITS - 1 }]) {
                      for (const leftEarly of [false, true]) {
                        const me = { result, finalHp, dmgTaken, ultsBlocked, shieldBlocks: ultsBlocked * 3, ultKills, incoming, ignoreRate: incoming ? 0 : null, accuracy, shots: 10, hits, leftEarly };
                        const t = coins(me, { hpTimeline, winStreakBefore, today }, { finalHp: oppHp }).total;
                        assert(t === 0 ? leftEarly : !leftEarly && t >= 10 && t <= COIN_MAX_PER_MATCH, `coins ${t} in {0} ∪ [10, ${COIN_MAX_PER_MATCH}]`);
                        top = Math.max(top, t);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  assert(top === COIN_MAX_PER_MATCH, `best reachable equals the cap ${COIN_MAX_PER_MATCH} (flawless + parry + a 4; flawless excludes comeback, close and dominant; all quests at once; got ${top})`);

  // 9. store: first win per UTC+8 day, streak milestone, ledger invariants
  {
    const db = openDb(':memory:');
    const sink = new SqliteSink(db, { quiet: true });
    const mkUser = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
    const u1 = mkUser();
    const u2 = mkUser();
    const tpl = botDuel(5);
    let n = 0;
    /** u1 (seat 0) beats u2 at `at`. */
    const win = (at: string, o: Partial<PlayerRecord> = {}, priv = false) => {
      n++;
      const players = tpl.record.players.map((p, i) => ({ ...p, human: true, botProfile: null, botWpm: null, clientId: null, userAgent: null, result: i === 0 ? 'win' : 'loss', leftEarly: false, ...(i === 0 ? o : {}) }) as PlayerRecord);
      const record: MatchRecord = { ...tpl.record, id: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`, roomId: `coin${n}`, at, players };
      const award = sink.write({ record, events: tpl.events, userIds: { [players[0]!.pid]: u1, [players[1]!.pid]: u2 }, private: priv });
      return { me: award?.[players[0]!.pid], them: award?.[players[1]!.pid] };
    };
    const has = (a: PlayerAward | undefined, tag: CoinTag) => !!a && a.coins.tags.some((g) => g.tag === tag);
    // 2026-11-10 15:00Z = 23:00 UTC+8; 15:30Z the same UTC+8 day; 16:30Z = 00:30 on the 11th (still the 10th in UTC).
    const m0 = win('2026-11-10T14:00:00.000Z', {}, true);
    assert(m0.me === undefined, 'private win: no award');
    const m1 = win('2026-11-10T15:00:00.000Z');
    assert(has(m1.me, 'daily') && !has(m1.them, 'daily'), `first win of the day (a private win does not count): daily (${JSON.stringify(m1.me?.coins)})`);
    const m2 = win('2026-11-10T15:30:00.000Z');
    assert(!has(m2.me, 'daily') && !has(m2.me, 'streak3'), `second win the same UTC+8 day: no daily (${JSON.stringify(m2.me?.coins)})`);
    const m3 = win('2026-11-10T16:30:00.000Z');
    assert(has(m3.me, 'daily') && has(m3.me, 'streak3'), `past UTC+8 midnight: daily again; third win: streak3 (${JSON.stringify(m3.me?.coins)})`);
    const m4 = win('2026-11-10T17:00:00.000Z', { leftEarly: true });
    assert(m4.me?.coinGain === 0 && m4.me.coins.tags.length === 0, 'left early: 0 coins');
    for (const m of [m1, m2, m3]) assert(m.me!.coinGain === m.me!.coins.total && m.them!.coinGain === m.them!.coins.total, 'coinGain = breakdown total');
    // daily quests from the match rows (docs/SPEC-daily-quests.md §4): one UTC+8 day, 2026-11-12
    const quests = (a: PlayerAward | undefined) => a!.coins.tags.map((g) => g.tag).filter((g) => g === 'daily' || g.startsWith('quest')).join();
    const L = { result: 'loss' } as const;
    const day: [Partial<PlayerRecord>, boolean, string][] = [
      [{ ...L, hits: 10 }, false, ''],
      [{ ...L, hits: 20, leftEarly: true }, false, '-'], // left early: 0 coins, not counted
      [{ ...L, hits: 20 }, true, '-'], // private: not counted
      [{ ...L, hits: 14 }, false, ''], // 2 matches, 24 hits
      [{ ...L, hits: 1 }, false, 'questMatches,questHits'], // 3 matches, 25 hits
      [{ ...L, hits: 30 }, false, ''],
      [{ hits: 0 }, false, 'daily,questAll'], // first win completes the set
      [{ hits: 10 }, false, ''],
    ];
    day.forEach(([o, priv, want], i) => {
      const a = win(`2026-11-12T0${i}:00:00.000Z`, o, priv).me;
      const got = priv ? '-' : o.leftEarly ? (a!.coinGain === 0 ? '-' : 'paid') : quests(a);
      assert(got === want, `quest day, match ${i}: ${want} (got ${got})`);
    });
    assert(coinMismatches(db).length === 0, `coin invariants hold (${JSON.stringify(coinMismatches(db))})`);
    db.close();
  }

  // catalog
  const ids = SHOP_ITEMS.map((i) => i.id);
  assert(new Set(ids).size === ids.length && SHOP_ITEMS.length === 49, 'shop ids unique, 49 items: 3 weapons + 4 names + 3 trails + 18 outfit pieces (docs/SPEC-outfit-academy.md, SPEC-outfit-academy-white.md: the academy sets; a hat and a body per set, docs/SPEC-outfit-slots.md; the four basic robes, docs/SPEC-outfit-white.md) + 10 effects (the starweaver teleport and shield, docs/SPEC-fx-slots.md; four common colours of each, docs/SPEC-fx-recolor.md) + 11 weapon skins (docs/SPEC-amethyst-staff.md: the amethyst staff)');
  for (const i of SHOP_ITEMS) {
    assert(/^[a-z]+_[a-z]+$/.test(i.id) && (i.price === null || (i.price > 0 && Number.isInteger(i.price))), `item ${i.id}: id pattern, price > 0 or null`);
    assert(Number.isInteger(i.level) && i.level >= 1 && (i.price !== null || (i.usd ?? 0) > 0), `item ${i.id}: level ≥ 1; no coin price → a US$ price`);
    assert(i.kind === 'weapon' || i.kind === 'name' ? i.data === undefined : i.data !== undefined, `item ${i.id}: cosmetics have data, weapons and the old name plates none`);
    // docs/SPEC-outfit-art.md, docs/SPEC-outfit-white.md, docs/SPEC-outfit-starweaver.md: the wanderer and starweaver sets and the basic robes have art and are sold;
    // docs/SPEC-starry-staff.md: the starry wand skin too. docs/SPEC-shop-wizard-redo.md: everything else is unlisted — the trails, the name
    // plates, the dragonkin set and the weapon skins without art (docs/SPEC-vine-buff.md §4: the vine staff is sold again)
    const art = i.kind === 'outfit' && ['wanderer', 'starweaver', 'white', 'black', 'red', 'brown', 'academy', 'academywhite'].includes((i.data as OutfitData).set);
    // docs/SPEC-teleport-starweaver.md, SPEC-shield-starweaver.md: the starweaver's teleport and shield effects are sold
    const fx = i.kind === 'teleport' || i.kind === 'shield';
    // docs/SPEC-default-staff-recolor.md: the four rare staff skins (the painted staffs that were the defaults) too
    const rare = ['wskin_moltencore', 'wskin_everfrost', 'wskin_skywrath', 'wskin_worldtree', 'wskin_amethyst'].includes(i.id);
    const listed = art || rare || i.id === 'wskin_voidstar' || i.id === 'weapon_frost' || i.id === 'weapon_thunder' || i.id === 'weapon_vine' || fx;
    assert(listed === !i.unlisted, `item ${i.id}: ${listed ? 'listed' : 'unlisted'}`);
    if (fx) assert(i.id === `${i.kind === 'teleport' ? 'tele' : 'shield'}_${(i.data as { set: string }).set}`, `item ${i.id}: tele_<set> / shield_<set>`);
    assert(SHOP_BY_ID[i.id] === i, `SHOP_BY_ID[${i.id}]`);
    // docs/SPEC-wizard-locker.md §1.1: a listed item in exactly one slot, an unlisted one in none
    assert(SLOTS.filter((s) => s.of(i)).length === (i.unlisted ? 0 : 1), `item ${i.id}: in ${i.unlisted ? 'no' : 'exactly one'} slot`);
  }
  // docs/SPEC-staff-price-588.md: frost and thunder 500, vine 700; the looks at the new tier prices
  const sold = SHOP_ITEMS.filter((i) => !i.unlisted);
  assert(sold.reduce((a, i) => a + (i.price ?? 0), 0) === 12610, 'catalog on sale (docs/SPEC-staff-price-588.md): frost and thunder 500 and vine 700; four basic robes (hat 70, body 120); the wanderer, academy and academy white hats 250 and bodies 400; the starweaver hat 600 and body 1200; the four rare staff skins and the amethyst staff 400 each; the starry wand 1600; the starweaver teleport and shield 1000 each; eight common effects 100 each');
  assert(SHOP_ITEMS.filter((i) => i.kind === 'outfit').reduce((a, i) => a + i.price!, 0) === 4 * (70 + 120) + 3 * (250 + 400) + (600 + 1200) + (1500 + 3000), 'outfits by tier (docs/SPEC-staff-price-588.md): common 70 / 120 (four basic robes, Lv 1), rare 250 / 400 (Lv 7), epic 600 / 1200 (Lv 10), legendary 1500 / 3000 (unlisted, unchanged)');
  assert(SHOP_ITEMS.filter((i) => i.kind === 'weaponSkin').every((i) => i.price === (i.id === 'wskin_voidstar' ? 1600 : i.unlisted ? 1000 : 400)), 'listed rare weapon skins 400 each, the starry wand (epic) 1600 (docs/SPEC-staff-price-588.md); the unlisted ones without art keep their placeholder 1000');
  // docs/SPEC-default-staff-recolor.md §10: every listed look has a tier (its price is on SPEC-tier-prices' table); weapons have none
  for (const i of SHOP_ITEMS.filter((i) => !i.unlisted)) {
    const tiered = i.kind === 'outfit' || i.kind === 'weaponSkin' || i.kind === 'teleport' || i.kind === 'shield';
    assert((tierOf(i) !== null) === tiered, `item ${i.id}: ${tiered ? 'a tier' : 'no tier'} (${tierOf(i)})`);
  }
  assert(tierOf(SHOP_BY_ID.hat_white!) === 'common' && tierOf(SHOP_BY_ID.body_wanderer!) === 'rare' && tierOf(SHOP_BY_ID.wskin_everfrost!) === 'rare', 'tiers: basic robe common, wanderer rare, rare staff skins');
  assert(tierOf(SHOP_BY_ID.wskin_voidstar!) === 'epic' && tierOf(SHOP_BY_ID.tele_starweaver!) === 'epic' && tierOf(SHOP_BY_ID.body_dragonkin!) === 'legendary', 'tiers: starweaver epic, dragonkin legendary');
  assert(['white', 'black', 'gold', 'red'].every((s) => tierOf(SHOP_BY_ID[`tele_${s}`]!) === 'common' && tierOf(SHOP_BY_ID[`shield_${s}`]!) === 'common'), 'tiers: the recoloured effects common (docs/SPEC-fx-recolor.md)');
  assert(botWeapons(1).join() === 'wand,fire' && botWeapons(4).join() === 'wand,fire', 'fill bots Lv 1–4: wand, fire');
  assert(botWeapons(5).join() === 'wand,fire,frost,thunder' && botWeapons(9).join() === 'wand,fire,frost,thunder', 'Lv 5: + frost and thunder (docs/SPEC-staff-price-588.md)');
  assert(botWeapons(9).join() === 'wand,fire,frost,thunder' && botWeapons(10).join() === 'wand,fire,frost,thunder,vine', 'Lv 10: all five');
  for (const gate of Object.values(WEAPON_UNLOCK)) {
    if (gate && 'item' in gate) assert(SHOP_BY_ID[gate.item]?.kind === 'weapon', `WEAPON_UNLOCK item ${gate.item} is a weapon in the shop`);
  }
  assert(SLOTS.every((s) => SHOP_ITEMS.some(s.of)) && COSMETIC_SLOTS.every((c) => SLOTS.some((s) => s.id === c)), 'every slot has items; every cosmetic slot is a SLOTS row');

  // unlocks (docs/SPEC-star-staff.md: the tests enable the trial weapons, which everyone gets — checked apart, then left out)
  assert(TRIAL_WEAPONS.every((w) => unlockedWeapons(1, []).includes(w)), 'an enabled trial weapon: everyone has it');
  const unlockedWeaponsLive = (lv: number, owned: ReadonlySet<string> | readonly string[]) => unlockedWeapons(lv, owned).filter((w) => !isTrialWeapon(w));
  assert(unlockedWeaponsLive(1, []).join() === 'wand', 'Lv1, nothing owned: wand');
  assert(unlockedWeaponsLive(2, []).join() === 'wand', 'Lv2: wand');
  assert(unlockedWeaponsLive(3, []).join() === 'wand,fire', 'Lv3: wand, fire');
  assert(unlockedWeaponsLive(1, ['weapon_frost']).join() === 'wand,frost', 'Lv1 + frost bought: wand, frost');
  assert(unlockedWeaponsLive(30, new Set(['weapon_frost'])).join() === 'wand,fire,frost', 'Lv30 + frost: the first three');
  // v2.31: thunder and vine are shop unlocks too (WEAPON_IDS order).
  assert(unlockedWeaponsLive(1, ['weapon_vine', 'weapon_thunder']).join() === 'wand,thunder,vine', 'Lv1 + thunder + vine bought');
  assert(unlockedWeaponsLive(30, ['weapon_frost', 'weapon_thunder', 'weapon_vine']).join() === 'wand,fire,frost,thunder,vine', 'Lv30 + all bought: all five');

  // sanitizeCosmetics
  // docs/SPEC-wizard-locker.md §4: old keys dropped, a weapon look only under its own weapon
  // docs/SPEC-shop-wizard-redo.md §1: and the name plate's `name` key; an owned unlisted look (wskin_phoenix) has no slot either
  const owned = new Set(['name_gold', 'wskin_voidstar', 'wskin_phoenix', 'trail_gold', 'hat_wanderer']);
  deepStrictEqual(
    sanitizeCosmetics({ skin: 'skin_night', name: 'name_gold', weaponSkins: { wand: 'wskin_voidstar', fire: 'wskin_voidstar' } }, owned),
    { hat: null, body: null, teleport: null, shield: null, weaponSkins: { wand: 'wskin_voidstar' }, tone: null, eyes: null, frame: null },
    'old keys (name too) dropped; a weapon look on another weapon dropped; docs/SPEC-fx-slots.md: no teleport / shield key → null',
  );
  deepStrictEqual(sanitizeCosmetics({ hat: 'name_gold', body: 'hat_wanderer', trail: 'trail_gold', weaponSkins: { fire: 'wskin_phoenix', wand: 'wskin_mithril' } }, owned), { ...NO_COSMETICS }, 'wrong slot / trail / unlisted look owned / not owned → null');
  // docs/SPEC-outfit-slots.md: the old robe / cape keys are dropped; a body goes in the body slot
  deepStrictEqual(sanitizeCosmetics({ robe: 'body_wanderer', cape: 'body_wanderer', body: 'body_wanderer' }, new Set(['body_wanderer'])), { ...NO_COSMETICS, body: 'body_wanderer' }, 'old robe / cape keys dropped; an owned body in the body slot');
  deepStrictEqual(sanitizeCosmetics({ hat: 'hat_wanderer' }, owned).hat, 'hat_wanderer', 'an owned hat in the hat slot');
  // docs/SPEC-fx-slots.md: an owned effect in its own slot; in the other slot, or not owned → null
  const fxOwned = new Set(['tele_starweaver', 'shield_starweaver']);
  deepStrictEqual(sanitizeCosmetics({ teleport: 'tele_starweaver', shield: 'shield_starweaver' }, fxOwned), { ...NO_COSMETICS, teleport: 'tele_starweaver', shield: 'shield_starweaver' }, 'owned effects in their slots');
  deepStrictEqual(sanitizeCosmetics({ teleport: 'shield_starweaver', shield: 'tele_starweaver', hat: 'tele_starweaver' }, fxOwned), { ...NO_COSMETICS }, 'an effect in the wrong slot → null');
  deepStrictEqual(sanitizeCosmetics({ teleport: 'tele_starweaver' }, new Set()), { ...NO_COSMETICS }, 'an effect not owned → null');
  // docs/SPEC-wizard-colors.md: colours need no owning, only to be one of their slot's
  deepStrictEqual(sanitizeCosmetics({ tone: 'navy', eyes: 'ice' }, new Set()), { ...NO_COSMETICS, tone: 'navy', eyes: 'ice' }, 'colours kept without owning anything');
  deepStrictEqual(sanitizeCosmetics({ tone: 'ice', eyes: 'pink', hat: 'navy' }, new Set()), { ...NO_COSMETICS }, "an eye colour as the tone, an unknown colour, a colour in a shop slot → null");
  for (const raw of [null, undefined, 'skin_night', 3, ['skin_night'], { weaponSkins: ['wskin_phoenix'] }]) deepStrictEqual(sanitizeCosmetics(raw, owned), { ...NO_COSMETICS }, `${JSON.stringify(raw)} → NO_COSMETICS`);
  const worn: Cosmetics = { ...NO_COSMETICS, weaponSkins: { fire: 'wskin_phoenix', wand: 'skin_gone' } };
  assert(weaponSkinOf(worn, 'fire') === 'wskin_phoenix' && weaponSkinOf(worn, 'wand') === null && weaponSkinOf(worn, 'frost') === null, 'weaponSkinOf: worn / unknown id / none');

  // Room: cosmetics fixed at join in PlayerState; bots and seats without cosmetics: none
  const clock = { now: 50_000_000 };
  const room = new Room('cos', 'duel', words, clock.now, NO_SINK);
  const look: Cosmetics = { hat: 'hat_wanderer', body: null, weaponSkins: { wand: 'wskin_voidstar' }, tone: null, eyes: null };
  const [pa] = room.seat([{ client: new FakeClient(clock), nick: 'Look', weapon: 'wand', cosmetics: look }], 1, clock.now);
  const snap = room.snapshot(clock.now);
  deepStrictEqual(snap.players.find((p) => p.id === pa)!.cosmetics, look, 'seat cosmetics in the snapshot');
  assert(snap.players.find((p) => p.id === pa)!.cosmetics!.weaponSkins !== look.weaponSkins, 'weaponSkins copied (a snapshot, not the account\'s object)');
  // docs/SPEC-bot-looks.md §3: a low-level fill bot wears nothing bought (a head or eye colour at most)
  const botLook = snap.players.find((p) => p.id !== pa)!.cosmetics!;
  deepStrictEqual({ ...botLook, tone: null, eyes: null }, { ...NO_COSMETICS }, 'a low-level bot: nothing bought');
  room.close();
  const plain = new Room('cos2', 'duel', words, clock.now, NO_SINK);
  plain.seat([{ client: new FakeClient(clock), nick: 'Plain', weapon: 'wand' }], 1, clock.now);
  // (the human; the bot draws its own looks, docs/SPEC-bot-looks.md)
  assert(plain.snapshot(clock.now).players.filter((p) => !p.isBot).every((p) => JSON.stringify(p.cosmetics) === JSON.stringify(NO_COSMETICS)), 'no cosmetics given: NO_COSMETICS');
  plain.close();
  console.log('v2.18 ok — coinsForMatch (highlights, streak milestones, first win today), catalog, unlockedWeapons, sanitizeCosmetics, cosmetics in PlayerState');
});
