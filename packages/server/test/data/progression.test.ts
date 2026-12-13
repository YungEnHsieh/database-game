/** Progression: XP table, levels, hpMax, matchmaking by rating, stored awards. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import { BO3_PICK_MS, LIVE_PROFILE, botRatingShift,
  MODES,
  PLAYER_MAX_HP,
  TICK_MS,
  WEAPONS,
  LEVEL_CAP,
  LEVEL_XP,
  MATCH_LEVEL_RELAX_MS,
  MATCH_RATING_GAP,
  MATCH_RATING_GAP_MAX,
  XP_MAX_PER_MATCH,
  XP_MIN_PER_MATCH,
  XP_TOTAL,
  attackFor,
  hpMaxFor,
  ARENA_BOT_LEVELS,
  arenaEase,
  arenaOfTrophies,
  rankBotWpm,
  progressionOf,
  levelOf,
  xpForMatch,
  xpIntoLevel,
  type MatchAward,
  type S2C,
  type WeaponId,
  scaledDamage,
  type MatchRecord,
  type PlayerRecord,
} from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { coinMismatches, rebuildSummaries, xpMismatches } from '../../src/db/read.js';
import { SqliteSink } from '../../src/db/store.js';
import { Matchmaker } from '../../src/Matchmaker.js';
import { Room } from '../../src/Room.js';
import { BOT_RD, BOT_WPM_JITTER, RATING_START, RD_START, WPM_RD_BASE, WPM_RD_GAIN, botRating, botWpmFor, update, wpmBoostedRd } from '../../src/rating.js';
import { NO_SINK, botDuel, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { fixtureRecords } from '../support/fixtures.js';
import { checkInvariants } from '../support/invariants.js';

test('progression', () => {
  // 1. the table (spec xp-model §5)
  assert(LEVEL_XP.length === LEVEL_CAP - 1 && LEVEL_XP.length === 34, 'LEVEL_XP has 34 entries');
  assert(LEVEL_XP[0] === XP_MIN_PER_MATCH, 'Lv1→2 = the least one match gives: the first match always levels up');
  assert(LEVEL_XP.slice(1).every((n) => n >= XP_MAX_PER_MATCH + 40), 'from Lv2 every level needs ≥ XP_MAX_PER_MATCH + 40');
  assert(LEVEL_XP.every((n, i) => i === 0 || n >= LEVEL_XP[i - 1]!), 'LEVEL_XP non-decreasing');
  assert(LEVEL_XP.reduce((a, b) => a + b, 0) === 70_900 && XP_TOTAL === 70_900, 'LEVEL_XP sums to 70900');
  const lv: [number, number][] = [[0, 1], [1, 1], [99, 1], [100, 2], [299, 2], [300, 3], [70_899, 34], [70_900, 35], [999_999, 35], [-5, 1], [NaN, 1]];
  for (const [xp, l] of lv) assert(levelOf(xp) === l, `levelOf(${xp}) = ${l} (got ${levelOf(xp)})`);
  deepStrictEqual(xpIntoLevel(0), { level: 1, into: 0, need: 100 });
  deepStrictEqual(xpIntoLevel(70_900), { level: 35, into: 0, need: null });
  // spec level-stats §4: HP +2 per level, attack +1 every 10 levels, both to Lv35.
  const hp: [number, number][] = [[1, 1500], [2, 1502], [10, 1518], [30, 1558], [35, 1568], [36, 1568], [0, 1500]];
  for (const [l, h] of hp) assert(hpMaxFor(l) === h, `hpMaxFor(${l}) = ${h} (got ${hpMaxFor(l)})`);
  for (let l = 0; l <= 36; l++) {
    const want = l < 10 ? 100 : l < 20 ? 101 : l < 30 ? 102 : 103;
    assert(attackFor(l) === want, `attackFor(${l}) = ${want} (got ${attackFor(l)})`);
  }
  assert(progressionOf(0).attack === 100 && progressionOf(XP_TOTAL).attack === 103 && progressionOf(XP_TOTAL).hpMax === 1568, 'progressionOf: hpMax / attack');
  /*
   * Same-level shots to kill, ceil(hpMaxFor(L) / scaledDamage(power, attackFor(L))) — the drift record (§4, not asserted):
   *   Lv  HP    atk | wand 140 | fire 110 | frost 100 | thunder 100 | vine 60
   *    1  1500  100 |   11     |   14     |   15      |   15        |   25
   *   10  1518  101 |   11     |   14     |   16      |   16        |   25
   *   20  1538  102 |   11     |   14     |   16      |   16        |   26
   *   30  1558  103 |   11     |   14     |   16      |   16        |   26
   *   35  1568  103 |   11     |   14     |   16      |   16        |   26
   */

  // 2. xpForMatch
  const recs = fixtureRecords();
  const base = recs.find((p) => !p.leftEarly)!;
  const x = (o: Partial<PlayerRecord>, enemyHpMax = 150) => xpForMatch({ ...base, leftEarly: false, ...o }, { enemyHpMax });
  deepStrictEqual(x({ result: 'loss', accuracy: 0.75, dmgDealt: 0 }), { base: 100, outcome: 0, accuracy: 0, damage: 0, total: 100 });
  deepStrictEqual(x({ result: 'win', accuracy: 1, dmgDealt: 150 }), { base: 100, outcome: 30, accuracy: 20, damage: 10, total: 160 });
  deepStrictEqual(x({ result: 'draw', accuracy: 0.875, dmgDealt: 75 }), { base: 100, outcome: 15, accuracy: 10, damage: 5, total: 130 });
  assert(x({ accuracy: null }).accuracy === 0, 'no accuracy: 0');
  assert(x({ dmgDealt: 300 }).damage === 10, 'damage share clamped to 1');
  assert(x({ dmgDealt: 100 }, 0).damage === 0, 'enemyHpMax 0: damage 0');
  deepStrictEqual(x({ result: 'win', accuracy: 1, dmgDealt: 150, leftEarly: true }), { base: 0, outcome: 0, accuracy: 0, damage: 0, total: 0 });
  for (const p of recs) {
    const t = xpForMatch(p, { enemyHpMax: 150 }).total;
    assert(Number.isInteger(t) && (t === 0 || (t >= XP_MIN_PER_MATCH && t <= XP_MAX_PER_MATCH)), `xpForMatch out of range: ${t}`);
    assert((t === 0) === p.leftEarly, 'xpForMatch is 0 exactly when the player left early');
  }

  // 3. at most one level per match; from anywhere in Lv1 one match never reaches Lv3
  for (let xp = 0; xp <= XP_TOTAL; xp++)
    for (let g = 0; g <= XP_MAX_PER_MATCH; g++) assert(levelOf(xp + g) - levelOf(xp) <= 1, `two levels from ${xp} + ${g}`);
  for (let into = 0; into < LEVEL_XP[0]!; into++) assert(levelOf(into + XP_MAX_PER_MATCH) < 3, `Lv1 + ${into} + max reaches Lv3`);

  // 4. Room: a Lv30 human starts with 1558 / attack 103, the fill bot takes its level; Lv1 is v2.15 (×10).
  {
    const clock = { now: 20_000_000 };
    const room = new Room('lv-duel', 'duel', words, clock.now, NO_SINK);
    const c30 = new FakeClient(clock, 30);
    const [pid] = room.seat([{ client: c30, nick: 'Thirty', weapon: 'wand' }], 1, clock.now);
    const me = room.getPlayer(pid!)!;
    const bot = room.players().find((p) => p.isBot)!;
    assert(me.hpMax === 1558 && me.hp === 1558 && me.attack === 103, `Lv30: hpMax 1558 / hp 1558 / attack 103 (got ${me.hpMax} / ${me.hp} / ${me.attack})`);
    assert(bot.hpMax === 1558 && bot.hp === 1558 && bot.attack === 103, `fill bot takes the opponent's level (hpMax ${bot.hpMax}, attack ${bot.attack})`);
    const w = c30.all('welcome')[0]!;
    assert(w.state.players.every((p) => p.hpMax === 1558 && p.attack === 103), 'welcome carries hpMax / attack');
    let ended = false as boolean;
    room.onEvent = (m) => void (m.t === 'end' && (ended = true));
    room.handleReady(pid!, clock.now);
    for (let i = 0; i < 20_000 && !ended; i++) {
      clock.now += TICK_MS;
      room.tick(clock.now);
      if (!room.closed && !ended) checkInvariants(room, clock.now);
    }
    assert(ended && room.meta!.players.every((p) => p.level === 30 && p.hpMax === 1558 && p.attack === 103), 'meta: level 30 / hpMax 1558 / attack 103 for both');
    assert(room.record!.players.every((p) => p.level === 30 && p.hpMax === 1558 && p.attack === 103), 'record: level / hpMax / attack copied from meta');
    assert(room.record!.hpTimeline[0]!.slice(1).every((h) => h === 1558), 'hp timeline starts at 1558');
    // Every bolt (not an ultimate or seed) is its weapon's power at attack 103, unless it was a killing blow.
    const shots = new Map(room.events.flatMap((e) => (e.type === 'shot' ? [[e.shot, e] as const] : [])));
    for (const e of room.events) {
      if (e.type !== 'shotResult' || e.result !== 'hit') continue;
      const sh = shots.get(e.shot)!;
      if (sh.ult || sh.seed) continue;
      const want = scaledDamage(WEAPONS[sh.weapon].power, 103);
      const own = e.dmg - (e.shatter ?? 0);
      assert(own === want || (own < want && room.events.some((d) => d.type === 'death' && d.t === e.t && d.pid === e.victim)), `Lv30 ${sh.weapon} bolt: ${own} ≠ ${want}`);
    }
    room.close();

    const plain = new Room('lv1', 'duel', words, clock.now, NO_SINK);
    plain.seat([{ client: new FakeClient(clock), nick: 'One', weapon: 'wand' }], 1, clock.now);
    assert(plain.players().every((p) => p.hpMax === PLAYER_MAX_HP && p.hp === PLAYER_MAX_HP), 'no meta: Lv1 / 1500 (v2.15 ×10)');
    plain.close();

    // A wand bolt at Lv30: 140 × 103 ÷ 100 = 144.2 → 144.
    {
      const wr = new Room('lv30-wand', 'duel', words, clock.now, NO_SINK);
      const [pa, pb] = wr.seat(
        [
          { client: new FakeClient(clock, 30), nick: 'A', weapon: 'wand' },
          { client: new FakeClient(clock, 30), nick: 'B', weapon: 'wand' },
        ],
        0,
        clock.now,
      );
      wr.handleReady(pa!, clock.now);
      wr.handleReady(pb!, clock.now);
      for (let i = 0; i < 1000 && wr.phase !== 'playing'; i++) wr.tick((clock.now += TICK_MS));
      wr.handleSubmit(pa!, wr.islands[wr.getPlayer(pb!)!.islandId]!.name, 0, clock.now);
      for (let i = 0; i < 100 && !wr.events.some((e) => e.type === 'shotResult'); i++) wr.tick((clock.now += TICK_MS));
      const sr = wr.events.find((e) => e.type === 'shotResult');
      assert(sr?.type === 'shotResult' && sr.result === 'hit' && sr.dmg === 144 && wr.getPlayer(pb!)!.hp === 1558 - 144, `Lv30 wand bolt: dmg 144 (${JSON.stringify(sr)})`);
      wr.close();
    }

    // spec level-stats: Lv35 1568 / 103; the fill bot takes Lv35 too.
    const r35 = new Room('lv35', 'duel', words, clock.now, NO_SINK);
    r35.seat([{ client: new FakeClient(clock, 35), nick: 'ThirtyFive', weapon: 'wand' }], 1, clock.now);
    assert(r35.players().length === 2 && r35.players().every((p) => p.hpMax === 1568 && p.hp === 1568 && p.attack === 103), `Lv35: hpMax 1568 / attack 103 for both (${r35.players().map((p) => p.hpMax)})`);
    r35.close();

    // FFA: bots take the rounded average of the humans; respawn refills to hpMax.
    const ffa = new Room('lv-ffa', 'ffa', words, clock.now, NO_SINK);
    const fl = [new FakeClient(clock, 10), new FakeClient(clock, 13)];
    ffa.seat(fl.map((c, i) => ({ client: c, nick: `F${i}`, weapon: 'wand' as WeaponId })), 3, clock.now);
    const bots = ffa.players().filter((p) => p.isBot);
    assert(bots.length === 3 && bots.every((p) => p.hpMax === hpMaxFor(12)), `FFA bots: Lv round((10+13)/2) = 12 (hpMax ${bots.map((b) => b.hpMax)})`);
    let respawns = 0;
    ffa.onEvent = (m) => {
      if (m.t !== 'respawn') return;
      const p = ffa.getPlayer(m.pid)!;
      assert(p.hp === p.hpMax, `respawn at hpMax (${p.hp} / ${p.hpMax})`);
      respawns++;
    };
    for (const p of ffa.players()) if (!p.isBot) ffa.handleReady(p.id, clock.now);
    for (let i = 0; i < 6000 && !ffa.closed && ffa.phase !== 'ended'; i++) {
      clock.now += TICK_MS;
      ffa.tick(clock.now);
      if (!ffa.closed) checkInvariants(ffa, clock.now);
    }
    assert(respawns > 0, 'FFA: somebody respawned');
    ffa.close();
  }

  // 5. matchmaking (v2.17.1; v2.28: hidden rating instead of levels): ±150 rating for 4 s (v2.24), then anyone;
  // bots at 7 s (v2.24), humans first; a duel's fill bot types at botWpmFor(mean rating − the arena's ease) ± BOT_WPM_JITTER
  // (docs/SPEC-trophies.md §1.5) and takes a level of its arena's range (§1.7).
  {
    const relax = MATCH_LEVEL_RELAX_MS;
    const fill = MODES.duel.botFillAfterMs;
    assert(relax === 4_000 && fill === 7_000 && MODES.ffa.botFillAfterMs === 7_000, `constants: relax ${relax}, duel bot fill ${fill}`);
    assert(MATCH_RATING_GAP === 150 && MATCH_RATING_GAP_MAX === 300, 'MATCH_RATING_GAP 150, MATCH_RATING_GAP_MAX 300');
    assert(relax < MODES.duel.botFillAfterMs && relax < MODES.ffa.botFillAfterMs, 'MATCH_LEVEL_RELAX_MS must be below every botFillAfterMs (humans before bots)');
    const clock = { now: 30_000_000 };
    let mm = new Matchmaker(words, { realtime: false });
    /** A fresh matchmaker (FFA rooms in countdown would take later joiners). */
    const fresh = () => {
      mm.closeAll();
      mm = new Matchmaker(words, { realtime: false });
    };
    const until = (pred: () => boolean, ms: number) => {
      const end = clock.now + ms;
      while (!pred() && clock.now < end) {
        clock.now += TICK_MS;
        mm.tick(clock.now);
      }
    };
    const roomOf = (c: FakeClient): Room | null => c.room;
    const bots = (c: FakeClient) => roomOf(c)!.players().filter((p) => p.isBot);
    /** A Lv1 client with this hidden rating. */
    const rated = (rating: number) => new FakeClient(clock, 1, rating);

    // 1000 and 1200 at the same time → the same room at 4 s, no bots.
    const a1 = rated(1000);
    const a2 = rated(1200);
    const t0 = clock.now;
    mm.join(a1, 'A1', 'duel', 'wand', clock.now);
    mm.join(a2, 'A2', 'duel', 'wand', clock.now);
    assert(!roomOf(a1) && !roomOf(a2), '1000 + 1200: not matched at once');
    for (const [c, name] of [[a1, '1000'], [a2, '1200']] as const) {
      const q = c.all('queued').at(-1);
      assert(q && q.count === 1 && q.needed === 2 && q.queuedAt === t0, `${name}: queued count 1, queuedAt = own join (${JSON.stringify(q)})`);
    }
    until(() => !!roomOf(a1), fill);
    const wa = a1.first('welcome');
    assert(roomOf(a1) && roomOf(a1) === roomOf(a2) && bots(a1).length === 0, '1000 + 1200: one room, no bots');
    assert(wa && wa.at >= t0 + relax && wa.at <= t0 + relax + 2 * TICK_MS, `1000 + 1200: matched at 4 s (${wa && wa.at - t0})`);

    // 1000 and 1150 → the same room at once.
    const b1 = rated(1000);
    const b2 = rated(1150);
    mm.join(b1, 'B1', 'duel', 'wand', clock.now);
    mm.join(b2, 'B2', 'duel', 'wand', clock.now);
    assert(roomOf(b1) && roomOf(b1) === roomOf(b2) && bots(b1).length === 0, '1000 + 1150: matched at once');

    // v2.28: the level gap is gone — Lv1 and Lv11 with the same rating → the same room at once.
    const l1 = new FakeClient(clock, 1, 1000);
    const l11 = new FakeClient(clock, 11, 1000);
    mm.join(l1, 'L1', 'duel', 'wand', clock.now);
    mm.join(l11, 'L11', 'duel', 'wand', clock.now);
    assert(roomOf(l1) && roomOf(l1) === roomOf(l11) && bots(l1).length === 0, 'Lv1 + Lv11, same rating: matched at once');

    // 1000 waited 4 s alone, then 1200 joins → the same room at once (no tick needed).
    const c1 = rated(1000);
    mm.join(c1, 'C1', 'duel', 'wand', clock.now);
    until(() => false, relax);
    assert(!roomOf(c1), '1000 alone: no room at 4 s');
    const c2 = rated(1200);
    mm.join(c2, 'C2', 'duel', 'wand', clock.now);
    assert(roomOf(c1) && roomOf(c1) === roomOf(c2) && bots(c1).length === 0, '1000 after 4 s + 1200: matched at once');

    // 1200 first, 1000 3 s later → the same room at 1200's 4 s.
    const d2 = rated(1200);
    const tD = clock.now;
    mm.join(d2, 'D2', 'duel', 'wand', clock.now);
    until(() => false, 3000);
    const d1 = rated(1000);
    mm.join(d1, 'D1', 'duel', 'wand', clock.now);
    assert(!roomOf(d1), '1200 at 3 s + 1000: not yet');
    until(() => !!roomOf(d2), fill);
    const wd = d2.first('welcome');
    assert(roomOf(d2) && roomOf(d2) === roomOf(d1) && bots(d2).length === 0, '1200 + 1000 (3 s later): one room, no bots');
    assert(wd && wd.at >= tD + relax && wd.at <= tD + relax + 2 * TICK_MS, `1200 + 1000: matched at 1200's 4 s (${wd && wd.at - tD})`);

    // docs/SPEC-match-limits.md §4: a duel 1000 + 1400 (over MATCH_RATING_GAP_MAX) never meets: count 1 past 4 s, a bot each at 7 s.
    {
      const x1 = rated(1000);
      const x2 = rated(1400);
      const tX = clock.now;
      mm.join(x1, 'X1', 'duel', 'wand', clock.now);
      mm.join(x2, 'X2', 'duel', 'wand', clock.now);
      until(() => false, relax + 1000);
      assert(!roomOf(x1) && !roomOf(x2) && x1.all('queued').at(-1)!.count === 1, 'duel 1000 + 1400 past 4 s: not grouped (count 1)');
      until(() => !!roomOf(x1) && !!roomOf(x2), fill);
      assert(roomOf(x1) !== roomOf(x2) && bots(x1).length === 1 && bots(x2).length === 1 && x1.first('welcome')!.at >= tX + fill, 'duel 1000 + 1400: a fill bot each at 7 s');
      // both waiting for humans only: no cap (they meet once relaxed)
      const y1 = rated(1000);
      const y2 = rated(1400);
      mm.join(y1, 'Y1', 'duel', 'wand', clock.now, undefined, true);
      mm.join(y2, 'Y2', 'duel', 'wand', clock.now, undefined, true);
      until(() => !!roomOf(y1), fill);
      assert(roomOf(y1) && roomOf(y1) === roomOf(y2) && bots(y1).length === 0, 'humansOnly 1000 + 1400: one room once relaxed');
    }

    // docs/SPEC-ranked-season.md §4.3: ranked tickets meet only ranked ones, within RANKED_TROPHY_GAP trophies, never relaxed
    {
      const rankedOf = (rating: number, trophies: number) => {
        const c = rated(rating);
        c.meta!.trophies = trophies;
        c.meta!.arena = arenaOfTrophies(trophies);
        return c;
      };
      const joinRanked = (c: FakeClient, nick: string) => mm.join(c, nick, 'duel', 'wand', clock.now, undefined, false, true);
      const k1 = rankedOf(2500, 1000);
      const k2 = rankedOf(3200, 1400); // 700 rating apart, 400 trophies: they meet at once
      joinRanked(k1, 'K1');
      joinRanked(k2, 'K2');
      // docs/SPEC-ranked-bo3.md: a ranked pair is a series — its first game opens once both picked
      const seriesOf = (c: FakeClient) => c.all('series').at(-1)?.state;
      assert(seriesOf(k1)?.players[1]!.nick === 'K2' && seriesOf(k2)?.players[1]!.nick === 'K1', 'ranked 1000 + 1400 trophies: one series at once');
      const pick = (c: FakeClient) => mm.pickWeapon(c, 'wand', clock.now);
      pick(k1);
      pick(k2);
      assert(roomOf(k1) && roomOf(k1) === roomOf(k2) && bots(k1).length === 0 && roomOf(k1)!.ranked, 'both picked: one ranked room, no bots');
      const m1 = rankedOf(2500, 1000);
      const m2 = rankedOf(2500, 1401);
      const m3 = rated(2500); // casual, same rating
      joinRanked(m1, 'M1');
      joinRanked(m2, 'M2');
      mm.join(m3, 'M3', 'duel', 'wand', clock.now);
      until(() => !!seriesOf(m1) && !!seriesOf(m2) && !!roomOf(m3), fill + 2 * TICK_MS);
      pick(m1);
      pick(m2);
      // docs/SPEC-bot-pick-delay.md: each game opens once its fill bot has locked too
      until(() => !!roomOf(m1) && !!roomOf(m2), BO3_PICK_MS);
      assert(new Set([roomOf(m1), roomOf(m2), roomOf(m3)]).size === 3 && [m1, m2, m3].every((c) => bots(c).length === 1), 'ranked 1000 + 1401, casual: three rooms, a bot each');
      assert(roomOf(m1)!.ranked && !roomOf(m3)!.ranked, 'the ranked rooms are ranked, the casual one is not');
      // docs/SPEC-rank-speed-table.md §1.1: a ranked fill bot types the speed table's WPM at the trophies (± jitter), not the hidden rating
      const tr = 2000;
      const want = Math.round(rankBotWpm(tr));
      for (let i = 0; i < 6; i++) {
        const c = rankedOf(1500, tr);
        joinRanked(c, `B${i}`);
        until(() => !!seriesOf(c), fill + 2 * TICK_MS);
        pick(c);
        until(() => !!roomOf(c), BO3_PICK_MS);
        const w = roomOf(c)!.getBot(bots(c)[0]!.id)!.wpm;
        assert(Math.abs(w - want) <= BOT_WPM_JITTER, `ranked at ${tr} trophies (rating 1500): bot ${w} WPM, want ${want} ± ${BOT_WPM_JITTER}`);
        roomOf(c)!.close();
      }
    }

    // Lv1 alone → still count 1 at 6 s, a bot at 7 s with Lv1's HP.
    const e1 = new FakeClient(clock, 1);
    const tE = clock.now;
    mm.join(e1, 'E1', 'duel', 'wand', clock.now);
    until(() => false, fill - 1000);
    const q6 = e1.all('queued').at(-1);
    assert(!roomOf(e1) && q6 && q6.count === 1 && q6.queuedAt === tE, `Lv1 alone at 6 s: queued count 1 (${JSON.stringify(q6)})`);
    until(() => !!roomOf(e1), fill);
    assert(roomOf(e1) && e1.first('welcome')!.at >= tE + fill && e1.first('welcome')!.at <= tE + fill + 2 * TICK_MS, 'Lv1 alone: bot at 7 s');
    const inArena = (hpMax: number, arena: number) => {
      const [lo, hi] = ARENA_BOT_LEVELS[arena - 1]!;
      return hpMax >= hpMaxFor(lo) && hpMax <= hpMaxFor(hi);
    };
    assert(bots(e1).length === 1 && inArena(bots(e1)[0]!.hpMax, 1), 'Lv1 alone (arena 1): one bot of arena 1\'s levels');
    // docs/SPEC-trophies.md §1.7: fill bots take a level of the human's arena, not the human's level.
    const f20 = new FakeClient(clock, 20);
    mm.join(f20, 'F20', 'duel', 'wand', clock.now);
    until(() => !!roomOf(f20), fill + 2 * TICK_MS);
    assert(roomOf(f20) && bots(f20).length === 1 && inArena(bots(f20)[0]!.hpMax, 1), 'Lv20 in arena 1: the bot has an arena 1 level');
    const a5 = new FakeClient(clock, 20);
    a5.meta!.arena = 5;
    mm.join(a5, 'A5', 'duel', 'wand', clock.now);
    until(() => !!roomOf(a5), fill + 2 * TICK_MS);
    assert(roomOf(a5) && bots(a5).length === 1 && inArena(bots(a5)[0]!.hpMax, 5), 'Lv20 in arena 5: the bot has an arena 5 level');

    // v2.28 §1.3: the fill bot's WPM is botWpmFor(rating − ease) ± 2 (v2.33.8; clamped 15–90; arena 1: ease 100); BOT_WPM still wins.
    const botWpm = (c: FakeClient) => roomOf(c)!.getBot(bots(c)[0]!.id)!.wpm;
    const fillAlone = (rating: number): number => {
      const c = rated(rating);
      mm.join(c, `R${rating}`, 'duel', 'wand', clock.now);
      until(() => !!roomOf(c), fill + 2 * TICK_MS);
      assert(roomOf(c) && bots(c).length === 1, `rating ${rating} alone: one fill bot`);
      const w = botWpm(c);
      roomOf(c)!.close();
      return w;
    };
    // docs/SPEC-bot-human4.md §2.4: the live bot's WPM for a rating carries its shift (the WPM of rating + shift on the curve)
    const shift = botRatingShift(LIVE_PROFILE);
    for (const [rating, lo, hi] of [[1000, 15, 17], [1600 - shift, 20, 24], [2540 - shift, 36, 40], [2881 - shift, 44, 48], [4300, 88, 90]] as const)
      for (let i = 0; i < 8; i++) {
        const w = fillAlone(rating);
        assert(Number.isInteger(w) && w >= lo && w <= hi, `rating ${rating}: fill bot ${w} WPM, want ${lo}–${hi}`);
      }
    {
      const prev = process.env.BOT_WPM;
      process.env.BOT_WPM = '60';
      try {
        assert(fillAlone(1000) === 60 && fillAlone(1600) === 60, 'BOT_WPM=60 overrides the rating-based fill WPM');
      } finally {
        if (prev === undefined) delete process.env.BOT_WPM;
        else process.env.BOT_WPM = prev;
      }
    }

    // Re-announce when a ticket relaxes. Two duel players who relax in the same
    // tick are matched in that tick, so this uses FFA (3 needed): 1000 + 1200
    // see count 1 until 4 s, then count 2 while still waiting; bots at 7 s.
    fresh();
    const g1 = rated(1000);
    const g2 = rated(1200);
    const tG = clock.now;
    mm.join(g1, 'G1', 'ffa', 'wand', clock.now);
    mm.join(g2, 'G2', 'ffa', 'wand', clock.now);
    until(() => false, relax - TICK_MS);
    assert(g1.all('queued').at(-1)!.count === 1 && g2.all('queued').at(-1)!.count === 1, 'FFA 1000 + 1200 before 4 s: count 1');
    until(() => false, TICK_MS);
    const g1q = g1.all('queued').at(-1)!;
    assert(!roomOf(g1) && g1q.count === 2 && g1q.needed === 3 && g2.all('queued').at(-1)!.count === 2, `FFA 1000 + 1200 at 4 s: re-announced with count 2 (${g1q.count})`);
    until(() => !!roomOf(g1), MODES.ffa.botFillAfterMs);
    assert(roomOf(g1) && roomOf(g1) === roomOf(g2) && bots(g1).length === 1 && g1.first('welcome')!.at >= tG + MODES.ffa.botFillAfterMs, 'FFA 1000 + 1200: both humans + one bot at 7 s');

    // FFA 1000 / 1200 / 1400 (all > 150 apart) → one room at 4 s, no bots (relaxed by the anchor).
    fresh();
    const h = [1000, 1200, 1400].map(rated);
    const tH = clock.now;
    h.forEach((c, i) => mm.join(c, `H${i}`, 'ffa', 'wand', clock.now));
    assert(h.every((c) => !roomOf(c)), 'FFA 1000 / 1200 / 1400: not at once');
    until(() => !!roomOf(h[0]!), MODES.ffa.botFillAfterMs);
    const wh = h[0]!.first('welcome');
    assert(h.every((c) => roomOf(c) && roomOf(c) === roomOf(h[0]!)) && bots(h[0]!).length === 0, 'FFA 1000 / 1200 / 1400: one room, no bots');
    assert(wh && wh.at >= tH + relax && wh.at <= tH + relax + 2 * TICK_MS, `FFA 1000 / 1200 / 1400: at 4 s (${wh && wh.at - tH})`);
    mm.closeAll();
  }

  // 6. store: XP and records in the match transaction.
  {
    const db = openDb(':memory:');
    const sink = new SqliteSink(db, { quiet: true });
    const mkUser = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
    const u1 = mkUser();
    const u2 = mkUser();
    const xpOf = (u: number) => Number((db.prepare('SELECT xp FROM users WHERE id = ?').get(u) as { xp: number }).xp);
    const tpl = botDuel(5);
    let n = 0;
    /** A copy of the bot duel as a match between two account holders (seat 0 = u1). */
    const write = (o: [Partial<PlayerRecord>, Partial<PlayerRecord>], durationMs: number, users: [number | null, number | null] = [u1, u2]) => {
      n++;
      const at = new Date(Date.UTC(2026, 9, 26, 12, n)).toISOString();
      const players = tpl.record.players.map((p, i) => ({ ...p, human: true, botProfile: null, botWpm: null, clientId: null, userAgent: null, ...o[i] }));
      const record: MatchRecord = { ...tpl.record, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, roomId: `xp${n}`, at, durationMs, players };
      const userIds = Object.fromEntries(players.map((p, i) => [p.pid, users[i]!]));
      return { award: sink.write({ record, events: tpl.events, userIds }), record };
    };
    const W = (wpm: number, acc = 0.9): Partial<PlayerRecord> => ({ result: 'win', leftEarly: false, wpm, accuracy: acc });
    const L = (wpm: number, acc = 0.5): Partial<PlayerRecord> => ({ result: 'loss', leftEarly: false, wpm, accuracy: acc });
    const gain = (r: MatchRecord, i: number) => xpForMatch(r.players[i]!, { enemyHpMax: r.players[1 - i]!.hpMax }).total;

    const m1 = write([W(50), L(40)], 60_000);
    const a1 = m1.award![m1.record.players[0]!.pid]!;
    assert(a1 && a1.xpBefore === 0 && a1.xpGain === gain(m1.record, 0) && a1.xpAfter === a1.xpGain && xpOf(u1) === a1.xpAfter, `m1 award / users.xp (${JSON.stringify(a1)})`);
    // docs/SPEC-newcomer-path.md §1.7: the first measured WPM is a record (only WPM — accuracy, fastest win, streak still need an old one).
    assert(a1.newRecords.join() === 'wpm' && a1.levelBefore === 1 && a1.levelAfter === 2 && a1.xp.total === a1.xpGain, `first match: only the wpm record, Lv1 → 2, breakdown total = gain (${a1.newRecords})`);
    assert.equal(m1.award![m1.record.players[1]!.pid]!.newRecords.join(), 'wpm', 'first match, lost: the wpm record too');
    const xg = db.prepare('SELECT pid, xp_gain, level, hp_max FROM match_players WHERE match_id = ? ORDER BY seat').all(m1.record.id) as { xp_gain: number; level: number; hp_max: number }[];
    assert(xg[0]!.xp_gain === a1.xpGain && xg[1]!.xp_gain === xpOf(u2) && xg.every((r) => r.level === 1 && r.hp_max === 1500), 'match_players xp_gain / level / hp_max');

    const m2 = write([W(70), L(40)], 50_000);
    const a2 = m2.award![m2.record.players[0]!.pid]!;
    assert(a2.xpBefore === a1.xpAfter && a2.xpGain === gain(m2.record, 0), 'm2: xp continues from m1');
    assert(['wpm', 'fastestWin', 'winStreak'].every((k) => a2.newRecords.includes(k as never)) && !a2.newRecords.includes('accuracy'), `m2 records ${a2.newRecords}`);
    assert(m2.award![m2.record.players[1]!.pid]!.newRecords.length === 0, 'm2 loser: no records');
    const m3 = write([L(45), W(40)], 70_000);
    assert(m3.award![m3.record.players[0]!.pid]!.newRecords.length === 0, 'm3 (loss): no records');
    const m4 = write([W(46, 0.95), L(40)], 55_000);
    const a4 = m4.award![m4.record.players[0]!.pid]!;
    assert(a4.newRecords.join() === 'accuracy', `m4: streak 1 < 2 and 55 s > 50 s → only accuracy (${a4.newRecords})`);
    // leaving early: 0 xp
    const m5 = write([{ ...L(40), leftEarly: true }, W(40)], 30_000);
    assert(m5.award![m5.record.players[0]!.pid]!.xpGain === 0, 'left early: 0 xp');
    // deleted account: no xp, no award
    db.prepare("UPDATE users SET deleted_at = 'x' WHERE id = ?").run(u2);
    const u2xp = xpOf(u2);
    const m6 = write([W(40), L(40)], 60_000);
    assert(!m6.award![m6.record.players[1]!.pid] && xpOf(u2) === u2xp, 'deleted account: no xp, no award');
    // a write that fails rolls the xp back
    const before = xpOf(u1);
    const err = console.error;
    console.error = () => {};
    const dup = sink.write({ record: m6.record, events: tpl.events, userIds: { [m6.record.players[0]!.pid]: u1 } });
    console.error = err;
    assert(dup === null && xpOf(u1) === before, 'failed write: null and users.xp unchanged');
    assert(xpMismatches(db).length === 0, `xp invariant holds (${JSON.stringify(xpMismatches(db))})`);
    // v2.18: coins settled with the xp, rolled back with it
    assert(a1.coinsBefore === 0 && a1.coinGain === a1.coins.total && a1.coinsAfter === a1.coinGain && a1.coins.tags.some((g) => g.tag === 'daily'), `m1 coins (${JSON.stringify(a1)})`);
    assert(m5.award![m5.record.players[0]!.pid]!.coinGain === 0, 'left early: 0 coins');
    assert(coinMismatches(db).length === 0, `coin invariants hold (${JSON.stringify(coinMismatches(db))})`);
    // docs/SPEC-newcomer-path.md §1.7: no WPM in the first match → no record; the next measured one is (no old best yet).
    {
      const [v1, v2] = [mkUser(), mkUser()];
      const n1 = write([{ ...W(50), wpm: null }, L(40)], 60_000, [v1, v2]);
      assert.equal(n1.award![n1.record.players[0]!.pid]!.newRecords.length, 0, 'first match without a wpm: no record');
      const n2 = write([W(30), L(40)], 60_000, [v1, v2]);
      assert.ok(n2.award![n2.record.players[0]!.pid]!.newRecords.includes('wpm'), 'first measured wpm after a null one: a record');
      assert.ok(!n2.award![n2.record.players[1]!.pid]!.newRecords.includes('wpm'), 'not faster than the old best: no record');
    }
    // rebuild leaves the 003 / 004 / 007 columns alone
    const cols = () => [
      db.prepare('SELECT level, hp_max, xp_gain, coin_gain, rating_before, rating_after, rating_dev_before, rating_dev_after FROM match_players ORDER BY match_id, seat').all(),
      db.prepare('SELECT id, rating, rating_dev, rated_games FROM users ORDER BY id').all(),
    ];
    const c0 = cols();
    assert((c0[0] as { rating_before: number | null }[]).some((r) => r.rating_before !== null), 'rated rows to check the rebuild against');
    rebuildSummaries(db);
    deepStrictEqual(cols(), c0, 'rebuild does not touch level / hp_max / xp_gain / coin_gain / rating_before / rating_after / rating_dev_before / rating_dev_after / users.rating / users.rating_dev / rated_games');

    // Room: the award is written before `end` goes out.
    const u3 = mkUser();
    const clock = { now: 40_000_000 };
    const room = new Room('xp-room', 'duel', words, clock.now, { sink });
    let endMsg: Extract<S2C, { t: 'end' }> | null = null;
    let xpAtEnd = -1;
    const client = {
      send(m: S2C) {
        if (m.t === 'end') {
          endMsg = m;
          xpAtEnd = xpOf(u3);
        }
      },
      onRoomClosed() {},
      meta: { clientId: null, userAgent: null, userId: u3, level: 1 },
    };
    const [pid] = room.seat([{ client, nick: 'Award', weapon: 'wand' }], 1, clock.now);
    room.handleReady(pid!, clock.now);
    for (let i = 0; i < 40_000 && !endMsg; i++) {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    const em = endMsg as Extract<S2C, { t: 'end' }> | null;
    const aw: MatchAward | undefined = em?.award;
    assert(aw && aw[pid!] && Object.keys(aw).length === 1, 'end carries the award of the account holder only');
    assert(xpAtEnd === aw[pid!]!.xpAfter && xpAtEnd > 0, 'users.xp already updated when end is broadcast');
    room.close();
    const noSink = new Room('xp-none', 'duel', words, clock.now, NO_SINK);
    let plainEnd: Extract<S2C, { t: 'end' }> | null = null;
    const [p2] = noSink.seat([{ client: { send: (m: S2C) => void (m.t === 'end' && (plainEnd = m)), onRoomClosed() {} }, nick: 'X', weapon: 'wand' }], 1, clock.now);
    noSink.handleReady(p2!, clock.now);
    for (let i = 0; i < 40_000 && !plainEnd; i++) {
      clock.now += TICK_MS;
      noSink.tick(clock.now);
    }
    assert(plainEnd && !('award' in (plainEnd as object)), 'no sink: end without award');
    noSink.close();
    db.close();
  }
  // 7. v2.28 hidden rating, written with the XP (public duels only).
  {
    const db = openDb(':memory:');
    const sink = new SqliteSink(db, { quiet: true });
    const mkUser = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
    const userOf = (u: number) => db.prepare('SELECT rating, rating_dev, rated_games FROM users WHERE id = ?').get(u) as { rating: number; rating_dev: number; rated_games: number };
    const rowsOf = (id: string) =>
      (db.prepare('SELECT rating_before b, rating_after a, rating_dev_before db, rating_dev_after da FROM match_players WHERE match_id = ? ORDER BY seat').all(id) as { b: number | null; a: number | null; db: number | null; da: number | null }[]).map((r) => ({ b: r.b, a: r.a, db: r.db, da: r.da }));
    const NONE = { b: null, a: null, db: null, da: null };
    const tpl = botDuel(5);
    let n = 0;
    type Side = Partial<PlayerRecord> & { user?: number | null };
    /** Seat 0 / seat 1: a human (user = account or null) or, with botWpm, a bot. A human has no WPM unless given (v2.33.8: no WPM boost). */
    const write = (sides: [Side, Side], extra: { mode?: 'ffa'; private?: boolean } = {}) => {
      n++;
      const players = tpl.record.players.map((p, i) => {
        const { user: _u, ...o } = sides[i]!;
        return o.botWpm ? { ...p, human: false, ...o } : { ...p, human: true, botProfile: null, botWpm: null, clientId: null, userAgent: null, wpm: null, wpmRaw: null, ...o };
      });
      const record: MatchRecord = { ...tpl.record, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, roomId: `rt${n}`, mode: extra.mode ?? 'duel', players };
      const userIds = Object.fromEntries(players.map((p, i) => [p.pid, sides[i]!.user ?? null]));
      sink.write({ record, events: tpl.events, userIds, private: extra.private });
      return record.id;
    };
    const win = { result: 'win', leftEarly: false } as const;
    const loss = { result: 'loss', leftEarly: false } as const;
    const draw = { result: 'draw', leftEarly: false } as const;

    // Human beats a 20 WPM bot (rating 1388 on the v2.33.8 scale, RD 50), first rated game (RD 350).
    const u1 = mkUser();
    const id1 = write([{ ...win, user: u1 }, { ...loss, botWpm: 20, botProfile: 'human' }]);
    const g1 = update(1000, RD_START, botRating(20), BOT_RD, 1);
    assert(userOf(u1).rating === g1.rating && userOf(u1).rating_dev === g1.rd && userOf(u1).rated_games === 1, `vs bot 20: ${JSON.stringify(userOf(u1))}, want ${JSON.stringify(g1)}`);
    assert(g1.rating > 1100 && g1.rd < RD_START, `a new account's first win vs a stronger bot moves a lot (${JSON.stringify(g1)})`);
    deepStrictEqual(rowsOf(id1), [{ b: 1000, a: g1.rating, db: RD_START, da: g1.rd }, NONE], 'vs bot: rating / RD before and after on the human row only');

    // Two humans: both from their pre-match (rating, RD).
    const u2 = mkUser();
    const u3 = mkUser();
    db.prepare('UPDATE users SET rating = 1200, rating_dev = 100 WHERE id = ?').run(u3);
    const id2 = write([{ ...win, user: u2 }, { ...loss, user: u3 }]);
    const g2 = update(1000, RD_START, 1200, 100, 1);
    const g3 = update(1200, 100, 1000, RD_START, 0);
    assert(userOf(u2).rating === g2.rating && userOf(u2).rating_dev === g2.rd && userOf(u3).rating === g3.rating && userOf(u3).rating_dev === g3.rd, `two humans: ${JSON.stringify([userOf(u2), userOf(u3)])}, want ${JSON.stringify([g2, g3])}`);
    deepStrictEqual(rowsOf(id2), [{ b: 1000, a: g2.rating, db: RD_START, da: g2.rd }, { b: 1200, a: g3.rating, db: 100, da: g3.rd }], 'two humans: both rows written from pre-match values');

    // An opponent without an account counts as (RATING_START, RD 350); only the account holder is written.
    const u4 = mkUser();
    const id3 = write([{ ...loss, user: u4 }, { ...win, user: null }]);
    const g4 = update(1000, RD_START, RATING_START, RD_START, 0);
    assert(userOf(u4).rating === g4.rating && userOf(u4).rating_dev === g4.rd, `vs no account, loss: ${JSON.stringify(userOf(u4))}, want ${JSON.stringify(g4)}`);
    deepStrictEqual(rowsOf(id3), [{ b: 1000, a: g4.rating, db: RD_START, da: g4.rd }, NONE], 'no-account row stays NULL');

    // Draw: S = 0.5 (an equal bot barely moves the rating, but the RD shrinks). Leaving early: a loss, whatever the result says.
    const u5 = mkUser();
    // v2.33.8: the bot equal to a new account (1000) is the 15 WPM one
    write([{ ...draw, user: u5 }, { ...draw, botWpm: 15, botProfile: 'human' }]);
    const g5 = update(1000, RD_START, botRating(15), BOT_RD, 0.5);
    assert(userOf(u5).rating === g5.rating && Math.abs(g5.rating - 1000) <= 1 && userOf(u5).rating_dev === g5.rd && g5.rd < RD_START, `draw vs an equal bot: ${JSON.stringify(userOf(u5))}`);
    const u6 = mkUser();
    write([{ result: 'win', leftEarly: true, user: u6 }, { ...loss, botWpm: 15, botProfile: 'human' }]);
    const g6 = update(1000, RD_START, botRating(15), BOT_RD, 0);
    assert(userOf(u6).rating === g6.rating && g6.rating < 1000, `left early vs an equal bot: ${JSON.stringify(userOf(u6))}, want ${JSON.stringify(g6)}`);

    // A settled account (RD at the floor) barely moves.
    const u7 = mkUser();
    db.prepare('UPDATE users SET rating_dev = 60, rated_games = 30 WHERE id = ?').run(u7);
    write([{ ...win, user: u7 }, { ...loss, botWpm: 15, botProfile: 'human' }]);
    const g7 = update(1000, 60, botRating(15), BOT_RD, 1);
    assert(userOf(u7).rating === g7.rating && userOf(u7).rating_dev === 60 && userOf(u7).rated_games === 31 && g7.rating - 1000 < 15, `settled account: ${JSON.stringify(userOf(u7))}, want ${JSON.stringify(g7)}`);

    // v2.33.8 §4, v2.34.3: a settled account that typed 50 WPM (botRating 2937, far over 1000) is updated with RD 40 + 0.1 × the gap
    // (233.7); the same match after sitting still most of it (wpmRaw under half the WPM) is not boosted; a human opponent never is.
    {
      const fast = { wpm: 50, wpmRaw: 40, keystrokes: 300 };
      const rd = wpmBoostedRd(1000, 60, fast);
      assert(rd === WPM_RD_BASE + WPM_RD_GAIN * (botRating(50) - 1000) && Math.abs(rd - 233.7) < 1e-9, `boosted RD ${rd}`);
      const ub = mkUser();
      db.prepare('UPDATE users SET rating_dev = 60, rated_games = 30 WHERE id = ?').run(ub);
      write([{ ...win, user: ub, ...fast }, { ...loss, botWpm: 15, botProfile: 'human' }]);
      const gb = update(1000, rd, botRating(15), BOT_RD, 1);
      assert(userOf(ub).rating === gb.rating && gb.rating - 1000 > g7.rating - 1000, `fast settled account: ${JSON.stringify(userOf(ub))}, want ${JSON.stringify(gb)}`);
      assert(wpmBoostedRd(1000, 60, { ...fast, wpmRaw: 20 }) === 60 && wpmBoostedRd(1000, 60, { ...fast, keystrokes: 20 }) === 60, 'idle / too few keys: no boost');
      assert(wpmBoostedRd(3000, 60, fast) === 60, 'WPM under what the rating says: no boost');
      // a gap of 200 or less is no boost at RD_MIN (40 + 0.1 × 200 = 60); no cap: a gap of 3000 is RD 340, over 3100 past RD_START
      assert(wpmBoostedRd(botRating(50) - 200, 60, fast) === 60 && wpmBoostedRd(botRating(50) - 250, 60, fast) === 65, 'boost starts past a gap of 200');
      assert(wpmBoostedRd(botRating(50) - 3000, 60, fast) === 340 && wpmBoostedRd(botRating(50) - 3200, 60, fast) === 360, 'no cap on the boost');
      assert(wpmBoostedRd(1000, 350, fast) === 350, 'a new account keeps 350 when the boost is smaller');
    }

    // FFA and private rooms are not rated; a deleted account is skipped.
    const u8 = mkUser();
    const id4 = write([{ ...win, user: u8 }, { ...loss, user: u1 }], { mode: 'ffa' });
    const id5 = write([{ ...win, user: u8 }, { ...loss, user: u1 }], { private: true });
    assert(userOf(u8).rating === 1000 && userOf(u8).rated_games === 0 && userOf(u1).rating === g1.rating && userOf(u1).rated_games === 1, 'FFA / private: no rating change');
    assert([...rowsOf(id4), ...rowsOf(id5)].every((r) => r.b === null && r.a === null && r.db === null && r.da === null), 'FFA / private: rating columns NULL');
    db.prepare("UPDATE users SET deleted_at = 'x' WHERE id = ?").run(u8);
    const id6 = write([{ ...win, user: u8 }, { ...loss, botWpm: 40, botProfile: 'human' }]);
    assert(userOf(u8).rating === 1000 && userOf(u8).rated_games === 0 && rowsOf(id6)[0]!.b === null, 'deleted account: not rated');
    db.close();
  }
  console.log('progression ok — table, xpForMatch, one level per match, Room hpMax, matchmaking ±150 rating for 4 s / bots at 7 s, store awards + records + rating');
});
