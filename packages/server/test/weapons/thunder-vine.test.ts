/** Thunder and vine basics; the marking ultimate. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import {
  RAGE_MAX,
  TICK_MS,
  WEAPONS,
  VINE_DPS_PER_LAYER,
  VINE_LIFESTEAL,
  VINE_WAKE_MS,
  rootAwake,
  TELEPORT_DELAY_MS,
  RAGE_HIT_DEALT,
  RAGE_DODGE,
  type PlayerState,
  summarize,
  type MatchMeta,
} from '@typewizard/shared';
import { Room } from '../../src/Room.js';
import { scriptedDuel, scriptedFfa } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { fixedMap } from '../support/seed.js';

/**
 * v2.31 (spec §3.6): thunder (400 ms cast, ultimate stun), vine (seeds grow layers, DoT with lifesteal,
 * the ultimate seeds every island), burning clears vines after 1 s, a normal fire bolt burns on a miss too.
 */
test('thunder cast and stun, vine seeds, burning clears vines, vine DoT and lifesteal', () => {
  const metaOf = (room: Room, now: number) => (room as unknown as { matchMeta(now: number): MatchMeta }).matchMeta(now);
  const lastShot = (c: FakeClient) => c.all('shot').at(-1)!.shot;
  const until = (step: (ms: number) => void, cond: () => boolean, what: string, max = 5000) => {
    for (let ms = 0; !cond(); ms += TICK_MS) {
      assert(ms < max, `v2.31: ${what} never happened`);
      step(TICK_MS);
    }
  };

  // 1. Thunder lands submit + castMs whatever the distance.
  {
    const t = scriptedFfa(['thunder', 'wand', 'wand'], fixedMap(3));
    const [A, B, C] = t.ps as [PlayerState, PlayerState, PlayerState];
    const home = t.room.islands[A.islandId]!;
    const dist = (p: PlayerState) => Math.hypot(t.room.islands[p.islandId]!.x - home.x, t.room.islands[p.islandId]!.y - home.y);
    assert(Math.abs(dist(B) - dist(C)) > 100, 'fixture: B and C at different distances');
    for (const v of [B, C]) {
      t.submit(A, t.room.islands[v.islandId]!.name);
      const sh = lastShot(t.clients[0]!);
      assert(sh.weapon === 'thunder' && sh.arriveAt - sh.launchAt === WEAPONS.thunder.castMs, `thunder: arrives castMs after the submit (${sh.arriveAt - sh.launchAt})`);
    }
    const hp = B.hp;
    t.step(400);
    assert(hp - B.hp === WEAPONS.thunder.power && B.stunnedUntil <= t.clock.now, 'thunder bolt: dmg, no stun');
  }

  // 2. Thunder ultimate: its power (docs/SPEC-thunder-buff.md: 330), stun 0.8 s (input and submits ignored), cancels a channeling teleport.
  // v2.38: the live ultimate marks (ult.markMs, tested with v2.33.6 below); the stun itself is tested on the plain castMs cast.
  const liveMark = WEAPONS.thunder.ult.markMs;
  delete WEAPONS.thunder.ult.markMs;
  try {
    const t = scriptedDuel('thunder', 'wand');
    t.A.rage = RAGE_MAX;
    const from = t.B.islandId;
    // B starts channeling first (300 ms), then the ultimate lands inside that channel (castMs < TELEPORT_DELAY_MS).
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null, 'B channels a teleport');
    t.submit(t.A, t.room.islands[from]!.name.toUpperCase());
    const u = lastShot(t.ca);
    assert(u.ult && u.arriveAt - u.launchAt === WEAPONS.thunder.castMs && WEAPONS.thunder.castMs! < TELEPORT_DELAY_MS, 'thunder ult: castMs cast');
    const hp = t.B.hp;
    until(t.step, () => !t.room.shots.length, 'thunder ult landing');
    const hitAt = t.clock.now;
    assert(hp - t.B.hp === WEAPONS.thunder.ult.power, `thunder ult: ${WEAPONS.thunder.ult.power} (lost ${hp - t.B.hp})`);
    assert(t.B.stunnedUntil === hitAt + 800 && t.B.frozenUntil < hitAt, 'thunder ult: stunned 800 ms, not frozen');
    assert(t.B.teleportTo === null && t.B.islandId === from, 'thunder ult: the channel is cancelled');
    const stun = t.cb.all('stun').at(-1);
    assert(stun && stun.pid === t.B.id && stun.until === hitAt + 800 && stun.byPid === t.A.id, 'S2C stun');
    const ev = t.room.events.find((e) => e.type === 'shotResult' && e.shot === u.id);
    assert(ev?.type === 'shotResult' && ev.stunnedUntil === ev.t + 800, 'shotResult.stunnedUntil (relative)');
    assert(t.room.events.some((e) => e.type === 'teleportCancel' && e.cause === 'stun' && e.pid === t.B.id), 'teleportCancel cause stun');
    assert(t.room.events.some((e) => e.type === 'stun' && e.pid === t.B.id && e.by === t.A.id), 'stun event');
    t.step(TICK_MS);
    t.room.handleInput(t.B.id, 'abc', 0, t.clock.now);
    assert(t.B.input === '', 'stunned: input ignored');
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    assert(!(t.clock.now < t.B.shieldUntil) && t.B.teleportTo === null, 'stunned: submits ignored');
    t.step(800);
    t.room.handleInput(t.B.id, 'abc', 0, t.clock.now);
    assert(t.B.input === 'abc', 'after the stun: input works');
    const rb = summarize(t.room.events, metaOf(t.room, t.clock.now)).players.find((p) => p.pid === t.B.id)!;
    const ra = summarize(t.room.events, metaOf(t.room, t.clock.now)).players.find((p) => p.pid === t.A.id)!;
    assert(ra.stunsDealt === 1 && rb.stunsTaken === 1 && rb.stunMsTaken === 800 && rb.teleportsCancelled === 1, `summarize stuns (${rb.stunMsTaken} ms)`);
  } finally {
    WEAPONS.thunder.ult.markMs = liveMark;
  }

  // 3. A seed that misses (dodged) still grows a layer and gives its shooter nothing; a hit is a normal hit, +17 (SPEC-rage-skill;
  //    v2.39 gave 13 for either). B's reactive dodge of the first seed gives B +11; being hit gives B nothing.
  {
    const t = scriptedDuel('vine', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    t.submit(t.A, Y.name);
    const sh = lastShot(t.ca);
    assert(sh.arriveAt - sh.launchAt === Math.round((500 + Math.hypot(Y.x - t.room.islands[t.A.islandId]!.x, Y.y - t.room.islands[t.A.islandId]!.y) / 1.2) / WEAPONS.vine.speedMul), `seed: speedMul ${WEAPONS.vine.speedMul}`);
    t.submit(t.B, t.emptyIsland().name);
    t.land();
    assert(t.cb.all('shotResult').at(-1)!.result === 'dodged', 'fixture: B got away');
    assert(Y.vines.length === 1 && Y.vines[0]!.by === t.A.id && Y.vines[0]!.layers === 1, 'dodged seed: one layer');
    assert(t.A.rage === 0 && t.B.rage === RAGE_DODGE, `dodged seed: shooter 0, B +11 for the dodge (${t.A.rage}, ${t.B.rage})`);
    assert(t.cb.all('vine').at(-1)?.island === Y.id, 'S2C vine');
    const Z = t.room.islands[t.B.islandId]!;
    const rage = t.A.rage;
    t.submit(t.A, Z.name);
    const sh2 = lastShot(t.ca);
    t.land();
    assert(sh2.pid === t.A.id && t.cb.all('shotResult').at(-1)!.result === 'hit', 'fixture: the seed hits');
    assert(t.A.rage - rage === RAGE_HIT_DEALT, `seed hit: +17 (${t.A.rage - rage})`);
    assert(t.B.rage === RAGE_DODGE, `seed hit: the victim gets nothing (${t.B.rage})`);
    assert(Z.vines[0]?.layers === 1, 'hit seed: one layer');
    // Blocked: no layer, no rage.
    t.submit(t.A, Z.name);
    const sh3 = lastShot(t.ca);
    t.step(sh3.arriveAt - t.clock.now - 200);
    t.submit(t.B, Z.name);
    assert(t.clock.now < t.B.shieldUntil, 'fixture: B shields');
    const rage2 = t.A.rage;
    t.land();
    assert(t.cb.all('shotResult').at(-1)!.result === 'blocked' && Z.vines[0]!.layers === 1 && t.A.rage <= rage2, 'blocked seed: no layer, no rage');
  }

  // 4. Vine ultimate: one seed per island, only the typed one is an ultimate, the shooter gets 0 rage (v2.31; back in v2.39).
  {
    const t = scriptedDuel('vine', 'wand');
    t.A.rage = RAGE_MAX;
    const n0 = t.ca.all('shot').length;
    const target = t.room.islands[t.B.islandId]!;
    t.submit(t.A, target.name.toUpperCase());
    const shots = t.ca.all('shot').slice(n0).map((m) => m.shot);
    assert(shots.length === t.room.islands.length && new Set(shots.map((s) => s.to)).size === shots.length, `vine ult: one seed per island (${shots.length})`);
    assert(shots.filter((s) => s.ult).length === 1 && shots.find((s) => s.ult)!.to === target.id, 'vine ult: only the typed seed is ult');
    assert(shots.filter((s) => s.seed).length === shots.length - 1 && shots.every((s) => s.dmg === WEAPONS.vine.ult.power), `vine ult: the rest are seeds, ${WEAPONS.vine.ult.power} each (the ultimate's power)`);
    assert(shots.some((s) => s.to === t.A.islandId), "vine ult: the caster's own island too");
    const evs = t.room.events.filter((e) => e.type === 'shot' && e.pid === t.A.id);
    assert(evs.filter((e) => e.type === 'shot' && e.seed).length === shots.length - 1, 'shot events: seed flag');
    t.land();
    assert(t.A.rage === 0, `vine ult: 0 rage for the shooter (${t.A.rage})`);
    assert(t.room.islands.every((i) => i.vines.some((v) => v.by === t.A.id && v.layers === 1)), 'vine ult: every island +1 layer');
  }

  // 5. Burning clears vines after 1 s: a normal fire bolt that misses still burns (spec §1.0).
  {
    const t = scriptedDuel('fire', 'vine');
    const Y = t.room.islands[t.B.islandId]!;
    Y.vines = [{ by: t.B.id, layers: 1 }];
    assert(Y.vines.length === 1 && Y.vines[0]!.by === t.B.id && Y.vines[0]!.layers === 1, 'fixture: B has one layer on its island');
    t.submit(t.A, Y.name);
    t.submit(t.B, t.emptyIsland().name);
    t.land();
    assert(t.cb.all('shotResult').at(-1)!.result === 'dodged', 'fixture: B got away from the fire bolt');
    assert(t.ca.all('scorch').some((m) => m.items.some((it) => it.islandId === Y.id)), 'fire miss: the island burns');
    t.step(900);
    assert(Y.vines.length === 1, 'vines still there 0.9 s into the burn');
    t.step(2 * TICK_MS);
    assert(Y.vines.length === 0, 'vines cleared 1 s into the burn');
    assert(t.room.events.some((e) => e.type === 'vine' && e.island === Y.id && e.layers === 0 && e.by === t.B.id), 'clear: vine event layers 0');
    // (summarize's layersCleared needs the layer's own `vine` event: weapons/self-cast.test.ts §5 checks it.)
  }

  // 6. A wand ultimate never clears vines; a shield-blocked fire ultimate burns nothing and clears nothing.
  {
    const t = scriptedDuel('wand', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    Y.vines = [{ by: t.B.id, layers: 2 }];
    t.A.rage = RAGE_MAX;
    t.submit(t.A, Y.name.toUpperCase());
    t.land();
    t.step(2000);
    assert(Y.vines[0]?.layers === 2, 'wand ult: vines stay');
  }
  {
    const t = scriptedDuel('fire', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    const X = t.emptyIsland();
    Y.vines = [{ by: t.B.id, layers: 2 }];
    X.vines = [{ by: t.B.id, layers: 1 }];
    t.A.rage = RAGE_MAX;
    t.submit(t.A, Y.name.toUpperCase());
    const u = lastShot(t.ca);
    t.step(u.arriveAt - t.clock.now - 200);
    t.submit(t.B, Y.name);
    assert(t.clock.now < t.B.shieldUntil, 'fixture: B shields before the fire ult lands');
    t.land();
    assert(t.cb.all('shotResult').at(-1)!.result === 'blocked', 'fixture: the fire ult is blocked');
    t.step(2000);
    assert(Y.vines[0]?.layers === 2 && X.vines[0]?.layers === 1 && t.room.islands.every((i) => !i.scorches.length), 'blocked fire ult: no burn, vines stay');
  }

  // 7. Standing on 2 enemy layers for 1 s: −2 × VINE_DPS_PER_LAYER, the owner half of it; a vine kill has cause 'vine'.
  {
    const t = scriptedDuel('vine', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    // v2.37: the vines bite only once A is rooted and awake (v2.39: A has stood on its island since the start).
    t.step(VINE_WAKE_MS);
    assert(rootAwake(t.A, t.clock.now), 'fixture: A rooted and awake');
    t.A.hp = 100;
    Y.vines = [{ by: t.A.id, layers: 2 }, { by: t.B.id, layers: 5 }];
    const hpB = t.B.hp;
    t.step(2000);
    const vineDealt = Math.floor(2 * VINE_DPS_PER_LAYER * 2);
    const vineHeal = Math.floor(vineDealt * VINE_LIFESTEAL);
    assert(hpB - t.B.hp === vineDealt && t.A.hp === 100 + vineHeal, `2 layers × 2 s: B −${hpB - t.B.hp}, A +${t.A.hp - 100}`);
    t.B.hp = 3;
    until(t.step, () => !t.B.alive, 'the vine kill');
    const death = t.room.events.find((e) => e.type === 'death');
    assert(death?.type === 'death' && death.cause === 'vine' && death.by === t.A.id && t.room.phase === 'ended', 'vine kill: cause vine, credited to the owner');
    const s = summarize(t.room.events, t.room.meta!);
    const ra = s.players.find((p) => p.pid === t.A.id)!;
    const rb = s.players.find((p) => p.pid === t.B.id)!;
    assert(ra.kills === 1 && rb.deaths === 1 && rb.vineTaken === ra.vineDealt && ra.vineDealt >= 2 * VINE_DPS_PER_LAYER + 3 && ra.healed > 0 && rb.scorchTaken === 0, `summarize vine: dealt ${ra.vineDealt}, healed ${ra.healed}`);
    assert(t.room.events.some((e) => e.type === 'dot' && e.kind === 'vine') && t.room.events.some((e) => e.type === 'heal' && e.pid === t.A.id), 'dot kind vine + heal events');
    deepStrictEqual(s.players, t.room.record!.players, 'v2.31: the record is summarize of the events');
  }
  console.log('v2.31 ok — thunder cast / stun, seeds, burn clears after 1 s, vine DoT + lifesteal, vine kill');
});

/** v2.33.6 (experimental): a marking ultimate (`ult.markMs`) follows the player through a teleport; a shield at the strike blocks it. */
test('marking ultimate follows a teleport', () => {
  const lastShot = (c: FakeClient) => c.all('shot').at(-1)!.shot;
  const until = (step: (ms: number) => void, cond: () => boolean, what: string, max = 5000) => {
    for (let ms = 0; !cond(); ms += TICK_MS) {
      assert(ms < max, `v2.33.6: ${what} never happened`);
      step(TICK_MS);
    }
  };
  const ult = WEAPONS.thunder.ult;
  // v2.38: live on the thunder staff (2 s, the same as these scenarios were written for); set and put back all the same.
  const liveMark = ult.markMs;
  assert(liveMark === 2000, `v2.38: the thunder ultimate marks for 2 s (${liveMark})`);
  ult.markMs = 2000;
  try {
    // 1. B teleports away right after the mark: the strike still finds B, on the new island, markMs after the submit
    {
      const t = scriptedDuel('thunder', 'wand');
      t.A.rage = RAGE_MAX;
      t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
      const u = lastShot(t.ca);
      assert(u.ult && u.markPid === t.B.id && u.arriveAt - u.launchAt === 2000, 'mark: the ult marks B, lands 2 s later');
      t.submit(t.B, t.emptyIsland().name);
      until(t.step, () => t.B.teleportTo === null, 'B teleports');
      const to = t.B.islandId;
      const hp = t.B.hp;
      until(t.step, () => !t.room.shots.length, 'the strike');
      assert(hp - t.B.hp === ult.power && t.clock.now - u.launchAt >= 2000, `mark: B is hit after the teleport (lost ${hp - t.B.hp})`);
      const r = t.cb.all('shotResult').at(-1);
      assert(r?.result === 'hit' && r.to === to, 'mark: the strike lands on the island B is on now');
    }
    // 2. B's shield is up when it strikes: blocked
    {
      const t = scriptedDuel('thunder', 'wand');
      t.A.rage = RAGE_MAX;
      t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
      const u = lastShot(t.ca);
      until(t.step, () => u.arriveAt - t.clock.now <= 500, 'half a second before the strike');
      t.submit(t.B, t.room.islands[t.B.islandId]!.name);
      const hp = t.B.hp;
      until(t.step, () => !t.room.shots.length, 'the strike');
      assert(t.B.hp === hp && t.cb.all('shotResult').at(-1)?.result === 'blocked', 'mark: a shield at the strike blocks it');
    }
    // 3. v2.38: typed at an empty island, it still locks on to the opponent and strikes them where they are
    {
      const t = scriptedDuel('thunder', 'wand');
      t.A.rage = RAGE_MAX;
      const empty = t.emptyIsland();
      t.submit(t.A, empty.name.toUpperCase());
      const u = lastShot(t.ca);
      assert(u.ult && u.to === empty.id && u.markPid === t.B.id, 'mark: an empty island still marks the opponent');
      const hp = t.B.hp;
      until(t.step, () => !t.room.shots.length, 'the strike');
      const r = t.cb.all('shotResult').at(-1);
      assert(r?.result === 'hit' && r.to === t.B.islandId && hp - t.B.hp === ult.power, `mark: the strike hits B on B's island (lost ${hp - t.B.hp})`);
    }
    // 4. v2.38: cast on my own island (a self-cast since v2.37.0), it still locks on to the opponent instead of fizzling
    {
      const t = scriptedDuel('thunder', 'wand');
      t.A.rage = RAGE_MAX;
      t.submit(t.A, t.room.islands[t.A.islandId]!.name.toUpperCase());
      const u = lastShot(t.ca);
      assert(u?.ult && u.markPid === t.B.id && t.A.rage === 0, 'mark: my own island marks the opponent too');
      const hp = t.B.hp;
      until(t.step, () => !t.room.shots.length, 'the strike');
      assert(hp - t.B.hp === ult.power && t.A.hp === t.A.hpMax, `mark: B is hit, A is not (B lost ${hp - t.B.hp})`);
    }
  } finally {
    ult.markMs = liveMark;
  }
  console.log('v2.33.6 ok — a marking ultimate follows a teleport, a shield blocks it (v2.38: live on thunder, 2 s; an empty or my own island marks the nearest enemy)');
});
