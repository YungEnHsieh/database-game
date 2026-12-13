/**
 * v2.15 account system (spec §10): migration 002, guest / login / upgrade / link,
 * handles, state cookie, Origin check, rate limit, deletion and the WebSocket
 * identity. In-memory databases and FakeProviders only — never the live DB
 * (it is only read, through a VACUUM INTO copy in a temp dir).
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { ARENA_BOT_LEVELS, MODES, seedTrophies, GUIDE_MATCHES, NEWCOMER_MATCHES, hpMaxFor, NICK_MAX_LEN, NO_COSMETICS, SHOP_BY_ID, TICK_MS, WEAPON_IDS, handleFromName, levelOf, validateHandle, type MatchRecord, type S2C, type WeaponId } from '@typewizard/shared';
import { MIGRATIONS } from '../src/db/migrations.js';
import { migrate, openDb, stripAccountData } from '../src/db/open.js';
import { SqliteSink } from '../src/db/store.js';
import { coinMismatches } from '../src/db/read.js';
import { legacyCopyMatches } from './support/legacy-events.js';
import { RATING_START } from '../src/rating.js';
import { ProgressionQueries } from '../src/db/progression.js';
import { ShopQueries } from '../src/db/shop.js';
import { matchDbFile } from '../src/matchlog.js';
import { Matchmaker, type QueueClient } from '../src/Matchmaker.js';
import { Room, type Client } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';
import { attachWebSocket } from '../src/ws.js';
import type { AuthConfig, ProviderId } from '../src/auth/config.js';
import { loadAuthConfig } from '../src/auth/config.js';
import { FakeProvider, sanitizeProfile, type Profile } from '../src/auth/providers.js';
import { clientIp, createAuth, cspReportLine, safeReturn, type Auth } from '../src/auth/routes.js';
import { Users, guestName } from '../src/auth/users.js';
import { DEFAULT_LIMITS, RateLimiter, WS_WINDOW_MS, type LimitClass } from '../src/auth/ratelimit.js';
import { securityHeaders, setSecurityHeaders } from '../src/static.js';

const words = loadWordLists().std;
const count = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);

// ------------------------------------------------------------ harness

class Jar {
  readonly cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  store(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';').map((s) => s.trim());
      const i = kv!.indexOf('=');
      const k = kv!.slice(0, i);
      const v = kv!.slice(i + 1);
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='));
      if (maxAge && Number(maxAge.split('=')[1]) <= 0) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  clone(): Jar {
    const j = new Jar();
    for (const [k, v] of this.cookies) j.cookies.set(k, v);
    return j;
  }
}

const profile = (pid: string, name: string, email: string | null = `${pid}@example.com`): Profile => ({
  providerUserId: pid,
  email,
  emailVerified: email !== null,
  displayName: name,
  avatarUrl: `https://cdn.example.com/${pid}.png`,
});

const PROFILES: Record<string, Profile> = {
  alice: profile('g-alice', 'Alice Liddell', 'alice@gmail.com'),
  bob: profile('g-bob', 'Bob'),
  carol: profile('g-carol', 'Carol'),
  dave: profile('g-dave', 'Dave'),
  aliceDiscord: profile('d-alice', 'alice#1'),
  bobDiscord: profile('d-bob', 'bob'),
  fbAlice: profile('f-alice', 'Alice', null),
};

interface Harness {
  db: DatabaseSync;
  auth: Auth;
  base: string;
  server: Server;
  clock: { now: number };
  fakes: Map<ProviderId, FakeProvider>;
  req(jar: Jar | null, method: string, path: string, o?: { body?: unknown; origin?: string | null; headers?: Record<string, string> }): Promise<Response>;
  close(): Promise<void>;
}

async function harness(o: { db?: DatabaseSync; limits?: Record<LimitClass, number>; ws?: Matchmaker } = {}): Promise<Harness> {
  const db = o.db ?? openDb(':memory:');
  const clock = { now: Date.UTC(2026, 9, 26, 12) };
  const fakes = new Map<ProviderId, FakeProvider>(
    (['google', 'discord'] as const).map((p) => [p, new FakeProvider(p, PROFILES)]),
  );
  let auth!: Auth;
  const server = createServer((req, res) => {
    setSecurityHeaders(res); // as index.ts
    if (!auth.handleApi(req, res)) res.writeHead(404).end('static');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  auth = createAuth(db, { config, providers: fakes as Map<ProviderId, FakeProvider>, now: () => clock.now, timers: false, limits: o.limits ?? { auth: 10_000, handle: 10_000, api: 10_000 } });
  const wss = o.ws ? attachWebSocket(server, o.ws, auth) : null;
  return {
    db,
    auth,
    base,
    server,
    clock,
    fakes,
    async req(jar, method, path, opt = {}) {
      const headers: Record<string, string> = { ...(opt.headers ?? {}) };
      if (jar && jar.cookies.size) headers.cookie = jar.header();
      const origin = opt.origin === undefined ? base : opt.origin;
      if (origin !== null) headers.origin = origin;
      if (opt.body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, { method, headers, redirect: 'manual', body: opt.body === undefined ? undefined : JSON.stringify(opt.body) });
      jar?.store(res);
      return res;
    },
    async close() {
      wss?.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** login → provider (fake) → callback; returns the callback response. */
async function oauth(h: Harness, jar: Jar, p: ProviderId, code: string, ret = '/'): Promise<Response> {
  const start = await h.req(jar, 'GET', `/api/auth/login/${p}?return=${encodeURIComponent(ret)}`);
  assert(start.status === 302, `login ${p}: 302, got ${start.status}`);
  const to = new URL(start.headers.get('location')!);
  assert(to.host === `fake-${p}.invalid`, `login redirects to the provider (${to})`);
  const state = to.searchParams.get('state')!;
  assert(/^[0-9a-f]{32}$/.test(state), 'state is 16 random bytes in hex');
  return h.req(jar, 'GET', `/api/auth/callback/${p}?code=${code}&state=${state}`);
}

async function me(h: Harness, jar: Jar): Promise<{ status: number; body: any }> {
  const r = await h.req(jar, 'GET', '/api/me');
  return { status: r.status, body: r.status === 200 ? await r.json() : await r.json().catch(() => null) };
}

/** A guest's match through a real Room + SqliteSink (spec §10.4). */
function playMatch(db: DatabaseSync, userId: number | null, nick: string): MatchRecord {
  const sink = new SqliteSink(db, { quiet: true });
  let rec: MatchRecord | null = null;
  let now = 5_000_000;
  const room = new Room(`auth-${nick}`, 'duel', words, now, { sink, onRecord: (r) => (rec = r) });
  const client: Client = { send() {}, onRoomClosed() {}, meta: { clientId: '0123456789abcdef', userAgent: 'auth-test', userId } };
  const [pid] = room.seat([{ client, nick, weapon: 'wand' }], 1, now);
  room.handleReady(pid!, now);
  for (let i = 0; i < 40_000 && !rec; i++) {
    now += TICK_MS;
    room.tick(now);
  }
  assert(rec, 'auth test match never ended');
  room.close();
  return rec;
}

// ------------------------------------------------------------ 1. migrations 002 / 003

