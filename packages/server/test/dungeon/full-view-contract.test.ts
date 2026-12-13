/**
 * docs/SPEC-pve-full-view.md 怎麼驗收 2 and docs/SPEC-pve-view-35.md §1, the shared contract: the camera's frame and the
 * spawn lines are those of a 35° camera (tilt 0.574) with 520 of ground round the circles' box and a spread of 400, point
 * for point against a frame worked out here from the spec's numbers; every stage's ground holds the frame and its spawn
 * lines; `inFrame`. docs/SPEC-pve-stump-summon.md, docs/SPEC-pve-view-35.md §3: the stumpback's and the greathorn's numbers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUNGEON, DUNGEON_VIEW, MONSTERS, STAGES, WORLD_H, WORLD_W, dungeonFrame, fieldHoldsFrame, frameProject, inFrame, spawnEdge, type Side, type StageId } from '@typewizard/shared';

const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
type Pt = { x: number; y: number };

/**
 * The frame of docs/SPEC-pve-view-35.md §1, written out from the spec's numbers alone (none read from DUNGEON_VIEW): tilt
 * 0.574 (sin 35°), 520 of ground round the circles' box, 80 kept above the far edge and 16 under the near one, in 1600 × 900.
 * `binds`: which of the two — the width or the depth — sets the scale.
 */
function specFrame(circles: readonly Pt[]) {
  const [margin, tilt, topBand, nearPad] = [520, 0.574, 80, 16];
  const xs = circles.map((c) => c.x);
  const ys = circles.map((c) => c.y);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const needW = box.x1 - box.x0 + 2 * margin;
  const needD = box.y1 - box.y0 + 2 * margin;
  const [byWidth, byDepth] = [1600 / needW, 900 / (needD * tilt + topBand + nearPad)];
  const scale = Math.min(byWidth, byDepth);
  const binds: 'width' | 'depth' = byWidth <= byDepth ? 'width' : 'depth';
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const oy = 900 / 2 + ((topBand - nearPad) / 2) * scale;
  return { box, binds, scale, cx, cy, oy, x0: cx - 1600 / 2 / scale, x1: cx + 1600 / 2 / scale, y0: cy - oy / (tilt * scale), y1: cy + (900 - oy) / (tilt * scale) };
}
/** The spawn line of docs/SPEC-pve-full-view.md §3 on that frame: 40 + radius outside it, 400 past the box at either end. */
function specSpawnEdge(circles: readonly Pt[], side: Side, radius: number): [Pt, Pt] {
  const { box, ...f } = specFrame(circles);
  const out = 40 + radius;
  if (side === 'left' || side === 'right') {
    const x = side === 'left' ? f.x0 - out : f.x1 + out;
    return [{ x, y: box.y0 - 400 }, { x, y: box.y1 + 400 }];
  }
  const y = side === 'top' ? f.y0 - out : f.y1 + out;
  return [{ x: box.x0 - 400, y }, { x: box.x1 + 400, y }];
}

