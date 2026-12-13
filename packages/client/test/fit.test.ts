/**
 * docs/SPEC-small-window-fit.md §3.1: the lobby's scale (ui/fit.ts fitScale). DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PHONE_UI_BASE, UI_BASE, fitScale } from '../src/ui/fit.js';

const base = { w: 1320, h: 700 };

test('fit: at or above the design size → 1 (never enlarged)', () => {
  assert.equal(fitScale(1320, 700, base), 1);
  assert.equal(fitScale(1440, 900, base), 1);
  assert.equal(fitScale(3840, 2160, base), 1);
});

test('fit: only the width short → w / base.w', () => {
  assert.equal(fitScale(990, 900, base), 990 / 1320);
});

test('fit: only the height short → h / base.h', () => {
  assert.equal(fitScale(1600, 630, base), 630 / 700);
});

test('fit: both short → the smaller ratio', () => {
  assert.equal(fitScale(821, 462, base), Math.min(821 / 1320, 462 / 700));
  assert.equal(fitScale(1216, 684, base), Math.min(1216 / 1320, 684 / 700));
  assert.equal(fitScale(1000, 300, base), 300 / 700);
});

test('fit: tiny, zero, negative or unmeasured sizes never give 0 or less', () => {
  for (const [w, h] of [
    [1, 1],
    [0.5, 900],
    [0, 0],
    [0, 600],
    [-10, 500],
    [Number.NaN, 400],
    [Number.POSITIVE_INFINITY, 400],
  ] as const) {
    const k = fitScale(w, h, base);
    assert.ok(k > 0 && k <= 1, `${w}×${h} → ${k}`);
  }
  assert.equal(fitScale(0, 0, base), 1, 'not measured yet: as large enough');
});

test('fit: the lobby design size is defined and positive', () => {
  assert.ok(UI_BASE.w > 0 && UI_BASE.h > 0);
});

test('fit: phone mode (docs/SPEC-mobile-playable.md §1.2) — 390 wide, any height: narrower shrinks, wider and any height do not', () => {
  assert.equal(fitScale(390, 844, PHONE_UI_BASE), 1);
  assert.equal(fitScale(430, 560, PHONE_UI_BASE), 1);
  assert.equal(fitScale(390, 200, PHONE_UI_BASE), 1);
  assert.equal(fitScale(360, 560, PHONE_UI_BASE), 360 / 390);
  assert.equal(fitScale(320, 568, PHONE_UI_BASE), 320 / 390);
  assert.equal(fitScale(0, 0, PHONE_UI_BASE), 1);
});
