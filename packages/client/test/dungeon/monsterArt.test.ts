import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUNGEON_VIEW, MONSTERS, type MonsterKind } from '@typewizard/shared';
import {
  CAST_MS,
  CAST_POSE_MS,
  FALL_MS,
  FLASH_MS,
  HIT_POSE_MS,
  LUNGE_MS,
  RECOIL_MS,
  RESTING,
  STILL,
  WIDTH,
  breathe,
  castRecoil,
  compose,
  crouch,
  drawnWidth,
  easeHeight,
  fall,
  flashK,
  heave,
  lungeK,
  placeholderPose,
  plateHeight,
  poseFor,
  poseFrame,
  poseHeight,
  recoilK,
  shadowOf,
  sheetAnchor,
  sheetScale,
  standHeight,
  walk,
  windupLean,
  type PoseState,
} from '../../src/dungeon/monsterArt.js';
import { MONSTER_SHEETS, SHEET_PX_PER_UNIT } from '../../src/dungeon/monsterSheets.js';

/** docs/SPEC-pve-monster-art.md: the pose for a state (§3), the size on the stage and where the plates and the shadow go (§2), the motions (§4). */

const KINDS = Object.keys(MONSTERS) as MonsterKind[];
const st = (o: Partial<PoseState>): PoseState => ({ ...RESTING, ...o });

test('monsterArt §3: the pose table, every cell', () => {
  const rooted = { stance: 'rooted' } as const;
  // standing; frozen or stunned
  assert.deepEqual(KINDS.map((k) => poseFor(k, RESTING)), [0, 0, 0, 0]);
  assert.deepEqual(KINDS.map((k) => poseFor(k, st({ frozen: true, walking: true }))), [0, 0, 0, 0]);
  assert.deepEqual(KINDS.map((k) => poseFor(k, st({ stunned: true, walking: true }))), [0, 0, 0, 3]);
  assert.equal(poseFor('bloom', st({ ...rooted, frozen: true })), 1);
  assert.equal(poseFor('bloom', st({ ...rooted, stunned: true })), 1);
  // walking
  assert.deepEqual(KINDS.map((k) => poseFor(k, st({ walking: true }))), [1, 1, 0, 0]);
  // a melee wind-up (kept through the lunge as the blow lands); a summon
  for (const k of ['mossling', 'stump'] as const) {
    assert.equal(poseFor(k, st({ windup: 'melee' })), 2);
    assert.equal(poseFor(k, st({ lunging: true })), 2);
    // held, a wind-up shows nothing
    assert.equal(poseFor(k, st({ windup: 'melee', frozen: true })), 0);
  }
  assert.equal(poseFor('stump', st({ windup: 'summon' })), 3);
  // the sporebloom: rooted, the 0.5 s after its spore left, uprooting
  assert.equal(poseFor('bloom', st(rooted)), 1);
  assert.equal(poseFor('bloom', st({ ...rooted, castMs: 0 })), 2);
  assert.equal(poseFor('bloom', st({ ...rooted, castMs: CAST_POSE_MS - 1 })), 2);
  assert.equal(poseFor('bloom', st({ ...rooted, castMs: CAST_POSE_MS })), 1);
  assert.equal(CAST_POSE_MS, 500);
  assert.equal(poseFor('bloom', st({ stance: 'uprooting' })), 0);
  // the greathorn: telegraph, dash, winded
  assert.equal(poseFor('stag', st({ telegraphing: true })), 1);
  assert.equal(poseFor('stag', st({ dashing: true, walking: true })), 2);
  assert.equal(poseFor('stag', st({ stance: 'winded' })), 3);
  assert.equal(poseFor('stag', st({ frozen: true })), 0);
  // the 0.2 s after a hit: the mossling and the sporebloom flinch (over anything else), the other two keep their pose
  assert.equal(HIT_POSE_MS, 200);
  for (const s of [RESTING, st({ walking: true }), st({ windup: 'melee' }), st({ frozen: true }), st(rooted)]) {
    assert.equal(poseFor('mossling', { ...s, hitMs: 0 }), 3);
    assert.equal(poseFor('bloom', { ...s, hitMs: HIT_POSE_MS - 1 }), 3);
    assert.equal(poseFor('mossling', { ...s, hitMs: HIT_POSE_MS }), poseFor('mossling', s));
  }
  for (const s of [RESTING, st({ walking: true }), st({ windup: 'melee' }), st({ windup: 'summon' }), st({ telegraphing: true }), st({ dashing: true }), st({ stance: 'winded' })]) {
    assert.equal(poseFor('stump', { ...s, hitMs: 0 }), poseFor('stump', s));
    assert.equal(poseFor('stag', { ...s, hitMs: 0 }), poseFor('stag', s));
  }
});

