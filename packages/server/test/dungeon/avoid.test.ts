/**
 * docs/SPEC-pve-avoid.md §3: monsters keep out of each other's way, first step — spawn points spaced from the monsters
 * out, routes round monsters standing in the open (soft obstacles: ignored where they cannot be gone round), one round
 * of re-routes when one stops there, nobody ever stuck, and what it costs. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  DUNGEON,
  MONSTERS,
  RAGE_MAX,
  STAGES,
  TELEPORT_DELAY_MS,
  TICK_MS,
  moveAt,
  moveEnd,
  spawnEdge,
  type DungeonWeaponId,
  type MonsterKind,
  type Side,
  type SpawnDef,
  type StageDef,
} from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { discsFor, routeAround, segDist, type Disc, type Pt } from '../../src/dungeon/geometry.js';
import { SEED, seeded } from '../support/seed.js';
import { checkGeometry, clientMirror, run, stageWith, steered, type Dg, type Run } from './support.js';

const woods = STAGES['woods-1'];
const sides: Side[] = ['top', 'right', 'bottom', 'left'];
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
const only = (spawns: SpawnDef[]) => stageWith([{ spawns, limitMs: 0 }]);
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
/** The ultimate at `name` (rage filled by the cheat first). */
function ult(r: Run, name: string): void {
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(name.toUpperCase());
}
/** The least distance from `p` to the polyline `path`. */
function pathDist(path: [number, number][], p: Pt): number {
  if (path.length === 1) return Math.hypot(path[0]![0] - p.x, path[0]![1] - p.y);
  let d = Infinity;
  for (let i = 1; i < path.length; i++) d = Math.min(d, segDist({ x: path[i - 1]![0], y: path[i - 1]![1] }, { x: path[i]![0], y: path[i]![1] }, p));
  return d;
}
/** No segment of `path` cuts into a hard disc (touching its rim is fine). */
function clearOfCircles(path: [number, number][], hard: readonly Disc[]): boolean {
  return hard.every((h) => pathDist(path, h) >= h.r - 1e-6);
}

test('§3 1: a monster entering from a side’s spawn line keeps rA + rB + 16 from every monster out — unless no point of that line does', () => {
  let spawns = 0;
  let crowded = 0;
  for (let i = 0; i < 12; i++) {
    const rng = seeded(SEED + 900 + i);
    // bursts: many at once from one side, both sizes
    const list: SpawnDef[] = [];
    for (let b = 0; b < 4; b++) {
      const at = Math.floor(rng() * 8000);
      const side = sides[Math.floor(rng() * 4)]!;
      const n = 4 + Math.floor(rng() * 12);
      for (let k = 0; k < n; k++) list.push({ atMs: at, kind: k % 7 === 3 ? 'stump' : 'mossling', side });
    }
    list.sort((a, b) => a.atMs - b.atMs);
    const r = run({ seed: SEED + i, stage: only(list) });
    r.play();
    // (read off the room)
    const known = new Set<number>();
    let k = 0;
    while (r.clock.now < r.room.playStartedAt + 12_000 && !r.room.ended) {
      r.tick();
      heal(r);
      for (const m of r.room.monsters) {
        if (known.has(m.id) || m.from !== undefined) continue;
        known.add(m.id);
        // the wave's spawns enter in their order
        const { side } = list[k++]!;
        spawns++;
        const at = m.born;
        const p = moveAt(m.move, at);
        const r0 = m.def.radius;
        // the monsters out then: those that entered before it (positions at that moment)
        const before = r.room.monsters.filter((o) => o.id < m.id).map((o) => ({ ...moveAt(o.move, at), r: o.def.radius }));
        const ok = (q: Pt) => before.every((o) => Math.hypot(q.x - o.x, q.y - o.y) >= o.r + r0 + DUNGEON.MONSTER_SPACE - 1e-6);
        if (ok(p)) continue;
        // too near: then no point of that side's spawn line meeting M2 §2.2 is far enough from all of them
        crowded++;
        const wiz = r.circle();
        const discs = discsFor(r.room.stage.circles, r0);
        const [e0, e1] = spawnEdge(r.room.stage.circles, side, r0);
        const len = Math.hypot(e1.x - e0.x, e1.y - e0.y);
        for (let s = 0; s <= len; s += 1) {
          const q = { x: e0.x + ((e1.x - e0.x) * s) / len, y: e0.y + ((e1.y - e0.y) * s) / len };
          const legal = Math.hypot(q.x - wiz.x, q.y - wiz.y) >= DUNGEON.SPAWN_MIN_DIST && discs.every((d) => Math.hypot(q.x - d.x, q.y - d.y) >= d.r);
          assert(!legal || !ok(q), `monster ${m.id} entered at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) too near another, yet (${q.x.toFixed(1)}, ${q.y.toFixed(1)}) was free`);
        }
      }
    }
  }
  assert(spawns > 200, `${spawns} spawns checked (${crowded} on a crowded edge)`);
});

