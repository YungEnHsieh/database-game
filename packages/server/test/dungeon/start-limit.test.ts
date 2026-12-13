/**
 * docs/SPEC-pve-launch.md §1: one account starts at most START_LIMIT runs in any START_WINDOW_MS; the others are refused,
 * other accounts are not affected, and the window slides.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DungeonRuns, START_LIMIT, START_WINDOW_MS } from '../../src/dungeon/DungeonRuns.js';
import { words } from '../support/duel.js';

test('start limit: the seventh start within a minute is refused, a minute later allowed', () => {
  let now = 1_000_000;
  const runs = new DungeonRuns(words, { realtime: false, clock: () => now });
  for (let i = 0; i < START_LIMIT; i++) {
    assert.equal(runs.mayStart(1), true, `start ${i + 1}`);
    now += 1_000;
  }
  assert.equal(runs.mayStart(1), false);
  assert.equal(runs.mayStart(1), false, 'a refused start does not count, and is still refused');
  assert.equal(runs.mayStart(2), true, 'another account');
  // the first start leaves the window: one more is allowed, then refused again
  now = 1_000_000 + START_WINDOW_MS;
  assert.equal(runs.mayStart(1), true);
  assert.equal(runs.mayStart(1), false);
});
