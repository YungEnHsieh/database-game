/**
 * docs/SPEC-pve-stage2.md §1–§4 and its appendix 附錄：合約: the shared data of stage 2 (the sporebloom, the greathorn,
 * woods-2's circles and five waves, its reward, its chapter node) and the pure helpers the server and the client's fake
 * room both use (`inRange`, `circlesInRange`, `cutAtRange`, `chargeLine`, `chargeStrikeAt`, `stanceAt`). Run with: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAPTERS,
  DUNGEON,
  MONSTERS,
  STAGES,
  chapterNodeState,
  chargeLine,
  chargeStrikeAt,
  circlesInRange,
  cutAtRange,
  moveAt,
  moveEnd,
  dungeonReward,
  inRange,
  stageOpen,
  stanceAt,
  xpSplit,
  type MonsterKind,
  type Side,
} from '@typewizard/shared';
import { SEED, seeded } from '../support/seed.js';

const S2 = STAGES['woods-2'];
/**
 * woods-2's ground and circles before docs/SPEC-pve-vision.md moved them (1600 × 1260, the circles 760 higher and 800
 * further left, the same relative places): the shared geometry below is pure, and its field-edge cases need a field whose
 * edge a 900-long line reaches.
 */
const OLD = {
  field: { w: 1600, h: 1260 },
  circles: [
    { x: 400, y: 340 },
    { x: 1200, y: 340 },
    { x: 400, y: 940 },
    { x: 1200, y: 940 },
  ],
};

test('§1.1 / §1.2 the sporebloom and the greathorn: the spec’s numbers (the greathorn’s HP 1500: docs/SPEC-pve-view-35.md §3), no melee; stage 1’s monsters unchanged', () => {
  const { bloom, stag, mossling, stump } = MONSTERS;
  assert.deepEqual(
    { hp: bloom.hp, speed: bloom.speed, radius: bloom.radius, nameLen: bloom.nameLen, shot: bloom.shot },
    { hp: 200, speed: 45, radius: 22, nameLen: [4, 5], shot: { range: 500, dmg: 90, telegraphMs: 2000, cooldownMs: 5000, firstMs: 1500, uprootMs: 1000 } },
  );
  assert.deepEqual(
    { hp: stag.hp, speed: stag.speed, radius: stag.radius, nameLen: stag.nameLen, charge: stag.charge },
    { hp: 1500, speed: 50, radius: 40, nameLen: [4, 5], charge: { length: 900, trigger: 750, dmg: 250, telegraphMs: 2000, speed: 1500, windedMs: 2500 } },
  );
  for (const d of [bloom, stag]) {
    assert.equal(d.melee, undefined, `${d.kind}: no melee`);
    assert.equal(d.summon, undefined);
  }
  assert.equal(bloom.charge, undefined);
  assert.equal(stag.shot, undefined);
  // §1.2: it always overshoots — and the overshoot alone already clears the marked circle
  const c = stag.charge!;
  assert.ok(c.trigger < c.length);
  assert.ok(c.length - c.trigger >= DUNGEON.CIRCLE_R + stag.radius, 'the end is out of the marked circle');
  // 900 at 1500 a second: 0.6 s
  assert.equal((c.length / c.speed) * 1000, 600);
  // §1.3: stage 1's monsters are as they were
  assert.deepEqual(mossling.melee, { dmg: 60, windupMs: 600, restMs: 1200 });
  assert.deepEqual(stump.melee, { dmg: 200, windupMs: 1200, restMs: 1800 });
  for (const d of [mossling, stump]) {
    assert.equal(d.shot, undefined);
    assert.equal(d.charge, undefined);
  }
  for (const k of Object.keys(MONSTERS) as MonsterKind[]) assert.equal(MONSTERS[k].kind, k);
});

test('§3 woods-2 (docs/SPEC-pve-vision.md §3): 3200 × 2800, four circles in a rectangle (800 / 600 / 1000 apart) in its middle, start bottom-left; §7 inscription', () => {
  assert.equal(S2.id, 'woods-2');
  assert.deepEqual(S2.field, { w: 3200, h: 2800 });
  assert.deepEqual(S2.circles, [
    { x: 1200, y: 1100 },
    { x: 2000, y: 1100 },
    { x: 1200, y: 1700 },
    { x: 2000, y: 1700 },
  ]);
  const d = (a: number, b: number) => Math.hypot(S2.circles[a]!.x - S2.circles[b]!.x, S2.circles[a]!.y - S2.circles[b]!.y);
  assert.deepEqual([d(0, 1), d(0, 2), d(0, 3), d(1, 2)], [800, 600, 1000, 1000]);
  assert.equal(S2.start, 2);
  assert.deepEqual(S2.circleNameLen, [4, 5]);
  assert.deepEqual(S2.inscription, ['let', 'the', 'pale', 'spores', 'sleep', 'beneath', 'stone']);
  for (const w of S2.inscription) assert.match(w, /^[a-z]+$/);
  assert.equal(S2.inscription.length, 7);
});