function testMigration(): void {
  // A v2.14 database (001 only) with matches in it.
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  db.exec(MIGRATIONS[0]!.sql);
  db.prepare('INSERT INTO schema_migrations VALUES (1, ?)').run(new Date().toISOString());
  {
    const cur = openDb(':memory:');
    playMatch(cur, null, 'old1');
    playMatch(cur, null, 'old2');
    legacyCopyMatches(cur, db);
    cur.close();
  }
  const before = count(db, 'SELECT COUNT(*) n FROM match_players');
  assert(before === 4, `v2.14 db has 4 match_players rows (got ${before})`);
  assert(migrate(db) === MIGRATIONS.length - 1, 'migrate applies 002 and 003 on a v2.14 db');
  assert(count(db, 'SELECT COUNT(*) n FROM match_players') === before, 'match_players unchanged by 002 / 003');
  for (const t of ['users', 'auth_identities', 'sessions', 'auth_events', 'tutorial_runs']) {
    assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = ?", t) === 1, `table ${t} exists`);
  }
  // v2.16 003: the new columns exist and old rows stay NULL (no backfill).
  assert(
    count(db, 'SELECT COUNT(*) n FROM match_players WHERE level IS NULL AND hp_max IS NULL AND xp_gain IS NULL') === before,
    '003: level / hp_max / xp_gain NULL on old rows',
  );
  assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'index' AND name = 'users_xp'") === 1, '003: users_xp index');
  db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a')").run();
  assert(count(db, 'SELECT xp n FROM users') === 0, '003: users.xp defaults to 0');
  assert(migrate(db) === 0, 'a second migrate is a no-op');
  db.close();

  // SPEC-guest-name-and-pages §1.1: 014 names the old NULL-handle guests without hitting the unique index.
  {
    const db14 = new DatabaseSync(':memory:');
    db14.exec('PRAGMA foreign_keys = ON');
    db14.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.version < 14)) {
      db14.exec(m.sql);
      db14.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
    }
    const ins = db14.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES (?, ?, 'a', 'a')");
    ins.run('guest', null);
    ins.run('guest', null);
    ins.run('full', 'Ping');
    assert(migrate(db14) === MIGRATIONS.filter((m) => m.version >= 14).length, 'migrate applies 014 and everything after it');
    const rows = db14.prepare('SELECT kind, handle FROM users ORDER BY id').all() as { kind: string; handle: string }[];
    const gh = rows.filter((r) => r.kind === 'guest').map((r) => r.handle);
    assert(gh.length === 2 && gh.every((h) => /^Guest_[0-9A-F]{4}$/.test(h)) && gh[0] !== gh[1], `014: old guests get distinct Guest_XXXX (${gh})`);
    assert(rows.find((r) => r.kind === 'full')!.handle === 'Ping', '014: full rows untouched');
    db14.close();
  }

  // SPEC-no-facebook §1: 016 drops the facebook identities only; the account rows stay.
  {
    const db16 = new DatabaseSync(':memory:');
    db16.exec('PRAGMA foreign_keys = ON');
    db16.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.version < 16)) {
      db16.exec(m.sql);
      db16.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
    }
    db16.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES ('full', 'Fb', 'a', 'a'), ('full', 'Both', 'a', 'a')").run();
    const idn = db16.prepare("INSERT INTO auth_identities (user_id, provider, provider_user_id, created_at, last_login_at) VALUES (?, ?, ?, 'a', 'a')");
    idn.run(1, 'facebook', 'f1');
    idn.run(2, 'facebook', 'f2');
    idn.run(2, 'google', 'g2');
    assert(migrate(db16) === MIGRATIONS.filter((m) => m.version >= 16).length, 'migrate applies 016 and everything after it');
    assert(count(db16, "SELECT COUNT(*) n FROM auth_identities WHERE provider = 'facebook'") === 0, '016: no facebook identities left');
    assert(count(db16, "SELECT COUNT(*) n FROM auth_identities WHERE provider = 'google'") === 1, '016: other identities untouched');
    assert(count(db16, 'SELECT COUNT(*) n FROM users') === 2, '016: the accounts stay');
    db16.close();
  }

  // docs/SPEC-default-staff-recolor.md §3: 021 gives the rare staff skin to whoever has the weapon (fire: Lv 5) and equips it on an empty slot.
  {
    const db21 = new DatabaseSync(':memory:');
    db21.exec('PRAGMA foreign_keys = ON');
    db21.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.version < 21)) {
      db21.exec(m.sql);
      m.run?.(db21);
      db21.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
    }
    let xp5 = 0; // the least xp at Lv 5
    while (levelOf(xp5) < 5) xp5++;
    const user = db21.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at, xp) VALUES ('full', ?, 'a', 'a', ?)");
    user.run('Low', xp5 - 1); // 1: Lv 4, frost + vine
    user.run('Five', xp5); // 2: Lv 5, thunder
    user.run('Has', xp5); // 3: Lv 5, already has the fire skin; the wand wears the starry skin
    db21.prepare('UPDATE users SET equipped = ? WHERE id = 3').run(JSON.stringify({ hat: 'hat_white', weaponSkins: { wand: 'wskin_voidstar', fire: 'wskin_phoenix' } }));
    const item = db21.prepare("INSERT INTO user_items (user_id, item, price, bought_at) VALUES (?, ?, 1, 'a')");
    item.run(1, 'weapon_frost');
    item.run(1, 'weapon_vine');
    item.run(2, 'weapon_thunder');
    item.run(3, 'wskin_moltencore');
    assert(migrate(db21) === MIGRATIONS.length - 20, 'migrate applies 021 onward (docs/SPEC-ref-tracking.md: and 022)');
    const owned = (uid: number) => (db21.prepare("SELECT item FROM user_items WHERE user_id = ? AND item LIKE 'wskin_%' ORDER BY item").all(uid) as { item: string }[]).map((r) => r.item).join();
    assert(owned(1) === 'wskin_everfrost,wskin_worldtree', `021: frost + vine owner below Lv 5 (${owned(1)})`);
    assert(owned(2) === 'wskin_moltencore,wskin_skywrath', `021: Lv 5 thunder owner (${owned(2)})`);
    assert(owned(3) === 'wskin_moltencore' && count(db21, "SELECT price n FROM user_items WHERE user_id = 3 AND item = 'wskin_moltencore'") === 1, '021: an owned skin is left as it was');
    assert(count(db21, "SELECT COUNT(*) n FROM user_items WHERE item LIKE 'wskin_%' AND price = 0") === 4, '021: grants cost 0');
    const look = (uid: number) => (db21.prepare('SELECT equipped FROM users WHERE id = ?').get(uid) as { equipped: string }).equipped;
    assert(look(1) === JSON.stringify({ weaponSkins: { frost: 'wskin_everfrost', vine: 'wskin_worldtree' } }), `021: granted skins worn (${look(1)})`);
    assert(look(2) === JSON.stringify({ weaponSkins: { thunder: 'wskin_skywrath', fire: 'wskin_moltencore' } }), `021: Lv 5 also wears the fire skin (${look(2)})`);
    assert(look(3) === JSON.stringify({ hat: 'hat_white', weaponSkins: { wand: 'wskin_voidstar', fire: 'wskin_phoenix' } }), `021: a weapon already wearing a look keeps it (${look(3)})`);
    db21.close();
  }

  // docs/SPEC-first-match-path.md §1.5: 024 adds tutorial_runs.closed; rows from before it read 0.
  {
    const db24 = new DatabaseSync(':memory:');
    db24.exec('PRAGMA foreign_keys = ON');
    db24.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.version < 24)) {
      db24.exec(m.sql);
      m.run?.(db24);
      db24.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
    }
    db24.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES ('guest', 'Old', 'a', 'a')").run();
    const tut = db24.prepare("INSERT INTO tutorial_runs (user_id, mode, step, skipped, next_name, ms, version, at) VALUES (1, ?, ?, ?, 0, 1000, '2.49.2', 'a')");
    tut.run('scene', 5, 0);
    tut.run('card', 0, 0);
    assert.equal(migrate(db24), MIGRATIONS.filter((m) => m.version >= 24).length, 'migrate applies 024 onward');
    assert.equal(count(db24, 'SELECT COUNT(*) n FROM tutorial_runs WHERE closed = 0'), 2, '024: old tutorial rows are closed = 0');
    db24.close();
  }

  // docs/SPEC-newcomer-path.md §1.2: 025 adds tutorial_runs.steps; rows from before it read NULL.
  {
    const db25 = new DatabaseSync(':memory:');
    db25.exec('PRAGMA foreign_keys = ON');
    db25.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.version < 25)) {
      db25.exec(m.sql);
      m.run?.(db25);
      db25.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
    }
    db25.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES ('guest', 'Old', 'a', 'a')").run();
    db25.prepare("INSERT INTO tutorial_runs (user_id, mode, step, skipped, next_name, ms, version, at, closed) VALUES (1, 'scene', 3, 0, 0, 1000, '2.50.0', 'a', 1)").run();
    assert.equal(migrate(db25), MIGRATIONS.filter((m) => m.version >= 25).length, 'migrate applies 025 onward');
    assert.equal(count(db25, 'SELECT COUNT(*) n FROM tutorial_runs WHERE steps IS NULL AND closed = 1'), 1, '025: old tutorial rows keep their columns, steps NULL');
    db25.close();
  }

  // The live database, through a VACUUM INTO copy (never written).
  const live = matchDbFile();
  if (!existsSync(live)) {
    console.log(`  (no live database at ${live}; skipped the copy check)`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'tw-auth-'));
  try {
    const copy = join(dir, 'copy.sqlite');
    const src = new DatabaseSync(live, { readOnly: true });
    src.prepare('VACUUM INTO ?').run(copy);
    src.close();
    const raw = new DatabaseSync(copy);
    const n0 = count(raw, 'SELECT COUNT(*) n FROM match_players');
    const m0 = count(raw, 'SELECT COUNT(*) n FROM matches');
    const had003 = count(raw, 'SELECT COUNT(*) n FROM schema_migrations WHERE version >= 3') > 0;
    const had004 = count(raw, 'SELECT COUNT(*) n FROM schema_migrations WHERE version >= 4') > 0;
    raw.close();
    const db2 = openDb(copy);
    const n1 = count(db2, 'SELECT COUNT(*) n FROM match_players');
    assert(n1 === n0 && count(db2, 'SELECT COUNT(*) n FROM matches') === m0, `live copy: rows unchanged after 002 (${m0} matches, ${n0} players)`);
    assert(count(db2, 'SELECT COUNT(*) n FROM schema_migrations') === MIGRATIONS.length, 'live copy: every migration recorded');
    if (!had003) {
      assert(count(db2, 'SELECT COUNT(*) n FROM match_players WHERE level IS NOT NULL OR hp_max IS NOT NULL OR xp_gain IS NOT NULL') === 0, 'live copy: 003 backfills nothing');
      assert(count(db2, 'SELECT COUNT(*) n FROM users WHERE xp <> 0') === 0, 'live copy: every account starts at 0 xp');
    }
    if (!had004) {
      // v2.18 004: no backfill, every account starts with 0 coins and nothing equipped.
      assert(count(db2, 'SELECT COUNT(*) n FROM match_players WHERE coin_gain IS NOT NULL') === 0, 'live copy: 004 backfills no coin_gain');
      assert(count(db2, "SELECT COUNT(*) n FROM users WHERE coins <> 0 OR equipped <> '{}'") === 0, 'live copy: 0 coins, nothing equipped');
      assert(coinMismatches(db2).length === 0, 'live copy: coin invariants hold after 004');
    }
    db2.close();
    console.log(`  live copy migrated: ${m0} matches, ${n0} match_players rows unchanged`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ pure helpers

function testHelpers(): void {
  assert(validateHandle('Ping') === null && validateHandle('a_1') === null, 'valid handles');
  assert(validateHandle('a') === 'length' && validateHandle('abcdefghijklm') === 'length', 'length limits 2–12');
  assert(validateHandle('12') === 'chars' && validateHandle('a b') === 'chars' && validateHandle('héllo') === 'chars', 'chars: [A-Za-z0-9_] with a letter');
  assert(validateHandle('ADMIN') === 'reserved' && validateHandle('TypeWizard') === 'reserved', 'reserved words, any case');
  assert(validateHandle('guest_ab12') === 'reserved' && validateHandle('GUEST_x') === 'reserved', 'guest_ prefix reserved, any case');
  assert(handleFromName('Alice Liddell') === 'Alice_Liddel' && handleFromName('李小明') === '' && handleFromName('José') === 'Jose', 'handleFromName');
  assert(safeReturn('/x?y=1') === '/x?y=1' && safeReturn('//evil.com') === '/' && safeReturn('https://evil.com') === '/' && safeReturn('/\\evil') === '/', 'return: relative paths only');
  const s = sanitizeProfile({ providerUserId: 'x', email: `${'e'.repeat(300)}@x.com`, emailVerified: true, displayName: 'n'.repeat(100), avatarUrl: 'http://insecure/a.png' });
  assert(s.email!.length === 254 && s.displayName!.length === 64 && s.avatarUrl === null, 'profile fields truncated, http avatar dropped');
  // SPEC-launch-fixes §1.2: 6 hex digits, still within NICK_MAX_LEN; an old 4-digit guest and a new one live side by side.
  const g = guestName();
  assert(/^Guest_[0-9A-F]{6}$/.test(g) && g.length <= NICK_MAX_LEN, `guestName() is Guest_XXXXXX (${g})`);
  const udb = openDb(':memory:');
  udb.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES ('guest', 'Guest_1234', 'a', 'a')").run();
  const fresh = new Users(udb).createGuest();
  const names = (udb.prepare("SELECT handle FROM users WHERE kind = 'guest' ORDER BY id").all() as { handle: string }[]).map((r) => r.handle);
  assert(/^Guest_[0-9A-F]{6}$/.test(fresh.handle!) && names.join() === `Guest_1234,${fresh.handle}`, `old Guest_1234 and a new guest coexist (${names})`);
  udb.close();
}

// ------------------------------------------------------------ 2–9 over HTTP

async function testFlows(): Promise<void> {
  const h = await harness();
  const db = h.db;

  // providers
  {
    const r = await h.req(null, 'GET', '/api/auth/providers');
    const b = await r.json();
    assert(r.status === 200 && b.enabled === true && b.providers.join() === 'google,discord', `providers ${JSON.stringify(b)}`);
    assert(r.headers.get('cache-control') === 'no-store' && r.headers.get('content-type') === 'application/json; charset=utf-8', 'api headers');
    const st = await h.req(null, 'GET', '/index.html');
    assert(st.status === 404 && (await st.text()) === 'static', 'non-/api requests fall through to the static handler');
  }

  // 2. guest: idempotent
  const guest = new Jar();
  {
    assert((await me(h, guest)).status === 401, '/api/me without a session: 401');
    const a = await h.req(guest, 'POST', '/api/auth/guest');
    const ab = await a.json();
    const cookie = a.headers.getSetCookie().find((c) => c.startsWith('tw_session='))!;
    assert(a.status === 200 && ab.user.kind === 'guest' && /^Guest_[0-9A-F]{6}$/.test(ab.user.handle), `guest created as Guest_XXXXXX (${ab.user.handle})`);
    const other = await (await h.req(new Jar(), 'POST', '/api/auth/guest')).json();
    assert(/^Guest_[0-9A-F]{6}$/.test(other.user.handle) && other.user.handle !== ab.user.handle, 'two guests, two names');
    // v2.33.8: a new account starts at RATING_START (botRating(15) = −859), not the column default 1000
    assert(count(db, 'SELECT rating n FROM users WHERE id = ?', ab.user.id) === RATING_START, 'a new guest starts at RATING_START');
    assert(/HttpOnly/.test(cookie) && /SameSite=Lax/.test(cookie) && /Path=\//.test(cookie) && !/Secure/.test(cookie), `session cookie flags (${cookie})`);
    assert(/^tw_session=[0-9a-f]{64};/.test(cookie), 'token is 32 bytes hex');
    const token = guest.cookies.get('tw_session')!;
    assert(count(db, 'SELECT COUNT(*) n FROM sessions WHERE id = ?', token) === 0, 'raw token is not stored');
    const b = await h.req(guest, 'POST', '/api/auth/guest');
    const bb = await b.json();
    assert(bb.user.id === ab.user.id && b.headers.getSetCookie().length === 0, 'second POST /guest is idempotent');
    assert(count(db, "SELECT COUNT(*) n FROM users WHERE kind = 'guest'") === 2, 'one guest row per jar');
    const m = await me(h, guest);
    assert(m.status === 200 && m.body.user.kind === 'guest' && m.body.handleRequired === false && m.body.sessions.length === 1 && m.body.sessions[0].current, '/api/me is the guest');
    assert(!/rating/i.test(JSON.stringify(m.body)), 'v2.28: /api/me never carries the hidden rating');
    const sh = await h.req(guest, 'POST', '/api/me/handle', { body: { handle: 'Guesty' } });
    assert(sh.status === 403 && (await sh.json()).error === 'guest', 'guest cannot set a handle: 403');
  }

  // 3. login with a new identity → full user, handle required; handle rules
  const alice = new Jar();
  {
    const cb = await oauth(h, alice, 'google', 'alice');
    assert(cb.status === 302 && cb.headers.get('location') === '/?setup=handle', `new full user → /?setup=handle (${cb.headers.get('location')})`);
    assert(!alice.cookies.has('tw_oauth'), 'tw_oauth cleared after the callback');
    const m = await me(h, alice);
    assert(m.body.user.kind === 'full' && m.body.handleRequired === true && m.body.identities.length === 1, 'full, handleRequired');
    assert(m.body.identities[0].email === 'a***@gmail.com', `email masked (${m.body.identities[0].email})`);
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'login' AND user_id = ?", m.body.user.id) === 1, 'login audited');
    const av = await (await h.req(null, 'GET', '/api/handle/available?h=Ping')).json();
    assert(av.ok === true, 'Ping available');
    const set = await h.req(alice, 'POST', '/api/me/handle', { body: { handle: 'Ping' } });
    const sb = await set.json();
    assert(set.status === 200 && sb.user.handle === 'Ping' && sb.handleRequired === false, 'handle set');
    assert((await (await h.req(null, 'GET', '/api/handle/available?h=pInG')).json()).reason === 'taken', 'available: taken (any case)');
    assert((await (await h.req(alice, 'GET', '/api/handle/available?h=pInG')).json()).ok === true, 'available: own name is ok for its owner');
    assert((await (await h.req(null, 'GET', '/api/handle/available?h=x')).json()).reason === 'length', 'available: length');

    const bob = new Jar();
    await oauth(h, bob, 'google', 'bob');
    const dup = await h.req(bob, 'POST', '/api/me/handle', { body: { handle: 'ping' } });
    assert(dup.status === 409 && (await dup.json()).error === 'taken', 'same name, other case: 409');
    const res = await h.req(bob, 'POST', '/api/me/handle', { body: { handle: 'Admin' } });
    const rb = await res.json();
    assert(res.status === 400 && rb.reason === 'reserved', `reserved: 400 (${JSON.stringify(rb)})`);
    const gn = await h.req(bob, 'POST', '/api/me/handle', { body: { handle: 'Guest_1234' } });
    assert(gn.status === 400 && (await gn.json()).reason === 'reserved', 'Guest_1234: 400 reserved');
    const gn6 = await h.req(bob, 'POST', '/api/me/handle', { body: { handle: 'Guest_123456' } });
    assert(gn6.status === 400 && (await gn6.json()).reason === 'reserved', 'Guest_123456: 400 reserved');
    assert((await h.req(bob, 'POST', '/api/me/handle', { body: { handle: 'Bobby' } })).status === 200, 'bob sets Bobby');

    const caseOnly = await h.req(alice, 'POST', '/api/me/handle', { body: { handle: 'PING' } });
    assert(caseOnly.status === 200 && (await caseOnly.json()).user.handle === 'PING', 'case-only change is free');
    // SPEC-settings-page §1.5: the first name and case-only changes are free. docs/SPEC-shop-wizard-redo.md §3: every other rename is
    // closed — 'closed', whatever the gems, none taken.
    const aliceId = (await me(h, alice)).body.user.id as number;
    const gemsOf = (id: number) => count(db, 'SELECT gems n FROM users WHERE id = ?', id);
    const ledger = (id: number) => db.prepare('SELECT delta, kind, ref FROM gem_ledger WHERE user_id = ? ORDER BY id').all(id) as { delta: number; kind: string; ref: string }[];
    const rename = async (j: Jar, handle: string) => {
      const r = await h.req(j, 'POST', '/api/me/handle', { body: { handle } });
      return { status: r.status, body: await r.json() };
    };
    assert(ledger(aliceId).length === 0 && gemsOf(aliceId) === 0, 'the first name and a case-only change: no gems, no ledger');
    assert(!('canRenameAt' in (await me(h, alice)).body.user), '/api/me: no canRenameAt');
    const broke = await rename(alice, 'Pong');
    assert(broke.status === 403 && broke.body.error === 'closed' && broke.body.reason === 'closed', `rename with 0 gems: 403 closed (${JSON.stringify(broke.body)})`);
    const shop = new ShopQueries(db);
    assert(shop.addGems(aliceId, 25, 'mail', 'test', new Date(h.clock.now).toISOString()), 'addGems 25');
    const rich = await rename(alice, 'Pong');
    assert(rich.status === 403 && rich.body.error === 'closed', `rename with 25 gems: 403 closed (${JSON.stringify(rich.body)})`);
    assert((await me(h, alice)).body.user.handle === 'PING' && gemsOf(aliceId) === 25 && ledger(aliceId).length === 1, 'closed: the name stays, the gems too, no rename ledger row');
    const caps = await rename(alice, 'Ping');
    assert(caps.status === 200 && caps.body.user.handle === 'Ping' && caps.body.inventory.gems === 25, 'case-only: 200, free');
    const same = await rename(alice, 'Ping');
    assert(same.status === 200 && same.body.inventory.gems === 25, 'the same name: 200, free');
    const bobId = (await me(h, bob)).body.user.id as number;
    assert((await rename(bob, 'ping')).status === 403 && gemsOf(bobId) === 0, "bob renaming to alice's name: closed first");
    assert(coinMismatches(db).length === 0, `gem invariant holds (${JSON.stringify(coinMismatches(db))})`);
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'handle' AND detail = 'PING'") === 1, 'handle audit keeps the old name (a case-only change)');
  }

  // 4. upgrade: the guest's matches stay; a guest logging into an existing full identity switches
  {
    const gid = (await me(h, guest)).body.user.id as number;
    const rec = playMatch(db, gid, 'guesty');
    const pidOf = rec.players.find((p) => p.human)!.pid;
    assert(Number((db.prepare('SELECT user_id FROM match_players WHERE match_id = ? AND pid = ?').get(rec.id, pidOf) as any).user_id) === gid, 'guest match carries user_id');
    // v2.24: a match the matchmaker filled with a bot (playMatch seats one, like Room.seat after botFillAfterMs) is not private: XP is awarded.
    assert(rec.players.some((p) => !p.human), 'playMatch: a fill bot is in the match');
    assert(Number((db.prepare('SELECT xp_gain FROM match_players WHERE match_id = ? AND pid = ?').get(rec.id, pidOf) as any).xp_gain) > 0, 'bot-filled match: the human gains XP');
    assert(Number((db.prepare('SELECT private FROM matches WHERE id = ?').get(rec.id) as any).private) === 0, 'bot-filled match: matches.private = 0');
    const oldToken = guest.cookies.get('tw_session');
    const cb = await oauth(h, guest, 'google', 'carol');
    assert(cb.headers.get('location') === '/?setup=handle', 'upgraded guest must pick a handle');
    const m = await me(h, guest);
    assert(m.body.user.id === gid && m.body.user.kind === 'full', 'upgrade keeps the user id');
    assert(m.body.user.handle === null && m.body.handleRequired === true, 'upgrade drops Guest_XXXX: handleRequired');
    assert(guest.cookies.get('tw_session') !== oldToken, 'upgrade rotates the session token');
    assert(Number((db.prepare('SELECT user_id FROM match_players WHERE match_id = ? AND pid = ?').get(rec.id, pidOf) as any).user_id) === gid, 'match_players.user_id unchanged');
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'upgrade' AND user_id = ?", gid) === 1, 'upgrade audited');
    const first = await h.req(guest, 'POST', '/api/me/handle', { body: { handle: 'Carol' } });
    const fb = await first.json();
    assert(first.status === 200 && fb.inventory.gems === 0 && count(db, 'SELECT COUNT(*) n FROM gem_ledger WHERE user_id = ?', gid) === 0, 'upgraded: the first name is free');

    const g2 = new Jar();
    await h.req(g2, 'POST', '/api/auth/guest');
    const g2id = (await me(h, g2)).body.user.id as number;
    const aliceId = (await me(h, alice)).body.user.id as number;
    const sw = await oauth(h, g2, 'google', 'alice');
    assert(sw.headers.get('location') === '/', 'switch to an account with a handle → return path');
    const m2 = await me(h, g2);
    assert(m2.body.user.id === aliceId, 'guest → existing full identity: session switched');
    const grow = db.prepare('SELECT kind, deleted_at FROM users WHERE id = ?').get(g2id) as any;
    assert(grow.kind === 'guest' && grow.deleted_at === null, 'the guest row stays as it was');
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'login' AND detail = ?", `from_guest=${g2id}`) === 1, 'switch audited with from_guest');
  }

  // 5. link
  {
    const l = await oauth(h, alice, 'discord', 'aliceDiscord', '/after');
    assert(l.headers.get('location') === '/after', 'link → return path');
    let m = await me(h, alice);
    assert(m.body.identities.length === 2, 'two identities after link');
    const bobsDiscord = new Jar();
    await oauth(h, bobsDiscord, 'discord', 'bobDiscord');
    const taken = await oauth(h, alice, 'discord', 'bobDiscord');
    assert(taken.headers.get('location') === '/?auth=error&reason=identity_taken', 'linking somebody else’s identity: identity_taken');
    const again = await oauth(h, alice, 'google', 'alice');
    assert(again.headers.get('location') === '/' && (await me(h, alice)).body.identities.length === 2, 'linking an own identity again: no-op');
    const del = await h.req(alice, 'DELETE', `/api/me/identities/${m.body.identities[1].id}`);
    assert(del.status === 204, 'unlink one of two: 204');
    m = await me(h, alice);
    assert(m.body.identities.length === 1, 'one identity left');
    const last = await h.req(alice, 'DELETE', `/api/me/identities/${m.body.identities[0].id}`);
    assert(last.status === 409 && (await last.json()).error === 'last_identity', 'unlinking the last identity: 409');
    const other = await h.req(bobsDiscord, 'DELETE', `/api/me/identities/${m.body.identities[0].id}`);
    assert(other.status === 404, 'somebody else’s identity: 404');
  }

  // 6. state cookie: wrong state, bad HMAC, expired → reason=state, no session
  {
    const sessionsBefore = count(db, 'SELECT COUNT(*) n FROM sessions');
    const usersBefore = count(db, 'SELECT COUNT(*) n FROM users');
    const j = new Jar();
    const start = await h.req(j, 'GET', '/api/auth/login/google');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const wrong = await h.req(j.clone(), 'GET', `/api/auth/callback/google?code=dave&state=${'0'.repeat(32)}`);
    assert(wrong.headers.get('location') === '/?auth=error&reason=state', 'wrong state → reason=state');
    assert(wrong.headers.getSetCookie().some((c) => c.startsWith('tw_oauth=;')), 'state cookie cleared on failure');
    const tampered = j.clone();
    const v = tampered.cookies.get('tw_oauth')!;
    tampered.cookies.set('tw_oauth', v.slice(0, -2) + (v.endsWith('AA') ? 'BB' : 'AA'));
    const bad = await h.req(tampered, 'GET', `/api/auth/callback/google?code=dave&state=${state}`);
    assert(bad.headers.get('location') === '/?auth=error&reason=state', 'bad HMAC → reason=state');
    const wrongProvider = await h.req(j.clone(), 'GET', `/api/auth/callback/discord?code=dave&state=${state}`);
    assert(wrongProvider.headers.get('location') === '/?auth=error&reason=state', 'provider mismatch → reason=state');
    h.clock.now += 301_000;
    const late = await h.req(j.clone(), 'GET', `/api/auth/callback/google?code=dave&state=${state}`);
    assert(late.headers.get('location') === '/?auth=error&reason=state', 'expired cookie → reason=state');
    const none = await h.req(new Jar(), 'GET', `/api/auth/callback/google?code=dave&state=${state}`);
    assert(none.headers.get('location') === '/?auth=error&reason=state', 'no cookie → reason=state');
    assert(count(db, 'SELECT COUNT(*) n FROM sessions') === sessionsBefore && count(db, 'SELECT COUNT(*) n FROM users') === usersBefore, 'no session or user created');

    const j2 = new Jar();
    const s2 = new URL((await h.req(j2, 'GET', '/api/auth/login/google')).headers.get('location')!).searchParams.get('state')!;
    const cancel = await h.req(j2, 'GET', `/api/auth/callback/google?error=access_denied&state=${s2}`);
    assert(cancel.headers.get('location') === '/?auth=cancel', 'provider error → /?auth=cancel');
    const j3 = new Jar();
    const s3 = new URL((await h.req(j3, 'GET', '/api/auth/login/google')).headers.get('location')!).searchParams.get('state')!;
    const perr = await h.req(j3, 'GET', `/api/auth/callback/google?code=nobody&state=${s3}`);
    assert(perr.headers.get('location') === '/?auth=error&reason=provider', 'failed exchange → reason=provider');
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'denied' AND detail = 'provider'") === 1, 'provider failure audited as denied');
    const evil = await h.req(new Jar(), 'GET', '/api/auth/login/google?return=//evil.com');
    const ev = new Jar();
    ev.store(evil);
    const es = new URL(evil.headers.get('location')!).searchParams.get('state')!;
    const evr = await h.req(ev, 'GET', `/api/auth/callback/google?code=dave&state=${es}`);
    assert(evr.headers.get('location') === '/?setup=handle' || evr.headers.get('location') === '/', 'open redirect refused');
    assert((await h.req(null, 'GET', '/api/auth/login/github')).status === 404, 'unknown provider: 404');
  }

  // 7. Origin
  {
    const j = new Jar();
    const r = await h.req(j, 'POST', '/api/auth/guest', { origin: 'https://evil.example' });
    assert(r.status === 403 && (await r.json()).error === 'bad_origin' && !j.cookies.has('tw_session'), 'cross-origin POST: 403 bad_origin');
    const noOrigin = await h.req(j, 'POST', '/api/auth/guest', { origin: null });
    assert(noOrigin.status === 403, 'POST without Origin or Sec-Fetch-Site: 403');
    const sfs = await h.req(j, 'POST', '/api/auth/guest', { origin: null, headers: { 'sec-fetch-site': 'same-origin' } });
    assert(sfs.status === 200, 'no Origin but Sec-Fetch-Site same-origin: ok');
    const del = await h.req(alice, 'DELETE', '/api/me', { origin: 'https://evil.example' });
    assert(del.status === 403 && (await me(h, alice)).status === 200, 'cross-origin DELETE refused');
  }

  // 9. delete
  {
    const m = await me(h, alice);
    const uid = m.body.user.id as number;
    const handle = m.body.user.handle as string;
    const rec = playMatch(db, uid, handle);
    const del = await h.req(alice, 'DELETE', '/api/me');
    assert(del.status === 204 && !alice.cookies.has('tw_session'), 'DELETE /api/me: 204, cookie cleared');
    assert((await me(h, alice)).status === 401, '/api/me after delete: 401');
    const row = db.prepare('SELECT handle, email, avatar_url, deleted_at FROM users WHERE id = ?').get(uid) as any;
    assert(row.handle === null && row.email === null && row.avatar_url === null && row.deleted_at !== null, 'user row anonymised');
    assert(count(db, 'SELECT COUNT(*) n FROM auth_identities WHERE user_id = ?', uid) === 0, 'identities removed');
    assert(count(db, 'SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', uid) === 0, 'sessions revoked');
    assert(count(db, 'SELECT COUNT(*) n FROM match_players WHERE match_id = ? AND user_id IS NULL AND human = 1', rec.id) === 1, 'match kept, user_id NULL');
    assert(count(db, "SELECT COUNT(*) n FROM auth_events WHERE type = 'delete' AND user_id = ?", uid) === 1, 'delete audited');
    const dave = new Jar();
    await oauth(h, dave, 'google', 'dave');
    assert((await h.req(dave, 'POST', '/api/me/handle', { body: { handle } })).status === 200, 'deleted handle can be taken');
    // Logging in with the deleted account's provider again makes a brand-new account.
    const back = new Jar();
    await oauth(h, back, 'google', 'alice');
    assert((await me(h, back)).body.user.id !== uid, 'old identity after deletion → new account');
  }

  // logout / logout-all / banned
  {
    const a = new Jar();
    await oauth(h, a, 'google', 'bob');
    const b = new Jar();
    await oauth(h, b, 'google', 'bob');
    assert((await me(h, a)).body.sessions.length >= 2, 'two sessions listed');
    assert((await h.req(a, 'POST', '/api/auth/logout')).status === 204 && (await me(h, a)).status === 401, 'logout');
    assert((await me(h, b)).status === 200, 'other session still valid');
    const c = new Jar();
    await oauth(h, c, 'google', 'bob');
    assert((await h.req(c, 'POST', '/api/auth/logout-all')).status === 204, 'logout-all');
    assert((await me(h, b)).status === 401 && (await me(h, c)).status === 401, 'logout-all revokes every session');
    const bobId = Number((db.prepare("SELECT user_id FROM auth_identities WHERE provider_user_id = 'g-bob'").get() as any).user_id);
    db.prepare('UPDATE users SET banned_until = ? WHERE id = ?').run(new Date(h.clock.now + 86_400_000).toISOString(), bobId);
    const d = new Jar();
    const r = await oauth(h, d, 'google', 'bob');
    assert(r.headers.get('location') === '/?auth=error&reason=banned' && !d.cookies.has('tw_session'), 'banned account cannot log in');
  }

  // sliding expiry: re-sent after a day of use, sessions expire
  {
    const j = new Jar();
    await h.req(j, 'POST', '/api/auth/guest');
    h.clock.now += 2 * 86_400_000;
    const r = await h.req(j, 'GET', '/api/me');
    assert(r.status === 200 && r.headers.getSetCookie().some((c) => c.startsWith('tw_session=')), 'cookie re-sent when the expiry slides');
    h.clock.now += 31 * 86_400_000;
    assert((await me(h, j)).status === 401, 'expired session: 401');
  }
  await h.close();
  db.close();
}

// 8. rate limit (default limits)
async function testRateLimit(): Promise<void> {
  const h = await harness({ limits: { auth: 20, handle: 30, api: 120 } });
  const codes: number[] = [];
  for (let i = 0; i < 21; i++) codes.push((await h.req(null, 'GET', '/api/auth/login/google')).status);
  assert(codes.slice(0, 20).every((c) => c === 302) && codes[20] === 429, `21st /api/auth/login/google: 429 (${codes.join(',')})`);
  const hc: number[] = [];
  for (let i = 0; i < 31; i++) hc.push((await h.req(null, 'GET', '/api/handle/available?h=Zed')).status);
  assert(hc[29] === 200 && hc[30] === 429, '31st /api/handle/available: 429');
  assert((await h.req(null, 'GET', '/api/me')).status === 401, 'other /api/* has its own bucket');
  h.clock.now += 60_000;
  assert((await h.req(null, 'GET', '/api/auth/login/google')).status === 302, 'bucket refills');
  await h.close();
  h.db.close();
}

// v2.16 §3.5: /api/me progression and /api/me/profile
async function testProfile(): Promise<void> {
  const h = await harness();
  const db = h.db;
  assert((await h.req(null, 'GET', '/api/me/profile')).status === 401, 'profile without a session: 401');
  const g = new Jar();
  await h.req(g, 'POST', '/api/auth/guest');
  const m0 = await me(h, g);
  assert(
    JSON.stringify(m0.body.progression) === JSON.stringify({ xp: 0, level: 1, into: 0, need: 100, hpMax: 1500, attack: 100 }),
    `/api/me progression for a new account: no rank before its first ranked match (${JSON.stringify(m0.body.progression)})`,
  );
  // docs/SPEC-ranked-season.md §5, §6: season 1 (migration 029 starts it at the real now; this harness's clock is earlier), not
  // placed, dialog not seen, 1 weapon of 3
  assert(m0.body.ranked.season === null, 'before season 1 starts: no season');
  h.db.prepare("UPDATE seasons SET starts_at = '2026-01-01T00:00:00.000Z'").run();
  const m1 = await me(h, g);
  assert(
    JSON.stringify(m1.body.ranked) === JSON.stringify({ season: 1, placed: false, seen: false, weapons: 1, need: 3, seed: seedTrophies(1000) }),
    `/api/me ranked for a new account (${JSON.stringify(m1.body.ranked)})`,
  );
  assert((await h.req(g, 'POST', '/api/me/season-seen')).status === 204, 'season-seen: 204');
  assert((await me(h, g)).body.ranked.seen === true, 'the season dialog is seen from then on');
  const p0 = (await (await h.req(g, 'GET', '/api/me/profile')).json()) as any;
  assert(p0.totals.matches === 0 && p0.totals.wins === 0 && p0.totals.losses === 0 && p0.totals.draws === 0, 'empty profile: zero totals');
  assert(p0.records.bestWpm === null && p0.records.bestAccuracy === null && p0.records.fastestWin === null, 'empty profile: null records');
  assert(p0.records.bestWinStreak === 0 && p0.records.currentWinStreak === 0 && p0.recent.length === 0, 'empty profile: no streak, no recent');
  assert(
    p0.weapons.length === WEAPON_IDS.length && p0.weapons.every((w: any) => w.matches === 0 && w.wins === 0 && w.avgWpm === null),
    'empty profile: every weapon at 0',
  );
  assert(p0.progression.level === 1 && p0.progression.hpMax === 1500, 'empty profile: progression');

  const uid = m0.body.user.id as number;
  const rec = playMatch(db, uid, 'Prof');
  const mine = rec.players.find((p) => p.human)!;
  const bot = rec.players.find((p) => !p.human)!;
  const xp = Number((db.prepare('SELECT xp FROM users WHERE id = ?').get(uid) as any).xp);
  assert(xp >= 100 && xp <= 160, `one match: 100..160 xp (got ${xp})`);
  const p1 = (await (await h.req(g, 'GET', '/api/me/profile')).json()) as any;
  assert(p1.progression.xp === xp && p1.totals.matches === 1, 'profile after one match: xp and count');
  const won = mine.result === 'win';
  assert(p1.totals.wins === (won ? 1 : 0) && p1.totals.losses === (won ? 0 : 1), 'profile totals: win / loss');
  assert(p1.records.currentWinStreak === (won ? 1 : 0) && p1.records.bestWinStreak === (won ? 1 : 0), 'profile streaks');
  assert(p1.records.fastestWin === null || (won && p1.records.fastestWin.value === rec.durationMs && p1.records.fastestWin.vs === bot.nick), 'fastest win + vs');
  if (mine.wpm !== null) assert(p1.records.bestWpm.value === mine.wpm && p1.records.bestWpm.vs === bot.nick && p1.records.bestWpm.at === rec.at, 'best wpm record');
  const w = p1.weapons.find((x: any) => x.weapon === mine.weapon);
  assert(w.matches === 1 && p1.weapons.filter((x: any) => x.matches === 0).length === WEAPON_IDS.length - 1, 'per-weapon counts');
  const r0 = p1.recent[0];
  assert(
    p1.recent.length === 1 && r0.matchId === rec.id && r0.xpGain === xp && r0.durationMs === rec.durationMs && r0.mode === 'duel',
    `recent match row (${JSON.stringify(r0)})`,
  );
  assert(r0.opponents.length === 1 && r0.opponents[0].nick === bot.nick && r0.opponents[0].level === 1, 'recent: opponent with level');
  assert((await me(h, g)).body.progression.xp === xp, '/api/me progression follows users.xp');
  await h.close();
  db.close();
}

// v2.34 §6: POST /api/tutorial and /api/me.played
async function testTutorial(): Promise<void> {
  const h = await harness();
  const run = { mode: 'scene', step: 2, skipped: true, nextName: false, ms: 41_000 };
  assert((await h.req(null, 'POST', '/api/tutorial', { body: run })).status === 401, 'tutorial without a session: 401');
  const g = new Jar();
  await h.req(g, 'POST', '/api/auth/guest');
  const m0 = await me(h, g);
  assert(m0.body.played === false, '/api/me.played is false for a new account');
  // docs/SPEC-newcomer-path.md §1.1 / §1.5: a new account has not done the tutorial and has every newcomer duel left.
  assert.equal(m0.body.tutorialDone, false, '/api/me.tutorialDone is false for a new account');
  assert.equal(m0.body.newcomerLeft, NEWCOMER_MATCHES, `/api/me.newcomerLeft is ${NEWCOMER_MATCHES} for a new account`);
  assert((await h.req(g, 'POST', '/api/tutorial', { body: run })).status === 204, 'tutorial from a guest: 204');
  const row = h.db.prepare('SELECT * FROM tutorial_runs').get() as any;
  assert(
    count(h.db, 'SELECT COUNT(*) n FROM tutorial_runs') === 1 && row.user_id === m0.body.user.id && row.mode === 'scene' && row.step === 2 && row.skipped === 1 && row.next_name === 0 && row.ms === 41_000 && row.version.length > 0,
    `tutorial row written (${JSON.stringify(row)})`,
  );
  for (const bad of [{ ...run, step: 9 }, { ...run, mode: 'video' }, { ...run, ms: -1 }, { ...run, skipped: 1 }, { ...run, closed: 1 }]) {
    assert((await h.req(g, 'POST', '/api/tutorial', { body: bad })).status === 400, `tutorial ${JSON.stringify(bad)}: 400`);
  }
  assert(count(h.db, 'SELECT COUNT(*) n FROM tutorial_runs') === 1, 'refused bodies write nothing');
  assert.equal(row.closed, 0, 'tutorial without `closed`: 0');
  // docs/SPEC-first-match-path.md §1.5: the tab closed mid-way
  assert.equal((await h.req(g, 'POST', '/api/tutorial', { body: { ...run, skipped: false, closed: true } })).status, 204, 'tutorial with closed: 204');
  const closed = h.db.prepare('SELECT * FROM tutorial_runs ORDER BY id DESC LIMIT 1').get() as any;
  assert.ok(closed.closed === 1 && closed.skipped === 0 && closed.step === 2, `closed row written (${JSON.stringify(closed)})`);
  assert.equal(closed.steps, null, 'tutorial without `steps`: NULL');

  // docs/SPEC-newcomer-path.md §1.2: optional `steps`, validated, stored as JSON text.
  const step = { ms: 12_000, submits: 4, misses: 1, hint: false };
  const steps = [step, { ms: 3_600_000, submits: 9999, misses: 9999, hint: true }, { ms: 0, submits: 0, misses: 0, hint: false }];
  const nRuns = () => count(h.db, 'SELECT COUNT(*) n FROM tutorial_runs');
  const before = nRuns();
  for (const bad of [
    [],
    [step, step, step, step, step, step],
    {},
    'x',
    null,
    [null],
    [[]],
    [{ ...step, ms: -1 }],
    [{ ...step, ms: 3_600_001 }],
    [{ ...step, ms: 1.5 }],
    [{ ...step, submits: 10_000 }],
    [{ ...step, misses: -1 }],
    [{ ...step, misses: '1' }],
    [{ ...step, hint: 1 }],
    [{ ms: 1, submits: 1, misses: 0 }],
    [{ ...step, typed: 'hello' }],
  ]) {
    assert.equal((await h.req(g, 'POST', '/api/tutorial', { body: { ...run, steps: bad } })).status, 400, `tutorial steps ${JSON.stringify(bad)}: 400`);
  }
  assert.equal(nRuns(), before, 'refused steps write nothing');
  assert.equal((await h.req(g, 'POST', '/api/tutorial', { body: { ...run, steps } })).status, 204, 'tutorial with steps: 204');
  const withSteps = h.db.prepare('SELECT * FROM tutorial_runs ORDER BY id DESC LIMIT 1').get() as any;
  assert.deepEqual(JSON.parse(withSteps.steps), steps, `steps stored as sent (${withSteps.steps})`);
  assert.equal((await me(h, g)).body.tutorialDone, false, 'tutorialDone: still false without a step-5 row');
  // docs/SPEC-tutorial-split.md §1.4: the first part done (a step-3 row) — tutorialHalf, not tutorialDone
  assert.equal((await me(h, g)).body.tutorialHalf, false, 'tutorialHalf: false before any step-3 row');
  assert.equal((await h.req(g, 'POST', '/api/tutorial', { body: { ...run, step: 3, skipped: false, steps: [step, step, step] } })).status, 204, 'first part done: 204');
  assert.equal((await me(h, g)).body.tutorialHalf, true, 'tutorialHalf: true after a step-3 row');
  assert.equal((await me(h, g)).body.tutorialDone, false, 'tutorialDone: still false after the first part');
  assert.equal((await h.req(g, 'POST', '/api/tutorial', { body: { ...run, step: 5, skipped: false, steps: [step, step, step, step, step] } })).status, 204, 'finished tutorial with 5 steps: 204');
  assert.equal((await me(h, g)).body.tutorialDone, true, 'tutorialDone: true after a step-5 row');

  // §1.1: or after any match, without a tutorial row.
  const g2 = new Jar();
  await h.req(g2, 'POST', '/api/auth/guest');
  const id2 = (await me(h, g2)).body.user.id as number;
  // docs/SPEC-first-match-teaches.md §1.1, docs/SPEC-game-guide.md §1.2: no finished match yet → the WebSocket identity says guide 1
  assert.equal(h.auth.resolveCookie(g2.header())!.guide, 1, 'a new account: WsIdentity.guide');
  const rec2 = playMatch(h.db, id2, 'Tut2');
  assert.equal(h.auth.resolveCookie(g2.header())!.guide, 2, 'after a finished match: guide 2');
  const seat2 = (left: number) => h.db.prepare('UPDATE match_players SET left_early = ? WHERE match_id = ? AND user_id = ?').run(left, rec2.id, id2);
  seat2(1);
  assert.equal(h.auth.resolveCookie(g2.header())!.guide, 1, 'a match left early is not finished: still guide');
  seat2(0);
  h.db.prepare('UPDATE matches SET private = 1 WHERE id = ?').run(rec2.id);
  assert.equal(h.auth.resolveCookie(g2.header())!.guide, 2, 'a finished private-room match counts too');
  h.db.prepare('UPDATE matches SET private = 0 WHERE id = ?').run(rec2.id);
  // docs/SPEC-game-guide.md §1.2, §3.1: finished matches + 1 while ≤ GUIDE_MATCHES — 0 / 1 / 2 finished → 1 / 2 / 3, then 0
  {
    const g3 = new Jar();
    await h.req(g3, 'POST', '/api/auth/guest');
    const id3 = (await me(h, g3)).body.user.id as number;
    const guideOf = () => h.auth.resolveCookie(g3.header())!.guide;
    assert.equal(guideOf(), 1, 'no finished match: guide 1');
    const r1 = playMatch(h.db, id3, 'Gd1');
    assert.equal(guideOf(), 2, 'one finished: guide 2');
    h.db.prepare('UPDATE match_players SET left_early = 1 WHERE match_id = ? AND user_id = ?').run(r1.id, id3);
    assert.equal(guideOf(), 1, 'that one left early: still guide 1');
    h.db.prepare('UPDATE match_players SET left_early = 0 WHERE match_id = ? AND user_id = ?').run(r1.id, id3);
    playMatch(h.db, id3, 'Gd2');
    assert.equal(guideOf(), 3, 'two finished: guide 3');
    playMatch(h.db, id3, 'Gd3');
    assert.equal(guideOf(), 0, 'three finished: no guide');
    playMatch(h.db, id3, 'Gd4');
    assert.equal(guideOf(), 0, 'four finished: no guide');
  }
  const m2 = (await me(h, g2)).body;
  assert.ok(m2.played === true && m2.tutorialDone === true, `/api/me.played and tutorialDone are true after a match (${m2.played}, ${m2.tutorialDone})`);
  // §1.5: newcomerLeft = max(0, NEWCOMER_MATCHES − rated_games).
  for (const [games, left] of [[0, NEWCOMER_MATCHES], [1, NEWCOMER_MATCHES - 1], [NEWCOMER_MATCHES - 1, 1], [NEWCOMER_MATCHES, 0], [NEWCOMER_MATCHES + 5, 0]] as const) {
    h.db.prepare('UPDATE users SET rated_games = ? WHERE id = ?').run(games, id2);
    assert.equal((await me(h, g2)).body.newcomerLeft, left, `rated_games ${games}: newcomerLeft ${left}`);
    // the WebSocket identity says the same (no session: not a newcomer)
    assert.equal(h.auth.resolveCookie(g2.header())!.newcomer, left > 0, `rated_games ${games}: WsIdentity.newcomer ${left > 0}`);
  }
  assert.equal(h.auth.resolveCookie(undefined), null, 'no session: no identity (ws.ts reads newcomer false)');

  // docs/SPEC-first-match-teaches.md §1.2 (replaces docs/SPEC-tutorial-coins.md): `forced` is still taken and stored, but no
  // tutorial pays any more — whatever an old client sends
  const g3 = new Jar();
  await h.req(g3, 'POST', '/api/auth/guest');
  const id3 = (await me(h, g3)).body.user.id as number;
  const coins = () => Number((h.db.prepare('SELECT coins FROM users WHERE id = ?').get(id3) as { coins: number }).coins);
  const paid = () => h.db.prepare("SELECT delta, ref FROM coin_ledger WHERE user_id = ? AND kind = 'tutorial'").all(id3) as { delta: number; ref: string }[];
  const runs3 = () => count(h.db, `SELECT COUNT(*) n FROM tutorial_runs WHERE user_id = ${id3}`);
  const done = { mode: 'scene', step: 5, skipped: false, nextName: false, ms: 60_000 };
  const c0 = coins();
  for (const [body, why] of [
    [{ ...done }, 'no forced'],
    [{ ...done, forced: false }, 'forced false (a replay from Settings)'],
    [{ ...done, forced: true, skipped: true }, 'skipped'],
    [{ ...done, forced: true, closed: true }, 'closed'],
    [{ ...done, forced: true, step: 4 }, 'not finished'],
    [{ ...done, forced: true }, 'a finished forced tutorial (an old client)'],
    [{ ...done, forced: true }, 'a second one'],
  ] as const) {
    const before = runs3();
    assert.equal((await h.req(g3, 'POST', '/api/tutorial', { body })).status, 204, `${why}: 204`);
    assert.equal(runs3(), before + 1, `${why}: one row stored`);
    assert.equal(paid().length, 0, `${why}: no coins`);
  }
  assert.equal((await h.req(g3, 'POST', '/api/tutorial', { body: { ...done, forced: 'yes' } })).status, 400, 'forced not a boolean: 400');
  assert.equal(coins(), c0, 'users.coins unchanged');
  await h.close();
  h.db.close();
}

// docs/SPEC-account-settings.md §2: lang / nextName on the account (docs/SPEC-avatar-per-account.md: and the avatar)
async function testSettings(): Promise<void> {
  const h = await harness();
  const post = async (jar: Jar | null, body: unknown) => {
    const r = await h.req(jar, 'POST', '/api/me/settings', { body });
    return { status: r.status, body: (await r.json()) as any };
  };
  assert((await post(null, { lang: 'en' })).status === 401, 'settings without a session: 401');
  const g = new Jar();
  await h.req(g, 'POST', '/api/auth/guest');
  assert(JSON.stringify((await me(h, g)).body.settings) === '{}', 'a new guest: settings {}');
  assert(JSON.stringify((await post(g, { lang: 'en' })).body.settings) === '{"lang":"en"}', 'lang stored');
  assert(JSON.stringify((await post(g, { nextName: true, foo: 1 })).body.settings) === '{"lang":"en","nextName":true}', 'nextName merged in, unknown key dropped');
  for (const bad of [{ lang: 'fr' }, { nextName: 1 }, {}, { foo: 1 }, { lang: 'zh-TW', nextName: 'yes' }]) {
    assert((await post(g, bad)).status === 400, `settings ${JSON.stringify(bad)}: 400`);
  }
  assert(JSON.stringify((await me(h, g)).body.settings) === '{"lang":"en","nextName":true}', 'refused bodies write nothing');
  // docs/SPEC-avatar-per-account.md §1.1: the avatar — a listed id, null back to the default (the key goes), anything else 400
  assert(JSON.stringify((await post(g, { avatar: '03_fire_red' })).body.settings) === '{"lang":"en","nextName":true,"avatar":"03_fire_red"}', 'avatar stored');
  for (const bad of [{ avatar: 'nope' }, { avatar: 3 }, { avatar: '' }]) {
    assert((await post(g, bad)).status === 400, `settings ${JSON.stringify(bad)}: 400`);
  }
  assert(JSON.stringify((await post(g, { avatar: null })).body.settings) === '{"lang":"en","nextName":true}', 'avatar null: back to the default');
  await post(g, { avatar: '05_frost_blue' });
  // a guest upgraded: the same row, the settings stay
  assert((await oauth(h, g, 'google', 'carol')).status === 302, 'upgrade');
  const full = await me(h, g);
  assert(full.body.user.kind === 'full' && JSON.stringify(full.body.settings) === '{"lang":"en","nextName":true,"avatar":"05_frost_blue"}', 'upgraded: settings (and the avatar) kept');
  // another guest logs into that account: no merge, the account's settings
  const g2 = new Jar();
  await h.req(g2, 'POST', '/api/auth/guest');
  await post(g2, { lang: 'zh-TW', nextName: false, avatar: '10_star_cat' });
  await oauth(h, g2, 'google', 'carol');
  const m2 = await me(h, g2);
  assert(m2.body.user.id === full.body.user.id && JSON.stringify(m2.body.settings) === '{"lang":"en","nextName":true,"avatar":"05_frost_blue"}', 'switched to the account: its settings and avatar');
  assert((await h.req(g2, 'DELETE', '/api/me')).status === 204, 'delete');
  assert((h.db.prepare('SELECT settings FROM users WHERE id = ?').get(full.body.user.id) as any).settings === '{}', 'deleted: settings cleared');
  await h.close();
  h.db.close();
}

// MATCH_DB=0: accounts off
async function testDisabled(): Promise<void> {
  const config = loadAuthConfig({ BASE_URL: 'http://localhost:1', AUTH_SECRET: 'cd'.repeat(32) });
  const auth = createAuth(null, { config, timers: false });
  const server = createServer((req, res) => void (auth.handleApi(req, res) || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const b = await (await fetch(`${base}/api/auth/providers`)).json();
  assert(b.enabled === false && b.providers.length === 0, 'MATCH_DB=0: { enabled: false, providers: [] }');
  assert((await fetch(`${base}/api/me`)).status === 404, 'MATCH_DB=0: other endpoints 404');
  assert(auth.resolveCookie('tw_session=' + 'a'.repeat(64)) === null, 'MATCH_DB=0: no session lookup');
  server.close();
  // No OAuth env at all: nothing enabled, no warning about missing providers needed.
  assert(createAuth(openDb(':memory:'), { config: loadAuthConfig({ AUTH_SECRET: 'ef'.repeat(32) }), timers: false }).providerList().length === 0, 'no OAuth env → no providers');
}

// 10. WebSocket identity
async function testWebSocket(): Promise<void> {
  const mm = new Matchmaker(words, { realtime: false });
  const h = await harness({ ws: mm });
  const wsUrl = h.base.replace('http', 'ws') + '/ws';
  const nickVia = async (jar: Jar | null, nick: string): Promise<{ nick?: string; error?: string; hpMax?: number; botHpMax?: number }> => {
    const ws = new WebSocket(wsUrl, { headers: jar?.cookies.size ? { cookie: jar.header() } : {} });
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    const out = await new Promise<{ nick?: string; error?: string; hpMax?: number; botHpMax?: number }>((resolve) => {
      ws.on('message', (data) => {
        const m = JSON.parse(String(data)) as S2C;
        if (m.t === 'error') resolve({ error: m.code });
        else if (m.t === 'queued') mm.tick(Date.now() + 120_000);
        else if (m.t === 'welcome') {
          const self = m.state.players.find((p) => p.id === m.selfId);
          const others = m.state.players.filter((p) => p.id !== m.selfId);
          resolve({ nick: self?.nick, hpMax: self?.hpMax, botHpMax: others[0]?.hpMax });
        }
      });
      ws.send(JSON.stringify({ t: 'join', nick, mode: 'duel', weapon: 'wand' }));
    });
    ws.close();
    mm.closeAll();
    return out;
  };
  const full = new Jar();
  await oauth(h, full, 'google', 'carol'); // carol: upgraded guest above lives in another db; here a fresh full user
  const noHandle = await nickVia(full, 'Whatever');
  assert(noHandle.error === 'handle_required', `full account without handle: error handle_required (${JSON.stringify(noHandle)})`);
  await h.req(full, 'POST', '/api/me/handle', { body: { handle: 'Carol' } });
  const named = await nickVia(full, 'Impostor');
  assert(named.nick === 'Carol', `full account plays under its handle (got ${named.nick})`);
  const g = new Jar();
  await h.req(g, 'POST', '/api/auth/guest');
  const gHandle = (await me(h, g)).body.user.handle as string;
  const gJoin = await nickVia(g, 'Ping');
  assert(/^Guest_[0-9A-F]{6}$/.test(gHandle) && gJoin.nick === gHandle, `guest plays as its Guest_XXXX, not msg.nick (got ${gJoin.nick})`);
  // v2.16: the level is levelOf(users.xp) at join → hpMax.
  const gid = (await me(h, g)).body.user.id as number;
  h.db.prepare('UPDATE users SET xp = 300 WHERE id = ?').run(gid);
  // docs/SPEC-trophies.md §1.7: the fill bot's level comes from the arena (a new account: arena 1, Lv1–3), not the player's
  const lv3 = await nickVia(g, 'Lv3');
  const [blo, bhi] = ARENA_BOT_LEVELS[0]!;
  assert(lv3.hpMax === 1504 && lv3.botHpMax! >= hpMaxFor(blo) && lv3.botHpMax! <= hpMaxFor(bhi), `join at 300 xp: Lv3, hpMax 1504; the fill bot an arena 1 level (${JSON.stringify(lv3)})`);
  assert((await nickVia(null, 'NoLevel')).hpMax === 1500, 'no session: Lv1');
  // SPEC-ws-hardening §4 / §10.3: no cookie → a Guest_XXXX of the connection, never msg.nick.
  const anon = await nickVia(null, '\u202Eadmin');
  assert(/^Guest_[0-9A-F]{6}$/.test(anon.nick ?? ''), `no cookie: Guest_XXXX, not msg.nick (got ${JSON.stringify(anon.nick)})`);

  // v2.34.8 §2.1: one seat per account — a new join takes it from the account's other socket.
  const sock = async (jar: Jar) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: jar.header() } });
    const msgs: S2C[] = [];
    let wake = () => {};
    ws.on('message', (d) => (msgs.push(JSON.parse(String(d)) as S2C), wake()));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    return {
      ws,
      join: () => ws.send(JSON.stringify({ t: 'join', nick: 'Twin', mode: 'duel', weapon: 'wand' })),
      /** Waits for (and consumes up to) the first message of type `t`. */
      async next(t: S2C['t']): Promise<S2C> {
        for (;;) {
          const i = msgs.findIndex((m) => m.t === t);
          if (i >= 0) return msgs.splice(0, i + 1)[i]!;
          await new Promise<void>((r) => (wake = r));
        }
      },
    };
  };
  const twin = new Jar();
  await h.req(twin, 'POST', '/api/auth/guest');
  // docs/SPEC-newcomer-path.md §1.5: a newcomer's duel is bot-filled at join — this one has played its newcomer duels, so it queues
  // (docs/SPEC-game-guide.md §1.2: and has GUIDE_MATCHES finished matches, so its duel is no game-guide match either).
  const twinId = (await me(h, twin)).body.user.id as number;
  for (let i = 0; i < GUIDE_MATCHES; i++) playMatch(h.db, twinId, `Twin${i}`);
  h.db.prepare('UPDATE users SET rated_games = ? WHERE id = ?').run(NEWCOMER_MATCHES, twinId);
  const a = await sock(twin);
  const b = await sock(twin);
  a.join();
  await a.next('queued');
  b.join();
  const kicked = await a.next('error');
  assert(kicked.t === 'error' && kicked.code === 'joined_elsewhere', `queued tab: error joined_elsewhere (${JSON.stringify(kicked)})`);
  await b.next('queued');
  assert(mm.queueLength('duel') === 1, `one ticket per account (got ${mm.queueLength('duel')})`);
  mm.tick(Date.now() + 120_000);
  const wb = await b.next('welcome');
  assert(wb.t === 'welcome' && mm.roomCount === 1, 'B bot-filled into a room');
  a.join();
  const kicked2 = await b.next('error');
  assert(kicked2.t === 'error' && kicked2.code === 'joined_elsewhere', `tab in a match: error joined_elsewhere (${JSON.stringify(kicked2)})`);
  // SPEC-match-lifecycle §2.2: one key, one public seat — A takes B's seat back instead of queueing.
  const wa = await a.next('welcome');
  assert(wa.t === 'welcome' && wa.selfId === wb.selfId && mm.roomCount === 1 && mm.queueLength('duel') === 0, `A has B's seat, nothing queued (rooms ${mm.roomCount}, queue ${mm.queueLength('duel')})`);
  assert(mm.roomList()[0]!.humanCount === 1, 'still one human in the room');
  a.ws.close();
  b.ws.close();
  mm.closeAll();

  // v2.39.2 §3.3 / §4.7 through real sockets: a re-sent join keeps the seat; ?cid= takes an offline seat back.
  {
    const CX = '0123456789abcdef';
    const raw = async (cid: string | null) => {
      const ws = new WebSocket(wsUrl + (cid ? `?cid=${cid}` : ''));
      const msgs: S2C[] = [];
      let wake = () => {};
      ws.on('message', (d) => (msgs.push(JSON.parse(String(d)) as S2C), wake()));
      await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
      return {
        ws,
        msgs,
        join: (nick: string) => ws.send(JSON.stringify({ t: 'join', nick, mode: 'duel', weapon: 'wand', clientId: cid ?? undefined })),
        async next<T extends S2C['t']>(t: T): Promise<Extract<S2C, { t: T }>> {
          for (;;) {
            const i = msgs.findIndex((m) => m.t === t);
            if (i >= 0) return msgs.splice(0, i + 1)[i] as Extract<S2C, { t: T }>;
            await new Promise<void>((r) => (wake = r));
          }
        },
        /** Everything the server sent before this round trip has arrived. */
        async sync(): Promise<void> {
          const n = msgs.filter((m) => m.t === 'pong').length;
          ws.send(JSON.stringify({ t: 'ping', n: 1 }));
          while (msgs.filter((m) => m.t === 'pong').length === n) await new Promise<void>((r) => (wake = r));
        },
      };
    };
    const x = await raw(CX);
    const y = await raw('fedcba9876543210');
    x.join('X');
    await x.next('queued');
    y.join('Y');
    const wx = await x.next('welcome');
    await y.next('welcome');
    const room = mm.roomList()[0]!;
    assert(mm.roomCount === 1 && room.humanCount === 2, 'v2.39.2: X and Y in one room');
    // §3.3: X presses START again during the match-found animation.
    x.join('X');
    const wx2 = await x.next('welcome');
    await y.sync();
    assert(wx2.selfId === wx.selfId && room.humanCount === 2 && !room.closed, `v2.39.2 §3.3: a re-sent join re-welcomes, same seat (${wx.selfId} / ${wx2.selfId})`);
    assert(!y.msgs.some((m) => m.t === 'playerLeft') && mm.queueLength('duel') === 0, 'v2.39.2 §3.3: Y saw nobody leave, nobody queued');
    // §4: X's socket closes → Y sees offline; a stranger's cid gets the lobby; X's cid gets the seat back at connect.
    x.ws.close();
    const off = await y.next('offline');
    assert(off.pid === wx.selfId && off.offline && room.playerCount === 2, 'v2.39.2 §4: Y sees X offline, the seat stays');
    const z = await raw('00000000000000ff');
    await z.sync();
    assert(!z.msgs.some((m) => m.t === 'welcome'), 'v2.39.2 §4: another cid is not seated');
    const x2 = await raw(CX);
    const back = await x2.next('welcome');
    assert(back.selfId === wx.selfId && back.state.players.length === 2, 'v2.39.2 §4: ?cid= takes the seat back (welcome at connect)');
    const on = await y.next('offline');
    assert(on.pid === wx.selfId && !on.offline, 'v2.39.2 §4: Y sees X online again');
    // §4.4 half-open: x2 still holds the seat (the server has not seen it die); a new socket with the same cid gets
    // nothing at connect, then `resume` takes the seat over — x2 is terminated, Y sees offline then online.
    const x3 = await raw(CX);
    await x3.sync();
    assert(!x3.msgs.some((m) => m.t === 'welcome'), 'v2.39.2 §4.4: an online seat is not taken at connect');
    const x2Closed = new Promise<void>((r) => x2.ws.once('close', () => r()));
    x3.ws.send(JSON.stringify({ t: 'resume' }));
    const took = await x3.next('welcome');
    await x2Closed;
    assert(took.selfId === wx.selfId && room.humanCount === 2, 'v2.39.2 §4.4: resume takes the seat over from the half-open socket');
    const off2 = await y.next('offline');
    const on2 = await y.next('offline');
    assert(off2.offline && !on2.offline && off2.pid === wx.selfId && on2.pid === wx.selfId, 'v2.39.2 §4.4: Y sees X offline then online');
    // docs/SPEC-room-seat.md: `leave` is a surrender — Y sees X offline, and START with the same cid queues anew
    // (a surrendered seat is never taken back).
    x3.ws.send(JSON.stringify({ t: 'leave' }));
    const off3 = await y.next('offline');
    assert(off3.pid === wx.selfId && off3.offline && !room.closed, 'room-seat: leave = surrender, X offline');
    x3.join('X');
    await x3.next('queued');
    assert(mm.queueLength('duel') === 1, 'room-seat: START after a surrender queues, no seat taken back');
    z.ws.send(JSON.stringify({ t: 'resume' }));
    const noSeat = await z.next('error');
    assert(noSeat.code === 'no_seat', 'v2.39.2 §4.4: resume without a seat → error no_seat');
    for (const c of [x3, y, z]) c.ws.close();
    mm.closeAll();
  }

  // v2.34.8 §2.2: the Matchmaker never groups two tickets of the same account (null = no account, no limit).
  const roomsFor = (u1: number | null, u2: number | null): number => {
    const m = new Matchmaker(words, { realtime: false });
    const fake = (userId: number | null): QueueClient => ({ send() {}, onRoomClosed() {}, onMatched() {}, meta: { clientId: null, userAgent: null, userId } });
    const t0 = 1_000_000;
    m.join(fake(u1), 'P1', 'duel', 'wand', t0);
    m.join(fake(u2), 'P2', 'duel', 'wand', t0);
    m.tick(t0 + MODES.duel.botFillAfterMs);
    const n = m.roomCount;
    m.closeAll();
    return n;
  };
  assert(roomsFor(7, 7) === 2, 'same userId: two rooms, a bot each');
  assert(roomsFor(7, 8) === 1, 'different userIds: one room');
  assert(roomsFor(null, null) === 1, 'no account: one room');
  await h.req(full, 'POST', '/api/auth/logout');
  await h.close();
  h.db.close();
}

// docs/SPEC-ws-hardening.md §10: message size and rate, a failing message, Origin, client IP, AUTH_SECRET, headers
async function testHardening(): Promise<void> {
  // §10.7 clientIp: XFF only from a loopback / Unix-socket peer, the Nth entry from the right.
  const rq = (peer: string | undefined, xff?: string) => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: peer } }) as Parameters<typeof clientIp>[0];
  assert(clientIp(rq('127.0.0.1', '1.1.1.1, 2.2.2.2'), 1) === '2.2.2.2', 'TRUST_PROXY=1, loopback peer: the rightmost XFF entry');
  assert(clientIp(rq('::ffff:127.0.0.1', '1.1.1.1, 2.2.2.2'), 1) === '2.2.2.2' && clientIp(rq(undefined, '9.9.9.9'), 1) === '9.9.9.9', 'IPv4-mapped loopback and a Unix socket count as loopback');
  assert(clientIp(rq('203.0.113.9', '1.1.1.1, 2.2.2.2'), 1) === '203.0.113.9', 'TRUST_PROXY=1, a non-loopback peer: the socket address');
  assert(clientIp(rq('127.0.0.1', '1.1.1.1, 2.2.2.2, 3.3.3.3'), 2) === '2.2.2.2', 'TRUST_PROXY=2: the second entry from the right');
  assert(clientIp(rq('127.0.0.1', '3.3.3.3'), 2) === '3.3.3.3', 'fewer entries than N: the leftmost');
  assert(clientIp(rq('127.0.0.1', '1.1.1.1'), 0) === '127.0.0.1' && clientIp(rq('127.0.0.1'), 1) === '127.0.0.1', 'TRUST_PROXY unset / no XFF: the socket address');
  assert(loadAuthConfig({}).trustProxy === 0 && loadAuthConfig({ TRUST_PROXY: '1' }).trustProxy === 1 && loadAuthConfig({ TRUST_PROXY: '2' }).trustProxy === 2, 'TRUST_PROXY parses to a count');

  // §10.8 AUTH_SECRET: production refuses to start without one (≥ 32 bytes); elsewhere a warning and a random one.
  const prodThrows = (env: Record<string, string>) => {
    try {
      loadAuthConfig({ NODE_ENV: 'production', ...env });
      return false;
    } catch (e) {
      return /AUTH_SECRET must be set/.test(String(e));
    }
  };
  assert(prodThrows({}) && prodThrows({ AUTH_SECRET: 'short' }), 'production without AUTH_SECRET (or a short one): loadAuthConfig throws');
  assert(loadAuthConfig({ NODE_ENV: 'production', AUTH_SECRET: 'ab'.repeat(32) }).secret.length === 32, 'production with AUTH_SECRET: starts');
  assert(loadAuthConfig({}).secret.length === 32, 'not production: a random secret');

  // §10.2 the bucket on a fake clock: 30/s for 10 s never drops; a burst of 100 lets 60 through.
  const lim = new RateLimiter(DEFAULT_LIMITS, WS_WINDOW_MS);
  let ok30 = 0;
  for (let i = 0; i < 300; i++) if (lim.take('ws', 'a', 1_000_000 + Math.round((i * 1000) / 30))) ok30++;
  let burst = 0;
  for (let i = 0; i < 100; i++) if (lim.take('ws', 'b', 1_000_000)) burst++;
  assert(ok30 === 300 && burst === 60, `ws bucket: 30/s for 10 s all pass (${ok30}/300), a burst of 100 → 60 (${burst})`);

  // §10.9 the five headers on API, error and redirect responses (static ones: test/static.test.ts); /api/csp-report.
  const mm = new Matchmaker(words, { realtime: false });
  const h = await harness({ ws: mm, limits: { ...DEFAULT_LIMITS, auth: 10_000, api: 10_000 } });
  const hasHeaders = (r: Response) => Object.entries(securityHeaders([])).every(([k, v]) => r.headers.get(k) === v);
  const api = await h.req(null, 'GET', '/api/auth/providers');
  const err = await h.req(null, 'GET', '/api/me');
  const redir = await h.req(null, 'GET', '/api/auth/login/google');
  assert(api.status === 200 && err.status === 401 && redir.status === 302 && [api, err, redir].every(hasHeaders), 'API 200 / 401 / redirect 302 carry the five security headers');
  const report = JSON.stringify({ 'csp-report': { 'document-uri': 'https://typewizard.games/wizard?x=1', 'violated-directive': 'img-src', 'blocked-uri': 'https://evil.example/a.png' } });
  const rep = await h.req(null, 'POST', '/api/csp-report', { origin: null, body: undefined, headers: { 'content-type': 'application/csp-report' } });
  const rep2 = await fetch(h.base + '/api/csp-report', { method: 'POST', headers: { 'content-type': 'application/csp-report' }, body: report });
  const big = await fetch(h.base + '/api/csp-report', { method: 'POST', headers: { 'content-type': 'application/csp-report' }, body: 'x'.repeat(9000) });
  assert(rep.status === 204 && rep2.status === 204 && big.status === 413, `csp-report: 204 (no Origin, empty or a report), over 8 KB → 413 (${rep.status}/${rep2.status}/${big.status})`);
  assert(cspReportLine(report) === 'img-src https://evil.example/a.png /wizard' && cspReportLine('{oops') === '- - -', 'csp-report log line: directive, blocked uri, document path');

  const wsUrl = h.base.replace('http', 'ws') + '/ws';
  const open = async (opts: { origin?: string } = {}) => {
    const ws = new WebSocket(wsUrl, opts);
    const msgs: S2C[] = [];
    let wake = () => {};
    ws.on('message', (d) => (msgs.push(JSON.parse(String(d)) as S2C), wake()));
    ws.on('error', () => {});
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    const status = await new Promise<number>((r) => {
      ws.once('open', () => r(101));
      ws.once('unexpected-response', (_q, res) => r(res.statusCode ?? 0));
      ws.once('error', () => r(0));
    });
    return {
      ws,
      msgs,
      closed,
      status,
      send: (m: object) => ws.send(JSON.stringify(m)),
      async until(cond: () => boolean): Promise<boolean> {
        for (const end = Date.now() + 3000; !cond() && Date.now() < end; ) await new Promise<void>((r) => ((wake = r), setTimeout(r, 20)));
        return cond();
      },
    };
  };
  const pongs = (c: { msgs: S2C[] }) => c.msgs.filter((m) => m.t === 'pong').length;

  // §10.6 Origin at the upgrade.
  const evil = await open({ origin: 'https://evil.example' });
  const same = await open({ origin: h.base });
  const none = await open();
  assert(evil.status === 403 && same.status === 101 && none.status === 101, `ws Origin: foreign 403, same origin / none open (${evil.status}/${same.status}/${none.status})`);
  same.ws.close();

  // §10.1 size: 40 KB → 1009; a 24 KB custom word list in roomSettings is handled.
  const fat = await open();
  fat.send({ t: 'ping', n: 1, pad: 'x'.repeat(40 * 1024) });
  assert((await fat.closed) === 1009, 'a 40 KB message: closed with 1009');
  const host = await open();
  host.send({ t: 'createRoom', nick: 'H', weapon: 'wand' });
  assert(await host.until(() => host.msgs.some((m) => m.t === 'roomState')), 'createRoom → roomState');
  const list: string[] = [];
  for (let i = 0; JSON.stringify(list).length < 24 * 1024; i++) list.push(words[i % words.length]!);
  const settings = JSON.stringify({ t: 'roomSettings', settings: { words: { kind: 'custom', words: list } } });
  host.ws.send(settings);
  const custom = () => host.msgs.some((m) => m.t === 'roomState' && m.room.settings.words.kind === 'custom');
  assert(settings.length >= 24 * 1024 && settings.length < 32 * 1024 && (await host.until(custom)) && host.ws.readyState === WebSocket.OPEN, `a ${settings.length}-byte roomSettings (custom list) is handled`);
  host.ws.close();

  // §10.2 rate: a burst of 100 pings → ~60 pongs, still open; then 300/s → 1008.
  const fast = await open();
  for (let i = 0; i < 100; i++) fast.send({ t: 'ping', n: i });
  await fast.until(() => pongs(fast) >= 60);
  await new Promise((r) => setTimeout(r, 100));
  assert(pongs(fast) >= 60 && pongs(fast) <= 65 && fast.ws.readyState === WebSocket.OPEN, `burst of 100 pings: ${pongs(fast)} pongs (bucket 60), still open`);
  const flood = setInterval(() => {
    if (fast.ws.readyState === WebSocket.OPEN) for (let i = 0; i < 3; i++) fast.send({ t: 'ping', n: i });
  }, 10);
  const code = await Promise.race([fast.closed, new Promise<number>((r) => setTimeout(() => r(-1), 12_000).unref())]);
  clearInterval(flood);
  assert(code === 1008, `300 pings/s: closed with 1008 (${code})`);

  // §10.5 a message whose handling throws closes that connection only (1011).
  const a = await open();
  const b = await open();
  const setWeapon = mm.setWeapon;
  mm.setWeapon = () => {
    throw new Error('test: queueWeapon blew up');
  };
  a.send({ t: 'queueWeapon', weapon: 'wand' });
  const aCode = await a.closed;
  mm.setWeapon = setWeapon;
  b.send({ t: 'ping', n: 7 });
  assert(aCode === 1011 && (await b.until(() => pongs(b) === 1)) && b.ws.readyState === WebSocket.OPEN, `a throwing message: 1011 for it (${aCode}), the other connection unaffected`);
  b.ws.close();
  none.ws.close();
  mm.closeAll();
  await h.close();
  h.db.close();
}

