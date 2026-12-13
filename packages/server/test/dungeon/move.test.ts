/** docs/SPEC-pve-m2-stage1.md §3.4: `moveAt` / `moveEnd`, the one way to tell where a monster is. Run with: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveAt, moveEnd, type MonsterMove } from '@typewizard/shared';

const near = (got: { x: number; y: number }, x: number, y: number, msg?: string) => {
  assert.ok(Math.abs(got.x - x) < 1e-9 && Math.abs(got.y - y) < 1e-9, `${msg ?? ''} got (${got.x}, ${got.y}), want (${x}, ${y})`);
};

// 0,0 → 100,0 → 100,50 → 40,50: segments 100, 50, 60 long (210 in all); 50 units/s from t = 1000
const L: MonsterMove = {
  at: 1000,
  speed: 50,
  path: [
    [0, 0],
    [100, 0],
    [100, 50],
    [40, 50],
  ],
};

test('moveAt: before `at` and at `at` it is at path[0]', () => {
  near(moveAt(L, 0), 0, 0);
  near(moveAt(L, 999), 0, 0);
  near(moveAt(L, 1000), 0, 0);
  near(moveAt(L, -1e9), 0, 0);
});

test('moveAt: mid-segment, speed × (now − at) ÷ 1000 along the line', () => {
  near(moveAt(L, 1000 + 500), 25, 0); // 25 units into the first segment
  near(moveAt(L, 1000 + 1500), 75, 0);
  // a diagonal segment: 3-4-5
  const d: MonsterMove = { at: 0, speed: 10, path: [[10, 20], [40, 60]] };
  near(moveAt(d, 2500), 25, 40); // 25 of 50 units
});

test('moveAt: exactly on a vertex', () => {
  near(moveAt(L, 1000 + 2000), 100, 0); // 100 units: the first corner
  near(moveAt(L, 1000 + 3000), 100, 50); // 150 units: the second corner
});

test('moveAt: across several segments', () => {
  near(moveAt(L, 1000 + 2400), 100, 20); // 120 = 100 + 20 into the second
  near(moveAt(L, 1000 + 3600), 70, 50); // 180 = 150 + 30 into the third
});

test('moveAt: past the end it stays on the last point', () => {
  near(moveAt(L, 1000 + 4200), 40, 50); // exactly 210 units
  near(moveAt(L, 1000 + 4201), 40, 50);
  near(moveAt(L, 1e12), 40, 50);
});

test('moveAt: a one-point path is standing still', () => {
  const s: MonsterMove = { at: 500, speed: 60, path: [[300, 200]] };
  for (const t of [0, 500, 501, 10_000]) near(moveAt(s, t), 300, 200, `t=${t}`);
});

test('moveAt: zero-length segments are skipped', () => {
  const z: MonsterMove = {
    at: 0,
    speed: 100,
    path: [
      [0, 0],
      [0, 0],
      [50, 0],
      [50, 0],
      [50, 0],
      [50, 30],
    ],
  };
  near(moveAt(z, 0), 0, 0);
  near(moveAt(z, 250), 25, 0);
  near(moveAt(z, 500), 50, 0);
  near(moveAt(z, 650), 50, 15);
  near(moveAt(z, 800), 50, 30);
  near(moveAt(z, 5000), 50, 30);
  const all: MonsterMove = { at: 0, speed: 100, path: [[7, 8], [7, 8], [7, 8]] };
  for (const t of [-1, 0, 1, 1e6]) near(moveAt(all, t), 7, 8, `t=${t}`);
});

test('moveAt: speed 0 never leaves path[0]', () => {
  const s: MonsterMove = { ...L, speed: 0 };
  for (const t of [0, 1000, 5000, 1e9]) near(moveAt(s, t), 0, 0, `t=${t}`);
});

test('moveAt: an empty path throws', () => {
  assert.throws(() => moveAt({ at: 0, speed: 10, path: [] }, 0), RangeError);
  assert.throws(() => moveEnd({ at: 0, speed: 10, path: [] }), RangeError);
});

test('moveEnd: when it reaches the last point; `at` when it never moves', () => {
  assert.equal(moveEnd(L), 1000 + 4200); // 210 units at 50/s
  assert.equal(moveEnd({ at: 300, speed: 60, path: [[1, 2]] }), 300);
  assert.equal(moveEnd({ at: 300, speed: 0, path: L.path }), 300);
  assert.equal(moveEnd({ at: 300, speed: 60, path: [[5, 5], [5, 5]] }), 300);
  assert.equal(moveEnd({ at: 0, speed: 100, path: [[0, 0], [0, 0], [30, 40]] }), 500);
  // from moveEnd on, moveAt is the last point
  near(moveAt(L, moveEnd(L)), 40, 50);
  near(moveAt(L, moveEnd(L) + 1), 40, 50);
});
