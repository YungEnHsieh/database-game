/**
 * docs/SPEC-ip-retention.md §3.2: the raw IP in auth_events.ip / sessions.ip (written next to an unchanged ip_hash,
 * `::ffff:` dropped, garbage → NULL), the 90-day purge, account deletion, no IP in API responses, and stripAccountData.
 * In-memory databases and FakeProviders only (the snapshot case uses a temporary file, deleted afterwards).
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Audit, IP_KEEP_DAYS, ipHash, purgeIps, storedIp } from '../src/auth/audit.js';
import { loadAuthConfig, type AuthConfig, type ProviderId } from '../src/auth/config.js';
import { FakeProvider, type Profile } from '../src/auth/providers.js';
import { createAuth, type Auth } from '../src/auth/routes.js';
import { Sessions } from '../src/auth/session.js';
import { Users } from '../src/auth/users.js';
import { openDb, stripAccountData } from '../src/db/open.js';
import { parseVisit, VisitQueries } from '../src/db/visits.js';
import { Jar } from './support/mail.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 18, 12);
const IP_A = '198.51.100.23';
const IP_B = '203.0.113.7';
const IP_C = '192.0.2.44';

type Row = Record<string, unknown>;
const profile = (pid: string, name: string): Profile => ({ providerUserId: pid, email: `${pid}@example.com`, emailVerified: true, displayName: name, avatarUrl: null });
const PROFILES: Record<string, Profile> = { wen: profile('g-wen', 'wen'), gina: profile('g-gina', 'gina') };

interface H {
  db: DatabaseSync;
  base: string;
  config: AuthConfig;
  clock: { now: number };
  /** `ip` goes out as X-Forwarded-For (TRUST_PROXY=1, the peer is loopback). */
  req(jar: Jar | null, ip: string, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }>;
  oauth(jar: Jar, ip: string, code: string): Promise<number>;
  close(): Promise<void>;
}

async function harness(): Promise<H> {
  const db = openDb(':memory:');
  const clock = { now: T0 };
  let auth!: Auth;
  const server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end('static');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32), TRUST_PROXY: '1' }), credentials: {} };
  const fakes = new Map<ProviderId, FakeProvider>([['google', new FakeProvider('google', PROFILES)]]);
  auth = createAuth(db, { config, providers: fakes, now: () => clock.now, timers: false, limits: { auth: 1e4, handle: 1e4, api: 1e4, mail: 1e4 } });
  const send = async (jar: Jar | null, ip: string, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { origin: base, 'user-agent': 'ip-test/1.0', 'x-forwarded-for': ip };
    if (jar?.cookies.size) headers.cookie = jar.header();
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
    jar?.store(res);
    return res;
  };
  return {
    db,
    base,
    config,
    clock,
    async req(jar, ip, method, path, body) {
      const res = await send(jar, ip, method, path, body);
      return { status: res.status, text: await res.text() };
    },
    async oauth(jar, ip, code) {
      const s = await send(jar, ip, 'GET', '/api/auth/login/google');
      const state = new URL(s.headers.get('location')!).searchParams.get('state')!;
      const cb = await send(jar, ip, 'GET', `/api/auth/callback/google?code=${code}&state=${state}`);
      return cb.status;
    },
    async close() {
      auth.stop();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}

const events = (db: DatabaseSync, userId?: number): Row[] =>
  (userId === undefined ? db.prepare('SELECT * FROM auth_events ORDER BY id').all() : db.prepare('SELECT * FROM auth_events WHERE user_id = ? ORDER BY id').all(userId)) as Row[];
const sessionsOf = (db: DatabaseSync, userId: number): Row[] => db.prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at').all(userId) as Row[];
const meId = async (h: H, j: Jar, ip: string) => JSON.parse((await h.req(j, ip, 'GET', '/api/me')).text).user.id as number;
// The auth routes log on purpose (provider failure, deletion); keep the summary readable.
const quiet = (fn: () => Promise<void>) => async () => {
  const [log, err] = [console.log, console.error];
  console.log = () => {};
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
    console.error = err;
  }
};

test('ip: storedIp', () => {
  assert.equal(storedIp(IP_A), IP_A);
  assert.equal(storedIp(`::ffff:${IP_B}`), IP_B);
  assert.equal(storedIp('2001:db8::1'), '2001:db8::1');
  assert.equal(storedIp('garbage'), null);
  assert.equal(storedIp(''), null);
  assert.equal(storedIp(null), null);
  assert.equal(IP_KEEP_DAYS, 90);
});

