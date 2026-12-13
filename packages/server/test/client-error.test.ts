/**
 * SPEC-client-errors §3.2: POST /api/client-error — the `[client]` / `[client:stack]` log lines, the `clienterr` rate limit,
 * the size cap and the Origin check. No database (MATCH_DB=0 shape: the endpoint works without one).
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadAuthConfig } from '../src/auth/config.js';
import { DEFAULT_LIMITS, limitClass } from '../src/auth/ratelimit.js';
import { clientErrorLines, createAuth, uaFamily } from '../src/auth/routes.js';

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const LINE = /^\[client\] k=[0-9a-f]{8} v=\S{1,20} ua=\S+ p=\S{1,60} m=[\x20-\x7e]{1,200}$/;
const STACK = /^\[client:stack\] k=[0-9a-f]{8} [\x20-\x7e]{1,1200}$/;

test('client-error: helpers', () => {
  assert.equal(limitClass('/api/client-error', 'POST'), 'clienterr');
  assert.equal(DEFAULT_LIMITS.clienterr, 10);
  assert.equal(uaFamily(CHROME_UA), 'Chrome/142');
  assert.equal(
    uaFamily('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0'),
    'Edge/141',
  );
  assert.equal(uaFamily('Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0'), 'Firefox/144');
  assert.equal(
    uaFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15'),
    'Safari/18',
  );
  assert.equal(uaFamily('curl/8.5.0'), 'other');
  assert.equal(uaFamily(''), 'other');

  const seen = new Set<string>();
  const body = { m: 'boom', s: 'Error: boom\n    at a (https://x/assets/index-abc.js:1:2)', v: '2.46.0', p: '/room/:code' };
  const k = createHash('sha256').update('2.46.0\nboom\nError: boom').digest('hex').slice(0, 8);
  assert.deepEqual(clientErrorLines(JSON.stringify(body), CHROME_UA, seen), [
    `[client] k=${k} v=2.46.0 ua=Chrome/142 p=/room/:code m=boom`,
    `[client:stack] k=${k} Error: boom |     at a (https://x/assets/index-abc.js:1:2)`,
  ]);
  assert.deepEqual(clientErrorLines(JSON.stringify(body), CHROME_UA, seen), [`[client] k=${k} v=2.46.0 ua=Chrome/142 p=/room/:code m=boom`]);
  // Not JSON / not an object / a field not a string → nothing.
  for (const bad of ['{oops', 'null', '42', '[]', JSON.stringify({ ...body, m: 1 }), JSON.stringify({ m: 'x', s: '', v: '1' })]) {
    assert.deepEqual(clientErrorLines(bad, CHROME_UA, seen), [], bad);
  }
  // Long fields are cut; the seen set is cleared at 500.
  const long = clientErrorLines(JSON.stringify({ m: 'm'.repeat(400), s: 's'.repeat(2000), v: 'v'.repeat(40), p: '/'.repeat(100) }), '', new Set());
  assert.match(long[0]!, /^\[client\] k=[0-9a-f]{8} v=v{20} ua=other p=\/{60} m=m{200}$/);
  assert.equal(long[1]!.length, '[client:stack] k=12345678 '.length + 1200);
  const full = new Set<string>(Array.from({ length: 500 }, (_, i) => `k${i}`));
  clientErrorLines(JSON.stringify(body), '', full);
  assert.equal(full.size, 1);
});

test('client-error: over HTTP', async () => {
  const clock = { now: Date.UTC(2026, 10, 14, 12) };
  let auth!: ReturnType<typeof createAuth>;
  const server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  auth = createAuth(null, { config, now: () => clock.now, timers: false });
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(base + '/api/client-error', {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json', 'user-agent': CHROME_UA, ...headers },
      body,
    });
  const printed: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void printed.push(a.map(String).join(' '));
  try {
    const one = JSON.stringify({ m: 'probe', s: 'Error: probe\n    at https://x/assets/index-abc.js:1:2', v: '2.46.0', p: '/room/:code' });
    let r = await post(one);
    assert.equal(r.status, 204);
    assert.equal(printed.length, 2, printed.join('\n'));
    assert.match(printed[0]!, LINE);
    assert.match(printed[0]!, / ua=Chrome\/142 p=\/room\/:code m=probe$/);
    assert.match(printed[1]!, STACK);
    assert.equal(printed[0]!.slice(9, 19), printed[1]!.slice(15, 25), 'same k');
    // The same one again: only the [client] line.
    r = await post(one);
    assert.equal(r.status, 204);
    assert.equal(printed.length, 3);
    assert.match(printed[2]!, LINE);
    // Line breaks and non-ASCII → one line of printable ASCII.
    r = await post(JSON.stringify({ m: 'bad\nthing 中文 \u{1f600}\ttab', s: 'x\r\ny', v: '2.46.0', p: '/' }));
    assert.equal(r.status, 204);
    assert.equal(printed.length, 5);
    assert.match(printed[3]!, LINE);
    assert.match(printed[3]!, / m=bad \| thing \?\? \?\?tab$/);
    assert.match(printed[4]!, / x \| y$/);
    // Bad JSON / wrong types: 204, nothing printed.
    for (const bad of ['{oops', JSON.stringify({ m: 1, s: '', v: '', p: '' })]) assert.equal((await post(bad)).status, 204);
    assert.equal(printed.length, 5);
    // 5 requests so far → 5 more pass, the 11th is 429.
    for (let i = 0; i < 5; i++) assert.equal((await post('{oops')).status, 204);
    r = await post(one);
    assert.equal(r.status, 429);
    assert.equal((await r.json()).error, 'rate_limited');

    clock.now += 60_000;
    r = await post(JSON.stringify({ m: 'x'.repeat(5000), s: '', v: '', p: '' }));
    assert.equal(r.status, 413);
    r = await post(one, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'bad_origin');
    assert.equal(printed.length, 5);
  } finally {
    console.log = log;
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