test('§2 woods-2: five waves exactly as the table (times, kinds, sides, limits; docs/SPEC-pve-vision.md §7: no stumpback in the boss wave; docs/SPEC-pve-view-35.md §3: waves 3 and 4 have their second and third bloom back); 23 mosslings, 10 blooms, 1 stumpback, 1 greathorn', () => {
  type Row = [number, MonsterKind, Side];
  const w = (atMs: number, side: Side): Row => [atMs, 'mossling', side];
  const f = (atMs: number, side: Side): Row => [atMs, 'bloom', side];
  const want: Row[][] = [
    [w(0, 'left'), w(500, 'left'), f(1000, 'top'), w(4000, 'left'), w(5500, 'left'), w(7000, 'left')],
    [f(0, 'left'), f(0, 'right'), ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => w(i * 1500, i % 2 ? 'bottom' : 'top'))],
    [[0, 'stump', 'top'], f(10_000, 'left'), f(10_000, 'right')],
    [
      f(0, 'top'),
      w(0, 'top'),
      w(1500, 'right'),
      w(3000, 'bottom'),
      f(4000, 'right'),
      w(4500, 'left'),
      w(6000, 'top'),
      f(8000, 'left'),
      w(8000, 'right'),
      w(9500, 'bottom'),
      w(11_000, 'left'),
      w(12_500, 'top'),
      w(14_000, 'right'),
    ],
    [[0, 'stag', 'top'], f(8000, 'left'), f(8000, 'right')],
  ];
  assert.deepEqual(
    S2.waves.map((v) => v.spawns.map((s): Row => [s.atMs, s.kind, s.side])),
    want,
  );
  assert.deepEqual(
    S2.waves.map((v) => v.limitMs),
    [25_000, 30_000, 45_000, 45_000, 0],
  );
  for (const v of S2.waves) for (let i = 1; i < v.spawns.length; i++) assert.ok(v.spawns[i - 1]!.atMs <= v.spawns[i]!.atMs, 'ascending by atMs');
  const count = (k: MonsterKind) => S2.waves.map((v) => v.spawns.filter((s) => s.kind === k).length);
  assert.deepEqual(count('mossling'), [5, 8, 0, 10, 0]);
  assert.deepEqual(count('bloom'), [1, 2, 2, 3, 2]);
  assert.deepEqual(count('stump'), [0, 0, 1, 0, 0]);
  assert.deepEqual(count('stag'), [0, 0, 0, 0, 1]);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  assert.deepEqual([sum(count('mossling')), sum(count('bloom')), sum(count('stump')), sum(count('stag'))], [23, 10, 1, 1]);
  // wave 4's mosslings: three from each side (the turn runs on across both batches)
  // ten in turn: top and right get three, bottom and left two
  for (const [side, n] of [['top', 3], ['right', 3], ['bottom', 2], ['left', 2]] as const) assert.equal(S2.waves[3]!.spawns.filter((s) => s.kind === 'mossling' && s.side === side).length, n, side);
  // §2: the big bar is the greathorn's alone; woods-1's is still the stumpback's
  assert.equal(S2.bossWave, 4);
  assert.equal(S2.boss, 'stag');
  assert.equal(S2.waves[S2.bossWave]!.spawns.filter((s) => s.kind === S2.boss).length, 1);
  const S1 = STAGES['woods-1'];
  assert.equal(S1.boss, 'stump');
  // docs/SPEC-pve-view-35.md §3: woods-1's boss wave is the stumpback at 0 s and two mosslings of its own, from the left
  // at 8 s and the right at 14 s; the big bar is still the one stumpback's
  assert.deepEqual(
    S1.waves[S1.bossWave]!.spawns.map((s): Row => [s.atMs, s.kind, s.side]),
    [[0, 'stump', 'top'], w(8000, 'left'), w(14_000, 'right')],
  );
  assert.equal(S1.waves[S1.bossWave]!.spawns.filter((s) => s.kind === S1.boss).length, 1);
});