test(
  'ip: guest, login, handle, denied write the raw IP next to an unchanged ip_hash',
  quiet(async () => {
    const h = await harness();
    try {
      const secret = h.config.secret;
      // Guest → guest event + session, both with the address; ip_hash = sha of the clientIp() string as before.
      const g = new Jar();
      assert.equal((await h.req(g, IP_A, 'POST', '/api/auth/guest')).status, 200);
      const gid = await meId(h, g, IP_A);
      const [ge] = events(h.db, gid);
      assert.equal(ge!.type, 'guest');
      assert.equal(ge!.ip, IP_A);
      assert.equal(ge!.ip_hash, ipHash(secret, IP_A));
      const [gs] = sessionsOf(h.db, gid);
      assert.equal(gs!.ip, IP_A);
      assert.equal(gs!.ip_hash, ipHash(secret, IP_A));

      // Login from an IPv4-mapped address → stored without `::ffff:`; the hash still of the raw string.
      const w = new Jar();
      assert.equal(await h.oauth(w, `::ffff:${IP_B}`, 'wen'), 302);
      const wid = await meId(h, w, IP_B);
      const login = events(h.db, wid).find((e) => e.type === 'login')!;
      assert.equal(login.ip, IP_B);
      assert.equal(login.ip_hash, ipHash(secret, `::ffff:${IP_B}`));
      assert.equal(sessionsOf(h.db, wid)[0]!.ip, IP_B);

      // Handle change → a `handle` row with the IP.
      assert.equal((await h.req(w, IP_C, 'POST', '/api/me/handle', { handle: 'Wenny' })).status, 200);
      const handle = events(h.db, wid).find((e) => e.type === 'handle')!;
      assert.equal(handle.ip, IP_C);

      // Provider failure (unknown code) → a `denied` row with the IP.
      const d = new Jar();
      assert.equal(await h.oauth(d, IP_C, 'nobody'), 302);
      const denied = events(h.db).filter((e) => e.type === 'denied');
      assert.equal(denied.length, 1);
      assert.equal(denied[0]!.ip, IP_C);
      assert.equal(denied[0]!.ip_hash, ipHash(secret, IP_C));

      // X-Forwarded-For: garbage → the request works, ip NULL, ip_hash as before.
      const x = new Jar();
      assert.equal((await h.req(x, 'garbage', 'POST', '/api/auth/guest')).status, 200);
      const xid = await meId(h, x, 'garbage');
      const [xe] = events(h.db, xid);
      assert.equal(xe!.ip, null);
      assert.equal(xe!.ip_hash, ipHash(secret, 'garbage'));
      assert.equal(sessionsOf(h.db, xid)[0]!.ip, null);
    } finally {
      await h.close();
    }
  }),
);