// v2.18 §7.2: coins, shop, equip, weapon gate
// The server, sockets and db close even when an assert fails: left open, the test process never exits and CI
// hangs until its timeout without printing which assert it was.
async function testShop(): Promise<void> {
  const mm = new Matchmaker(words, { realtime: false });
  const h = await harness({ ws: mm });
  try {
    await shopSteps(mm, h);
  } finally {
    mm.closeAll();
    await h.close();
    h.db.close();
  }
}

async function shopSteps(mm: Matchmaker, h: Harness): Promise<void> {
  const db = h.db;
  const shop = new ShopQueries(db);
  const noMismatch = (what: string) => assert(coinMismatches(db).length === 0, `${what}: coin invariants hold (${JSON.stringify(coinMismatches(db))})`);

  // 1. migration 004
  assert(MIGRATIONS.find((m) => m.version === 4)?.name === '004_shop', 'migration 4 is 004_shop');
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  assert(cols('users').includes('coins') && cols('users').includes('equipped'), '004: users.coins / users.equipped');
  assert(cols('match_players').includes('coin_gain'), '004: match_players.coin_gain');
  for (const t of ['user_items', 'coin_ledger']) assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = ?", t) === 1, `004: table ${t}`);

  // 2. a guest wins (no highlights) → 10 + 10 + 30 first win today = 50 coins, settled with the XP
  const g = new Jar();
  await h.req(g, 'POST', '/api/auth/guest');
  const uid = (await me(h, g)).body.user.id as number;
  const scratch = openDb(':memory:');
  const tpl = playMatch(scratch, null, 'tpl');
  scratch.close();
  const pid = tpl.players.find((p) => p.human)!.pid;
  const record: MatchRecord = {
    ...tpl,
    winner: pid,
    durationMs: 60_000,
    hpTimeline: [],
    players: tpl.players.map((p) => (p.pid === pid ? { ...p, result: 'win', leftEarly: false, finalHp: Math.floor(p.hpMax / 2), accuracy: 0.5 } : { ...p, result: 'loss' })),
  };
  const award = new SqliteSink(db, { quiet: true }).write({ record, events: [], userIds: { [pid]: uid } });
  const coinsOf = () => Number((db.prepare('SELECT coins FROM users WHERE id = ?').get(uid) as any).coins);
  assert(award && award[pid]!.coinGain === 50 && award[pid]!.coinsBefore === 0 && award[pid]!.coinsAfter === 50, `award coins (${JSON.stringify(award?.[pid])})`);
  assert(award[pid]!.coins.base === 10 && award[pid]!.coins.outcome === 10 && JSON.stringify(award[pid]!.coins.tags) === JSON.stringify([{ tag: 'daily', coins: 30 }]), 'award coin breakdown');
  assert(coinsOf() === 50, `users.coins = 50 (got ${coinsOf()})`);
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ? AND kind = 'match' AND delta = 50 AND ref = ?", uid, record.id) === 1, 'one match ledger row');
  assert(Number((db.prepare('SELECT coin_gain FROM match_players WHERE match_id = ? AND pid = ?').get(record.id, pid) as any).coin_gain) === 50, 'match_players.coin_gain = 50');
  assert((db.prepare('SELECT coin_gain FROM match_players WHERE match_id = ? AND human = 0').get(record.id) as any).coin_gain === null, 'bot: coin_gain NULL');
  noMismatch('after the match');

  // 3. /api/me inventory
  const inv0 = (await me(h, g)).body.inventory;
  assert(JSON.stringify(inv0) === JSON.stringify({ coins: 50, gems: 0, owned: [], equipped: NO_COSMETICS, weapons: ['wand'] }), `/api/me inventory (${JSON.stringify(inv0)})`);

  // 4. not enough coins
  const poor = await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'hat_white' } });
  const pb = await poor.json();
  assert(poor.status === 402 && pb.error === 'insufficient_coins' && pb.coins === 50 && pb.price === 70, `402 insufficient_coins (${JSON.stringify(pb)})`);
  assert(coinsOf() === 50 && count(db, 'SELECT COUNT(*) n FROM user_items') === 0 && count(db, 'SELECT COUNT(*) n FROM coin_ledger') === 1, '402 changes nothing');
  assert((await h.req(null, 'POST', '/api/shop/buy', { body: { item: 'hat_white' } })).status === 401, 'buy without a session: 401');

  // 5. coins through the ledger, then buy
  assert(shop.addCoins(uid, 450, 'match', 'test', new Date(h.clock.now).toISOString()) && coinsOf() === 500, 'addCoins → 500');
  // A 'match' credit without a match row is exactly what invariant 2 reports …
  const mis = coinMismatches(db);
  assert(mis.length === 1 && mis[0]!.userId === uid && mis[0]!.rule === 2, `coinMismatches catches ledger ≠ coin_gain (${JSON.stringify(mis)})`);
  // … so the test credit is booked against the match row too.
  db.prepare('UPDATE match_players SET coin_gain = coin_gain + 450 WHERE match_id = ? AND pid = ?').run(record.id, pid);
  noMismatch('after the test credit');
  const buy = await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'hat_white' } });
  const bb = await buy.json();
  assert(buy.status === 200 && bb.inventory.coins === 430 && bb.inventory.owned.join() === 'hat_white', `buy hat_white: 200, 70 coins (docs/SPEC-staff-price-588.md) (${JSON.stringify(bb)})`);
  assert(coinsOf() === 430 && count(db, "SELECT COUNT(*) n FROM user_items WHERE user_id = ? AND item = 'hat_white' AND price = 70", uid) === 1, 'users.coins 430, one user_items row');
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ? AND kind = 'buy' AND delta = -70 AND ref = 'hat_white'", uid) === 1, 'buy ledger row −70');
  const again = await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'hat_white' } });
  assert(again.status === 409 && (await again.json()).error === 'already_owned', 'buying twice: 409 already_owned');
  const nope = await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'nope_x' } });
  assert(nope.status === 404 && (await nope.json()).error === 'unknown_item', 'unknown item: 404');
  assert((await h.req(g, 'POST', '/api/shop/buy', { body: { item: '__proto__' } })).status === 404, '__proto__: 404');
  // docs/SPEC-shop-wizard-redo.md §1: off the shelves — a name plate, the dragonkin set (no art) (docs/SPEC-vine-buff.md §4: the vine staff is back)
  for (const item of ['name_gold', 'body_dragonkin']) {
    const r = await h.req(g, 'POST', '/api/shop/buy', { body: { item } });
    assert(r.status === 403 && (await r.json()).error === 'unlisted', `${item}: 403 unlisted`);
  }
  assert(coinsOf() === 430, 'failed buys change nothing');
  noMismatch('after buying');

  // 6. equip
  const eq = async (body: unknown) => {
    const r = await h.req(g, 'POST', '/api/me/equip', { body });
    return { status: r.status, body: (await r.json()) as any };
  };
  const e1 = await eq({ slot: 'hat', item: 'hat_white' });
  assert(e1.status === 200 && e1.body.inventory.equipped.hat === 'hat_white', `equip hat_white (${JSON.stringify(e1.body)})`);
  assert((await eq({ slot: 'body', item: 'hat_white' })).status === 400, 'wrong slot: 400');
  assert((await eq({ slot: 'name', item: null })).status === 400, 'the name plate slot is gone: 400');
  assert((await eq({ slot: 'skin', item: null })).status === 400, 'unknown slot (the old tints): 400');
  assert((await eq({ slot: 'trail', item: 'trail_gold' })).status === 400, 'trails (soft-deleted) have no slot: 400');
  const e3 = await eq({ slot: 'hat', item: 'hat_black' });
  // docs/SPEC-fx-slots.md: the teleport and shield slots, like the others
  const f1 = await eq({ slot: 'teleport', item: 'tele_starweaver' });
  assert(f1.status === 403 && f1.body.error === 'not_owned', `teleport effect not owned: 403 (${JSON.stringify(f1.body)})`);
  assert((await eq({ slot: 'shield', item: 'tele_starweaver' })).status === 400, 'a teleport effect in the shield slot: 400');
  const f2 = await eq({ slot: 'shield', item: null });
  assert(f2.status === 200 && f2.body.inventory.equipped.shield === null, `shield slot back to the default (${JSON.stringify(f2.body)})`);
  assert(e3.status === 403 && e3.body.error === 'not_owned', 'not owned: 403');
  // docs/SPEC-wizard-locker.md §1.2: a weapon look per weapon (the starry wand needs the wand, which every account has; the rows go in directly)
  const at = new Date(h.clock.now).toISOString();
  assert((await eq({ slot: 'weaponSkin', item: 'wskin_voidstar' })).status === 403, 'weapon look not owned: 403');
  db.prepare("INSERT INTO user_items (user_id, item, price, bought_at) VALUES (?, 'wskin_voidstar', 0, ?), (?, 'wskin_phoenix', 0, ?), (?, 'skin_night', 0, ?)").run(uid, at, uid, at, uid, at);
  assert((await eq({ slot: 'weaponSkin', item: 'wskin_phoenix' })).status === 400, 'an unlisted look, even owned, has no slot: 400');
  const s1 = await eq({ slot: 'weaponSkin', item: 'wskin_voidstar', weapon: 'fire' });
  assert(s1.status === 200 && JSON.stringify(s1.body.inventory.equipped.weaponSkins) === JSON.stringify({ wand: 'wskin_voidstar' }), `weapon look under its own weapon (${JSON.stringify(s1.body)})`);
  assert(!s1.body.inventory.owned.includes('skin_night') && s1.body.inventory.owned.includes('wskin_voidstar'), '/api/me lists only ids in the catalog');
  noMismatch('a weapon look on');
  assert((await eq({ slot: 'weaponSkin', item: null })).status === 400, 'taking a weapon look off without the weapon: 400');
  assert((await eq({ slot: 'weaponSkin', item: null, weapon: 'nope' })).status === 400, 'an unknown weapon: 400');
  const s2 = await eq({ slot: 'weaponSkin', item: null, weapon: 'wand' });
  assert(s2.status === 200 && JSON.stringify(s2.body.inventory.equipped.weaponSkins) === '{}', 'weapon look off: the key is gone');
  const e4 = await eq({ slot: 'hat', item: null });
  assert(e4.status === 200 && e4.body.inventory.equipped.hat === null, 'unequip: null');
  assert((await eq({ slot: 'hat', item: 'hat_white' })).status === 200, 'equip hat_white again');
  noMismatch('after equipping');

  // 7. WebSocket weapon gate
  const wsUrl = h.base.replace('http', 'ws') + '/ws';
  const joinVia = async (jar: Jar | null, weapon: WeaponId): Promise<S2C[]> => {
    const ws = new WebSocket(wsUrl, { headers: jar?.cookies.size ? { cookie: jar.header() } : {} });
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    const seen: S2C[] = [];
    await new Promise<void>((resolve) => {
      ws.on('message', (data) => {
        const m = JSON.parse(String(data)) as S2C;
        seen.push(m);
        if (m.t === 'error' || m.t === 'welcome') resolve();
        else if (m.t === 'queued') mm.tick(Date.now() + 120_000);
      });
      ws.send(JSON.stringify({ t: 'join', nick: 'Shopper', mode: 'duel', weapon }));
    });
    // An error must not be followed by a queue entry.
    await new Promise((r) => setTimeout(r, 30));
    ws.close();
    mm.closeAll();
    return seen;
  };
  const welcomeOf = (seen: S2C[]) => seen.find((m): m is Extract<S2C, { t: 'welcome' }> => m.t === 'welcome');
  const locked = await joinVia(g, 'fire');
  const err = locked.find((m) => m.t === 'error') as Extract<S2C, { t: 'error' }> | undefined;
  assert(err && err.code === 'weapon_locked' && err.weapon === 'fire' && !locked.some((m) => m.t === 'queued'), `fire locked: error weapon_locked, not queued (${JSON.stringify(locked)})`);
  assert(mm.queueLength('duel') === 0, 'nothing queued after weapon_locked');
  const wand = await joinVia(g, 'wand');
  // docs/SPEC-newcomer-path.md §1.5: this account is still a newcomer, so it is seated at join (no `queued` on the way).
  assert(welcomeOf(wand), 'wand: seated');
  new ProgressionQueries(db).addXp(uid, 950);
  assert(welcomeOf(await joinVia(g, 'fire')), 'Lv 5: fire unlocked');
  assert((await joinVia(g, 'frost')).some((m) => m.t === 'error' && m.code === 'weapon_locked'), 'frost still locked');
  shop.addCoins(uid, 588, 'match', 'test', new Date(h.clock.now).toISOString());
  db.prepare('UPDATE match_players SET coin_gain = coin_gain + 588 WHERE match_id = ? AND pid = ?').run(record.id, pid);
  // docs/SPEC-shop.md §1.2: the level gate (docs/SPEC-staff-price-588.md: frost from Lv 5, vine from Lv 10)
  const early = await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'weapon_vine' } });
  const earlyBody = await early.json();
  assert(early.status === 403 && earlyBody.error === 'level_locked' && earlyBody.level === 10, `Lv 5 buys vine: 403 level_locked (${JSON.stringify(earlyBody)})`);
  // the first xp of Lv 10 on today's table (v2.40 scaled it), less the 950 given above
  let xp10 = 950;
  while (levelOf(xp10) < 10) xp10 += 10;
  new ProgressionQueries(db).addXp(uid, xp10 - 950);
  // docs/SPEC-outfit-slots.md: the robe and cape slots are gone
  assert((await h.req(g, 'POST', '/api/me/equip', { body: { slot: 'robe', item: null } })).status === 400, 'equip slot robe: 400');
  // docs/SPEC-wizard-colors.md: the colours are free; a colour not of the slot is 400
  const toned = await h.req(g, 'POST', '/api/me/equip', { body: { slot: 'tone', item: 'forest' } });
  assert(toned.status === 200 && (await toned.json()).inventory.equipped.tone === 'forest', 'equip tone forest: free, worn');
  assert((await h.req(g, 'POST', '/api/me/equip', { body: { slot: 'eyes', item: 'forest' } })).status === 400, 'equip eyes forest (a tone): 400');
  const eyed = await h.req(g, 'POST', '/api/me/equip', { body: { slot: 'eyes', item: 'ruby' } });
  const eyedInv = (await eyed.json()).inventory;
  assert(eyed.status === 200 && eyedInv.equipped.eyes === 'ruby' && eyedInv.equipped.tone === 'forest', 'equip eyes ruby: both colours worn');
  assert((await h.req(g, 'POST', '/api/me/equip', { body: { slot: 'tone', item: null } })).status === 200, 'tone back to as painted');
  // docs/SPEC-avatar-frames.md: frames are granted (never bought), owned in user_items and worn in `frame`
  const frameEq = (item: string | null) => h.req(g, 'POST', '/api/me/equip', { body: { slot: 'frame', item } });
  const notOwned = await frameEq('frame_gold');
  assert(notOwned.status === 403 && (await notOwned.json()).error === 'not_owned', 'frame not owned: 403 not_owned');
  assert((await frameEq('frame_nope')).status === 400, 'frame: unknown id 400');
  assert((await frameEq('name_gold')).status === 400, 'frame: a shop item 400');
  assert(shop.grantItem(uid, 'frame_gold', '2026-11-13T00:00:00.000Z') === 'ok', 'grantItem (a frame): ok');
  assert(shop.grantItem(uid, 'frame_gold', '2026-11-13T00:00:01.000Z') === 'owned', 'grantItem (a frame) again: owned');
  assert(shop.grantItem(999_999, 'frame_gold', '2026-11-13T00:00:00.000Z') === 'gone', 'grantItem (a frame): unknown account gone');
  assert((await me(h, g)).body.inventory.owned.includes('frame_gold'), '/api/me: frame_gold owned');
  const framed = await frameEq('frame_gold');
  assert(framed.status === 200 && (await framed.json()).inventory.equipped.frame === 'frame_gold', 'equip frame_gold: worn');
  noMismatch('after a frame');
  const unframed = await frameEq(null);
  assert(unframed.status === 200 && (await unframed.json()).inventory.equipped.frame === null, 'frame off: null');
  assert((await h.req(g, 'POST', '/api/shop/buy', { body: { item: 'weapon_frost' } })).status === 200, 'buy weapon_frost');
  const frost = welcomeOf(await joinVia(g, 'frost'));
  assert(frost, 'frost bought: frost unlocked');
  const self = frost.state.players.find((p) => p.id === frost.selfId)!;
  assert(self.cosmetics?.hat === 'hat_white' && JSON.stringify(self.cosmetics.weaponSkins) === '{}' && !('skin' in self.cosmetics) && !('name' in self.cosmetics), `welcome: own cosmetics (${JSON.stringify(self.cosmetics)})`);
  // docs/SPEC-bot-looks.md: the fill bot draws its own looks by its level (its level here depends on the account's rank): only
  // listed items, never a frame
  for (const p of frost.state.players.filter((x) => x.id !== frost.selfId)) {
    const c = p.cosmetics!;
    const ids = [c.hat, c.body, c.teleport, c.shield, ...Object.values(c.weaponSkins)].filter((x): x is string => !!x);
    assert(c.frame === null && ids.every((id) => SHOP_BY_ID[id] && !SHOP_BY_ID[id]!.unlisted), `welcome: the bot wears only listed items (${JSON.stringify(c)})`);
  }
  assert((await me(h, g)).body.inventory.weapons.join() === 'wand,fire,frost', '/api/me: wand, fire, frost (thunder / vine not bought)');
  assert((await joinVia(g, 'vine')).some((m) => m.t === 'error' && m.code === 'weapon_locked'), 'vine not owned: locked');
  noMismatch('after the frost staff');
  // docs/SPEC-shop-wizard-redo.md §2: the vine staff is off the shelves, but an account that has it still plays it
  db.prepare("INSERT INTO user_items (user_id, item, price, bought_at) VALUES (?, 'weapon_vine', 0, ?)").run(uid, at);
  assert((await me(h, g)).body.inventory.weapons.join() === 'wand,fire,frost,vine', '/api/me: the owned vine staff counts');
  assert(welcomeOf(await joinVia(g, 'vine')), 'vine owned: joins with the vine staff');

  // 8. no cookie: no gate
  const anon = await joinVia(null, 'frost');
  assert(anon.some((m) => m.t === 'queued') && !anon.some((m) => m.t === 'error'), 'no session: frost queued');
  assert(JSON.stringify(welcomeOf(anon)!.state.players.find((p) => p.id === welcomeOf(anon)!.selfId)!.cosmetics) === JSON.stringify(NO_COSMETICS), 'no session: no cosmetics');

  // 10. snapshot stripping keeps items and ledger (no personal data in them)
  const items0 = count(db, 'SELECT COUNT(*) n FROM user_items');
  const ledger0 = count(db, 'SELECT COUNT(*) n FROM coin_ledger');

  // 9. a match finished by a deleted account: no ledger row, coin_gain NULL
  const ledgerBefore = count(db, 'SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ?', uid);
  assert((await h.req(g, 'DELETE', '/api/me')).status === 204, 'delete the guest');
  const late = playMatch(db, uid, 'Gone');
  const lp = late.players.find((p) => p.human)!.pid;
  assert(count(db, 'SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ?', uid) === ledgerBefore, 'deleted account: no ledger row');
  assert((db.prepare('SELECT coin_gain FROM match_players WHERE match_id = ? AND pid = ?').get(late.id, lp) as any).coin_gain === null, 'deleted account: coin_gain NULL');
  noMismatch('after deletion');

  assert(stripAccountData(db), 'stripAccountData on a 004 db');
  assert(count(db, 'SELECT COUNT(*) n FROM user_items') === items0 && count(db, 'SELECT COUNT(*) n FROM coin_ledger') === ledger0 && items0 === 7, 'snapshot keeps user_items / coin_ledger (six bought, one granted frame)');
}

