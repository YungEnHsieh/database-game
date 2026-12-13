/** Vine rooting, wake and self-cast. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RAGE_MAX,
  RAGE_ULT_BLOCKED,
  TICK_MS,
  VINE_DPS_PER_LAYER,
  VINE_LIFESTEAL,
  VINE_WAKE_MS,
  WEAPONS,
  rootAwake,
  type PlayerState,
  type WeaponId,
} from '@typewizard/shared';
import { Room } from '../../src/Room.js';
import { scriptedDuel, scriptedFfa } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';

/**
 * v2.39: the vine staff has rage again (weapons/thunder-vine.test.ts §3; the seed-all ultimate, §4); its vines wake once
 * it has stood VINE_WAKE_MS on one island; a teleport / shield / freeze / stun / death puts them to sleep.
 * SPEC-rage-skill: a vine bite gives nobody rage.
 */
test('vine rooting and wake', () => {
  const lastShot = (c: FakeClient) => c.all('shot').at(-1)!.shot;
  const unroots = (room: Room, pid: string) => room.events.filter((e) => e.type === 'unroot' && e.pid === pid).map((e) => (e.type === 'unroot' ? e.cause : ''));
  const until = (step: (ms: number) => void, cond: () => boolean, what: string, max = 10_000) => {
    for (let ms = 0; !cond(); ms += TICK_MS) {
      assert(ms < max, `v2.39: ${what} never happened`);
      step(TICK_MS);
    }
  };
  /** A vine duel with 2 of A's layers under B. */
  const vineDuel = (wb: WeaponId = 'wand') => {
    const t = scriptedDuel('vine', wb);
    const Y = t.room.islands[t.B.islandId]!;
    Y.vines = [{ by: t.A.id, layers: 2 }];
    return { ...t, Y };
  };
  /** After an interruption ends: A roots again on the tick it ends, and the vines wake VINE_WAKE_MS later. */
  const rerootsAfter = (t: ReturnType<typeof vineDuel>, endsAt: number, what: string) => {
    assert(t.A.rooted === null, `${what}: asleep`);
    t.step(Math.max(0, endsAt - t.clock.now - TICK_MS));
    assert(t.A.rooted === null, `${what}: still asleep until it ends`);
    until(t.step, () => t.A.rooted !== null, `${what}: re-root`);
    const r = t.A.rooted!;
    assert(r.since >= endsAt && r.since < endsAt + TICK_MS && r.awakeAt === r.since + VINE_WAKE_MS, `${what}: re-rooted as it ended (${r.since - endsAt} ms late)`);
    t.step(VINE_WAKE_MS - TICK_MS);
    assert(!rootAwake(t.A, t.clock.now), `${what}: not awake one tick early`);
    t.step(TICK_MS);
    assert(rootAwake(t.A, t.clock.now), `${what}: awake VINE_WAKE_MS later`);
  };

  // 1. Match start: the vine player roots at the start of play (event + S2C + snapshot), the wand player never; 0.9 s in
  //    nothing bites; awake, 2 layers take 2/s, heal 1/s, and nobody gains rage (SPEC-rage-skill).
  {
    const t = vineDuel();
    const r0 = t.A.rooted;
    assert(r0 !== null && r0 !== undefined && r0.awakeAt === r0.since + VINE_WAKE_MS && t.B.rooted === null, 'start: A rooted, B (wand) never');
    assert(t.room.events.some((e) => e.type === 'root' && e.pid === t.A.id && e.awakeAt === VINE_WAKE_MS && e.t === 0), 'start: root event at 0');
    assert(t.cb.all('root').some((m) => m.pid === t.A.id) && t.room.snapshot(t.clock.now).players.find((p) => p.id === t.A.id)?.rooted, 'start: S2C root + snapshot');
    const hp = t.B.hp;
    t.step(r0.since + VINE_WAKE_MS - 100 - t.clock.now);
    assert(t.B.hp === hp && !rootAwake(t.A, t.clock.now), '0.1 s before waking: asleep, no bite');
    t.step(r0.awakeAt - t.clock.now);
    assert(rootAwake(t.A, t.clock.now), 'VINE_WAKE_MS: awake');
    t.A.hp = 100;
    const hp1 = t.B.hp;
    const rage1 = t.B.rage;
    t.step(2000);
    const dealt = Math.floor(2 * VINE_DPS_PER_LAYER * 2);
    assert(VINE_DPS_PER_LAYER === 6 && dealt === 24 && hp1 - t.B.hp === dealt && t.A.hp === 100 + Math.floor(dealt * VINE_LIFESTEAL), `awake 2 s: B −${hp1 - t.B.hp}, A +${t.A.hp - 100}`);
    assert(t.B.rage === rage1, `bitten: no rage (${t.B.rage - rage1})`);
    assert(t.A.rage === 0, 'the vine owner gains no rage from the bite');
  }

  // 2. Teleport submit: asleep; the channel frozen away (back on the old island) brings nothing back, not even after the
  //    thaw; a real landing roots, VINE_WAKE_MS later awake.
  {
    const t = vineDuel('frost');
    t.step(VINE_WAKE_MS);
    assert(rootAwake(t.A, t.clock.now), 'fixture: awake');
    const home = t.A.islandId;
    t.A.frostStacks = 2;
    t.A.frostDecayAt = t.clock.now + 60_000;
    t.submit(t.B, t.room.islands[home]!.name);
    const sh = lastShot(t.cb);
    t.step(sh.arriveAt - t.clock.now - 200);
    t.submit(t.A, t.emptyIsland().name);
    assert(t.A.rooted === null && t.A.teleportTo !== null && unroots(t.room, t.A.id).join() === 'teleport' && t.cb.all('unroot').length === 1, 'teleport submit: unroot');
    t.land();
    assert(t.A.teleportTo === null && t.A.islandId === home && t.clock.now < t.A.frozenUntil, 'fixture: the freeze cancelled the channel');
    const hp = t.B.hp;
    t.step(t.A.frozenUntil - t.clock.now + 1500);
    assert(t.A.rooted === null && t.B.hp === hp && unroots(t.room, t.A.id).join() === 'teleport', 'interrupted teleport: still asleep after the thaw');
    t.submit(t.A, t.emptyIsland().name);
    until(t.step, () => t.A.teleportTo === null, 'the teleport');
    assert(t.A.islandId !== home && t.A.rooted?.since === t.clock.now, 'landed: rooted at once');
    t.step(VINE_WAKE_MS);
    assert(rootAwake(t.A, t.clock.now), 'landed: awake VINE_WAKE_MS later');
  }

  // 3. Shield: asleep while it is up; it ends → re-root, VINE_WAKE_MS later awake.
  {
    const t = vineDuel();
    t.step(VINE_WAKE_MS);
    t.submit(t.A, t.room.islands[t.A.islandId]!.name);
    assert(unroots(t.room, t.A.id).join() === 'shield', 'shield: unroot');
    rerootsAfter(t, t.A.shieldUntil, 'shield');
  }

  // 4. Freeze (frost ultimate) and stun (thunder ultimate): asleep; it ends → re-root, VINE_WAKE_MS later awake.
  for (const [wb, cause] of [['frost', 'freeze'], ['thunder', 'stun']] as const) {
    const t = vineDuel(wb);
    t.step(VINE_WAKE_MS);
    t.B.rage = RAGE_MAX;
    t.submit(t.B, t.room.islands[t.A.islandId]!.name.toUpperCase());
    t.land();
    assert(unroots(t.room, t.A.id).join() === cause, `${wb} ultimate: unroot ${cause} (${unroots(t.room, t.A.id)})`);
    rerootsAfter(t, wb === 'frost' ? t.A.frozenUntil : t.A.stunnedUntil, cause);
  }

  // 5. My own CAPS without full rage: no stun (SPEC-caps-lock-hud), the vines stay awake.
  {
    const t = vineDuel();
    t.step(VINE_WAKE_MS);
    const r = t.A.rooted;
    t.submit(t.A, t.Y.name.toUpperCase());
    assert(t.ca.all('feedback').at(-1)?.kind === 'rageNotFull', 'rageNotFull: feedback');
    assert(t.A.stunnedUntil === 0 && unroots(t.room, t.A.id).length === 0 && t.A.rooted === r && rootAwake(t.A, t.clock.now), 'rageNotFull: no stun, still rooted and awake');
  }

  // 6. Death: asleep; the respawn landing roots (spawn shield or not), VINE_WAKE_MS later awake.
  {
    const t = scriptedFfa(['vine', 'wand']);
    const [V, W] = t.ps as [PlayerState, PlayerState];
    assert(V.rooted !== null && W.rooted === null, 'ffa start: the vine player rooted');
    V.hp = 1;
    t.submit(W, t.room.islands[V.islandId]!.name);
    until(t.step, () => !V.alive, 'the kill');
    assert(V.rooted === null && unroots(t.room, V.id).join() === 'death', 'death: unroot');
    until(t.step, () => V.alive, 'the respawn');
    assert(V.rooted?.since === t.clock.now && t.clock.now < V.shieldUntil, 'respawn: rooted at once (under the spawn shield)');
    t.step(VINE_WAKE_MS);
    assert(rootAwake(V, t.clock.now), 'respawn: awake VINE_WAKE_MS later');
  }

  // 7. Vine ultimate cast on my own island: a seed on every island (mine included), every one `seed`, none `ult`; rage spent;
  //    the seed that hits B: 6 damage and no rage for anybody. (A shields first so its vines sleep through the flight.)
  {
    const t = scriptedDuel('vine', 'wand');
    t.submit(t.A, t.room.islands[t.A.islandId]!.name);
    const own = t.room.islands[t.A.islandId]!;
    const name = own.name;
    t.A.rage = RAGE_MAX;
    const n0 = t.ca.all('shot').length;
    t.submit(t.A, name.toUpperCase());
    const shots = t.ca.all('shot').slice(n0).map((m) => m.shot);
    assert(shots.length === t.room.islands.length && new Set(shots.map((s) => s.to)).size === shots.length && shots.some((s) => s.to === own.id), `vine self-cast: one seed per island, mine included (${shots.length})`);
    assert(shots.every((s) => s.seed && !s.ult && s.dmg === WEAPONS.vine.ult.power), 'vine self-cast: all `seed`, none `ult`, the ultimate\'s power each');
    assert(t.A.rage === 0 && own.name !== name && t.room.events.some((e) => e.type === 'selfUlt' && e.pid === t.A.id && e.island === own.id), 'vine self-cast: rage spent, renamed, selfUlt event');
    const hpB = t.B.hp;
    t.land();
    assert(t.cb.all('shotResult').some((r) => r.result === 'hit' && r.victimId === t.B.id), 'fixture: a seed hit B');
    assert(!t.room.events.some((e) => e.type === 'dot'), 'fixture: no vine bite yet');
    assert(hpB - t.B.hp === WEAPONS.vine.ult.power && t.B.rage === 0 && t.A.rage === 0, `vine self-cast: B −${WEAPONS.vine.ult.power}, no rage (A ${t.A.rage}, B ${t.B.rage})`);
    assert(t.room.islands.every((i) => i.vines.some((v) => v.by === t.A.id && v.layers === 1)), 'vine self-cast: every island +1 layer');
  }

  // 8. The ultimate at the enemy: the typed seed is an ordinary ultimate for its victim (RAGE_ULT_BLOCKED when blocked).
  {
    const t = scriptedDuel('vine', 'wand');
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const u = t.ca.all('shot').find((m) => m.shot.ult)!.shot;
    t.step(u.arriveAt - t.clock.now - 200);
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    until(t.step, () => t.cb.all('shotResult').some((r) => r.shotId === u.id), 'the ultimate seed');
    assert(t.cb.all('shotResult').find((r) => r.shotId === u.id)?.result === 'blocked' && t.B.rage > RAGE_ULT_BLOCKED - 0.5 && t.B.rage <= RAGE_ULT_BLOCKED, `blocked ultimate seed: B +${RAGE_ULT_BLOCKED} (${t.B.rage})`);
  }

  // 9. A scorch gives no rage (fire self-cast: B burns, rage stays 0).
  {
    const t = scriptedDuel('fire', 'wand');
    t.A.rage = RAGE_MAX;
    const hpB = t.B.hp;
    t.submit(t.A, t.room.islands[t.A.islandId]!.name.toUpperCase());
    t.step(2000);
    assert(t.B.hp < hpB && t.B.rage === 0, `scorch: B −${hpB - t.B.hp}, no rage (${t.B.rage})`);
  }
  console.log('v2.39 ok — root at start / landing / after shield, freeze, stun; asleep after teleport (interrupted too) and death; no bite rage; vine self-cast; scorch no rage');
});
