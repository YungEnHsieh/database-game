import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STAGES, WORLD_H, WORLD_W, type StageId } from '@typewizard/shared';
import { camera, coverRect, coverScale } from '../../src/dungeon/camera.js';
import { PURIFY, RESULTS_HOLD_CAP_MS, SCROLL_OPEN_MS, inscribed, lineWidth, moteSchedule, resultsHoldMs, span, sweepRadius, wrapWords } from '../../src/dungeon/purify.js';

/** docs/SPEC-pve-run-polish.md §1 (the painted ground covers the window) and §3 (the scroll, the purification, the card's wait). */

test('coverScale: 1 in a 16:9 window; a taller or a wider window grows the picture until it reaches every edge', () => {
  assert.equal(coverScale(1600, 900, WORLD_W, WORLD_H), 1);
  assert.equal(coverScale(800, 450, WORLD_W, WORLD_H), 1);
  // §1's three windows
  assert.ok(Math.abs(coverScale(1280, 900, WORLD_W, WORLD_H) - 1.25) < 1e-12);
  assert.ok(Math.abs(coverScale(1920, 800, WORLD_W, WORLD_H) - 1.35) < 1e-12);
  assert.equal(coverScale(0, 900, WORLD_W, WORLD_H), 1);
  for (const [w, h] of [[1600, 900], [1280, 900], [1920, 800], [500, 1200], [2560, 600]] as const) {
    const k = coverScale(w, h, WORLD_W, WORLD_H);
    assert.ok(k >= 1);
    // the frame is fitted inside the window (scale s, centred): the grown picture's rectangle on screen holds the window
    const s = Math.min(w / WORLD_W, h / WORLD_H);
    const ox = (w - WORLD_W * s) / 2;
    const oy = (h - WORLD_H * s) / 2;
    const r = coverRect(k, WORLD_W, WORLD_H);
    assert.ok(ox + r.x * s <= 1e-9 && oy + r.y * s <= 1e-9);
    assert.ok(ox + (r.x + r.w) * s >= w - 1e-9 && oy + (r.y + r.h) * s >= h - 1e-9);
    // and no bigger than it must be: one pair of edges is exactly the window's
    assert.ok(Math.abs(r.w * s - w) < 1e-9 || Math.abs(r.h * s - h) < 1e-9);
    // about the frame's middle, keeping its shape
    assert.ok(Math.abs(r.x + r.w / 2 - WORLD_W / 2) < 1e-9 && Math.abs(r.y + r.h / 2 - WORLD_H / 2) < 1e-9);
    assert.ok(Math.abs(r.w / r.h - WORLD_W / WORLD_H) < 1e-9);
  }
  assert.deepEqual(coverRect(1, WORLD_W, WORLD_H), { x: 0, y: 0, w: WORLD_W, h: WORLD_H });
});

test('wrapWords: one line when it fits; else as few lines as fit, as even as they can be; every word once, in order', () => {
  const space = 10;
  assert.deepEqual(wrapWords([], space, 100), []);
  assert.deepEqual(wrapWords([30, 30, 30], space, 110), [[0, 1, 2]]);
  // 30+10+30+10+30 = 110 > 100: two lines; greedy would be [0,1],[2] (70 / 30) — the even split is the same count, narrower
  assert.deepEqual(wrapWords([30, 30, 30], space, 100), [[0, 1], [2]]);
  // greedy [0,1,2],[3] is 100 / 20; evened: [0,1],[2,3] is 70 / 60
  assert.deepEqual(wrapWords([20, 40, 20, 30], space, 100), [[0, 1], [2, 3]]);
  // a word wider than the line has a line to itself
  assert.deepEqual(wrapWords([20, 300, 20], space, 100), [[0], [1], [2]]);
  for (const id of Object.keys(STAGES) as StageId[]) {
    const words = STAGES[id].inscription;
    const ws = words.map((w) => w.length * 26);
    for (const maxW of [200, 400, 700, 2000]) {
      const lines = wrapWords(ws, 12, maxW);
      assert.deepEqual(lines.flat(), words.map((_, i) => i));
      for (const l of lines) assert.ok(l.length === 1 || lineWidth(l, ws, 12) <= maxW);
    }
    assert.equal(wrapWords(ws, 12, 2000).length, 1);
  }
  assert.equal(lineWidth([0, 2], [10, 99, 30], 5), 45);
});