// snapshot stripping
function testSnapshotStrip(): void {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (kind, email, created_at, last_seen_at) VALUES ('full', 'x@y.z', 'a', 'a')").run();
  db.prepare("INSERT INTO auth_identities (user_id, provider, provider_user_id, email, created_at, last_login_at) VALUES (1, 'google', 'p', 'x@y.z', 'a', 'a')").run();
  db.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at, last_used_at) VALUES ('h', 1, 'a', 'b', 'a')").run();
  db.prepare("INSERT INTO auth_events (user_id, type, at) VALUES (1, 'login', 'a')").run();
  assert(stripAccountData(db), 'stripAccountData runs on a 002 db');
  assert(
    count(db, 'SELECT COUNT(*) n FROM sessions') === 0 &&
      count(db, 'SELECT COUNT(*) n FROM auth_events') === 0 &&
      count(db, 'SELECT COUNT(*) n FROM users WHERE email IS NOT NULL') === 0 &&
      count(db, 'SELECT COUNT(*) n FROM auth_identities WHERE email IS NOT NULL') === 0 &&
      count(db, 'SELECT COUNT(*) n FROM users') === 1,
    'snapshot: sessions / auth_events emptied, emails NULL, users kept',
  );
  db.close();
}

test('auth: migrations 002 / 003', testMigration);
test('auth: pure helpers', testHelpers);
test('auth: snapshot strips account data', testSnapshotStrip);
// Room / auth logs would drown the summary (the provider-failure case logs on purpose).
const quiet = (fn: () => Promise<void>) => async () => {
  const log = console.log;
  const logError = console.error;
  const logWarn = console.warn;
  console.log = () => {};
  console.error = () => {};
  console.warn = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
    console.error = logError;
    console.warn = logWarn;
  }
};
test('auth: guest, login, upgrade, link, deletion over HTTP', quiet(testFlows));
test('auth: rate limit', quiet(testRateLimit));
test('auth: profile', quiet(testProfile));
test('auth: tutorial', quiet(testTutorial));
test('auth: settings', quiet(testSettings));
test('auth: no providers configured', quiet(testDisabled));
test('auth: WebSocket', quiet(testWebSocket));
test('auth: hardening', quiet(testHardening));
test('auth: shop', quiet(testShop));