/**
 * A narrow test field (800 × 1260) with one circle near the bottom: monsters entering at the middle of the top spawn line
 * (`LANE_TOP`: above the one circle's frame) walk straight down, one behind the other (the steered rng puts both spawn
 * points there).
 */
const lane: StageDef = {
  ...woods,
  field: { w: 800, h: 1260 },
  circles: [{ x: 400, y: 1000 }],
  start: 0,
  waves: [{ spawns: [{ atMs: 0, kind: 'mossling', side: 'top' }, { atMs: 1500, kind: 'mossling', side: 'top' }], limitMs: 0 }],
  bossWave: 0,
};
const LANE_TOP = spawnEdge(lane.circles, 'top', MONSTERS.mossling.radius)[0].y;

test('§3 2: one stops in the middle of another’s straight way — the other’s new route keeps the two radii from it (± 1), to the same end; dgStatus → its dgMove → the other’s dgMove', () => {
  for (const w of ['frost', 'thunder'] as const) {
    const st = steered(SEED);
    const r = run({ seed: SEED, rng: st.rng, weapon: w, stage: lane, check: checkGeometry });
    const mirror = clientMirror(r);
    st.next.push(0.5);
    r.play();
    r.spawned(1);
    const a = tough(r.room.monsters[0]!);
    assert.deepEqual(a.move.path[0], [400, LANE_TOP], 'fixture: the first enters at the middle of the top spawn line');
    r.until(() => r.clock.now + TICK_MS >= r.room.playStartedAt + 1500, 2000, 'the second is due');
    st.next.push(0.5);
    r.spawned(2);
    const b = tough(r.room.monsters[1]!);
    assert.deepEqual(b.move.path[0], [400, LANE_TOP], 'fixture: the second enters there too');
    const end = b.move.path.at(-1)!;
    // the control lands when the second is well behind the first (thunder: 2 s after the cast)
    const lead = w === 'frost' ? 1300 : 2000;
    r.until(() => r.clock.now + lead >= r.room.playStartedAt + 2900, 3000, 'the moment to fire');
    const from = r.log.length;
    ult(r, a.name);
    r.until(() => (mirror.check(r.clock.now), a.state === 'held'), 3000, 'the first stops');
    const stop = r.all('dgStatus', from)[0]!;
    const s = moveAt(a.move, stop.at);
    const i = r.log.findIndex((l) => l.msg === stop);
    assert.deepEqual(r.log.slice(i, i + 3).map((l) => [l.msg.t, 'monsterId' in l.msg ? l.msg.monsterId : -1]), [
      ['dgStatus', a.id],
      ['dgMove', a.id],
      ['dgMove', b.id],
    ]);
    const mv = (r.log[i + 2]!.msg as Dg<'dgMove'>).move;
    assert.equal(mv.at, stop.at);
    const need = a.def.radius + b.def.radius;
    assert(pathDist(mv.path, s) >= need - 1, `${w}: the new route comes ${pathDist(mv.path, s).toFixed(2)} from it (need ${need})`);
    assert.deepEqual(mv.path.at(-1), end, 'the same end');
    assert(clearOfCircles(mv.path, discsFor(lane.circles, b.def.radius)));
    // it walks past while the first stands
    r.until(() => (mirror.check(r.clock.now), b.state !== 'walk'), 45_000, 'the second arrives');
  }
});