test('§4 woods-2’s reward: repeat 75 XP (10 a wave + 25) / 12 coins, first clear 300 / 100; chapter node 2 opens once woods-1 is cleared', () => {
  assert.deepEqual(xpSplit(75, S2.waves.length), { perWave: 10, clear: 25 });
  const first = dungeonReward('woods-2', { result: 'cleared', wavesCleared: 6, clearedBefore: false });
  assert.deepEqual([first.firstClear, first.xp.total, first.coins.total], [true, 300, 100]);
  const again = dungeonReward('woods-2', { result: 'cleared', wavesCleared: 5, clearedBefore: true });
  assert.deepEqual([again.xp.waves, again.xp.clear, again.xp.total, again.coins.total], [50, 25, 75, 12]);
  assert.equal(dungeonReward('woods-2', { result: 'failed', wavesCleared: 3, clearedBefore: false }).xp.total, 30);
  const nodes = CHAPTERS.woods.nodes;
  assert.equal(nodes[1]!.stage, 'woods-2');
  assert.equal(chapterNodeState(1, [], nodes), 'fog');
  assert.equal(chapterNodeState(1, ['woods-1'], nodes), 'open');
  assert.equal(chapterNodeState(1, ['woods-1', 'woods-2'], nodes), 'cleared');
  assert.equal(stageOpen('woods-2', []), false);
  assert.equal(stageOpen('woods-2', ['woods-1']), true);
  assert.equal(chapterNodeState(2, ['woods-1', 'woods-2'], nodes), 'open', 'node 3 (woods-3: docs/SPEC-pve-stage3.md) opens');
});

test('§1.1 inRange / circlesInRange: the centre-to-centre distance at most the range (its edge included)', () => {
  const c = { x: 400, y: 940 };
  assert.equal(inRange({ x: 400, y: 340 }, c, 600), true, 'exactly 600');
  assert.equal(inRange({ x: 400, y: 339.99 }, c, 600), false);
  assert.equal(inRange({ x: 760, y: 460 }, c, 600), true, '360 / 480: 600');
  // a bloom halfway up the left side covers both left circles; one in the middle covers all four (500 from each)
  assert.deepEqual(circlesInRange({ x: 400, y: 640 }, OLD.circles, 600), [0, 2]);
  assert.deepEqual(circlesInRange({ x: 800, y: 640 }, OLD.circles, 600), [0, 1, 2, 3]);
  assert.deepEqual(circlesInRange({ x: 0, y: 0 }, OLD.circles, 600), [0]);
  // woods-2 as it is: the same rectangle, moved
  assert.deepEqual(circlesInRange({ x: 1600, y: 1400 }, S2.circles, 600), [0, 1, 2, 3]);
});

test('§1.1 / §1.2 cutAtRange: the route up to the first point within range — whole, cut mid-segment, one point, passing through', () => {
  const c = { x: 1000, y: 0 };
  // the cut is a hundredth INSIDE the range (not on its very edge: see the last test of this file)
  const cut = cutAtRange([[0, 0], [1000, 0]], c, 600);
  assert.deepEqual(cut[0], [0, 0]);
  assert.ok(cut.length === 2 && Math.abs(cut[1]![0] - 400.01) < 1e-9 && cut[1]![1] === 0);
  assert.deepEqual(cutAtRange([[700, 0], [900, 0]], c, 600), [[700, 0]], 'already in range: stands');
  assert.deepEqual(cutAtRange([[0, 0], [100, 0]], c, 600), [[0, 0], [100, 0]], 'never in range: the whole route');
  // second segment, entering at y = 600 above c
  const p = cutAtRange([[0, 1000], [1000, 1000], [1000, 0]], c, 600);
  assert.equal(p.length, 3);
  assert.deepEqual(p.slice(0, 2), [[0, 1000], [1000, 1000]]);
  assert.ok(Math.abs(p[2]![0] - 1000) < 1e-9 && Math.abs(p[2]![1] - 599.99) < 1e-9);
  // a segment that only passes through the range is cut where it enters (500 from (1000, 300): x = 600)
  const q = cutAtRange([[0, 0], [2000, 0]], { x: 1000, y: 300 }, 500);
  assert.ok(Math.abs(q[1]![0] - 600) < 0.02 && q[1]![0] > 600 && q[1]![1] === 0);
  // zero-length segments are harmless; the cut point is in range
  const z = cutAtRange([[0, 0], [0, 0], [1000, 0]], c, 600);
  assert.ok(inRange({ x: z.at(-1)![0], y: z.at(-1)![1] }, c, 600));
  assert.throws(() => cutAtRange([], c, 600), RangeError);
});

