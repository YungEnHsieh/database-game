import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { CHAPTER_IDS } from '@typewizard/shared';
import { BACKGROUND_FILE } from '../../src/assets/manifest.js';
import { CHAPTER_ART, CHAPTER_MIST, CLOUD_SEA, LOCKER_FROM_PREP, chapterMapArt, lockerCloseWay, lockerPath, stagePath } from '../../src/dungeon/chapterLayout.js';
import { MAP_ARRIVAL_CAP_MS, capWait } from '../../src/dungeon/mapEntry.js';

/** docs/SPEC-pve-entry-smooth.md: what START loads ahead of the chapter map, the wait before the clouds part, the locker's address. */

const ASSETS = new URL('../../public/assets/', import.meta.url);

test('entry smooth §1.1: a chapter map\'s pictures are every file its page draws, each once, and all shipped', () => {
  for (const c of CHAPTER_IDS) {
    const art = chapterMapArt(c);
    const t = CHAPTER_ART[c];
    assert.deepEqual(new Set(art.sprites), new Set([t.island, CHAPTER_MIST, CLOUD_SEA.file, ...t.areas.map((a) => a.file), ...t.areas.map((a) => a.fog)]));
    assert.equal(new Set(art.sprites).size, art.sprites.length, 'no file twice');
    assert.equal(art.sprites.length, 3 + 2 * t.areas.length);
    assert.equal(art.hit, t.hit);
    assert.ok(!art.sprites.includes(art.hit), 'the hit map is read, not decoded for drawing');
    assert.deepEqual(art.backgrounds, [BACKGROUND_FILE], 'the open sky of the dungeon pages');
    for (const f of [...art.sprites, art.hit]) assert.ok(existsSync(new URL(`sprites/${f}`, ASSETS)), f);
    for (const f of art.backgrounds) assert.ok(existsSync(new URL(`backgrounds/${f}`, ASSETS)), f);
  }
});

/** A fake clock: timers run only when `advance` passes them. */
function fakeClock() {
  let now = 0;
  const timers: { at: number; f: () => void }[] = [];
  return {
    timer: (f: () => void, ms: number) => void timers.push({ at: now + ms, f }),
    async advance(ms: number) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.f();
      }
      await new Promise((r) => setImmediate(r));
    },
  };
}

test('entry smooth §1.2: the clouds wait for the pictures, at most MAP_ARRIVAL_CAP_MS', async () => {
  assert.equal(MAP_ARRIVAL_CAP_MS, 1000);
  // ready before the cap
  {
    const clock = fakeClock();
    let done!: () => void;
    const got: string[] = [];
    void capWait(new Promise<void>((r) => (done = r)), MAP_ARRIVAL_CAP_MS, clock.timer).then((w) => got.push(w));
    await clock.advance(400);
    assert.deepEqual(got, []);
    done();
    await clock.advance(0);
    assert.deepEqual(got, ['ready']);
    await clock.advance(1000);
    assert.deepEqual(got, ['ready'], 'once');
  }
  // never ready: the cap
  {
    const clock = fakeClock();
    const got: string[] = [];
    void capWait(new Promise<void>(() => {}), MAP_ARRIVAL_CAP_MS, clock.timer).then((w) => got.push(w));
    await clock.advance(999);
    assert.deepEqual(got, []);
    await clock.advance(1);
    assert.deepEqual(got, ['cap']);
  }
  // a failure counts as done (it only arrives later)
  {
    const clock = fakeClock();
    assert.equal(await capWait(Promise.reject(new Error('x')), MAP_ARRIVAL_CAP_MS, clock.timer), 'ready');
  }
});

test('entry smooth §2: the locker lies over the 備戰室 at its address + /wizard; closing goes back only when the 備戰室 opened it', () => {
  assert.equal(lockerPath(stagePath('woods-1')), '/chapter/woods/1/wizard');
  assert.equal(lockerCloseWay(LOCKER_FROM_PREP), 'back');
  assert.equal(lockerCloseWay(structuredClone(LOCKER_FROM_PREP)), 'back', 'as the history keeps it');
  for (const s of [null, undefined, {}, { lockerFromPrep: 'true' }, { bookFromMap: true }, 'lockerFromPrep']) assert.equal(lockerCloseWay(s), 'replace');
});
