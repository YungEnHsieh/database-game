/**
 * docs/SPEC-mobile-playable.md §1.4: the phone's position map and the label spreading (scene/stageMap.ts). DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLD_H, WORLD_W } from '@typewizard/shared';
import { IDENTITY_MAP, ISLAND_BOUNDS, type LabelBox, isIdentity, islandBounds, labelTrouble, mapPoint, phoneStageMap, spreadLabels } from '../src/scene/stageMap.js';

/** 390 × 574 px of stage at the width's scale (390 / 1600): about a 390 × 844 phone between its top bar and keyboard. */
const S = 390 / WORLD_W;
const PHONE = { aw: 390 / S, ah: 574 / S, above: 255, below: 200, side: 165 };

test('stageMap: the desktop map is the identity', () => {
  assert.ok(isIdentity(IDENTITY_MAP));
  assert.deepEqual(mapPoint(IDENTITY_MAP, { x: 123, y: 456 }), { x: 123, y: 456 });
  assert.equal(IDENTITY_MAP.w, WORLD_W);
  assert.equal(IDENTITY_MAP.h, WORLD_H);
});

test('stageMap: portrait — x only follows the width (kx 1), y spreads over the height (ky > kx)', () => {
  const m = phoneStageMap(PHONE);
  assert.equal(m.kx, 1);
  assert.ok(m.ky > 2, `ky ${m.ky}`);
  assert.equal(m.w, PHONE.aw);
  assert.equal(m.h, PHONE.ah);
  // the island box's top lands `above` from the stage top, its bottom `below` from the stage bottom
  const top = mapPoint(m, { x: 800, y: ISLAND_BOUNDS.y0 });
  const bottom = mapPoint(m, { x: 800, y: ISLAND_BOUNDS.y1 });
  assert.ok(Math.abs(top.y - PHONE.above) < 1e-6);
  assert.ok(Math.abs(PHONE.ah - bottom.y - PHONE.below) < 1e-6);
  // centred across: the world's middle stays the stage's middle
  assert.ok(Math.abs(mapPoint(m, { x: WORLD_W / 2, y: 0 }).x - PHONE.aw / 2) < 1e-6);
});

test('stageMap: order and proportions along each axis are kept (a linear map)', () => {
  const m = phoneStageMap(PHONE);
  const a = mapPoint(m, { x: 300, y: 200 });
  const b = mapPoint(m, { x: 600, y: 400 });
  const c = mapPoint(m, { x: 900, y: 600 });
  assert.ok(a.x < b.x && b.x < c.x && a.y < b.y && b.y < c.y);
  assert.ok(Math.abs(b.x - a.x - (c.x - b.x)) < 1e-6);
  assert.ok(Math.abs(b.y - a.y - (c.y - b.y)) < 1e-6);
});

test('stageMap: never closes in (a short or narrow stage keeps k = 1)', () => {
  const m = phoneStageMap({ ...PHONE, ah: 300 });
  assert.equal(m.ky, 1);
  assert.equal(m.kx, 1);
});

test('stageMap: smaller phones still fill the height; the map scales with the stage', () => {
  const small = phoneStageMap({ ...PHONE, aw: 360 / (360 / WORLD_W), ah: 330 / (360 / WORLD_W) });
  const big = phoneStageMap(PHONE);
  assert.ok(small.ky >= 1 && small.ky < big.ky);
});

test('stageMap: a relaxed layout (an island lower than the strict box) widens the box so it stays clear of the bottom', () => {
  const b = islandBounds([{ x: 400, y: 200 }, { x: 900, y: 750 }]);
  assert.equal(b.y1, 750);
  assert.equal(b.y0, ISLAND_BOUNDS.y0);
  const m = phoneStageMap({ ...PHONE, bounds: b });
  assert.ok(Math.abs(PHONE.ah - mapPoint(m, { x: 0, y: 750 }).y - PHONE.below) < 1e-6);
  // a strict layout's islands do not widen it
  assert.deepEqual(islandBounds([{ x: 400, y: 200 }, { x: 900, y: 600 }]), { ...ISLAND_BOUNDS });
});

