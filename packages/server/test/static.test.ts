/**
 * v2.22.4: static file caching (spec v2.22.4 §2) — a fake client/dist in a temp directory, served by a
 * real node:http server on an ephemeral port. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cacheControl, securityHeaders, serveStatic, setSecurityHeaders } from '../src/static.js';
import { createHttpHandler } from '../src/http.js';
import { loadAuthConfig } from '../src/auth/config.js';
import { createAuth } from '../src/auth/routes.js';

/** docs/SPEC-embed-crazygames.md §1.2: no EMBED_ANCESTORS → the headers as before (frame-ancestors 'self'). */
const SECURITY_HEADERS = securityHeaders([]);

function check(name: string, actual: unknown, expected: unknown): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${name} — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
}

test('static file caching', async () => {
  const IMMUTABLE = 'public, max-age=31536000, immutable';
  const root = mkdtempSync(join(tmpdir(), 'tw-static-'));
  const dist = join(root, 'dist');
  const put = (rel: string, body: string) => {
    mkdirSync(join(dist, rel, '..'), { recursive: true });
    writeFileSync(join(dist, rel), body);
  };
  put('index.html', '<!doctype html>');
  put('assets/index-AbCd_12-.js', 'console.log(1)');
  put('assets/index-AbCd_12-.js.map', '{}');
  put('assets/CREDITS-art.md', '# art');
  put('assets/sprites/islands.png', 'PNGDATA');
  put('assets/sprites/island-AbCd1234.png', 'not vite output, but in a subfolder');
  put('assets/backgrounds/sky.jpg', 'JPEGDATA');
  put('robots.txt', 'User-agent: *');
  put('sitemap.xml', '<urlset/>');
  put('zh-tw/index.html', '<!doctype html><html lang="zh-Hant">');
  writeFileSync(join(root, 'secret.txt'), 'outside dist');

  // Pure rule.
  check('hashed js in assets/ → immutable', cacheControl(dist, join(dist, 'assets/index-AbCd_12-.js')), IMMUTABLE);
  check('hashed .js.map in assets/ → immutable', cacheControl(dist, join(dist, 'assets/index-AbCd_12-.js.map')), IMMUTABLE);
  check('CREDITS-art.md in assets/ → no-cache', cacheControl(dist, join(dist, 'assets/CREDITS-art.md')), 'no-cache');
  check('sprites/islands.png → no-cache', cacheControl(dist, join(dist, 'assets/sprites/islands.png')), 'no-cache');
  check('hash-like name in a subfolder → no-cache', cacheControl(dist, join(dist, 'assets/sprites/island-AbCd1234.png')), 'no-cache');
  check('index.html → no-cache', cacheControl(dist, join(dist, 'index.html')), 'no-cache');
  // v2.34.4: `?v=` in the request → immutable; the same file without it → no-cache.
  check('sprites/x.webp?v=1 → immutable', cacheControl(dist, join(dist, 'assets/sprites/x.webp'), '/assets/sprites/x.webp?v=1'), IMMUTABLE);
  check('sprites/x.webp (no ?v=) → no-cache', cacheControl(dist, join(dist, 'assets/sprites/x.webp'), '/assets/sprites/x.webp'), 'no-cache');

  const server = createServer((req, res) => (setSecurityHeaders(res), serveStatic(dist, req, res))); // as index.ts
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { headers });
    return { status: r.status, secure: Object.entries(SECURITY_HEADERS).every(([k, v]) => r.headers.get(k) === v), cache: r.headers.get('cache-control'), type: r.headers.get('content-type'), lm: r.headers.get('last-modified'), body: await r.text() };
  };

  try {
    const js = await get('/assets/index-AbCd_12-.js');
    check('GET hashed js', [js.status, js.cache, js.type], [200, IMMUTABLE, 'text/javascript']);
    const png = await get('/assets/sprites/islands.png?v=2.22.4');
    check('GET islands.png?v= (v2.34.4: immutable)', [png.status, png.cache, png.type, png.body], [200, IMMUTABLE, 'image/png', 'PNGDATA']);
    check('last-modified present', typeof png.lm === 'string' && !Number.isNaN(Date.parse(png.lm!)), true);
    const jpg = await get('/assets/backgrounds/sky.jpg');
    check('sky.jpg is image/jpeg', [jpg.status, jpg.cache, jpg.type], [200, 'no-cache', 'image/jpeg']);
    const credits = await get('/assets/CREDITS-art.md');
    check('CREDITS-art.md no-cache', [credits.status, credits.cache], [200, 'no-cache']);
    // docs/SPEC-seo-basics.md §3: real files with their own type, not the SPA fallback.
    const robots = await get('/robots.txt');
    const sitemap = await get('/sitemap.xml');
    check('robots.txt / sitemap.xml types', [robots.status, robots.type, robots.body, sitemap.status, sitemap.type, sitemap.body], [200, 'text/plain; charset=utf-8', 'User-agent: *', 200, 'application/xml; charset=utf-8', '<urlset/>']);
    const home = await get('/');
    const spa = await get('/lobby');
    check('/ and SPA fallback no-cache', [home.status, home.cache, spa.status, spa.cache, spa.body], [200, 'no-cache', 200, 'no-cache', '<!doctype html>']);

    // docs/SPEC-seo-zh.md §5: a directory with its own index.html serves it; without the slash, a 308 (query kept).
    const zh = await get('/zh-tw/');
    check('/zh-tw/ → its own index.html, no-cache', [zh.status, zh.cache, zh.type, zh.body], [200, 'no-cache', 'text/html; charset=utf-8', '<!doctype html><html lang="zh-Hant">']);
    const zhQuery = await get('/zh-tw/?lang=en');
    check('/zh-tw/?lang=en → the same file', [zhQuery.status, zhQuery.body], [200, zh.body]);
    const bare = await fetch(base + '/zh-tw', { redirect: 'manual' });
    const bareQ = await fetch(base + '/zh-tw?ref=x&lang=en', { redirect: 'manual' });
    check('/zh-tw → 308 /zh-tw/, query kept', [bare.status, bare.headers.get('location'), bareQ.status, bareQ.headers.get('location')], [308, '/zh-tw/', 308, '/zh-tw/?ref=x&lang=en']);
    check('security headers on 308', Object.entries(SECURITY_HEADERS).every(([k, v]) => bare.headers.get(k) === v), true);
    const me = await get('/me');
    const dirNoIndex = await get('/assets/');
    const dirNoIndexBare = await get('/assets');
    check('/, /me, /assets/, /assets → the root index.html', [home.body, me.status, me.body, dirNoIndex.status, dirNoIndex.body, dirNoIndexBare.status, dirNoIndexBare.body], ['<!doctype html>', 200, '<!doctype html>', 200, '<!doctype html>', 200, '<!doctype html>']);

    // Revalidation.
    const again = await get('/assets/sprites/islands.png', { 'if-modified-since': png.lm! });
    check('same last-modified → 304, empty body', [again.status, again.body, again.cache], [304, '', 'no-cache']);
    const later = new Date(Date.parse(png.lm!) + 60_000);
    utimesSync(join(dist, 'assets/sprites/islands.png'), later, later);
    const changed = await get('/assets/sprites/islands.png', { 'if-modified-since': png.lm! });
    check('file replaced (newer mtime) → 200 with body', [changed.status, changed.body], [200, 'PNGDATA']);
    check('new last-modified is the newer mtime', changed.lm, later.toUTCString());
    const garbage = await get('/assets/sprites/islands.png', { 'if-modified-since': 'not a date' });
    check('unparsable if-modified-since → 200', garbage.status, 200);

    // Range still works.
    const r = await fetch(base + '/assets/sprites/islands.png', { headers: { range: 'bytes=0-3' } });
    // SPEC-ws-hardening §8 / §10.9: the five security headers whatever the status (API / redirect: test/auth.test.ts).
    check('security headers on 200 / SPA fallback / 304', [home.secure, spa.secure, again.secure], [true, true, true]);
    check("docs/SPEC-embed-crazygames.md §3.2: no EMBED_ANCESTORS → frame-ancestors 'self'", [home.status, r.headers.get('content-security-policy')], [200, "frame-ancestors 'self'"]);
    check('security headers on 206', Object.entries(SECURITY_HEADERS).every(([k, v]) => r.headers.get(k) === v), true);
    check('range → 206, 4 bytes', [r.status, r.headers.get('content-range'), await r.text()], [206, 'bytes 0-3/7', 'PNGD']);

    // SPEC-launch-frontend §1.2: source maps are never served (existing or not, no SPA fallback).
    const map = await get('/assets/index-AbCd_12-.js.map');
    const noMap = await get('/assets/missing-AbCd_12-.js.map');
    check('.map → 404, not the map nor index.html', [map.status, map.body.includes('{}'), noMap.status, noMap.body.includes('doctype')], [404, false, 404, false]);

    // Nothing outside dist.
    const escape = await get('/../secret.txt');
    const escape2 = await get('/%2e%2e/secret.txt');
    check('no file outside dist', [escape.body.includes('outside'), escape2.body.includes('outside')], [false, false]);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// SPEC-launch-fixes §1.1: malformed requests get a 400 from the same handler index.ts uses, and the process lives on.
test('bad requests do not kill the server', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tw-static-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html>');
  writeFileSync(join(root, 'gone.txt'), 'deleted between stat and open');
  const auth = createAuth(null, { config: loadAuthConfig({ AUTH_SECRET: 'ab'.repeat(32) }), timers: false });
  const handler = createHttpHandler(auth, root, '{}');
  const server = createServer((req, res) => {
    handler(req, res);
    // The rsync --delete race: the file goes away after statSync, before the stream opens it.
    if (req.url === '/gone.txt') rmSync(join(root, 'gone.txt'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  // fetch() normalises `//` and `%ff`; a raw request line keeps them as sent.
  const raw = (path: string) =>
    new Promise<{ status: number; body: string }>((ok, fail) => {
      const req = request({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => ok({ status: res.statusCode!, body }));
      });
      req.on('error', fail).end();
    });
  const log = console.log;
  console.log = () => {};
  try {
    for (const path of ['//', '/%ff', '/%E0%A4%A']) {
      const r = await raw(path);
      check(`GET ${path} → 400 bad request`, [r.status, r.body], [400, 'bad request']);
      check(`GET /api/health after ${path}`, (await raw('/api/health')).status, 200);
    }
    // Not a throw: handleApi takes it (auth disabled → 404 disabled; enabled → 404 not_found).
    const api = await raw('/api/%ff');
    check('GET /api/%ff → 4xx', api.status >= 400 && api.status < 500, true);
    check('GET /api/health after /api/%ff', (await raw('/api/health')).status, 200);
    const gone = await raw('/gone.txt').then(
      (r) => r.body,
      (e: Error) => e.message,
    );
    check('file deleted after stat → connection closed, not the full body', gone === 'deleted between stat and open', false);
    check('GET /api/health after the stream error', (await raw('/api/health')).status, 200);
  } finally {
    console.log = log;
    server.close();
    auth.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
