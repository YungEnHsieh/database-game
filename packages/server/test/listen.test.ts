/**
 * v2.20.1: listenTarget (spec v2.20.1 §1.1) — LISTEN_PATH relative to INIT_CWD, absolute as is,
 * unset → PORT (default 8090); v2.28.2 HOST (port mode only, empty = unset). Pure; opens nothing. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { listenTarget } from '../src/listen.js';

function check(name: string, actual: unknown, expected: unknown): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${name} — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
}

test('listenTarget', () => {
  const base = resolve('/', 'repo');
  check('no LISTEN_PATH, no PORT → port 8090', listenTarget({}), { kind: 'port', port: 8090 });
  check('no LISTEN_PATH, PORT=8094 → port 8094', listenTarget({ PORT: '8094' }), { kind: 'port', port: 8094 });
  check('empty LISTEN_PATH → port', listenTarget({ LISTEN_PATH: '', PORT: '8094' }), { kind: 'port', port: 8094 });
  check(
    'relative LISTEN_PATH resolves against INIT_CWD',
    listenTarget({ LISTEN_PATH: '.dev.sock', INIT_CWD: base, PORT: '8094' }),
    { kind: 'path', path: resolve(base, '.dev.sock') },
  );
  check(
    'relative LISTEN_PATH with subdirectory',
    listenTarget({ LISTEN_PATH: 'tmp/x.sock', INIT_CWD: base }),
    { kind: 'path', path: resolve(base, 'tmp/x.sock') },
  );
  check('relative LISTEN_PATH without INIT_CWD → cwd', listenTarget({ LISTEN_PATH: '.dev.sock' }), {
    kind: 'path',
    path: resolve(process.cwd(), '.dev.sock'),
  });
  const abs = resolve('/', 'tmp', 'tw-test.sock');
  check('absolute LISTEN_PATH as is', listenTarget({ LISTEN_PATH: abs, INIT_CWD: base }), { kind: 'path', path: abs });

  // v2.28.2 (spec v2.28.2 §1.1): HOST narrows the TCP bind address; ignored in socket mode.
  check('no HOST → no host field', listenTarget({ PORT: '8094' }), { kind: 'port', port: 8094 });
  check('empty HOST → no host field', listenTarget({ HOST: '', PORT: '8094' }), { kind: 'port', port: 8094 });
  check('HOST=127.0.0.1 → port + host', listenTarget({ HOST: '127.0.0.1', PORT: '8094' }), {
    kind: 'port',
    port: 8094,
    host: '127.0.0.1',
  });
  check('LISTEN_PATH set → HOST ignored', listenTarget({ LISTEN_PATH: abs, HOST: '127.0.0.1', INIT_CWD: base }), {
    kind: 'path',
    path: abs,
  });
});
