/**
 * docs/SPEC-connection-warning.md acceptance: lagWatch.ts — a ping unanswered over LAG_SLOW_MS or a round trip over it
 * shows 連線不穩 at once; it clears only after LAG_CLEAR_MS of fine checks; normal pings never trigger it.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAG_CLEAR_MS, LAG_SLOW_MS, LagWatch } from '../src/lagWatch.js';

test('normal pings (answered within a second) never show the warning', () => {
  const w = new LagWatch();
  for (let t = 0; t < 20_000; t += 500) {
    // a ping every 2 s, answered after 180 ms
    const sentAt = Math.floor(t / 2000) * 2000;
    const pending = t - sentAt < 180 ? sentAt : null;
    assert.equal(w.check(pending, 180, t), false, `t=${t}`);
  }
});

test('a ping unanswered past LAG_SLOW_MS shows it before the pong comes back', () => {
  const w = new LagWatch();
  assert.equal(w.check(0, 150, LAG_SLOW_MS), false);
  assert.equal(w.check(0, 150, LAG_SLOW_MS + 1), true);
});

test('a round trip over LAG_SLOW_MS shows it', () => {
  const w = new LagWatch();
  assert.equal(w.check(null, LAG_SLOW_MS + 200, 0), true);
});

test('it clears only after LAG_CLEAR_MS of fine checks', () => {
  const w = new LagWatch();
  assert.equal(w.check(null, 3000, 0), true);
  assert.equal(w.check(null, 150, 500), true);
  assert.equal(w.check(null, 150, 500 + LAG_CLEAR_MS - 1), true);
  // a bad check in between starts the wait over
  assert.equal(w.check(null, 1500, 3600), true);
  assert.equal(w.check(null, 150, 4000), true);
  assert.equal(w.check(null, 150, 4000 + LAG_CLEAR_MS - 1), true);
  assert.equal(w.check(null, 150, 4000 + LAG_CLEAR_MS), false);
});

test('reset (socket closed) clears it at once', () => {
  const w = new LagWatch();
  assert.equal(w.check(null, 5000, 0), true);
  w.reset();
  assert.equal(w.check(null, 150, 100), false);
});
