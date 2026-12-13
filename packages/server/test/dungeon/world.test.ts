/** docs/SPEC-pve-m1-slice.md §6.1 4, 8, 9 (on woods-1 as M2 made it): monsters never in a circle, waves, whole runs. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUNGEON, DUNGEON_VIEW, MONSTERS, STAGES, TICK_MS, dungeonFrame, inFrame, moveAt, spawnEdge, type DungeonWeaponId, type Side } from '@typewizard/shared';
import { SEED, seeded } from '../support/seed.js';
import { checkGeometry, clientMirror, nearestTarget, run, simAct, stageWith, wave, type Dg, type Run } from './support.js';

/** The wizard kept alive (the cheat), so the monsters pile up. */
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
const woods = STAGES['woods-1'];
const mosslings = woods.waves.reduce((n, w) => n + w.spawns.filter((s) => s.kind === 'mossling').length, 0);

test('§6.1 4: no monster body ever inside a circle; monsters standing at a circle keep their room; the client’s routes agree (whole runs, random seeds)', () => {
  let ticks = 0;
  let edge = 0;
  let outer = 0;
  let retargets = 0;
  for (let i = 0; i < 6; i++) {
    const rng = seeded(SEED + 50 + i);
    const r = run({ seed: SEED + i, check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    // half the runs stand still (they pile up round one circle), half teleport now and then (they turn round other circles)
    const hops = i % 2 === 1;
    let next = r.clock.now + 4000;
    const was = new Map<number, { x: number; y: number; walking: boolean }>();
    while (!r.room.ended && r.clock.now < r.room.playStartedAt + 90_000) {
      const prev = r.clock.now;
      r.tick();
      ticks++;
      heal(r);
      mirror.check(r.clock.now);
      for (const m of r.room.monsters) {
        if (m.state === 'windup') edge++;
        if (m.place && m.place.ring > 1 && m.state === 'stand') outer++;
        // a monster walking the same route all tick always gets somewhere (never stuck against a circle)
        const p = was.get(m.id);
        if (p?.walking && m.state === 'walk' && m.move.at <= prev && m.move.path.length > 1) {
          const moved = Math.hypot(m.x - p.x, m.y - p.y);
          assert(moved > m.def.speed * (TICK_MS / 1000) * 0.5, `monster ${m.id} walked only ${moved.toFixed(3)} in a tick at (${m.x.toFixed(1)}, ${m.y.toFixed(1)})`);
        }
        was.set(m.id, { x: m.x, y: m.y, walking: m.state === 'walk' });
      }
      if (hops && r.clock.now >= next && r.room.wizard.teleportTo === null) {
        next = r.clock.now + 2000 + rng() * 6000;
        const others = r.room.circles.filter((c) => c.id !== r.room.wizard.circleId);
        r.submit(others[Math.floor(rng() * others.length)]!.name);
        retargets++;
      }
    }
    // nothing typed for 90 s: waves 1–3 came on their limits (25, 55 s) and all 18 of them are out
    if (!hops) assert(r.room.monsters.length >= 18, `${r.room.monsters.length} out`);
  }
  assert(ticks > 6000, `${ticks} ticks checked`);
  assert(edge > 0 && outer > 0 && retargets > 10, `monsters struck from the edge (${edge}), waited on an outer ring (${outer}) and turned (${retargets})`);
});

test('§6.1 4: the outer rings — a place at the edge comes free, the nearest one further out moves in; outer ones never strike', () => {
  const r = run({ seed: SEED, check: checkGeometry, stage: stageWith([wave(14)]) });
  r.play();
  r.until(() => (heal(r), r.room.monsters.every((m) => m.state !== 'walk')), 45_000, 'all fourteen stand');
  const ring1 = r.room.monsters.filter((m) => m.place!.ring === 1);
  const ring2 = r.room.monsters.filter((m) => m.place!.ring === 2);
  assert.equal(ring1.length, 9, 'woods-1’s edge holds nine mosslings');
  assert.equal(ring2.length, 5);
  const struck = new Set(r.all('dgWindup').map((w) => w.monsterId));
  for (const m of ring2) assert(!struck.has(m.id), 'an outer one never winds up');
  // fell one at the edge: someone from the outer ring takes its place (a new route at once)
  const target = ring1[0]!;
  const freed = target.place!;
  const from = r.log.length;
  r.submit(target.name);
  r.until(() => (heal(r), !r.mon(target.id)), 3000, 'it is felled');
  r.tick();
  const mover = r.room.monsters.find((m) => m.place && m.place.ring === 1 && m.place.index === freed.index);
  assert(mover && ring2.includes(mover), 'an outer one moved in');
  const gone = r.log.findIndex((l, i) => i >= from && l.msg.t === 'dgGone');
  const moved = r.log.findIndex((l, i) => i > gone && l.msg.t === 'dgMove' && l.msg.monsterId === mover.id);
  assert(moved > gone && r.log[moved]!.at === r.log[gone]!.at, 'its dgMove right after the dgGone');
  r.until(() => (heal(r), r.all('dgWindup').some((w) => w.monsterId === mover.id)), 5000, 'and strikes from there');
});

test('§2.2: dgTick every TICK_SYNC_MS exactly — from the countdown to the end, counted in ticks; none after the end; [id, hp] only', () => {
  const sync = Math.max(1, Math.round(DUNGEON.TICK_SYNC_MS / TICK_MS)) * TICK_MS;
  const r = run({ seed: SEED });
  r.step(DUNGEON.COUNTDOWN_MS / 2);
  assert.equal(r.room.phase, 'countdown');
  assert(r.all('dgTick').length > 0, 'ticks during the countdown');
  r.play();
  // a minute and a half with monsters piling up (kept alive), then idle until the monsters win
  while (r.clock.now < r.room.playStartedAt + 90_000) {
    r.tick();
    heal(r);
  }
  while (!r.room.ended && r.clock.now < r.room.playStartedAt + 180_000) r.tick();
  assert(r.room.ended, 'the idle run ends');
  const ticks = r.all('dgTick');
  assert(ticks.length > 600, `${ticks.length} dgTicks`);
  for (let i = 1; i < ticks.length; i++) assert.equal(ticks[i]!.now - ticks[i - 1]!.now, sync, `gap ${i}`);
  // M2 §3.4: no positions — [id, hp] of every living monster
  const full = ticks.reduce((a, b) => (b.monsters.length > a.monsters.length ? b : a));
  assert(full.monsters.length > 10);
  for (const t of ticks) for (const e of t.monsters) assert.equal(e.length, 2, 'dgTick carries [id, hp]');
  const n = ticks.length;
  r.step(2000);
  assert.equal(r.all('dgTick').length, n, 'no dgTick after the end');
  // a timer that fires a millisecond early or late never skips a send (it counts ticks, not elapsed ms)
  const j = run({ seed: SEED });
  const every = sync / TICK_MS;
  for (let i = 1; i <= 400; i++) {
    j.clock.now += TICK_MS + (i % 2 ? -1 : 1);
    j.room.tick(j.clock.now);
    assert.equal(j.all('dgTick').length, Math.floor(i / every), `tick ${i}`);
  }
});

/**
 * Where every monster of a run entered, read off the room as it ticks: a wave's spawns enter on a tick, their route starting at the spawn point.
 */
function entries(r: Run, until: (out: ReadonlyMap<number, { from?: number }>) => boolean, ms: number) {
  const out = new Map<number, { id: number; kind: string; x: number; y: number; born: number; from?: number }>();
  r.until(() => {
    heal(r);
    for (const m of r.room.monsters) if (!out.has(m.id)) out.set(m.id, { id: m.id, kind: m.kind, ...moveAt(m.move, m.born), born: m.born, ...(m.from !== undefined ? { from: m.from } : {}) });
    return until(out);
  }, ms, 'the monsters enter');
  return out;
}

test('vision §3 / full view §3: monsters enter on the side’s spawn line — 40 + their radius outside the frame, between SPAWN_SPREAD before the circles and SPAWN_SPREAD after; ≥ SPAWN_MIN_DIST from my circle; each told of (dgSpawn) on that tick (whole woods-1, random seeds)', () => {
  const sides = woods.waves.flatMap((w) => w.spawns.map((s) => s.side));
  for (let i = 0; i < 3; i++) {
    const r = run({ seed: SEED + i });
    r.play();
    // until the last wave's last spawn is in — the stumpback and, 8 and 14 s after it, the wave's own two mosslings
    // (docs/SPEC-pve-view-35.md §3); the mosslings the stumpback summons meanwhile are not on a spawn line: left out
    const own = (out: ReadonlyMap<number, { from?: number }>) => [...out.values()].filter((e) => e.from === undefined).length;
    const all = [...entries(r, (out) => r.room.wave === woods.waves.length - 1 && own(out) >= sides.length, 300_000).values()];
    const got = all.filter((e) => e.from === undefined);
    assert.equal(got.length, sides.length, 'every wave’s own spawn');
    assert.deepEqual(got.slice(-3).map((e) => e.kind), ['stump', 'mossling', 'mossling'], 'the boss wave: the stumpback, then its wave’s two mosslings');
    assert(all.length > got.length, 'fixture: the stumpback summoned meanwhile (its first 4 s after it entered)');
    const f = dungeonFrame(woods.circles);
    const told = new Map(r.log.flatMap((l) => (l.msg.t === 'dgSpawn' ? [[l.msg.monster.id, l] as const] : [])));
    const wiz = r.circle();
    const points = new Set<string>();
    for (const [k, e] of got.entries()) {
      const side = sides[k]! as Side;
      const radius = MONSTERS[e.kind as 'mossling'].radius;
      const [a, b] = spawnEdge(woods.circles, side, radius);
      const out = DUNGEON_VIEW.SPAWN_OUT + radius;
      const on = { top: Math.abs(e.y - (f.y0 - out)), bottom: Math.abs(e.y - (f.y1 + out)), left: Math.abs(e.x - (f.x0 - out)), right: Math.abs(e.x - (f.x1 + out)) }[side];
      assert(on < 1e-6, `spawn ${k} (${e.kind}, ${side}) at (${e.x.toFixed(1)}, ${e.y.toFixed(1)}): ${on} off the line`);
      assert(e.x >= a.x - 1e-6 && e.x <= b.x + 1e-6 && e.y >= a.y - 1e-6 && e.y <= b.y + 1e-6, `spawn ${k}: within the line's ends`);
      assert(e.x >= 0 && e.x <= woods.field.w && e.y >= 0 && e.y <= woods.field.h, 'on the field');
      assert(Math.hypot(e.x - wiz.x, e.y - wiz.y) >= DUNGEON.SPAWN_MIN_DIST - 1e-6, 'far enough from my circle');
      assert(!inFrame(f, e), 'outside the frame');
      // docs/SPEC-pve-full-view.md §4: told of as it entered, there
      const sp = told.get(e.id)!;
      assert.equal(sp.at, e.born, `spawn ${k}: its dgSpawn on the tick it entered`);
      assert.deepEqual([(sp.msg as Dg<'dgSpawn'>).monster.x, (sp.msg as Dg<'dgSpawn'>).monster.y], [Math.round(e.x * 10) / 10, Math.round(e.y * 10) / 10]);
      points.add(`${side}:${e.x.toFixed(1)},${e.y.toFixed(1)}`);
    }
    assert(points.size > sides.length / 2, 'random points of the lines');
  }
});

test('§6.1 8: a wave cleared starts the next at once; every wave cleared heals HEAL_PER_WAVE of the cap (never past it), the boss wave too', () => {
  // (wave 0's limit stretched to a minute: since docs/SPEC-pve-vision.md the mosslings walk in from far outside the frame
  // and the blows below land 15–26 s in — with a few seeds wave 0 was cleared past its 25 s, the next wave having started
  // on its limit, not at once)
  const stage = { ...woods, waves: [{ ...woods.waves[0]!, limitMs: 60_000 }, ...woods.waves.slice(1)] };
  const r = run({ seed: SEED, stage });
  const w = r.room.wizard;
  r.play();
  // wave 0: let them strike a while, then clear it
  r.until(() => w.hp <= w.hpMax - 100, 30_000, 'some blows land');
  r.until(() => (simAct(r), r.all('dgWaveCleared').length > 0), 20_000, 'wave 0 is cleared');
  const i = r.log.findIndex((l) => l.msg.t === 'dgWaveCleared');
  const cleared = r.log[i]!;
  const c0 = cleared.msg as { wave: number; heal: number; hp: number };
  const strikesBefore = r.log.slice(0, i).filter((l) => l.msg.t === 'dgStrike').reduce((n, l) => n + (l.msg as { dmg: number }).dmg, 0);
  assert.equal(c0.wave, 0);
  assert.equal(c0.heal, Math.min(Math.round(w.hpMax * DUNGEON.HEAL_PER_WAVE), strikesBefore), 'never past the cap');
  assert.equal(c0.hp, w.hpMax - strikesBefore + c0.heal);
  const next = r.log[i + 1]!;
  assert.equal(next.msg.t, 'dgWave', 'the next wave right after');
  assert.equal((next.msg as { wave: number }).wave, 1);
  assert.equal(next.at, cleared.at);
  assert(next.at < r.room.playStartedAt + stage.waves[0]!.limitMs, 'before its limit');
  // it starts the moment the last one left (that bolt's arrival, resolved on this tick)
  const startedAt = (next.msg as { waveEndsAt: number }).waveEndsAt - woods.waves[1]!.limitMs;
  assert(startedAt <= cleared.at && startedAt > cleared.at - TICK_MS, 'wave 1 started when wave 0 was cleared');
  // the rest at full HP: the heal is capped
  r.room.set(w.hpMax, undefined, r.clock.now);
  r.until(() => (simAct(r), r.room.ended), 120_000, 'the run ends');
  for (const c of r.all('dgWaveCleared').slice(1)) {
    const before = c.hp - c.heal;
    assert.equal(c.heal, Math.min(Math.round(w.hpMax * DUNGEON.HEAL_PER_WAVE), w.hpMax - before), 'never past the cap');
    assert(c.hp <= w.hpMax);
  }
  assert.equal(r.room.phase, 'cleared');
  assert.deepEqual(r.all('dgWaveCleared').map((c) => c.wave), [0, 1, 2, 3, 4], 'the boss wave heals too');
});

test('§6.1 8: an older wave cleared after the next has started still heals', () => {
  const r = run({ seed: SEED });
  r.play();
  // nothing typed for 25 s: wave 1 starts on its limit with wave 0 still out; then clear everything
  while (r.all('dgWave').length < 2) {
    r.tick();
    heal(r);
  }
  r.room.set(1000, undefined, r.clock.now);
  const w = r.room.wizard;
  r.until(() => {
    const t = r.room.monsters.filter((m) => m.name && m.wave === 0)[0] ?? nearestTarget(r);
    if (t && w.teleportTo === null) r.submit(t.name);
    return r.all('dgWaveCleared').length > 0;
  }, 30_000, 'a wave is cleared');
  const c = r.all('dgWaveCleared')[0]!;
  assert.equal(c.wave, 0);
  assert(c.heal > 0);
  assert.equal(r.room.wave, 1, 'wave 0 cleared late starts nothing');
});

/** Ticks a whole run with `act` before every tick; returns the end. */
function whole(weapon: DungeonWeaponId, seed: number, act: (r: Run) => void) {
  const r = run({ seed, weapon, check: checkGeometry });
  r.play();
  while (!r.room.ended && r.clock.now < r.room.playStartedAt + 400_000) {
    act(r);
    r.tick();
  }
  return { r, end: r.last('dgEnd') };
}

test('§6.1 9: a player who never types fails; one who at once types the nearest monster’s name (and then the inscription) clears (wand and fire)', () => {
  for (const weapon of ['wand', 'fire'] as const) {
    for (let i = 0; i < 3; i++) {
      const idle = whole(weapon, SEED + i, () => {});
      assert(idle.end, `${weapon}: the idle run ends`);
      assert.equal(idle.end.result, 'failed');
      assert.equal(idle.r.room.phase, 'failed');
      assert.equal(idle.r.room.wizard.hp, 0);
      assert.equal(idle.end.dmgTaken, idle.r.room.wizard.hpMax + idle.r.all('dgWaveCleared').reduce((n, c) => n + c.heal, 0));
      assert.equal(idle.end.submits, 0);
      assert.equal(idle.end.chars, 0);
      const ph = idle.r.log.findIndex((l) => l.msg.t === 'dgPhase' && l.msg.phase === 'failed');
      assert.equal(idle.r.log[ph + 1]!.msg.t, 'dgEnd', 'dgEnd right after dgPhase');
      const failedAt = idle.r.log[ph]!.at;
      // dgEnd.ms is the moment of the blow rounded to whole ms; the log's `at` is the tick that resolved it, up to one tick
      // later. A blow a hair after a tick (a computed arrival time) rounds to exactly one tick before: both ends included.
      const failedSpan = Math.round(failedAt - idle.r.room.playStartedAt);
      assert(idle.end.ms <= failedSpan && idle.end.ms >= failedSpan - TICK_MS, 'failed: ms runs to HP 0');
      const n = idle.r.log.length;
      idle.r.step(5000);
      assert.equal(idle.r.log.length, n, 'after the end the run stands still');

      const sim = whole(weapon, SEED + i, simAct);
      assert(sim.end, `${weapon}: the sim run ends`);
      assert.equal(sim.end.result, 'cleared');
      assert.equal(sim.end.wave, woods.waves.length - 1);
      assert.equal(sim.end.misses, 0);
      const bolts = sim.r.all('dgBolt');
      assert.equal(sim.end.submits, bolts.length, 'one submit per bolt');
      assert.equal(sim.end.chars, bolts.reduce((n, b) => n + b.bolt.word.length, 0), 'chars: the letters of the bolts');
      const summoned = sim.r.room.summonedCount;
      assert.equal(sim.r.all('dgGone').length, mosslings + 1 + summoned, 'every mossling, the stumpback and the ones it summoned');
      assert.equal(sim.r.all('dgSpawn').length, mosslings + 1 + summoned, 'every one of them told of (as it entered)');
      const insc = sim.r.log.find((l) => l.msg.t === 'dgPhase' && l.msg.phase === 'inscription')!;
      const clearSpan = Math.round(insc.at - sim.r.room.playStartedAt);
      assert(sim.end.ms <= clearSpan && sim.end.ms >= clearSpan - TICK_MS, 'ms: from the first wave to the last monster leaving');
      assert.equal(sim.r.all('dgInscribe').length, woods.inscription.length);
    }
  }
  assert.equal(MONSTERS.mossling.hp <= 110, true, 'one bolt of either staff fells a mossling (the sim relies on it)');
});