test('§1.2 chargeLine: through the marked centre, 900 long; cut by the field’s edge; slid off a circle forwards, off a body backwards', () => {
  const { radius, charge } = MONSTERS.stag;
  const L = charge!.length;
  const line = (from: { x: number; y: number }, through: number, bodies: { x: number; y: number; r: number }[] = []) =>
    chargeLine(from, OLD.circles[through]!, L, radius, OLD.field, OLD.circles, bodies);
  const len = (l: { from: [number, number]; to: [number, number] }) => Math.hypot(l.to[0] - l.from[0], l.to[1] - l.from[1]);
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

  // clear: the full length, beyond the bottom-left circle
  const a = line({ x: 1000, y: 640 }, 2);
  assert.deepEqual(a.from, [1000, 640]);
  assert.ok(Math.abs(len(a) - 900) < 1e-9);
  // the field's edge cuts it (the only way it is shorter): straight left from (700, 940) through (400, 940) to x = 0
  const b = line({ x: 700, y: 940 }, 2);
  assert.ok(near(b.to, [0, 940]), `${b.to}`);
  // its end would be the top-left circle's centre: it slides forwards, to that circle's edge for its body (110 on)
  const c = line({ x: 400, y: 1240 }, 2);
  assert.ok(near(c.to, [400, 340 - DUNGEON.CIRCLE_R - radius]), `${c.to}`);
  // a monster standing on the end: forwards to where the bodies just touch
  const d = line({ x: 1000, y: 640 }, 2, [{ x: a.to[0], y: a.to[1], r: 20 }]);
  assert.ok(Math.abs(len(d) - (900 + 20 + radius)) < 1e-6, `${len(d)}`);
  // a monster standing at the cut end by the edge: nothing ahead, so backwards
  const e = line({ x: 700, y: 940 }, 2, [{ x: 0, y: 940, r: 20 }]);
  assert.ok(near(e.to, [20 + radius, 940]), `${e.to}`);
  // bodies everywhere past the circle: they are soft — the end as if they were not there
  const f = line({ x: 700, y: 940 }, 2, [{ x: 200, y: 940, r: 1000 }]);
  assert.ok(near(f.to, [0, 940]));
  // standing on the centre (never happens): a line of length 0
  assert.deepEqual(chargeLine({ x: 400, y: 940 }, { x: 400, y: 940 }, L, radius, OLD.field, OLD.circles), { from: [400, 940], to: [400, 940] });
});

test(`§1.2 chargeLine, random greathorns within the trigger of a woods-2 circle (SEED=${SEED}): through the centre, past it, in the field, out of every circle; a body moves the end only off itself`, () => {
  const rng = seeded(SEED);
  const { radius, charge } = MONSTERS.stag;
  const { length, trigger } = charge!;
  const R = DUNGEON.CIRCLE_R + radius;
  const msg = (i: number) => `SEED=${SEED} case ${i}`;
  for (let i = 0; i < 2000; i++) {
    const k = Math.floor(rng() * S2.circles.length);
    const c = S2.circles[k]!;
    // a stand point: within the trigger of circle k, in the field, out of every circle (as a walking body is)
    let from = { x: 0, y: 0 };
    for (;;) {
      const ang = rng() * Math.PI * 2;
      const dist = R + rng() * (trigger - R);
      from = { x: c.x + Math.cos(ang) * dist, y: c.y + Math.sin(ang) * dist };
      if (from.x < 0 || from.x > S2.field.w || from.y < 0 || from.y > S2.field.h) continue;
      if (S2.circles.every((o) => Math.hypot(from.x - o.x, from.y - o.y) >= R)) break;
    }
    const bodies = Array.from({ length: Math.floor(rng() * 4) }, () => ({ x: rng() * S2.field.w, y: rng() * S2.field.h, r: 20 + rng() * 30 }));
    const l = chargeLine(from, c, length, radius, S2.field, S2.circles, bodies);
    const [tx, ty] = l.to;
    const d0 = Math.hypot(c.x - from.x, c.y - from.y);
    const t = Math.hypot(tx - from.x, ty - from.y);
    // on the line through the centre, past it by at least R, never longer than the length (unless slid forwards off something)
    const cross = (c.x - from.x) * (ty - from.y) - (c.y - from.y) * (tx - from.x);
    assert.ok(Math.abs(cross) / d0 < 1e-6, msg(i));
    assert.ok((c.x - from.x) * (tx - from.x) + (c.y - from.y) * (ty - from.y) > 0, msg(i));
    assert.ok(t >= d0 + R - 1e-6, `${msg(i)}: past the marked circle`);
    assert.ok(tx >= -1e-6 && tx <= S2.field.w + 1e-6 && ty >= -1e-6 && ty <= S2.field.h + 1e-6, `${msg(i)}: in the field`);
    for (const o of S2.circles) assert.ok(Math.hypot(tx - o.x, ty - o.y) >= R - 1e-6, `${msg(i)}: out of every circle`);
    const clear = bodies.every((b) => Math.hypot(tx - b.x, ty - b.y) >= b.r + radius - 1e-6);
    const bare = chargeLine(from, c, length, radius, S2.field, S2.circles);
    if (clear && bodies.length && Math.hypot(bare.to[0] - tx, bare.to[1] - ty) > 1e-6) {
      // the bodies moved the end: then the bare end was blocked by one of them
      assert.ok(bodies.some((b) => Math.hypot(bare.to[0] - b.x, bare.to[1] - b.y) < b.r + radius), msg(i));
    }
    // with no body: 900 long unless the edge cut it or it slid off a circle
    const bt = Math.hypot(bare.to[0] - from.x, bare.to[1] - from.y);
    const inField = (s: number) => {
      const x = from.x + ((c.x - from.x) / d0) * s;
      const y = from.y + ((c.y - from.y) / d0) * s;
      return x >= 0 && x <= S2.field.w && y >= 0 && y <= S2.field.h;
    };
    const atLength = { x: from.x + ((c.x - from.x) / d0) * length, y: from.y + ((c.y - from.y) / d0) * length };
    if (inField(length) && S2.circles.every((o) => Math.hypot(atLength.x - o.x, atLength.y - o.y) >= R)) assert.ok(Math.abs(bt - length) < 1e-6, msg(i));
  }
});

