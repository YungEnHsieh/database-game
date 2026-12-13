/**
 * docs/SPEC-pve-stage3.md, the shared contract: woods-3's ground, circles, waves, reward and chapter node; a stage
 * without a boss.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAPTERS, DUNGEON, DUNGEON_REWARDS, MONSTERS, STAGES, dungeonFrame, fieldHoldsFrame, xpSplit, type MonsterKind, type Side } from '@typewizard/shared';

const S3 = STAGES['woods-3'];
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;

test('stage 3 §1: a rhombus (top, right, bottom, left; 1200 / 900 / 750 apart) in the middle of 3600 × 3200, start at the bottom; the camera at 0.7143 (docs/SPEC-pve-view-35.md §1: the width binds, 1600 / 2240)', () => {
  assert.deepEqual(S3.field, { w: 3600, h: 3200 });
  assert.deepEqual(S3.circles, [
    { x: 1800, y: 1150 },
    { x: 2400, y: 1600 },
    { x: 1800, y: 2050 },
    { x: 1200, y: 1600 },
  ]);
  const d = (i: number, j: number) => Math.hypot(S3.circles[i]!.x - S3.circles[j]!.x, S3.circles[i]!.y - S3.circles[j]!.y);
  assert.deepEqual([d(1, 3), d(0, 2)], [1200, 900]);
  for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0]] as const) assert.equal(d(i, j), 750);
  assert.equal(S3.start, 2);
  assert.deepEqual(S3.circleNameLen, [4, 5]);
  const centre = { x: S3.field.w / 2, y: S3.field.h / 2 };
  assert.deepEqual(centre, { x: 1800, y: 1600 });
  assert.ok(near(dungeonFrame(S3.circles).scale, 0.7143) && near(dungeonFrame(S3.circles).scale, 1600 / 2240, 1e-12), `scale ${dungeonFrame(S3.circles).scale}`);
  assert.equal(fieldHoldsFrame(S3), true);
});

test('stage 3 §4: five waves exactly as the table (times, kinds, sides, limits; docs/SPEC-pve-view-35.md §3: the second greathorn at 20 s, listed after the bloom of the same moment); 22 mosslings, 5 blooms, 1 stumpback, 3 greathorns', () => {
  type Row = [number, MonsterKind, Side];
  const w = (atMs: number, side: Side): Row => [atMs, 'mossling', side];
  const f = (atMs: number, side: Side): Row => [atMs, 'bloom', side];
  const want: Row[][] = [
    [w(0, 'left'), w(1500, 'right'), w(3000, 'left'), f(3000, 'top'), w(4500, 'right'), w(6000, 'left'), w(7500, 'right')],
    [[0, 'stump', 'top'], f(10_000, 'left'), w(14_000, 'bottom'), w(15_500, 'bottom'), w(17_000, 'bottom'), w(18_500, 'bottom')],
    [[0, 'stag', 'right'], w(2000, 'left'), w(3500, 'left'), w(5000, 'left')],
    [
      f(0, 'bottom'),
      w(0, 'left'),
      w(1500, 'top'),
      w(3000, 'right'),
      w(4500, 'left'),
      f(5000, 'left'),
      w(6000, 'top'),
      w(7500, 'right'),
      w(9000, 'left'),
      w(10_500, 'top'),
      w(12_000, 'right'),
    ],
    [[0, 'stag', 'top'], f(20_000, 'left'), [20_000, 'stag', 'bottom']],
  ];
  assert.deepEqual(
    S3.waves.map((v) => v.spawns.map((s): Row => [s.atMs, s.kind, s.side])),
    want,
  );
  assert.deepEqual(
    S3.waves.map((v) => v.limitMs),
    [30_000, 60_000, 50_000, 50_000, 0],
  );
  for (const v of S3.waves) for (let i = 1; i < v.spawns.length; i++) assert.ok(v.spawns[i - 1]!.atMs <= v.spawns[i]!.atMs, 'ascending by atMs');
  const count = (k: MonsterKind) => S3.waves.reduce((n, v) => n + v.spawns.filter((s) => s.kind === k).length, 0);
  assert.deepEqual([count('mossling'), count('bloom'), count('stump'), count('stag')], [22, 5, 1, 3]);
  const hp = S3.waves.reduce((n, v) => n + v.spawns.reduce((m, s) => m + MONSTERS[s.kind].hp, 0), 0);
  // docs/SPEC-pve-view-35.md §3: the greathorn's 1000 → 1500, three of them: 7700 + 3 × 500
  assert.equal(MONSTERS.stag.hp, 1500);
  assert.equal(hp, 9200);
});

test('stage 3 §2: no boss — neither `bossWave` nor `boss`; the first two stages keep theirs', () => {
  assert.equal('bossWave' in S3, false);
  assert.equal('boss' in S3, false);
  assert.deepEqual([STAGES['woods-1'].bossWave, STAGES['woods-1'].boss], [4, 'stump']);
  assert.deepEqual([STAGES['woods-2'].bossWave, STAGES['woods-2'].boss], [4, 'stag']);
  assert.deepEqual(S3.inscription, ['let', 'the', 'old', 'paths', 'cross', 'here', 'in', 'peace']);
});

test('stage 3 §6: the third node of the woods; 90 XP / 16 coins a repeat clear (12 a wave + 30), 300 / 100 the first', () => {
  assert.deepEqual(CHAPTERS.woods.nodes.slice(0, 4).map((n) => n.stage), ['woods-1', 'woods-2', 'woods-3', null]);
  assert.deepEqual(CHAPTERS.woods.nodes[2], { stage: 'woods-3', ring: 'outer' });
  assert.deepEqual(DUNGEON_REWARDS['woods-3'], { repeatXp: 90, repeatCoins: 16, firstXp: 300, firstCoins: 100 });
  assert.deepEqual(xpSplit(DUNGEON_REWARDS['woods-3'].repeatXp, S3.waves.length), { perWave: 12, clear: 30 });
});
