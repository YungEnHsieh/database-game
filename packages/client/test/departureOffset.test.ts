/** A teleport's departure stays where the wizard stood, whatever the view's own scale (the dungeon draws it 1.25×). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BODY, departureOffset } from '../src/scene/feetRing.js';

test('departure offset: back to the old spot in parent units, at any view scale', () => {
  for (const k of [1, 1.25, 0.8]) {
    const o = departureOffset(-200, 60, k, k);
    // body units × BODY × the view's scale = the parent's units
    assert.ok(Math.abs(o.x * BODY * k - -200) < 1e-9);
    assert.ok(Math.abs(o.y * BODY * k - 60) < 1e-9);
  }
  assert.deepEqual(departureOffset(0, 0), { x: 0, y: 0 });
  assert.equal(departureOffset(BODY, 0, 0, 0).x, 1, 'a scale of 0 (not laid out yet) reads as 1');
});
