/**
 * docs/SPEC-pve-run-polish.md §2, §4: the 備戰室's stage picture (every stage's ground, its circles where the run's camera
 * draws them), the monsters' portraits, and how the grimoire lying over the map closes. DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DUNGEON, DUNGEON_VIEW, MONSTERS, STAGES, WORLD_H, WORLD_W, dungeonFrame, frameProject, type MonsterKind, type StageId } from '@typewizard/shared';
import { tierOf } from '../../src/assets/tiers.js';
import { stageMonsters } from '../../src/dungeon/chapterLayout.js';
import { BOOK_FROM_MAP, bookCloseWay } from '../../src/dungeon/grimoire.js';
import { STAGE_CIRCLE, STAGE_GROUND, STAGE_PICTURE_ASPECT, monsterPortrait, pictureCircles } from '../../src/dungeon/stageArt.js';

const asset = (path: string) => new URL(`../../public/assets/${path}`, import.meta.url);
const stages = Object.keys(STAGES) as StageId[];

test('stage picture: every stage has its ground, the files are shipped, and it is the table the run draws from', () => {
  for (const id of stages) {
    const g = STAGE_GROUND[id];
    assert.ok(g, `${id} has a ground`);
    for (const f of [g.base, g.overlay]) if (f) assert.ok(existsSync(asset(`backgrounds/${f}`)), `${id}: backgrounds/${f}`);
  }
  assert.deepEqual(Object.keys(STAGE_GROUND).sort(), [...stages].sort(), 'no ground for a stage that is not one');
  // the run's own table (scene/dungeon/DungeonScene.ts GROUND_ART, the source): the same rows, read from its text (the
  // scene needs Pixi, so it is not imported here)
  const scene = readFileSync(new URL('../../src/scene/dungeon/DungeonScene.ts', import.meta.url), 'utf8');
  const table = /const GROUND_ART[^=]*=\s*\{([\s\S]*?)\n\};/.exec(scene)?.[1];
  assert.ok(table, 'DungeonScene GROUND_ART found');
  const rows = [...table.matchAll(/'([\w-]+)':\s*\{\s*base:\s*'([^']+)'(?:,\s*overlay:\s*'([^']+)')?\s*\}/g)];
  const run = Object.fromEntries(rows.map(([, id, base, overlay]) => [id, overlay ? { base, overlay } : { base }]));
  assert.deepEqual(run, STAGE_GROUND);
  assert.ok(existsSync(asset(`backgrounds/${STAGE_CIRCLE.file}`)));
  assert.ok(scene.includes(`file: '${STAGE_CIRCLE.file}', side: (1021 / 390) * DUNGEON.CIRCLE_R`), 'the painted circle is the run\'s (CIRCLE_ART)');
});

test('stage picture: the circles sit where the run\'s camera draws them, inside the picture, one of them the start', () => {
  assert.equal(STAGE_PICTURE_ASPECT, WORLD_W / WORLD_H);
  for (const id of stages) {
    const def = STAGES[id];
    const f = dungeonFrame(def.circles);
    const cs = pictureCircles(id);
    assert.equal(cs.length, def.circles.length, id);
    assert.deepEqual(cs.map((c) => c.start), def.circles.map((_, i) => i === def.start), `${id}: the start circle`);
    cs.forEach((c, i) => {
      const p = frameProject(f, def.circles[i]!.x, def.circles[i]!.y);
      assert.ok(Math.abs((c.x / 100) * WORLD_W - p.x) < 1e-6 && Math.abs((c.y / 100) * WORLD_H - p.y) < 1e-6, `${id} circle ${i}: the camera's place`);
      // the painted circle's box: its side on the ground at the frame's scale, squeezed by the tilt
      const w = (c.w / 100) * WORLD_W;
      const h = (c.h / 100) * WORLD_H;
      assert.ok(Math.abs(w - STAGE_CIRCLE.side * f.scale) < 1e-6 && Math.abs(h - w * DUNGEON_VIEW.TILT) < 1e-6, `${id} circle ${i}: its size`);
      assert.ok(w > 2 * DUNGEON.CIRCLE_R * f.scale, 'the picture is wider than the ring it holds');
      assert.ok(c.x - c.w / 2 > 0 && c.x + c.w / 2 < 100 && c.y - c.h / 2 > 0 && c.y + c.h / 2 < 100, `${id} circle ${i}: whole inside the picture`);
    });
  }
  // woods-1: three circles, two above and the start below the middle (docs/SPEC-pve-full-view.md's frame)
  const [a, b, c] = pictureCircles('woods-1');
  assert.ok(a!.x < 50 && b!.x > 50 && Math.abs(a!.y - b!.y) < 1e-9 && c!.y > a!.y && Math.abs(c!.x - 50) < 1e-9 && c!.start);
});

test('monster portraits: one shipped file per kind, in a tier (5: loaded when the 備戰室 shows them); a stage lists its kinds once', () => {
  for (const k of Object.keys(MONSTERS) as MonsterKind[]) {
    const f = monsterPortrait(k);
    assert.equal(f, `monster_${k}.webp`);
    assert.ok(existsSync(asset(`sprites/${f}`)), f);
    assert.equal(tierOf(`assets/sprites/${f}`), 5);
  }
  assert.equal(tierOf('assets/sprites/dungeon_scroll.webp'), 5);
  for (const id of stages) {
    const ms = stageMonsters(id);
    assert.equal(new Set(ms).size, ms.length, id);
  }
});

test('grimoire over the map: opened from the map it closes by going back; opened by its address the entry becomes the map\'s', () => {
  assert.equal(bookCloseWay(BOOK_FROM_MAP), 'back');
  assert.equal(bookCloseWay({ ...BOOK_FROM_MAP }), 'back', 'the state as the browser hands it back (a copy)');
  for (const s of [null, undefined, {}, { bookFromMap: false }, { bookFromMap: 1 }, 'bookFromMap', 7]) assert.equal(bookCloseWay(s), 'replace');
});