const box = (x0: number, x1: number, y0: number, y1: number, rank: number): LabelBox => ({ x0, x1, y0, y1, rank });

test('spreadLabels: a plate past an edge is pushed back inside', () => {
  const dx = spreadLabels([box(-40, 200, 0, 50, 1), box(1450, 1700, 0, 50, 2)], 0, 1600);
  assert.equal(dx[0], 40);
  assert.equal(dx[1], -100);
});

test('spreadLabels: a plate wider than the stage is centred', () => {
  const dx = spreadLabels([box(100, 2100, 0, 50, 1)], 0, 1600);
  assert.equal(dx[0], -300);
});

test('spreadLabels: of two plates that cover each other, the one farther from my typing (larger rank) moves aside', () => {
  const boxes = [box(500, 900, 0, 60, 0), box(800, 1200, 20, 80, 5)];
  const dx = spreadLabels(boxes, 0, 1600, 4);
  assert.equal(dx[0], 0);
  assert.equal(dx[1], 104); // 100 of overlap + the 4 gap, away from the one that stays (it is on the right)
  assert.deepEqual(labelTrouble(boxes, dx, 0, 1600), { overlaps: 0, outside: 0 });
  // same boxes, ranks the other way round: the left one moves left
  const dx2 = spreadLabels([box(500, 900, 0, 60, 5), box(800, 1200, 20, 80, 0)], 0, 1600, 4);
  assert.deepEqual(dx2, [-104, 0]);
});

test('spreadLabels: stopped by an edge, the yielding plate goes as far as it can and the other moves the rest', () => {
  const boxes = [box(1000, 1400, 0, 60, 0), box(1150, 1550, 0, 60, 9)];
  const dx = spreadLabels(boxes, 0, 1600);
  assert.equal(dx[1], 50); // up to the right edge
  assert.equal(dx[0], -200); // 250 of overlap − the 50 it got
  assert.deepEqual(labelTrouble(boxes, dx, 0, 1600), { overlaps: 0, outside: 0 });
});

test('spreadLabels: plates in different rows never move; nothing moves when nothing overlaps', () => {
  const boxes = [box(500, 900, 0, 60, 3), box(600, 1000, 60, 120, 1), box(1100, 1300, 0, 60, 2)];
  assert.deepEqual(spreadLabels(boxes, 0, 1600), [0, 0, 0]);
});

test('spreadLabels: three in a row settle without overlaps when there is room', () => {
  const boxes = [box(600, 900, 0, 60, 0), box(700, 1000, 0, 60, 1), box(800, 1100, 0, 60, 2)];
  const dx = spreadLabels(boxes, 0, 1600, 2);
  assert.deepEqual(labelTrouble(boxes, dx, 0, 1600), { overlaps: 0, outside: 0 });
  assert.equal(dx[0], 0); // the one nearest my typing stays
});

test('labelTrouble: counts overlapping pairs and boxes outside', () => {
  const boxes = [box(-10, 100, 0, 50, 0), box(50, 150, 0, 50, 1)];
  assert.deepEqual(labelTrouble(boxes, [0, 0], 0, 1600), { overlaps: 1, outside: 1 });
});

test('spreadLabels: a plate never leaves its island (moves at most half its width less `hold`); the overlap stays then', () => {
  // the free spot left of the one that stays is 300 + 4 away: more than half the moving plate's width (150) − hold
  const boxes = [box(1000, 1400, 0, 60, 0), box(1150, 1450, 0, 60, 9)];
  const dx = spreadLabels(boxes, 0, 1500, 4, 20);
  assert.ok(Math.abs(dx[1]!) <= 150 - 20 + 1e-6, `moved ${dx[1]}`);
  // without the hold the shove (both move) clears it
  const free = spreadLabels(boxes, 0, 1500, 4, -1e9);
  assert.deepEqual(labelTrouble(boxes, free, 0, 1500), { overlaps: 0, outside: 0 });
});
