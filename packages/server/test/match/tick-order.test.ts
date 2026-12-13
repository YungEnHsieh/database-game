/** Same-tick order (docs/SPEC-tick-order.md §4). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FROST_STACK_FREEZE_MS, SHIELD_BREAK_INVULN_MS, TICK_MS, RAGE_DODGE, type PlayerState } from '@typewizard/shared';
import { scriptedDuel } from '../support/duel.js';

test('same-tick order', () => {
  type Duel = ReturnType<typeof scriptedDuel>;
  // T = the last tick; submits land between ticks (T + dt), the next tick is T + TICK_MS and handles everything due by then.
  const sub = (t: Duel, p: PlayerState, text: string, dt: number) => t.room.handleSubmit(p.id, text, 0, t.clock.now + dt);
  const nameOf = (t: Duel, p: PlayerState) => t.room.islands[p.islandId]!.name;
  const result = (t: Duel, id: number) => {
    const r = t.room.events.find((e) => e.type === 'shotResult' && e.shot === id);
    return r?.type === 'shotResult' ? r.result : undefined;
  };
  const tickT = (t: Duel) => t.clock.now - (t.room as unknown as { playStartedAt: number }).playStartedAt;
  /** A fires at B (T+1), B channels to an empty island X (T+5); then B lands at T+landDt and the bolt arrives at T+shotDt (at X with `intoX`). */
  const landVsShot = (intoX: boolean, landDt: number, shotDt: number) => {
    const t = scriptedDuel('wand', 'wand');
    const T = t.clock.now;
    const X = t.emptyIsland();
    sub(t, t.A, nameOf(t, t.B), 1);
    const sh = t.room.shots.at(-1)!;
    sub(t, t.B, X.name, 5);
    assert(sh.pid === t.A.id && t.B.teleportTo === X.id, 'tick-order fixture: A fired, B channels');
    t.B.teleportAt = T + landDt;
    sh.arriveAt = T + shotDt;
    if (intoX) sh.to = X.id;
    const hp = t.B.hp;
    const rage = t.B.rage;
    t.step(TICK_MS);
    assert(t.B.islandId === X.id && X.ownerId === t.B.id, 'tick-order: B landed');
    return { t, T, sh, hp, rage };
  };

  // 1. B lands at T+10, the bolt at B's old island arrives at T+20 (same tick): dodged, no damage, +RAGE_DODGE (took off after the shot).
  {
    const { t, T, sh, hp, rage } = landVsShot(false, 10, 20);
    assert(result(t, sh.id) === 'dodged' && t.B.hp === hp, `1. leaving first dodges (${result(t, sh.id)}, hp ${hp} → ${t.B.hp})`);
    assert(t.B.rage === rage + RAGE_DODGE, `1. reactive dodge rage (${rage} → ${t.B.rage})`);
    assert(t.cb.all('action').find((a) => a.kind === 'teleport' && a.pid === t.B.id)?.at === T + 10, '1. the landing broadcast carries its own time');
    const evs = t.room.events.filter((e) => (e.type === 'land' && e.pid === t.B.id) || (e.type === 'shotResult' && e.shot === sh.id));
    assert(evs.length === 2 && evs.every((e) => e.t === tickT(t)) && evs[0]!.type === 'land', '1. land then shotResult, both stamped with the tick time');
  }
  // 2. B lands on X at T+10, a bolt at X arrives at T+20: hit.
  {
    const { t, sh, hp } = landVsShot(true, 10, 20);
    assert(result(t, sh.id) === 'hit' && t.B.hp === hp - sh.dmg, `2. landing first gets hit (${result(t, sh.id)})`);
  }
  // 3. The bolt arrives at T+10, B raises the shield at T+30 (next tick T+50): hit.
  {
    const t = scriptedDuel('wand', 'wand');
    const T = t.clock.now;
    sub(t, t.A, nameOf(t, t.B), 1);
    const sh = t.room.shots.at(-1)!;
    sh.arriveAt = T + 10;
    const hp = t.B.hp;
    sub(t, t.B, nameOf(t, t.B), 30);
    assert(t.B.shieldUntil > T + TICK_MS, 'tick-order fixture: the shield is up at the tick');
    t.step(TICK_MS);
    assert(result(t, sh.id) === 'hit' && t.B.hp === hp - sh.dmg && !t.B.shieldBroken, `3. a shield raised after the arrival does not block (${result(t, sh.id)})`);
  }
  // 4. B's shield runs out at T+30, the bolt arrives at T+10: blocked; the invulnerability counts from the arrival.
  {
    const t = scriptedDuel('wand', 'wand');
    const T = t.clock.now;
    sub(t, t.B, nameOf(t, t.B), 1);
    sub(t, t.A, nameOf(t, t.B), 2);
    const sh = t.room.shots.at(-1)!;
    assert(sh.pid === t.A.id, 'tick-order fixture: A fired');
    sh.arriveAt = T + 10;
    t.B.shieldUntil = T + 30;
    const hp = t.B.hp;
    t.step(TICK_MS);
    assert(result(t, sh.id) === 'blocked' && t.B.hp === hp, `4. a shield still up at the arrival blocks (${result(t, sh.id)})`);
    assert(t.B.shieldUntil === T + 10 + SHIELD_BREAK_INVULN_MS, '4. invulnerability from the arrival');
  }
  // 5. A and B channel to the same island X; B lands first (T+10 vs T+30), then with equal landings the earlier submit (B at T+1).
  for (const [aFirst, aLand, bLand] of [
    [true, 30, 10],
    [false, 20, 20],
  ] as const) {
    const t = scriptedDuel('wand', 'wand');
    const T = t.clock.now;
    const X = t.emptyIsland();
    const aFrom = t.A.islandId;
    const [p1, p2] = aFirst ? [t.A, t.B] : [t.B, t.A];
    sub(t, p1, X.name, 1);
    sub(t, p2, X.name, 2); // X's new name (renamed by the first submit)
    assert(t.A.teleportTo === X.id && t.B.teleportTo === X.id, 'tick-order fixture: both channel to X');
    t.A.teleportAt = T + aLand;
    t.B.teleportAt = T + bLand;
    t.step(TICK_MS);
    assert(X.ownerId === t.B.id && t.B.islandId === X.id && t.A.islandId === aFrom, `5. B lands first (A ${aLand} / B ${bLand})`);
    assert(t.ca.all('action').some((a) => a.kind === 'teleportFail' && a.pid === t.A.id), '5. A gets teleportFail');
  }
  // 6. Same millisecond: the landing comes first — the one leaving dodges, the one arriving is hit.
  {
    const a = landVsShot(false, 20, 20);
    assert(result(a.t, a.sh.id) === 'dodged' && a.t.B.hp === a.hp, `6. same ms, leaving: dodged (${result(a.t, a.sh.id)})`);
    const b = landVsShot(true, 20, 20);
    assert(result(b.t, b.sh.id) === 'hit' && b.t.B.hp === b.hp - b.sh.dmg, `6. same ms, arriving: hit (${result(b.t, b.sh.id)})`);
  }
  // 7. A third frost stack at T+10 on B channeling to land at T+20: frozen from T+10, the channel is cancelled, no landing.
  {
    const t = scriptedDuel('frost', 'wand');
    const T = t.clock.now;
    t.B.frostStacks = 2;
    t.B.frostDecayAt = T + 60_000;
    const from = t.B.islandId;
    const X = t.emptyIsland();
    sub(t, t.A, nameOf(t, t.B), 1);
    const sh = t.room.shots.at(-1)!;
    sub(t, t.B, X.name, 2);
    assert(t.B.teleportTo === X.id, 'tick-order fixture: B channels');
    sh.arriveAt = T + 10;
    t.B.teleportAt = T + 20;
    t.step(TICK_MS);
    assert(result(t, sh.id) === 'hit' && t.B.frozenUntil === T + 10 + FROST_STACK_FREEZE_MS, '7. frozen from the arrival');
    assert(t.B.teleportTo === null && t.B.islandId === from && X.ownerId === null, '7. the channel is cancelled, B stays');
    assert(t.room.events.some((e) => e.type === 'teleportCancel' && e.pid === t.B.id) && !t.room.events.some((e) => e.type === 'land' && e.pid === t.B.id), '7. teleportCancel, no land');
  }
  // 8. B is killed at T+10 and was to land at T+20: no landing, X stays empty (the duel ends on the kill).
  {
    const t = scriptedDuel('wand', 'wand');
    const T = t.clock.now;
    const X = t.emptyIsland();
    sub(t, t.A, nameOf(t, t.B), 1);
    const sh = t.room.shots.at(-1)!;
    sub(t, t.B, X.name, 2);
    t.B.hp = 1;
    sh.arriveAt = T + 10;
    t.B.teleportAt = T + 20;
    t.step(TICK_MS);
    assert(!t.B.alive && X.ownerId === null && !t.room.events.some((e) => e.type === 'land' && e.pid === t.B.id), '8. the dead do not land');
    assert(t.room.phase === 'ended', '8. the kill ends the duel');
  }
  console.log('tick-order ok — landing before the bolt dodges (+rage), landing into it is hit, shield [from, until) at the arrival, first landing takes the island, same ms lands first, freeze cancels, the dead do not land');
});