test('view 35 §1: the camera’s constants and the three stages’ scales — 0.8081 (the width binds) / 0.8676 (the depth) / 0.7143 (the width)', () => {
  assert.deepEqual(DUNGEON_VIEW, { TILT: 0.574, MARGIN: 520, TOP_BAND: 80, NEAR_PAD: 16, SPAWN_OUT: 40, SPAWN_SPREAD: 400 });
  // 35° from the ground: sin 35° = 0.5736, to three places
  assert.equal(Number(Math.sin((35 * Math.PI) / 180).toFixed(3)), DUNGEON_VIEW.TILT);
  assert.deepEqual([WORLD_W, WORLD_H], [1600, 900]);
  for (const k of ['VISION', 'VISION_MAX', 'EXPOSE_MS']) assert.equal(k in DUNGEON, false, `DUNGEON.${k} is gone`);
  const scales: Record<StageId, number> = { 'woods-1': 0.8081, 'woods-2': 0.8676, 'woods-3': 0.7143 };
  assert.deepEqual(Object.keys(STAGES).sort(), Object.keys(scales).sort());
  for (const [id, want] of Object.entries(scales)) {
    const got = dungeonFrame(STAGES[id as StageId].circles).scale;
    assert.equal(Number(got.toFixed(4)), want, `${id}: scale ${got}`);
  }
  // which side of the frame the ground fills (the box + 2 × 520: across, or deep × the tilt plus the bands' 96)
  //   woods-1: 940 × 630 → 1600 / 1980 = 0.8081 across, 900 / (1670 × 0.574 + 96) = 0.8534 deep: the width
  //   woods-2: 800 × 600 → 1600 / 1840 = 0.8696 across, 900 / (1640 × 0.574 + 96) = 0.8676 deep: the depth
  //   woods-3: 1200 × 900 → 1600 / 2240 = 0.7143 across, 900 / (1940 × 0.574 + 96) = 0.7441 deep: the width
  assert.ok(near(dungeonFrame(STAGES['woods-1'].circles).scale, 1600 / 1980));
  assert.ok(near(dungeonFrame(STAGES['woods-2'].circles).scale, 900 / (1640 * 0.574 + 96)));
  assert.ok(near(dungeonFrame(STAGES['woods-3'].circles).scale, 1600 / 2240));
  assert.deepEqual(
    Object.values(STAGES).map((st) => [st.id, specFrame(st.circles).binds]),
    [['woods-1', 'width'], ['woods-2', 'depth'], ['woods-3', 'width']],
  );
  assert.ok(1600 / 1980 < 900 / (1670 * 0.574 + 96) && 900 / (1640 * 0.574 + 96) < 1600 / 1840 && 1600 / 2240 < 900 / (1940 * 0.574 + 96));
  // where the width binds the frame shows more ground than MARGIN in depth; where the depth binds, more across
  for (const stage of Object.values(STAGES)) {
    const f = dungeonFrame(stage.circles);
    const { box, binds } = specFrame(stage.circles);
    const m = DUNGEON_VIEW.MARGIN;
    if (binds === 'width') {
      assert.ok(near(f.x0, box.x0 - m, 1e-9) && near(f.x1, box.x1 + m, 1e-9), `${stage.id}: exactly MARGIN across`);
      assert.ok(f.y0 < box.y0 - m && f.y1 > box.y1 + m, `${stage.id}: more than MARGIN in depth`);
    } else {
      assert.ok(f.x0 < box.x0 - m && f.x1 > box.x1 + m, `${stage.id}: more than MARGIN across`);
      // the far edge: MARGIN and the top band's ground (80 / 0.574 = 139.37); the near edge: MARGIN and the near pad's (16 / 0.574 = 27.87)
      assert.ok(near(f.y0, box.y0 - m - 80 / 0.574, 1e-9) && near(f.y1, box.y1 + m + 16 / 0.574, 1e-9), `${stage.id}: MARGIN and the bands in depth`);
    }
  }
});

