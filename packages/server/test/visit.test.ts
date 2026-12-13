/**
 * docs/SPEC-ref-tracking.md §3.2 and §3.4: POST /api/visit (rows written, bad fields emptied, bots / foreign Origin / size /
 * rate limit), the 90-day purge, stripAccountData, and GET /api/growth/funnel's token, `days` and response shape.
 * docs/SPEC-visit-funnel.md §3.2: ready / enter with ms / bg, bad ms, the Google Ads checkers' UAs, 120 per minute, migration 026.
 * In-memory databases only.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { loadAuthConfig } from '../src/auth/config.js';
import { DEFAULT_LIMITS, limitClass } from '../src/auth/ratelimit.js';
import { createAuth } from '../src/auth/routes.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { migrate, openDb, stripAccountData } from '../src/db/open.js';
import { clientHash } from '../src/db/store.js';
import { parseVisit, VisitQueries, visitLang } from '../src/db/visits.js';

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const CID = '0123456789abcdef';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 17, 12);

type Row = Record<string, unknown>;
const rows = (db: DatabaseSync): Row[] => db.prepare('SELECT * FROM visit_events ORDER BY id').all() as Row[];

/** An Auth over `db` behind a real HTTP server; `env` adds e.g. GROWTH_TOKEN. */
async function serve(db: DatabaseSync | null, env: Record<string, string> = {}) {
  const clock = { now: T0 };
  let auth!: ReturnType<typeof createAuth>;
  const server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32), ...env }), credentials: {} };
  auth = createAuth(db, { config, now: () => clock.now, timers: false });
  const visit = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + '/api/visit', {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json', 'user-agent': CHROME_UA, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const close = async () => {
    auth.stop();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { base, clock, visit, close };
}