test('ip: purgeIps NULLs raw IPs older than 90 days (rows and ip_hash stay)', () => {
  const db = openDb(':memory:');
  const users = new Users(db);
  const sessions = new Sessions(db, 30);
  const audit = new Audit(db);
  const u = users.createGuest(T0 - 100 * DAY);
  audit.log('guest', { userId: u.id, ip: 'h-old', ipRaw: IP_A }, T0 - 91 * DAY);
  audit.log('login', { userId: u.id, ip: 'h-new', ipRaw: IP_B }, T0 - 89 * DAY);
  sessions.create(u.id, 'h-old', IP_A, null, T0 - 91 * DAY);
  sessions.create(u.id, 'h-new', IP_B, null, T0 - 89 * DAY);

  assert.equal(purgeIps(db, T0), 2, 'one auth_events row + one session');
  const ev = events(db);
  assert.deepEqual(
    ev.map((e) => [e.type, e.ip, e.ip_hash]),
    [
      ['guest', null, 'h-old'],
      ['login', IP_B, 'h-new'],
    ],
  );
  assert.deepEqual(
    sessionsOf(db, u.id).map((s) => [s.ip, s.ip_hash]),
    [
      [null, 'h-old'],
      [IP_B, 'h-new'],
    ],
  );
  assert.equal(purgeIps(db, T0), 0, 'nothing left to purge');

  // Auth's start-up runs it too (the daily timer is the same call).
  audit.log('logout', { userId: u.id, ip: 'h', ipRaw: IP_C }, T0 - 95 * DAY);
  const config = { ...loadAuthConfig({ BASE_URL: 'http://localhost:8090', AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  createAuth(db, { config, now: () => T0, timers: false }).stop();
  assert.equal(events(db).find((e) => e.type === 'logout')!.ip, null);
  db.close();
});

test(
  'ip: deleting an account NULLs its raw IPs, not anyone else\'s',
  quiet(async () => {
    const h = await harness();
    try {
      const a = new Jar();
      const b = new Jar();
      assert.equal((await h.req(a, IP_A, 'POST', '/api/auth/guest')).status, 200);
      assert.equal(await h.oauth(a, IP_A, 'wen'), 302); // login switches to the full account (new session + event)
      assert.equal((await h.req(b, IP_B, 'POST', '/api/auth/guest')).status, 200);
      const aid = await meId(h, a, IP_A);
      const bid = await meId(h, b, IP_B);
      assert.ok(events(h.db, aid).some((e) => e.ip === IP_A));
      assert.equal((await h.req(a, IP_C, 'DELETE', '/api/me')).status, 204);

      const ae = events(h.db, aid);
      assert.ok(ae.some((e) => e.type === 'delete'));
      assert.ok(ae.every((e) => e.ip === null), JSON.stringify(ae));
      assert.ok(ae.filter((e) => e.type !== 'delete').every((e) => e.ip_hash !== null), 'ip_hash stays');
      assert.ok(sessionsOf(h.db, aid).length > 0 && sessionsOf(h.db, aid).every((s) => s.ip === null));
      // The other account keeps its IP.
      assert.equal(events(h.db, bid)[0]!.ip, IP_B);
      assert.equal(sessionsOf(h.db, bid)[0]!.ip, IP_B);
    } finally {
      await h.close();
    }
  }),
);

test(
  'ip: GET /api/me and GET /api/gm/mail/:id never carry the IP',
  quiet(async () => {
    const h = await harness();
    try {
      const gm = new Jar();
      assert.equal(await h.oauth(gm, IP_A, 'wen'), 302);
      assert.equal((await h.req(gm, IP_A, 'POST', '/api/me/handle', { handle: 'Wen' })).status, 200);
      h.config.adminUserIds.add(await meId(h, gm, IP_A));
      const p = new Jar();
      assert.equal(await h.oauth(p, IP_B, 'gina'), 302);
      assert.equal((await h.req(p, IP_B, 'POST', '/api/me/handle', { handle: 'Gina' })).status, 200);
      const sent = await h.req(p, IP_B, 'POST', '/api/mail', { category: 'bug', text: 'it froze', version: '2.48.0' });
      assert.equal(sent.status, 201);
      const tid = JSON.parse(sent.text).id as number;
      // The mail row has the hash only (no raw IP anywhere in it).
      const msg = h.db.prepare('SELECT * FROM mail_messages WHERE thread_id = ?').get(tid) as Row;
      assert.match(String(msg.ip_hash), /^[0-9a-f]{16}$/);
      assert.ok(!JSON.stringify(msg).includes(IP_B));

      for (const [jar, ip] of [
        [gm, IP_A],
        [p, IP_B],
      ] as const) {
        const r = await h.req(jar, ip, 'GET', '/api/me');
        assert.equal(r.status, 200);
        assert.ok(!r.text.includes(IP_A) && !r.text.includes(IP_B), r.text);
      }
      const view = await h.req(gm, IP_A, 'GET', `/api/gm/mail/${tid}`);
      assert.equal(view.status, 200);
      assert.ok(!view.text.includes(IP_A) && !view.text.includes(IP_B), view.text);
      // …while the database does have them (the test is not vacuous).
      assert.ok(events(h.db).some((e) => e.ip === IP_B));
    } finally {
      await h.close();
    }
  }),
);

test('ip: stripAccountData leaves no IP anywhere in the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-ip-'));
  try {
    const db = openDb(join(dir, 'snap.sqlite'));
    const u = new Users(db).createGuest(T0);
    new Audit(db).log('guest', { userId: u.id, ip: 'h', ipRaw: IP_A }, T0);
    new Sessions(db, 30).create(u.id, 'h', IP_B, null, T0);
    new VisitQueries(db).insert(parseVisit(JSON.stringify({ e: 'land', p: '/', t: 0, n: 1, v: '2.48.0' }))!, T0, 'en');
    assert.ok(stripAccountData(db));
    db.close();
    const files = readdirSync(dir);
    assert.ok(files.includes('snap.sqlite'));
    for (const f of files) {
      const bytes = readFileSync(join(dir, f)).toString('latin1');
      assert.ok(!bytes.includes(IP_A) && !bytes.includes(IP_B), `${f} holds no IP`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