test('view 35 §1 / full view §3: the frame and every spawn line are those of the 35° frame, point for point (every stage, side and kind); written-out numbers for the three stages', () => {
  for (const stage of Object.values(STAGES)) {
    const f = dungeonFrame(stage.circles);
    const { box: _box, binds: _binds, ...want } = specFrame(stage.circles);
    for (const k of Object.keys(want) as (keyof typeof want)[]) assert.ok(near(f[k], want[k]), `${stage.id}: frame.${k} ${f[k]} / ${want[k]}`);
    for (const side of SIDES) {
      for (const def of Object.values(MONSTERS)) {
        const [a, b] = spawnEdge(stage.circles, side, def.radius);
        const [oa, ob] = specSpawnEdge(stage.circles, side, def.radius);
        assert.ok(near(a.x, oa.x) && near(a.y, oa.y) && near(b.x, ob.x) && near(b.y, ob.y), `${stage.id} ${side} ${def.kind}: (${a.x}, ${a.y})–(${b.x}, ${b.y})`);
      }
    }
  }
  // woods-1 (the width binds: the frame is 1980 wide round x 1600 → 610 … 2590; a mossling, radius 20, enters 40 + 20
  // outside: x 550 from the left, 2650 from the right)
  const c1 = STAGES['woods-1'].circles;
  const r = MONSTERS.mossling.radius;
  assert.equal(r, 20);
  const f1 = dungeonFrame(c1);
  assert.ok(near(f1.x0, 610, 1e-9) && near(f1.x1, 2590, 1e-9), `woods-1 frame x ${f1.x0} … ${f1.x1}`);
  const [la, lb] = spawnEdge(c1, 'left', r);
  const [ra] = spawnEdge(c1, 'right', r);
  assert.ok(near(la.x, 550, 1e-9) && near(lb.x, la.x) && near(ra.x, 2650, 1e-9), `woods-1 left ${la.x}, right ${ra.x}`);
  const ys = c1.map((c) => c.y);
  assert.deepEqual([la.y, lb.y], [Math.min(...ys) - 400, Math.max(...ys) + 400]);
  assert.deepEqual([la.y, lb.y], [685, 2115]);
  // its depth: the frame's middle line (y 1400) is drawn at 450 + 32 × scale; 1 / scale = 1.2375, so the far edge is
  // (450 × 1.2375 + 32) / 0.574 = 588.875 / 0.574 = 1025.9146 above it and the near edge (556.875 − 32) / 0.574 = 914.4164 below
  assert.ok(near(f1.y0, 1400 - 588.875 / 0.574, 1e-9) && near(f1.y0, 374.0854, 1e-4), `woods-1 frame y0 ${f1.y0}`);
  assert.ok(near(f1.y1, 1400 + 524.875 / 0.574, 1e-9) && near(f1.y1, 2314.4164, 1e-4), `woods-1 frame y1 ${f1.y1}`);
  // a stumpback (radius 44) from the top: 84 above the far edge
  assert.equal(MONSTERS.stump.radius, 44);
  assert.ok(near(spawnEdge(c1, 'top', MONSTERS.stump.radius)[0].y, 290.0854, 1e-4));
  assert.deepEqual(spawnEdge(c1, 'top', MONSTERS.stump.radius).map((p) => p.x), [730, 2470]);
  // woods-2 (the depth binds: 1 / scale = (1640 × 0.574 + 96) / 900 = 1037.36 / 900; half the frame is 800 × 1037.36 / 900
  // = 922.0978 wide → 677.9022 … 2522.0978; a mossling from the left at 617.9022)
  const f2 = dungeonFrame(STAGES['woods-2'].circles);
  assert.ok(near(f2.x0, 1600 - (800 * 1037.36) / 900, 1e-9) && near(f2.x0, 677.9022, 1e-4) && near(f2.x1, 2522.0978, 1e-4), `woods-2 frame x ${f2.x0} … ${f2.x1}`);
  assert.ok(near(spawnEdge(STAGES['woods-2'].circles, 'left', r)[0].x, 617.9022, 1e-4));
  // woods-3 (the width binds: 2240 wide round x 1800 → 680 … 2920; a mossling from the left at 620; 1 / scale = 1.4, the
  // far edge (450 × 1.4 + 32) / 0.574 = 662 / 0.574 = 1153.3101 above y 1600 → 446.6899, a stumpback 84 above that)
  const f3 = dungeonFrame(STAGES['woods-3'].circles);
  assert.ok(near(f3.x0, 680, 1e-9) && near(f3.x1, 2920, 1e-9), `woods-3 frame x ${f3.x0} … ${f3.x1}`);
  assert.ok(near(spawnEdge(STAGES['woods-3'].circles, 'left', r)[0].x, 620, 1e-9));
  assert.ok(near(f3.y0, 1600 - 662 / 0.574, 1e-9) && near(f3.y0, 446.6899, 1e-4));
  assert.ok(near(spawnEdge(STAGES['woods-3'].circles, 'top', MONSTERS.stump.radius)[0].y, 362.6899, 1e-4));
});

test('full view §2: the frame is centred on the circles, shows its own corners at the frame’s corners, and keeps MARGIN round every circle', () => {
  for (const stage of Object.values(STAGES)) {
    const f = dungeonFrame(stage.circles);
    const a = frameProject(f, f.x0, f.y0);
    const b = frameProject(f, f.x1, f.y1);
    assert.ok(near(a.x, 0, 1e-6) && near(a.y, 0, 1e-6) && near(b.x, WORLD_W, 1e-6) && near(b.y, WORLD_H, 1e-6), `${stage.id}: the frame's world corners`);
    assert.ok(near(frameProject(f, f.cx, f.cy).x, WORLD_W / 2));
    for (const c of stage.circles) {
      const m = DUNGEON_VIEW.MARGIN;
      assert.ok(c.x - m >= f.x0 - 1e-6 && c.x + m <= f.x1 + 1e-6 && c.y - m >= f.y0 - 1e-6 && c.y + m <= f.y1 + 1e-6, stage.id);
      // a rooted sporebloom (range 500) is on screen
      assert.ok(MONSTERS.bloom.shot!.range <= m);
    }
  }
});