test('visit: helpers', () => {
  assert.equal(limitClass('/api/visit', 'POST'), 'visit');
  assert.equal(DEFAULT_LIMITS.visit, 120);
  assert.equal(limitClass('/api/growth/funnel', 'GET'), 'api');
  const base = { e: 'land', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' };
  assert.deepEqual(parseVisit(JSON.stringify({ ...base, r: 'itch', h: 'reddit.com' })), {
    kind: 'land',
    clientHash: clientHash(CID),
    isNew: 1,
    ref: 'itch',
    host: 'reddit.com',
    path: '/',
    touch: 0,
    version: '2.46.0',
    ms: null,
    bg: null,
  });
  // Not written: not JSON / not an object / bad `e` / a field of the wrong type.
  for (const bad of ['{oops', 'null', '[]', '"land"', { ...base, e: 'click' }, { ...base, n: 2 }, { ...base, t: '1' }, { ...base, c: 5 }, { ...base, r: 1 }, { ...base, p: 1 }, { ...base, v: null }]) {
    assert.equal(parseVisit(typeof bad === 'string' ? bad : JSON.stringify(bad)), null, JSON.stringify(bad));
  }
  // A bad c / r / h empties that column; p / v are cut; r / h only on land.
  const r = parseVisit(JSON.stringify({ ...base, c: 'XYZ', r: 'A', h: 'a/b', p: '/'.repeat(100), v: 'v'.repeat(40) }))!;
  assert.equal(r.clientHash, null);
  assert.equal(r.ref, null);
  assert.equal(r.host, null);
  assert.equal(r.path.length, 60);
  assert.equal(r.version.length, 20);
  const s = parseVisit(JSON.stringify({ ...base, e: 'start', r: 'itch', h: 'reddit.com' }))!;
  assert.equal(s.ref, null);
  assert.equal(s.host, null);
});

test('visit: POST /api/visit over HTTP', async () => {
  const db = openDb(':memory:');
  const s = await serve(db);
  try {
    let r = await s.visit({ e: 'land', c: CID, n: 1, r: 'r-typing-1124', h: 'reddit.com', p: '/', t: 0, v: '2.46.0' });
    assert.equal(r.status, 204);
    assert.equal(await r.text(), '');
    r = await s.visit({ e: 'start', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' });
    assert.equal(r.status, 204);
    let all = rows(db);
    assert.equal(all.length, 2);
    assert.deepEqual(
      all.map((x) => [x.kind, x.client_hash, x.is_new, x.ref, x.host, x.path, x.touch, x.version]),
      [
        ['land', clientHash(CID), 1, 'r-typing-1124', 'reddit.com', '/', 0, '2.46.0'],
        ['start', clientHash(CID), 1, null, null, '/', 0, '2.46.0'],
      ],
    );
    assert.notEqual(all[0]!.client_hash, CID, 'the hash, not the id');
    assert.equal(all[0]!.at, new Date(T0).toISOString());
    // No column holds an IP or a User-Agent.
    const cols = (db.prepare("SELECT name FROM pragma_table_info('visit_events')").all() as { name: string }[]).map((c) => c.name);
    assert.deepEqual(cols, ['id', 'at', 'kind', 'client_hash', 'is_new', 'ref', 'host', 'path', 'touch', 'version', 'lang', 'ms', 'bg']);
    assert.ok(!JSON.stringify(all).includes('127.0.0.1') && !JSON.stringify(all).includes('Chrome'));

    // Bad ref (capitals, a space, 33 characters) / a host with a path → that column NULL, the rest written.
    for (const ref of ['Reddit', 'a b', 'a'.repeat(33)]) assert.equal((await s.visit({ e: 'land', c: CID, n: 0, r: ref, p: '/', t: 1, v: '2.46.0' })).status, 204);
    assert.equal((await s.visit({ e: 'land', c: CID, n: 0, h: 'reddit.com/r/typing', p: '/', t: 1, v: '2.46.0' })).status, 204);
    all = rows(db);
    assert.equal(all.length, 6);
    for (const x of all.slice(2)) {
      assert.equal(x.ref, null);
      assert.equal(x.host, null);
      assert.equal(x.client_hash, clientHash(CID));
      assert.equal(x.touch, 1);
    }

    // Bad JSON / wrong types / a bot's User-Agent: 204, nothing written.
    assert.equal((await s.visit('{oops')).status, 204);
    assert.equal((await s.visit({ e: 'land', n: 'yes', p: '/', t: 0, v: '1' })).status, 204);
    r = await s.visit({ e: 'land', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' }, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
    assert.equal(r.status, 204);
    assert.equal(rows(db).length, 6);

    // Foreign Origin → 403; over 1 KB → 413; nothing written.
    r = await s.visit({ e: 'land', p: '/', t: 0, n: 0, v: '1' }, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'bad_origin');
    r = await s.visit({ e: 'land', p: '/', t: 0, n: 0, v: 'x'.repeat(1100) });
    assert.equal(r.status, 413);
    assert.equal(rows(db).length, 6);

    // docs/SPEC-visit-funnel.md §1.2: 11 requests so far this minute → 109 more pass (the 120th is 204), the 121st is 429.
    for (let i = 0; i < 109; i++) assert.equal((await s.visit('{oops')).status, 204, `request ${12 + i}`);
    r = await s.visit({ e: 'land', p: '/', t: 0, n: 0, v: '1' });
    assert.equal(r.status, 429);
    assert.equal((await r.json()).error, 'rate_limited');
    s.clock.now += 60_000;
    assert.equal((await s.visit('{oops')).status, 204);
  } finally {
    await s.close();
  }
});

test('visit: ready / enter with ms and bg, bad ms, Google Ads checkers (docs/SPEC-visit-funnel.md §3.2)', async () => {
  const db = openDb(':memory:');
  const s = await serve(db);
  const base = { c: CID, n: 1, p: '/', t: 0, v: '2.50.0' };
  const last = () => rows(db).at(-1)!;
  try {
    assert.equal((await s.visit({ ...base, e: 'ready', ms: 2345, b: 0 })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['ready', 2345, 0]);
    assert.equal((await s.visit({ ...base, e: 'ready', ms: 2345, b: 1 })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['ready', 2345, 1]);
    assert.equal((await s.visit({ ...base, e: 'enter', ms: 4000 })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['enter', 4000, null]);
    // b on anything but ready → bg NULL; a bad b on ready → NULL.
    assert.equal((await s.visit({ ...base, e: 'enter', ms: 4000, b: 1 })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['enter', 4000, null]);
    assert.equal((await s.visit({ ...base, e: 'ready', ms: 1, b: 2 })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['ready', 1, null]);
    // A bad ms only nulls that column.
    for (const ms of [-1, 3_600_001, 1.5, '9', null]) {
      assert.equal((await s.visit({ ...base, e: 'start', ms })).status, 204, String(ms));
      assert.deepEqual([last().kind, last().ms, last().client_hash], ['start', null, clientHash(CID)], String(ms));
    }
    // The bounds are kept.
    for (const ms of [0, 3_600_000]) {
      await s.visit({ ...base, e: 'land', ms });
      assert.equal(last().ms, ms);
    }
    // An old client: land without ms → written, ms NULL.
    assert.equal((await s.visit({ ...base, e: 'land' })).status, 204);
    assert.deepEqual([last().kind, last().ms, last().bg], ['land', null, null]);
    const n = rows(db).length;
    assert.equal(n, 13);

    // §0.1: the two Google Ads landing-page checkers (verbatim) and AdSense → 204, nothing written; a plain Chrome is written.
    for (const ua of [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; Mozilla/5.0, Google-AdWords-Express) Chrome/157.0.8103.78 Safari/537.36',
      'Mozilla/5.0 (en-us) AppleWebKit/537.36(KHTML, like Gecko; Google-Adwords-DisplayAds-WebRender;) Chrome/157.0.8103.78Safari/537.36',
      'Mediapartners-Google',
      'Google-Safety', // §1.2: the link checker behind YouTube links (2026-11-23)
    ]) {
      assert.equal((await s.visit({ ...base, e: 'land', ms: 10 }, { 'user-agent': ua })).status, 204, ua);
      assert.equal(rows(db).length, n, ua);
    }
    assert.equal((await s.visit({ ...base, e: 'land', ms: 10 }, { 'user-agent': CHROME_UA })).status, 204);
    assert.equal(rows(db).length, n + 1);
  } finally {
    await s.close();
  }
});

test('visit: migration 026 rebuilds visit_events — rows, ids and lang kept, ms / bg NULL, indexes, the new CHECK (docs/SPEC-visit-funnel.md §3.2)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((m) => m.version < 26)) {
    db.exec(m.sql);
    m.run?.(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
  }
  const ins = db.prepare('INSERT INTO visit_events (id, at, kind, client_hash, is_new, ref, host, path, touch, version, lang) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run(5, '2026-11-20T10:00:00.000Z', 'land', 'h1', 1, 'itch', 'reddit.com', '/', 0, '2.50.0', 'ja');
  ins.run(9, '2026-11-20T10:01:00.000Z', 'start', 'h1', 1, null, null, '/', 0, '2.50.0', 'en-us');
  db.exec('DELETE FROM visit_events WHERE id = 9');
  ins.run(7, '2026-11-20T10:01:00.000Z', 'start', 'h1', 1, null, null, '/', 0, '2.50.0', 'en-us');
  assert.throws(() => ins.run(8, 'x', 'ready', null, 0, null, null, '/', 0, '1', null), /CHECK/, 'the old CHECK refuses ready');

  assert.equal(migrate(db), MIGRATIONS.filter((m) => m.version >= 26).length);
  assert.deepEqual(
    rows(db).map((x) => [x.id, x.kind, x.lang, x.ref, x.ms, x.bg]),
    [
      [5, 'land', 'ja', 'itch', null, null],
      [7, 'start', 'en-us', null, null, null],
    ],
  );
  const idx = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'visit_events' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(idx, ['visit_events_at', 'visit_events_client']);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'visit_events_new'").get(), undefined);
  // The new CHECKs: ready / enter in, anything else out; bg 0 / 1 / NULL only.
  const add = db.prepare("INSERT INTO visit_events (at, kind, is_new, path, touch, version, ms, bg) VALUES ('2026-11-21T00:00:00.000Z', ?, 0, '/', 0, '2.50.0', ?, ?)");
  add.run('ready', 2345, 0);
  add.run('enter', 4000, null);
  assert.throws(() => add.run('x', 1, null), /CHECK/);
  assert.throws(() => add.run('ready', 1, 2), /CHECK/);
  // AUTOINCREMENT carried over: a new id is past every id ever used (9, deleted), not just past the rows left.
  assert.deepEqual(rows(db).slice(2).map((x) => x.id), [10, 11]);
  // VisitQueries writes the new columns.
  new VisitQueries(db).insert(parseVisit(JSON.stringify({ e: 'ready', p: '/', t: 0, n: 1, v: '2.50.0', ms: 777, b: 1 }))!, Date.UTC(2026, 10, 21), 'en');
  assert.deepEqual([rows(db).at(-1)!.ms, rows(db).at(-1)!.bg, rows(db).at(-1)!.lang], [777, 1, 'en']);
  assert.equal(migrate(db), 0, 'nothing left to apply');
  db.close();
});

test('visit: lang from Accept-Language (docs/SPEC-ip-retention.md §1.5)', async () => {
  assert.equal(visitLang('zh-TW,zh;q=0.9,en;q=0.8'), 'zh-tw');
  assert.equal(visitLang('en'), 'en');
  assert.equal(visitLang('en-US;q=0.9, fr'), 'en-us');
  assert.equal(visitLang('zh-Hant-TW'), 'zh-hant-tw');
  assert.equal(visitLang('pt-BR'), 'pt-br');
  for (const bad of [undefined, '', '*', 'x', 'english', 'en_US', 'zh-hant-tw-extra', 'abc-abcdefgh-abcdefgh', 'en-<b>', '中文']) {
    assert.equal(visitLang(bad), null, String(bad));
  }

  const db = openDb(':memory:');
  const s = await serve(db);
  try {
    const IP = '198.51.100.77';
    const body = { e: 'land', c: CID, n: 1, r: 'itch', p: '/', t: 0, v: '2.48.0' };
    const cases: [Record<string, string>, string | null][] = [
      [{ 'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8' }, 'zh-tw'],
      [{ 'accept-language': 'en' }, 'en'],
      [{}, null],
      [{ 'accept-language': '*' }, null],
      [{ 'accept-language': 'a'.repeat(40) }, null],
      [{ 'accept-language': 'en-US-x"y' }, null],
    ];
    for (const [headers, _] of cases) {
      assert.equal((await s.visit(body, { ...headers, 'x-forwarded-for': IP })).status, 204);
    }
    assert.equal((await s.visit({ ...body, e: 'start' }, { 'accept-language': 'en' })).status, 204);
    const all = rows(db);
    assert.deepEqual(
      all.map((x) => x.lang),
      [...cases.map((c) => c[1]), 'en'],
    );
    // The rest is written as usual, and no column holds an IP.
    for (const x of all) {
      assert.equal(x.client_hash, clientHash(CID));
      assert.equal(x.version, '2.48.0');
    }
    assert.equal(all.at(-1)!.kind, 'start');
    const text = JSON.stringify(all);
    assert.ok(!text.includes(IP) && !text.includes('127.0.0.1'), text);
  } finally {
    await s.close();
  }
});

test('visit: MATCH_DB=0 still answers 204, writes nothing', async () => {
  const s = await serve(null);
  try {
    assert.equal((await s.visit({ e: 'land', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' })).status, 204);
  } finally {
    await s.close();
  }
});

test('visit: rows older than 90 days are purged; stripAccountData empties the table', () => {
  const db = openDb(':memory:');
  const q = new VisitQueries(db);
  const row = parseVisit(JSON.stringify({ e: 'land', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' }))!;
  q.insert({ ...row, ref: 'old' }, T0 - 91 * DAY);
  q.insert({ ...row, ref: 'keep' }, T0 - 89 * DAY);
  assert.equal(q.purge(T0), 1);
  assert.deepEqual(rows(db).map((x) => x.ref), ['keep']);
  // Auth's start-up runs the purge too (the daily timer is the same call).
  q.insert({ ...row, ref: 'old' }, T0 - 91 * DAY);
  const config = { ...loadAuthConfig({ BASE_URL: 'http://localhost:8090', AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  createAuth(db, { config, now: () => T0, timers: false }).stop();
  assert.deepEqual(rows(db).map((x) => x.ref), ['keep']);

  assert.ok(stripAccountData(db));
  assert.equal(rows(db).length, 0);
});

test('visit: GET /api/growth/funnel', async () => {
  // No GROWTH_TOKEN → 404 (with or without a header).
  const off = await serve(openDb(':memory:'));
  try {
    assert.equal((await fetch(off.base + '/api/growth/funnel')).status, 404);
    assert.equal((await fetch(off.base + '/api/growth/funnel', { headers: { authorization: 'Bearer x' } })).status, 404);
  } finally {
    await off.close();
  }

  const TOKEN = 'f'.repeat(64);
  const db = openDb(':memory:');
  const s = await serve(db, { GROWTH_TOKEN: TOKEN });
  const get = (q = '', token = TOKEN) => fetch(s.base + '/api/growth/funnel' + q, { headers: { authorization: `Bearer ${token}` } });
  try {
    assert.equal((await fetch(s.base + '/api/growth/funnel')).status, 401);
    assert.equal((await get('', 'wrong')).status, 401);
    assert.equal((await get('', TOKEN + 'f')).status, 401);
    for (const q of ['?days=0', '?days=61', '?days=abc', '?days=1.5', '?days=']) assert.equal((await get(q)).status, 400, q);

    await s.visit({ e: 'land', c: CID, n: 1, r: 'probe', h: 'reddit.com', p: '/', t: 0, v: '2.46.0' });
    await s.visit({ e: 'start', c: CID, n: 1, p: '/', t: 0, v: '2.46.0' });
    const r = await get('?days=7');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const text = await r.text();
    assert.ok(!/[0-9a-f]{16}/i.test(text), `no hash or id in ${text}`);
    const body = JSON.parse(text);
    assert.equal(body.days, 7);
    assert.equal(body.generatedAt, '2026-11-17T12:00:00Z');
    assert.deepEqual(body.rows, [
      { day: '2026-11-17', ref: 'probe', host: 'reddit.com', lands: 1, newBrowsers: 1, newTouch: 0, ready: 0, entered: 0, started: 1, played1: 0, played2: 0, returned: 0 },
    ]);
    // The same `days` within 60 s comes from the cache; after it, fresh.
    await s.visit({ e: 'land', c: 'fedcba9876543210', n: 1, r: 'probe', h: 'reddit.com', p: '/', t: 1, v: '2.46.0' });
    assert.equal((await (await get('?days=7')).json()).rows[0].lands, 1);
    s.clock.now += 60_000;
    assert.equal((await (await get('?days=7')).json()).rows[0].lands, 2);
    assert.equal((await (await get()).json()).days, 14);
  } finally {
    await s.close();
  }
});
