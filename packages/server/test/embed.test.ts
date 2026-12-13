/**
 * docs/SPEC-embed-crazygames.md §3.2: EMBED_ANCESTORS (the frame-ancestors list on every response, bad values ignored) and
 * the partitioned tw_session (guest, the slid-expiry re-send on /api/me, logout) — only with the list set, an https
 * BASE_URL and `x-tw-embed: crazygames`. A fake client/dist in a temp directory, in-memory databases only.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAuthConfig, parseEmbedAncestors } from '../src/auth/config.js';
import { createAuth } from '../src/auth/routes.js';
import { openDb } from '../src/db/open.js';
import { createHttpHandler } from '../src/http.js';

const PROD = 'https://crazygames.com https://*.crazygames.com capacitor://*.crazygames.com';
const PROD_CSP = "frame-ancestors 'self' https://crazygames.com https://*.crazygames.com capacitor://*.crazygames.com";
const SELF_CSP = "frame-ancestors 'self'";
const EMBED = { 'x-tw-embed': 'crazygames' };
const PARTITIONED = /; HttpOnly; Secure; SameSite=None; Partitioned$/;
const T0 = Date.UTC(2026, 10, 19, 12);

/** The same handler index.ts runs (security headers, /api, static files), over a fresh :memory: DB. */
async function serve(env: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'tw-embed-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html>');
  writeFileSync(join(root, 'assets', 'x.png'), 'PNGDATA');
  const clock = { now: T0 };
  const baseUrl = env.BASE_URL ?? 'https://typewizard.test';
  const config = { ...loadAuthConfig({ AUTH_SECRET: 'ab'.repeat(32), ...env, BASE_URL: baseUrl }), credentials: {} };
  const auth = createAuth(openDb(':memory:'), { config, now: () => clock.now, timers: false });
  const server = createServer(createHttpHandler(auth, root, '{}', null, config.embedAncestors));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = new URL(baseUrl).origin;
  const req = (method: string, path: string, headers: Record<string, string> = {}) => fetch(base + path, { method, headers: { origin, ...headers } });
  /** POST /api/auth/guest → the Set-Cookie line and the bare `tw_session=…` pair to send back. */
  const guest = async (headers: Record<string, string> = {}) => {
    const r = await req('POST', '/api/auth/guest', headers);
    assert.equal(r.status, 200);
    const line = r.headers.get('set-cookie') ?? '';
    return { line, cookie: line.split(';')[0]! };
  };
  const close = async () => {
    auth.stop();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  };
  return { req, guest, clock, close };
}

test('embed: EMBED_ANCESTORS parsing', () => {
  const warned: string[] = [];
  const warn = (l: string) => void warned.push(l);
  assert.deepEqual(parseEmbedAncestors(undefined, warn), []);
  assert.deepEqual(parseEmbedAncestors('  ', warn), []);
  assert.deepEqual(parseEmbedAncestors(` ${PROD.replaceAll(' ', '\n  ')} `, warn), PROD.split(' '));
  assert.equal(warned.length, 0);
  for (const bad of ['*', 'http://x.com', 'https://x.com/path', 'https://x.com:8443', 'https://*', `${PROD} http://x.com`, 'https://X.com']) {
    assert.deepEqual(parseEmbedAncestors(bad, warn), [], bad);
  }
  assert.equal(warned.length, 7, 'one warning line per rejected value');
  assert.ok(warned.every((l) => !l.includes('\n')));
  assert.deepEqual(loadAuthConfig({ AUTH_SECRET: 'ab'.repeat(32) }).embedAncestors, []);
});

test('embed: no EMBED_ANCESTORS — frame-ancestors self, Lax cookie even with the header', async () => {
  const s = await serve({});
  try {
    for (const [method, path] of [['GET', '/'], ['GET', '/assets/x.png'], ['GET', '/api/auth/providers'], ['GET', '/api/me']] as const) {
      assert.equal((await s.req(method, path)).headers.get('content-security-policy'), SELF_CSP, path);
    }
    const g = await s.guest(EMBED);
    assert.match(g.line, /; HttpOnly; SameSite=Lax; Secure$/);
    assert.ok(!g.line.includes('Partitioned'));
  } finally {
    await s.close();
  }
});