test('resultsHoldMs: cleared with the inscription typed waits for the purification, never past 3 s; a failure a beat, as before', () => {
  assert.equal(RESULTS_HOLD_CAP_MS, 3000);
  assert.equal(resultsHoldMs('cleared', true), Math.min(PURIFY.totalMs, 3000));
  assert.ok(resultsHoldMs('cleared', true) >= PURIFY.flashAt + PURIFY.flashMs);
  assert.ok(resultsHoldMs('cleared', true) <= RESULTS_HOLD_CAP_MS);
  assert.equal(resultsHoldMs('cleared', false), 1600);
  assert.equal(resultsHoldMs('failed', false), 500);
  assert.equal(resultsHoldMs('failed', true), 500);
  assert.equal(resultsHoldMs('abandoned', false), 0);
  assert.equal(resultsHoldMs('aborted', false), 0);
  assert.equal(inscribed(null), false);
  assert.equal(inscribed({ words: ['a', 'b'], done: 1 }), false);
  assert.equal(inscribed({ words: ['a', 'b'], done: 2 }), true);
});

test('PURIFY: about 2.5 s — the scroll shut (0.6 s) as the rings leave, the ground swept in 1.2 s, my circle flashing last', () => {
  assert.equal(SCROLL_OPEN_MS, 500);
  assert.equal(PURIFY.rollMs, 600);
  assert.equal(PURIFY.sweepMs, 1200);
  assert.equal(PURIFY.totalMs, 2500);
  assert.ok(PURIFY.glowMs < PURIFY.rollMs && PURIFY.sweepAt <= PURIFY.rollMs);
  assert.ok(PURIFY.flashAt >= PURIFY.sweepAt + PURIFY.sweepMs);
  assert.ok(PURIFY.flashAt + PURIFY.flashMs <= PURIFY.totalMs);
  assert.ok(PURIFY.motes >= 24 && PURIFY.motes <= 60);
  assert.equal(span(100, 200, 50), 0);
  assert.equal(span(225, 200, 50), 0.5);
  assert.equal(span(900, 200, 50), 1);
});

test('sweepRadius, moteSchedule: the rings reach every corner the window shows; each mote rises when its nearest ring reaches it, within the sweep', () => {
  assert.equal(sweepRadius([], { x0: 0, x1: 1, y0: 0, y1: 1 }), 0);
  assert.equal(sweepRadius([{ x: 0, y: 0 }], { x0: -3, x1: 3, y0: -4, y1: 4 }), 5);
  // the nearest circle counts
  assert.equal(sweepRadius([{ x: 0, y: 0 }, { x: 10, y: 0 }], { x0: 0, x1: 10, y0: 0, y1: 5 }), 5);
  for (const id of Object.keys(STAGES) as StageId[]) {
    const { circles } = STAGES[id];
    const f = camera(circles).frame;
    const box = { x0: f.x0, x1: f.x1, y0: f.y0, y1: f.y1 };
    const r = sweepRadius(circles, box);
    assert.ok(r > 0);
    let a = 7;
    const rnd = () => ((a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296);
    const motes = moteSchedule(circles, box, PURIFY.motes, r / PURIFY.sweepMs, rnd);
    assert.equal(motes.length, PURIFY.motes);
    for (const [i, m] of motes.entries()) {
      assert.ok(m.x >= box.x0 && m.x <= box.x1 && m.y >= box.y0 && m.y <= box.y1);
      assert.ok(m.at >= 0 && m.at <= PURIFY.sweepMs + 1e-9);
      if (i) assert.ok(m.at >= motes[i - 1]!.at);
      const d = Math.min(...circles.map((c) => Math.hypot(c.x - m.x, c.y - m.y)));
      assert.ok(Math.abs(m.at - d / (r / PURIFY.sweepMs)) < 1e-9);
    }
  }
});