test('§3 4: soft obstacles — the start inside one, one against a circle, two overlapping: a route is found every time, to the end, never into a circle; one in the way is gone round', () => {
  const rad = MONSTERS.mossling.radius;
  const hard = discsFor(woods.circles, rad);
  const field = woods.field;
  const R = 2 * rad;
  const soft = (id: number, x: number, y: number, r = R): Disc => ({ id: 1_000_000 + id, x, y, r });
  const ends = (path: [number, number][], from: Pt, to: Pt) => {
    assert.deepEqual(path[0], [from.x, from.y]);
    assert.deepEqual(path.at(-1), [to.x, to.y]);
    assert(clearOfCircles(path, hard), 'never into a circle');
  };
  // in the way: gone round
  const from = { x: 800, y: 60 };
  const to = { x: 800, y: 600 };
  const mid = soft(1, 805, 330);
  let p = routeAround(from, to, hard, [mid], field);
  ends(p, from, to);
  assert(pathDist(p, mid) >= mid.r - 1, 'round it');
  // the start inside it: ignored
  p = routeAround({ x: 805, y: 340 }, to, hard, [mid], field);
  ends(p, { x: 805, y: 340 }, to);
  assert.equal(p.length, 2, 'straight on (ignored)');
  // the end inside it: ignored
  p = routeAround(from, { x: 800, y: 320 }, hard, [mid], field);
  ends(p, from, { x: 800, y: 320 });
  // against a circle (touching, and overlapping): ignored, the route still goes round the circle
  const c = woods.circles[0]!;
  const hr = DUNGEON.CIRCLE_R + rad;
  for (const gap of [0, -10]) {
    const s = soft(2, c.x + hr + R + gap, c.y);
    const a = { x: c.x + hr + R + 120, y: c.y - 200 };
    const b = { x: c.x - hr - 60, y: c.y + 10 };
    p = routeAround(a, b, hard, [s], field);
    ends(p, a, b);
  }
  // two overlapping, both in the way: a route, round the nearer one
  const s1 = soft(3, 802, 260);
  const s2 = soft(4, 798, 300);
  p = routeAround(from, to, hard, [s2, s1], field);
  ends(p, from, to);
  assert(pathDist(p, s1) >= s1.r - 1, 'round the one met first');
  // against the field's edge: ignored (its arcs could leave the field)
  const e = soft(5, 30, 600);
  p = routeAround({ x: 30, y: 400 }, { x: 30, y: 800 }, hard, [e], field);
  ends(p, { x: 30, y: 400 }, { x: 30, y: 800 });
  for (const [x, y] of p) assert(x >= 0 && x <= field.w && y >= 0 && y <= field.h);
});

/** A random player: shots, ultimates (often at once with frost: freezes in a row), teleports now and then. */
function randomPlay(r: Run, rng: () => number, next: { shot: number; hop: number }): void {
  const w = r.room.wizard;
  if (w.teleportTo !== null) return;
  if (r.clock.now >= next.hop) {
    next.hop = r.clock.now + 2000 + rng() * 6000;
    const others = r.room.circles.filter((c) => c.id !== w.circleId);
    return r.submit(others[Math.floor(rng() * others.length)]!.name);
  }
  if (r.clock.now < next.shot) return;
  next.shot = r.clock.now + 100 + rng() * 600;
  const ts = r.room.monsters.filter((m) => m.name);
  if (!ts.length) return;
  const t = ts[Math.floor(rng() * ts.length)]!;
  if (rng() < 0.25) return ult(r, t.name);
  r.submit(t.name);
}

/** A random stage: mosslings and a stumpback or two (summons) over 15 s from random sides. */
function randomStage(rng: () => number): StageDef {
  const list: SpawnDef[] = [];
  const n = 10 + Math.floor(rng() * 14);
  for (let k = 0; k < n; k++) list.push({ atMs: Math.floor(rng() * 15_000), kind: (k < 1 + (n % 2) ? 'stump' : 'mossling') as MonsterKind, side: sides[Math.floor(rng() * 4)]! });
  list.sort((a, b) => a.atMs - b.atMs);
  return only(list);
}