test('embed: EMBED_ANCESTORS set — the list on 200 / 304 / 206 / 404 / API responses', async () => {
  const s = await serve({ EMBED_ANCESTORS: PROD });
  try {
    const home = await s.req('GET', '/');
    const spa = await s.req('GET', '/room/ABCDE');
    const png = await s.req('GET', '/assets/x.png');
    const again = await s.req('GET', '/assets/x.png', { 'if-modified-since': png.headers.get('last-modified')! });
    const range = await s.req('GET', '/assets/x.png', { range: 'bytes=0-3' });
    const map = await s.req('GET', '/assets/index-AbCd_12-.js.map');
    const api = await s.req('GET', '/api/auth/providers');
    const unauth = await s.req('GET', '/api/me');
    const missing = await s.req('GET', '/api/nope');
    const all = [home, spa, png, again, range, map, api, unauth, missing];
    assert.deepEqual(
      all.map((r) => r.status),
      [200, 200, 200, 304, 206, 404, 200, 401, 404],
    );
    for (const r of all) assert.equal(r.headers.get('content-security-policy'), PROD_CSP);
    // The other headers do not move.
    assert.ok(home.headers.get('content-security-policy-report-only')?.startsWith("default-src 'self'"));
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await s.close();
  }
});

test('embed: set and secure — partitioned tw_session only with x-tw-embed: crazygames', async () => {
  const s = await serve({ EMBED_ANCESTORS: PROD });
  try {
    const embedded = await s.guest(EMBED);
    assert.match(embedded.line, /^tw_session=[0-9a-f]{64}; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=None; Partitioned$/);
    const plain = await s.guest();
    assert.match(plain.line, /; HttpOnly; SameSite=Lax; Secure$/);
    const other = await s.guest({ 'x-tw-embed': 'other' });
    assert.match(other.line, /; SameSite=Lax; Secure$/);
    assert.ok(!other.line.includes('Partitioned'));

    // Within a day nothing is re-sent; past the slide threshold /api/me re-sends it, partitioned with the header.
    const fresh = await s.req('GET', '/api/me', { cookie: embedded.cookie, ...EMBED });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get('set-cookie'), null);
    s.clock.now += 25 * 3_600_000;
    const slid = await s.req('GET', '/api/me', { cookie: embedded.cookie, ...EMBED });
    assert.equal(slid.status, 200);
    assert.match(slid.headers.get('set-cookie') ?? '', PARTITIONED);
    const slidPlain = await s.req('GET', '/api/me', { cookie: plain.cookie });
    assert.match(slidPlain.headers.get('set-cookie') ?? '', /; SameSite=Lax; Secure$/);

    // Logging out with the header clears the partitioned cookie (same attributes, Max-Age=0); without it, the Lax one.
    const out = await s.req('POST', '/api/auth/logout', { cookie: embedded.cookie, ...EMBED });
    assert.equal(out.status, 204);
    assert.match(out.headers.get('set-cookie') ?? '', /^tw_session=; Max-Age=0; Path=\/; HttpOnly; Secure; SameSite=None; Partitioned$/);
    const outPlain = await s.req('POST', '/api/auth/logout', { cookie: plain.cookie });
    assert.match(outPlain.headers.get('set-cookie') ?? '', /^tw_session=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  } finally {
    await s.close();
  }
});

test('embed: set but not secure (http BASE_URL) — always Lax', async () => {
  const s = await serve({ EMBED_ANCESTORS: PROD, BASE_URL: 'http://localhost:8090' });
  try {
    const g = await s.guest(EMBED);
    assert.match(g.line, /; HttpOnly; SameSite=Lax$/);
    assert.ok(!g.line.includes('Partitioned') && !g.line.includes('Secure'));
    assert.equal((await s.req('GET', '/')).headers.get('content-security-policy'), PROD_CSP);
  } finally {
    await s.close();
  }
});

test("embed: a bad EMBED_ANCESTORS value counts as unset — frame-ancestors 'self', Lax", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const bad of ['*', 'http://x.com', 'https://x.com/path']) {
      const s = await serve({ EMBED_ANCESTORS: bad });
      try {
        assert.equal((await s.req('GET', '/')).headers.get('content-security-policy'), SELF_CSP, bad);
        assert.equal((await s.req('GET', '/api/auth/providers')).headers.get('content-security-policy'), SELF_CSP, bad);
        assert.match((await s.guest(EMBED)).line, /; SameSite=Lax; Secure$/, bad);
      } finally {
        await s.close();
      }
    }
  } finally {
    console.warn = warn;
  }
});
