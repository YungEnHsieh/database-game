/**
 * Imported first by every simulation test file (one process per file under `node --test`):
 * - v2.23.1: each test starts Math.random from this run's seed, so `SEED=N npm test` replays any one of them;
 *   a failing test prints the seed.
 * - spec v2.12 §5: the file's simulations create no files under DATA_DIR.
 * - SPEC-tick-order §4.9: how many event times were checked (non-decreasing) in this file.
 */
import { enableTrialWeapons } from '@typewizard/shared';
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach } from 'node:test';
import { dataDir } from '../../src/matchlog.js';
import { eventTimesChecked, listDataDir } from './invariants.js';
import { SEED, seeded } from './seed.js';

// docs/SPEC-star-staff.md: the tests cover the trial weapons too
enableTrialWeapons();

const dataFilesBefore = listDataDir();

beforeEach(() => {
  Math.random = seeded(SEED);
});

afterEach((t) => {
  if (!t.passed) console.log(`# ${t.name} failed — replay with SEED=${SEED} npm test`);
});

after(() => {
  const added = listDataDir().filter((f) => !dataFilesBefore.includes(f));
  assert(added.length === 0, `the simulations created files under ${dataDir()}: ${added.join(', ')}`);
  if (eventTimesChecked) console.log(`event t non-decreasing: ${eventTimesChecked} events checked`);
});
