/** `npm run calibrate` still runs: 6 games on tier:4-4, the live database missing (read-only tool; writes nothing). Run with: npm test */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('calibrate --words tier:4-4 runs', () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'test/calibrate.ts', '--words', 'tier:4-4'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, MATCH_DB_FILE: 'test/no-such.sqlite', GAMES: '6' },
    encoding: 'utf8',
  });
  assert(r.status === 0, `calibrate exited ${r.status}: ${r.stderr}`);
});