test('§3 3 / 5 / 6: thousands of random runs (frost freezing again and again, thunder, summons, teleports) — no monster stuck 5 s, at most one dgMove per monster when one stops, routes as the client sees them', () => {
  const RUNS = 2000;
  const STUCK_MS = 5000;
  let stops = 0;
  let rerouted = 0;
  let longest = 0;
  for (let i = 0; i < RUNS; i++) {
    const rng = seeded(SEED + 5000 + i);
    const weapon: DungeonWeaponId = (['frost', 'frost', 'thunder', 'wand'] as const)[i % 4]!;
    const r = run({ seed: SEED + i, weapon, stage: randomStage(rng) });
    const mirror = i < 40 ? clientMirror(r) : null;
    r.play();
    const next = { shot: r.clock.now + 300, hop: r.clock.now + 2000 + rng() * 6000 };
    const idle = new Map<number, number>();
    const seen = new Set<number>();
    let read = r.log.length;
    while (!r.room.ended && r.room.phase === 'playing' && r.clock.now < r.room.playStartedAt + 40_000) {
      r.tick();
      heal(r);
      const now = r.clock.now;
      if (mirror) (checkGeometry(r.room), mirror.check(now));
      for (const m of r.room.monsters) {
        // make them last: freezes and stuns in a row, many standing in the open
        if (!seen.has(m.id)) (seen.add(m.id), (m.hp = m.hpMax = m.def.hp * 6));
        const ok =
          (m.state === 'walk' && moveEnd(m.move) > now) ||
          m.state === 'held' ||
          m.state === 'windup' ||
          m.state === 'summon' ||
          (m.state !== 'walk' && !!m.place && Math.hypot(moveAt(m.move, now).x - m.place.x, moveAt(m.move, now).y - m.place.y) < 1e-6);
        if (ok) idle.delete(m.id);
        else {
          const since = idle.get(m.id) ?? now;
          idle.set(m.id, since);
          longest = Math.max(longest, now - since);
          assert(now - since < STUCK_MS, `run ${i} (${weapon}): monster ${m.id} (${m.kind}, ${m.state}) neither walking, at its place, held nor attacking for ${now - since} ms`);
        }
      }
      // §3 5: a monster stopping in the open (its dgStatus, then its one-point dgMove): the re-routes right after it (other
      // monsters' routes from that moment) — one round, at most one per monster
      for (; read < r.log.length; read++) {
        const { msg } = r.log[read]!;
        const own = r.log[read + 1]?.msg;
        if (msg.t !== 'dgStatus' || own?.t !== 'dgMove' || own.monsterId !== msg.monsterId || own.move.path.length !== 1 || own.move.at !== msg.at) continue;
        stops++;
        const ids: number[] = [];
        for (let k = read + 2; k < r.log.length; k++) {
          const x = r.log[k]!.msg;
          // (a one-point route is a stop of its own — e.g. a re-routed stumpback starting a summon at that moment)
          if (x.t !== 'dgMove' || x.move.at !== msg.at || x.move.path.length === 1) break;
          ids.push(x.monsterId);
        }
        rerouted += ids.length;
        assert(!ids.includes(msg.monsterId), `run ${i}: the stopped one re-routed`);
        assert.equal(new Set(ids).size, ids.length, `run ${i}: a monster re-routed twice at one stop`);
        assert(ids.length + 1 <= r.room.monsters.length + 1, `run ${i}: ${ids.length + 1} dgMoves at one stop, ${r.room.monsters.length} monsters`);
      }
      randomPlay(r, rng, next);
    }
  }
  console.log(`# §3 3 / 5: ${RUNS} runs, ${stops} stops in the open (${rerouted} monsters re-routed); the longest stretch neither walking, placed, held nor attacking: ${longest} ms`);
  assert(stops > 1000 && rerouted > 100, `${stops} stops, ${rerouted} re-routes`);
});

test('§3 7: 40 or more monsters re-routed at one landing (3 frozen in the open as obstacles) — the landing’s handling is timed (≤ 5 ms on the dev box; fails past 20 ms, median of 8)', () => {
  const list: SpawnDef[] = [];
  for (let k = 0; k < 52; k++) list.push({ atMs: Math.floor(k / 4) * 150, kind: 'mossling', side: sides[k % 4]! });
  const r = run({ seed: SEED, weapon: 'frost', stage: only(list) });
  r.play();
  r.spawned(52);
  r.room.monsters.forEach(tough);
  const times: number[] = [];
  for (let round = 0; round < 10; round++) {
    // three of them frozen on their way (the soft obstacles)
    const walking = r.room.monsters.filter((m) => m.state === 'walk' && moveEnd(m.move) > r.clock.now + 3000);
    for (const m of walking.slice(0, 3)) ult(r, m.name);
    r.until(() => (heal(r), r.room.monsters.filter((m) => m.state === 'held').length >= 3), 3000, 'three frozen');
    const away = r.room.circles.find((c) => c.id !== r.room.wizard.circleId && c.id !== (round % 2 ? 0 : 1))!;
    r.submit(away.name);
    const landAt = r.room.wizard.teleportAt;
    r.until(() => (heal(r), r.clock.now + TICK_MS >= landAt), TELEPORT_DELAY_MS + TICK_MS, 'just before the landing');
    const from = r.log.length;
    const t0 = performance.now();
    r.tick();
    times.push(performance.now() - t0);
    // (counted in the room)
    const turned = r.room.monsters.filter((m) => m.move.at === landAt).length;
    assert(turned >= 40, `${turned} monsters turned at the landing`);
    heal(r);
    r.step(2500);
  }
  // the first two landings warm the code up; the rest are timed (the median: one landing may meet the garbage collector)
  const timed = times.slice(2).sort((a, b) => a - b);
  const median = timed[Math.floor(timed.length / 2)]!;
  console.log(`# §3 7: a landing re-routing 40+ monsters: median ${median.toFixed(2)} ms (${timed.map((t) => t.toFixed(2)).join(', ')}; warm-up ${times[0]!.toFixed(2)}, ${times[1]!.toFixed(2)})`);
  assert(median < 20, `a landing took ${median.toFixed(2)} ms`);
});