test('full view §3: spawn lines lie outside the frame, at least SPAWN_MIN_DIST from every circle; every stage’s ground holds the frame and its spawn lines', () => {
  for (const stage of Object.values(STAGES)) {
    const f = dungeonFrame(stage.circles);
    for (const side of SIDES) {
      for (const def of Object.values(MONSTERS)) {
        const [a, b] = spawnEdge(stage.circles, side, def.radius);
        for (const p of [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }]) {
          const outside = p.x + def.radius <= f.x0 || p.x - def.radius >= f.x1 || p.y + def.radius <= f.y0 || p.y - def.radius >= f.y1;
          assert.ok(outside, `${stage.id} ${side} ${def.kind}: outside the frame`);
          assert.equal(inFrame(f, p), false);
          assert.ok(Math.min(...stage.circles.map((c) => Math.hypot(p.x - c.x, p.y - c.y))) >= DUNGEON.SPAWN_MIN_DIST);
        }
      }
    }
    assert.equal(fieldHoldsFrame(stage), true, stage.id);
    assert.ok(f.x0 >= 0 && f.y0 >= 0 && f.x1 <= stage.field.w && f.y1 <= stage.field.h, `${stage.id}: the frame is on the ground`);
    // a ground cut to the frame itself has no room for the spawn lines; one smaller than the frame holds neither
    assert.equal(fieldHoldsFrame({ ...stage, field: { w: f.x1, h: f.y1 } }), false, `${stage.id}: no room for the spawn lines`);
    assert.equal(fieldHoldsFrame({ ...stage, field: { w: stage.field.w, h: f.y1 - 1 } }), false);
  }
});

test('full view §6: inFrame — a ground point inside the world the frame shows, its edges included', () => {
  const f = dungeonFrame(STAGES['woods-2'].circles);
  assert.equal(inFrame(f, { x: f.cx, y: f.cy }), true);
  for (const p of [{ x: f.x0, y: f.y0 }, { x: f.x1, y: f.y1 }, { x: f.x0, y: f.cy }, { x: f.cx, y: f.y1 }]) assert.equal(inFrame(f, p), true, 'the edge is inside');
  for (const p of [{ x: f.x0 - 0.001, y: f.cy }, { x: f.x1 + 0.001, y: f.cy }, { x: f.cx, y: f.y0 - 0.001 }, { x: f.cx, y: f.y1 + 0.001 }]) assert.equal(inFrame(f, p), false);
  // more than 400 from every circle (the old dark) and yet in the frame: the middle of woods-2's left edge strip
  const c = STAGES['woods-2'].circles;
  const p = { x: Math.min(...c.map((q) => q.x)) - 500, y: f.cy };
  assert.ok(Math.min(...c.map((q) => Math.hypot(p.x - q.x, p.y - q.y))) > 400);
  assert.equal(inFrame(f, p), true);
});

test('vision §3 / §7 (kept): the circles’ places relative to one another; woods-2’s boss wave; the greathorn’s HP (docs/SPEC-pve-view-35.md §3: 1500)', () => {
  const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const [a, b, c, e] = STAGES['woods-2'].circles;
  assert.deepEqual([d(a!, b!), d(a!, c!), d(a!, e!)], [800, 600, 1000]);
  const [p, q, r] = STAGES['woods-1'].circles;
  assert.equal(d(p!, q!), 940);
  assert.equal(r!.y - p!.y, 630);
  const boss = STAGES['woods-2'].waves[STAGES['woods-2'].bossWave!]!;
  assert.deepEqual(boss.spawns.map((s) => s.kind), ['stag', 'bloom', 'bloom']);
  // docs/SPEC-pve-view-35.md §3: 1000 → 1500
  assert.equal(MONSTERS.stag.hp, 1500);
});

test('stump summon: the stumpback summons on a clock (every 8 s: docs/SPEC-pve-view-35.md §3) and has no root spike', () => {
  assert.equal('spike' in MONSTERS.stump, false);
  assert.deepEqual(MONSTERS.stump.summon, { kind: 'mossling', count: 2, maxAlive: 3, firstMs: 4000, everyMs: 8_000, telegraphMs: 1500 });
});
