import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUNGEON_VIEW, STAGES, WORLD_H, WORLD_W, dungeonFrame, type StageId } from '@typewizard/shared';
import { APPEAR_MS, TILT, appearK, camera, groundLayer, plateShown, project, sporeArc } from '../../src/dungeon/camera.js';

/**
 * docs/SPEC-pve-m1-slice.md §2.2, docs/SPEC-pve-vision.md §2, docs/SPEC-pve-full-view.md §2, §5, docs/SPEC-pve-view-35.md §1:
 * the oblique camera at 35° (shared `dungeonFrame`: the circles' box and MARGIN round it), the ground layer the scene draws
 * in; no light, no fog.
 */

const STAGE_IDS = Object.keys(STAGES) as StageId[];

test('camera: shared dungeonFrame for the circles — the circles’ box centred, y squeezed by the tilt, one scale; 0.8081 / 0.8676 / 0.7143 for the three stages at tilt 0.574', () => {
  assert.equal(TILT, DUNGEON_VIEW.TILT);
  // docs/SPEC-pve-view-35.md §1: 35° from the ground — a ground circle is drawn 0.574 as deep as it is wide
  assert.equal(TILT, 0.574);
  for (const id of STAGE_IDS) {
    const { circles } = STAGES[id];
    const cam = camera(circles);
    assert.deepEqual(cam.frame, dungeonFrame(circles));
    assert.equal(cam.scale, cam.frame.scale);
    const mid = project(cam.frame.cx, cam.frame.cy, cam);
    assert.ok(Math.abs(mid.x - WORLD_W / 2) < 1e-9);
    // a circle of radius r on the ground is r × scale wide and r × tilt × scale deep on screen
    const c = circles[0]!;
    const a = project(c.x, c.y, cam);
    const b = project(c.x + 100, c.y + 100, cam);
    assert.ok(Math.abs(b.x - a.x - 100 * cam.scale) < 1e-9);
    assert.ok(Math.abs(b.y - a.y - 100 * TILT * cam.scale) < 1e-9);
  }
  // docs/SPEC-pve-full-view.md §2: MARGIN 520 round the circles' box; docs/SPEC-pve-view-35.md §1: at tilt 0.574 the
  // width binds on woods-1 (1600 / 1980) and woods-3 (1600 / 2240), the depth on woods-2 (900 / (1640 × 0.574 + 96))
  assert.equal(DUNGEON_VIEW.MARGIN, 520);
  assert.ok(Math.abs(camera(STAGES['woods-1'].circles).scale - 1600 / 1980) < 1e-12);
  assert.ok(Math.abs(camera(STAGES['woods-2'].circles).scale - 900 / (1640 * 0.574 + 96)) < 1e-12);
  assert.ok(Math.abs(camera(STAGES['woods-3'].circles).scale - 1600 / 2240) < 1e-12);
  assert.ok(Math.abs(camera(STAGES['woods-1'].circles).scale - 0.8081) < 5e-5);
  assert.ok(Math.abs(camera(STAGES['woods-2'].circles).scale - 0.8676) < 5e-5);
  assert.ok(Math.abs(camera(STAGES['woods-3'].circles).scale - 0.7143) < 5e-5);
  // woods-1 and woods-3: the frame's sides are exactly MARGIN from the outermost circles (610 … 2590, 680 … 2920)
  assert.ok(Math.abs(project(1130 - 520, 1085, camera(STAGES['woods-1'].circles)).x) < 1e-9);
  assert.ok(Math.abs(project(2400 + 520, 1600, camera(STAGES['woods-3'].circles)).x - WORLD_W) < 1e-9);
});

test('camera: MARGIN of ground round every circle is in the frame; the field runs past every edge of it', () => {
  for (const id of STAGE_IDS) {
    const { circles, field } = STAGES[id];
    const cam = camera(circles);
    for (const c of circles) {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        const p = project(c.x + dx * DUNGEON_VIEW.MARGIN, c.y + dy * DUNGEON_VIEW.MARGIN, cam);
        assert.ok(p.x >= -1e-6 && p.x <= WORLD_W + 1e-6 && p.y >= -1e-6 && p.y <= WORLD_H + 1e-6, `${id}: (${p.x}, ${p.y})`);
      }
    }
    const tl = project(0, 0, cam);
    const br = project(field.w, field.h, cam);
    assert.ok(tl.x < 0 && tl.y < 0 && br.x > WORLD_W && br.y > WORLD_H, `${id}: the ground beyond the frame`);
  }
});

test('camera: the ground layer (x, y × tilt) placed and scaled lands every ground point where project says', () => {
  const cam = camera(STAGES['woods-2'].circles);
  const g = groundLayer(cam);
  for (const [x, y] of [[0, 0], [1200, 1100], [3200, 2800], [517.5, 2011]] as const) {
    const p = project(x, y, cam);
    assert.ok(Math.abs(g.x + x * g.scale - p.x) < 1e-9);
    assert.ok(Math.abs(g.y + y * TILT * g.scale - p.y) < 1e-9);
  }
});

test('no light: a name shows iff there is one; a body comes in over APPEAR_MS and stays whole (docs/SPEC-pve-full-view.md §1, §5)', () => {
  assert.equal(plateShown('moss'), true);
  assert.equal(plateShown(''), false, 'a name put away shows nothing');
  assert.deepEqual([appearK(-5), appearK(0), appearK(APPEAR_MS / 2), appearK(APPEAR_MS), appearK(1e6)], [0, 0, 0.5, 1, 1]);
});

test('spore arc: from the bloom to the circle, lifted at the middle', () => {
  const a = { x: 100, y: 500 };
  const b = { x: 700, y: 300 };
  assert.deepEqual(sporeArc(a, b, 0, 200), a);
  const end = sporeArc(a, b, 1, 200);
  assert.ok(Math.abs(end.x - b.x) < 1e-9 && Math.abs(end.y - b.y) < 1e-9);
  const mid = sporeArc(a, b, 0.5, 200);
  assert.equal(mid.x, 400);
  assert.equal(mid.y, 400 - 200);
  assert.deepEqual(sporeArc(a, b, 2, 200), sporeArc(a, b, 1, 200), 'never past the circle');
});