test('monsterArt §1: the placeholder stands in for a pose until the sheet is in', () => {
  assert.deepEqual([0, 1, 2, 3].map((p) => placeholderPose('mossling', p as 0)), [0, 0, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map((p) => placeholderPose('stump', p as 0)), [0, 0, 0, 0]);
  // the sporebloom opens up to cast; the greathorn lowers its head to aim and dash, hangs it winded
  assert.deepEqual([0, 1, 2, 3].map((p) => placeholderPose('bloom', p as 0)), [0, 0, 1, 0]);
  assert.deepEqual([0, 1, 2, 3].map((p) => placeholderPose('stag', p as 0)), [0, 1, 1, 2]);
});

test('monsterArt §2: each kind is as wide on the stage as its placeholder was; a sheet is twice that in px', () => {
  // the placeholder pictures' widths (DungeonScene makeArt): the blob 2 r; the stump 2 r and 8 of roots each side; the
  // sporebloom's leaves ±24; the greathorn's tail at −46 to its antler tips at +76
  assert.deepEqual(WIDTH, { mossling: 40, stump: 104, bloom: 48, stag: 122 });
  for (const k of KINDS) {
    const sh = MONSTER_SHEETS[k];
    assert.ok(Math.abs(drawnWidth(k) - WIDTH[k]) < 1e-9, k);
    assert.equal(sh.ref, WIDTH[k] * SHEET_PX_PER_UNIT);
    assert.equal(sheetScale(k), 1 / SHEET_PX_PER_UNIT);
    assert.equal(sh.file, `dungeon_${k}.webp`);
    // four equal cells; the feet in the middle of a cell, `foot` px over its bottom edge; every pose fits its cell
    assert.deepEqual(poseFrame(sh, 2), { x: 2 * sh.cell[0], y: 0, w: sh.cell[0], h: sh.cell[1] });
    assert.deepEqual(sheetAnchor(sh), { x: 0.5, y: 1 - sh.foot / sh.cell[1] });
    for (const top of sh.tops) assert.ok(top > 0 && top + sh.foot <= sh.cell[1], k);
    assert.ok(sh.ref <= sh.cell[0]);
  }
  assert.equal(SHEET_PX_PER_UNIT, 2);
});

test('monsterArt §2: the HP bar and the name go with the picture’s height — up for a taller pose, never under the standing one', () => {
  for (const k of KINDS) {
    const sh = MONSTER_SHEETS[k];
    assert.equal(standHeight(k), sh.tops[0] / SHEET_PX_PER_UNIT);
    for (const p of [0, 1, 2, 3] as const) {
      assert.equal(poseHeight(k, p), sh.tops[p] / SHEET_PX_PER_UNIT);
      assert.equal(plateHeight(k, p), Math.max(standHeight(k), poseHeight(k, p)));
      assert.ok(plateHeight(k, p) >= poseHeight(k, p), 'the plates never cover the head');
    }
  }
  // the mossling reared up and the stumpback's raised arms push the name up; a wilted bloom or a hung head does not pull it down
  assert.ok(plateHeight('mossling', 2) > plateHeight('mossling', 0));
  assert.ok(plateHeight('stump', 2) > plateHeight('stump', 0) * 1.2);
  assert.equal(plateHeight('bloom', 3), standHeight('bloom'));
  assert.equal(plateHeight('stag', 3), standHeight('stag'));
  // a sheet of another height moves them with it
  const tall = { ...MONSTER_SHEETS.mossling, tops: [190, 158, 228, 188] as const };
  assert.equal(plateHeight('mossling', 0, tall), 2 * plateHeight('mossling', 0));
  // they glide after the height (no jump with the pose), and get there
  const a = easeHeight(50, 70, 16);
  assert.ok(a > 50 && a < 70);
  assert.ok(Math.abs(easeHeight(50, 70, 2000) - 70) < 1e-6);
  assert.equal(easeHeight(50, 70, 0), 50);
});

test('monsterArt §2: the contact shadow — about the body’s width, flattened by the slant, mostly behind the feet', () => {
  const tilt = DUNGEON_VIEW.TILT;
  for (const k of KINDS) {
    const s = shadowOf(k, tilt);
    assert.ok(s.w > WIDTH[k] * 0.85 && s.w <= WIDTH[k], k);
    assert.ok(s.h < s.w * tilt + 1e-9 && s.h > 0, k);
    assert.ok(s.dy < 0 && s.dy > -s.h / 2 && s.dx > 0, k);
    assert.ok(Math.abs(shadowOf(k, tilt / 2).h - s.h / 2) < 1e-9);
  }
});

test('monsterArt §4: the motions — sizes, lengths, and that each ends where it began', () => {
  // breathing: ±3 % of its height every 2 s, each monster at its own phase
  let lo = 1;
  let hi = 1;
  for (let t = 0; t < 2000; t += 10) {
    const b = breathe(t, 7);
    lo = Math.min(lo, b.sy);
    hi = Math.max(hi, b.sy);
    assert.equal(b.ox, 0);
    assert.equal(b.oy, 0);
  }
  assert.ok(Math.abs(hi - 1.03) < 1e-3 && Math.abs(lo - 0.97) < 1e-3);
  assert.ok(Math.abs(breathe(0, 7).sy - breathe(2000, 7).sy) < 1e-9);
  assert.notEqual(breathe(500, 1).sy, breathe(500, 2).sy);
  // winded: bigger and slower
  let hv = 0;
  for (let t = 0; t < 1300; t += 10) hv = Math.max(hv, heave(t, 3).sy);
  assert.ok(hv > hi + 0.02);
  assert.ok(Math.abs(heave(0, 3).sy - heave(1300, 3).sy) < 1e-9);

  // walking: the mossling hops highest, the stumpback steps slowest, the sporebloom sways most; never under the ground
  const range = (k: MonsterKind, speed: number) => {
    let up = 0;
    let sway = 0;
    let steps = 0;
    let was = 0;
    for (let t = 0; t < 4000; t += 5) {
      const w = walk(k, speed, t, 1);
      assert.ok(w.oy <= 1e-9, 'feet on or over the ground');
      up = Math.max(up, -w.oy);
      sway = Math.max(sway, Math.abs(w.rot));
      if (was > 0.5 && -w.oy <= 0.5) steps++;
      was = -w.oy;
    }
    return { up, sway, steps };
  };
  const own = Object.fromEntries(KINDS.map((k) => [k, range(k, MONSTERS[k].speed)])) as Record<MonsterKind, ReturnType<typeof range>>;
  assert.ok(own.mossling.up > own.stag.up && own.stag.up > own.stump.up && own.stump.up >= own.bloom.up);
  assert.ok(own.stump.steps < own.bloom.steps && own.bloom.steps < own.mossling.steps && own.mossling.steps < own.stag.steps);
  assert.ok(own.bloom.sway > own.mossling.sway && own.bloom.sway > own.stump.sway && own.bloom.sway > own.stag.sway);
  // …slowed (frost), it steps less often and smaller; stopped, it is still
  const slow = range('mossling', MONSTERS.mossling.speed / 2);
  assert.ok(slow.steps < own.mossling.steps && slow.up < own.mossling.up);
  assert.ok(Math.abs(slow.up - own.mossling.up / 2) < 0.05);
  assert.deepEqual(walk('stump', 0, 1234, 0), { ...STILL, oy: -0 });

  // a melee wind-up: back and up, more and more
  assert.deepEqual(windupLean(0), { ox: -0, oy: 0, sx: 1, sy: 1, rot: -0 });
  const w1 = windupLean(1);
  assert.ok(w1.rot < 0 && w1.ox < 0 && w1.sy > 1);
  assert.ok(windupLean(0.5).sy < w1.sy && windupLean(0.5).rot > w1.rot);
  // the lunge: out and back in about 0.2 s
  assert.equal(LUNGE_MS, 200);
  assert.equal(lungeK(0), 0);
  assert.ok(Math.abs(lungeK(LUNGE_MS / 2) - 1) < 1e-9);
  assert.equal(lungeK(LUNGE_MS), 0);
  // the summon: lower, trembling
  assert.ok(crouch(1, 0, 1).sy < 1 && crouch(1, 0, 1).sx > 1);
  assert.notEqual(crouch(1, 0, 1).ox, crouch(1, 40, 1).ox);
  assert.equal(crouch(0, 40, 1).ox, 0);
  // the cast: it shrinks back first, then springs open past its size, and is itself again at the end
  assert.ok(castRecoil(CAST_MS * 0.3 - 1).sy < 0.86);
  let open = 0;
  for (let t = CAST_MS * 0.3; t < CAST_MS; t += 5) open = Math.max(open, castRecoil(t).sy);
  assert.ok(open > 1.03);
  assert.equal(castRecoil(CAST_MS), STILL);
  assert.ok(Math.abs(castRecoil(CAST_MS - 0.001).sy - 1) < 1e-3);
  assert.ok(CAST_MS <= CAST_POSE_MS);
  // a hit: a white flash and a flinch of about 0.15 s
  assert.equal(RECOIL_MS, 150);
  assert.ok(flashK(0) > 0.8 && flashK(FLASH_MS) === 0 && flashK(FLASH_MS / 2) < flashK(0));
  assert.ok(Math.abs(recoilK(RECOIL_MS / 2) - 1) < 1e-9);
  assert.equal(recoilK(RECOIL_MS), 0);
  assert.equal(recoilK(-1), 0);
  // the fall: flat, wide, sinking, faded out at 0.35 s
  assert.equal(FALL_MS, 350);
  assert.deepEqual(fall(0), { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0, alpha: 1 });
  const mid = fall(FALL_MS / 2);
  assert.ok(mid.sy < 0.6 && mid.sx > 1.15 && mid.oy > 0 && mid.alpha > 0 && mid.alpha < 1);
  const end = fall(FALL_MS);
  assert.ok(end.sy < 0.35 && end.alpha === 0);
  for (let t = 0; t < FALL_MS; t += 10) assert.ok(fall(t + 10).sy <= fall(t).sy && fall(t + 10).alpha <= fall(t).alpha);

  // motions stack: shifts and turns add, scales multiply
  assert.deepEqual(compose({ ox: 1, oy: 2, sx: 2, sy: 3, rot: 0.1 }, { ox: 3, oy: 4, sx: 0.5, sy: 2, rot: 0.2 }), { ox: 4, oy: 6, sx: 1, sy: 6, rot: 0.1 + 0.2 });
});