test('§1.2 chargeStrikeAt: the dash passes the marked centre d ÷ speed after it starts; stanceAt reads the time', () => {
  const from = { x: 1000, y: 640 };
  const c = OLD.circles[2]!;
  const d = Math.hypot(c.x - from.x, c.y - from.y);
  assert.equal(chargeStrikeAt(from, c, 10_000, 1500), 10_000 + (d * 1000) / 1500);
  assert.equal(chargeStrikeAt(from, c, 10_000, 1500) - 10_000 <= 600, true, 'within the 0.6 s dash (750 at most)');
  assert.equal(stanceAt(undefined, 5), null);
  assert.equal(stanceAt(null, 5), null);
  assert.equal(stanceAt({ kind: 'rooted', since: 100, until: 0 }, 1e12), 'rooted');
  assert.equal(stanceAt({ kind: 'uprooting', since: 0, until: 1000 }, 999), 'uprooting');
  assert.equal(stanceAt({ kind: 'uprooting', since: 0, until: 1000 }, 1000), null);
  assert.equal(stanceAt({ kind: 'winded', since: 0, until: 2500 }, 2499), 'winded');
});

test('cutAtRange: a walker is in range at the end of its cut route, whatever moveAt makes of the end point (the run that froze)', () => {
  const c = { x: 400, y: 940 };
  // the case from a real run: the bloom stood a hair outside 600 at the end of a route cut "at 600", re-cut, and never arrived
  const stuck = { x: 619.5488832835185, y: 381.61098477385207 };
  const again = cutAtRange([[stuck.x, stuck.y], [c.x, c.y]], c, 600);
  const endOf = (path: [number, number][], at: number, speed: number) => moveAt({ at, speed, path }, moveEnd({ at, speed, path }));
  assert(inRange(endOf(again, 1795716044924.1895, 45), c, 600), 'in range after the re-cut');
  const rng = seeded(SEED + 31);
  for (let i = 0; i < 20_000; i++) {
    const a = rng() * Math.PI * 2;
    const range = rng() < 0.5 ? 600 : 750;
    const far = range + 20 + rng() * 900;
    const from: [number, number] = [c.x + Math.cos(a) * far, c.y + Math.sin(a) * far];
    // toward a point near the centre (not always the centre itself), at a time and speed with fractions
    const to: [number, number] = [c.x + (rng() - 0.5) * 300, c.y + (rng() - 0.5) * 300];
    const path = cutAtRange([from, to], c, range);
    const p = endOf(path, 1_795_000_000_000 + rng() * 1e6, rng() < 0.5 ? 45 : 50);
    assert(inRange(p, c, range), `case ${i}: ${Math.hypot(p.x - c.x, p.y - c.y)} from the centre, range ${range}`);
    assert(Math.hypot(p.x - c.x, p.y - c.y) > range - 0.1, `case ${i}: it stops at the range, not deep inside`);
    // and a route from there is one point: nothing left to walk
    assert.equal(cutAtRange([[p.x, p.y], to], c, range).length, 1, `case ${i}: already there`);
  }
});
