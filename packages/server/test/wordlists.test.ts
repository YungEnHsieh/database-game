/**
 * docs/SPEC-word-lists.md §3: saved custom word lists on a full account, share codes, the import rate limit,
 * account deletion / snapshot stripping and migration 017. In-memory databases and FakeProviders only.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { ROOM_CODE_ALPHABET, ROOM_WORDS_MAX, WORD_LIST_NAME_MAX, WORD_LISTS_MAX } from '@typewizard/shared';
import { MIGRATIONS } from '../src/db/migrations.js';
import { migrate, openDb, stripAccountData } from '../src/db/open.js';
import { loadAuthConfig, type AuthConfig, type ProviderId } from '../src/auth/config.js';
import { FakeProvider, type Profile } from '../src/auth/providers.js';
import { createAuth } from '../src/auth/routes.js';
import { DEFAULT_LIMITS, type LimitClass } from '../src/auth/ratelimit.js';

const count = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);

// ------------------------------------------------------------ harness (as test/mail.test.ts)

class Jar {
  readonly cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  store(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';').map((s) => s.trim());
      const i = kv!.indexOf('=');
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='));
      if (maxAge && Number(maxAge.split('=')[1]) <= 0) this.cookies.delete(kv!.slice(0, i));
      else this.cookies.set(kv!.slice(0, i), kv!.slice(i + 1));
    }
  }
}

const profile = (pid: string, name: string): Profile => ({ providerUserId: pid, email: `${pid}@example.com`, emailVerified: true, displayName: name, avatarUrl: null });
const PROFILES: Record<string, Profile> = { amy: profile('g-amy', 'Amy'), ben: profile('g-ben', 'Ben') };

interface Harness {
  db: DatabaseSync;
  base: string;
  req(jar: Jar | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
}

async function harness(limits: Record<LimitClass, number> = { ...DEFAULT_LIMITS, auth: 1e4, api: 1e4, wordlist: 1e4 }): Promise<Harness> {
  const db = openDb(':memory:');
  const fakes = new Map<ProviderId, FakeProvider>([['google', new FakeProvider('google', PROFILES)]]);
  const server: Server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end('static');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  const auth = createAuth(db, { config, providers: fakes, now: () => Date.UTC(2026, 10, 12, 12), timers: false, limits });
  return {
    db,
    base,
    async req(jar, method, path, body) {
      const headers: Record<string, string> = { origin: base };
      if (jar?.cookies.size) headers.cookie = jar.header();
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
      jar?.store(res);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}

async function guest(h: Harness): Promise<Jar> {
  const j = new Jar();
  assert.equal((await h.req(j, 'POST', '/api/auth/guest')).status, 200, 'guest created');
  return j;
}

/** login → FakeProvider → callback → a handle: a full account. */
async function fullVia(h: Harness, code: string, handle: string): Promise<Jar> {
  const j = new Jar();
  const s = await fetch(`${h.base}/api/auth/login/google`, { redirect: 'manual' });
  j.store(s);
  const state = new URL(s.headers.get('location')!).searchParams.get('state')!;
  const cb = await fetch(`${h.base}/api/auth/callback/google?code=${code}&state=${state}`, { redirect: 'manual', headers: { cookie: j.header() } });
  j.store(cb);
  assert.equal(cb.status, 302, `callback ${code}`);
  assert.equal((await h.req(j, 'POST', '/api/me/handle', { handle })).status, 200, `handle ${handle}`);
  return j;
}

const userId = async (h: Harness, j: Jar) => (await h.req(j, 'GET', '/api/me')).body.user.id as number;
const add = (h: Harness, j: Jar, name: string, text: string) => h.req(j, 'POST', '/api/me/wordlists', { name, text });
const lists = async (h: Harness, j: Jar) => (await h.req(j, 'GET', '/api/me/wordlists')).body.lists as { id: number; name: string; words: string[]; shareCode: string | null; updatedAt: string }[];
const SPELL = 'apple banana cherry';

// ------------------------------------------------------------ §3 1–2: who may save, what is kept

async function testSaveAndParse(): Promise<void> {
  const h = await harness();
  // 1. no session 401; a guest reads none and writes nothing; a full account sees the parsed words
  assert.equal((await h.req(null, 'GET', '/api/me/wordlists')).status, 401, 'GET without a session');
  assert.equal((await h.req(null, 'POST', '/api/me/wordlists', { name: 'x', text: SPELL })).status, 401, 'POST without a session');
  const g = await guest(h);
  assert.deepEqual((await h.req(g, 'GET', '/api/me/wordlists')).body, { lists: [] }, 'guest GET: empty');
  for (const [m, p, b] of [
    ['POST', '/api/me/wordlists', { name: 'x', text: SPELL }],
    ['POST', '/api/me/wordlists/import', { code: 'ABCDEFGH' }],
    ['POST', '/api/me/wordlists/1', { name: 'y' }],
    ['POST', '/api/me/wordlists/1/share', { on: true }],
    ['DELETE', '/api/me/wordlists/1', undefined],
  ] as const) {
    const r = await h.req(g, m, p, b);
    assert.equal(r.status, 403, `guest ${m} ${p}`);
    assert.equal(r.body.error, 'guest');
  }
  const amy = await fullVia(h, 'amy', 'Amy');
  const made = await add(h, amy, 'Week 1', 'Apple, BANANA; apple 、cherry');
  assert.equal(made.status, 200);
  assert.equal(made.body.lists.length, 1);
  const [l] = await lists(h, amy);
  assert.deepEqual(l!.words, ['apple', 'banana', 'cherry'], 'lower case, duplicates dropped');
  assert.equal(l!.name, 'Week 1');
  assert.equal(l!.shareCode, null);
  assert.equal(typeof l!.updatedAt, 'string');
  assert.equal(count(h.db, "SELECT COUNT(*) n FROM word_lists WHERE words = 'apple banana cherry'"), 1, 'stored parsed, space-separated');

  // 2. invalid pieces dropped; nothing valid → 400; > ROOM_WORDS_MAX → the first 500; the minimum per mode is not checked
  const mixed = await add(h, amy, 'mixed', 'ok x 1234 hello-world fine a supercalifragilistic');
  assert.deepEqual(mixed.body.lists.at(-1).words, ['ok', 'x', 'fine', 'a'], 'only 1–14 letters a–z (docs/SPEC-first-match-teaches.md §1.3)');
  const none = await add(h, amy, 'none', '1 2 ### é');
  assert.equal(none.status, 400);
  assert.equal(none.body.error, 'invalid');
  assert.equal((await add(h, amy, 'empty', '')).status, 400, 'empty text');
  assert.equal((await h.req(amy, 'POST', '/api/me/wordlists', { name: 'n', text: ['apple'] })).status, 400, 'text not a string');
  // 600 distinct three-letter words: waa, wab, …
  const many = Array.from({ length: 600 }, (_, i) => `w${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`);
  const big = await add(h, amy, 'big', many.join(' '));
  assert.equal(big.status, 200);
  assert.equal(big.body.lists.at(-1).words.length, ROOM_WORDS_MAX, 'cut to ROOM_WORDS_MAX');
  assert.deepEqual(big.body.lists.at(-1).words.slice(0, 3), many.slice(0, 3), 'the first ones kept');
  // names
  const trimmed = await add(h, amy, '  Unit\n3\t\u0007 ', SPELL);
  assert.equal(trimmed.body.lists.at(-1).name, 'Unit3', 'control characters and line breaks removed, ends trimmed');
  for (const bad of ['', '   ', '\n\t', 'x'.repeat(WORD_LIST_NAME_MAX + 1), 42, null]) {
    assert.equal((await add(h, amy, bad as string, SPELL)).status, 400, `name ${JSON.stringify(bad)}`);
  }
  assert.equal((await add(h, amy, '字'.repeat(WORD_LIST_NAME_MAX), SPELL)).status, 200, `${WORD_LIST_NAME_MAX} characters`);
  assert.equal((await add(h, amy, 'Week 1', SPELL)).status, 200, 'a repeated name is fine');
  await h.close();
}

// ------------------------------------------------------------ §3 3–4: the cap, edit / delete, someone else's id

async function testCapAndEdit(): Promise<void> {
  const h = await harness();
  const amy = await fullVia(h, 'amy', 'Amy');
  const ben = await fullVia(h, 'ben', 'Ben');
  // 4. rename, replace, delete; Ben cannot touch Amy's
  const id = (await add(h, amy, 'Unit 1', SPELL)).body.lists[0].id as number;
  const renamed = await h.req(amy, 'POST', `/api/me/wordlists/${id}`, { name: 'Unit One' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.lists[0].name, 'Unit One');
  assert.deepEqual(renamed.body.lists[0].words, ['apple', 'banana', 'cherry'], 'rename keeps the words');
  const replaced = await h.req(amy, 'POST', `/api/me/wordlists/${id}`, { text: 'Dog cat dog' });
  assert.deepEqual(replaced.body.lists[0].words, ['dog', 'cat']);
  assert.equal(replaced.body.lists[0].name, 'Unit One', 'new words keep the name');
  assert.equal((await h.req(amy, 'POST', `/api/me/wordlists/${id}`, {})).status, 400, 'nothing to change');
  assert.equal((await h.req(amy, 'POST', `/api/me/wordlists/${id}`, { text: '123' })).status, 400, 'no valid word');
  assert.equal((await h.req(amy, 'POST', `/api/me/wordlists/${id}`, { name: ' ' })).status, 400, 'blank name');
  for (const [m, p, b] of [
    ['POST', `/api/me/wordlists/${id}`, { name: 'mine now' }],
    ['POST', `/api/me/wordlists/${id}/share`, { on: true }],
    ['DELETE', `/api/me/wordlists/${id}`, undefined],
    ['POST', '/api/me/wordlists/999999', { name: 'x' }],
  ] as const) {
    const r = await h.req(ben, m, p, b);
    assert.equal(r.status, 404, `Ben ${m} ${p}`);
    assert.equal(r.body.error, 'not_found');
  }
  assert.equal((await lists(h, amy))[0]!.name, 'Unit One', "Ben's attempts changed nothing");
  assert.equal((await h.req(amy, 'POST', `/api/me/wordlists/${id}/share`, { on: 'yes' })).status, 400, 'share: on must be a boolean');
  const del = await h.req(amy, 'DELETE', `/api/me/wordlists/${id}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.body.lists, []);
  assert.equal((await h.req(amy, 'DELETE', `/api/me/wordlists/${id}`)).status, 404, 'deleted twice');

  // 3. the 11th list → 409, an import too
  for (let i = 0; i < WORD_LISTS_MAX; i++) assert.equal((await add(h, amy, `L${i}`, SPELL)).status, 200, `list ${i + 1}`);
  const over = await add(h, amy, 'one too many', SPELL);
  assert.equal(over.status, 409);
  assert.equal(over.body.error, 'word_lists_full');
  const bens = (await add(h, ben, 'Ben 1', SPELL)).body.lists[0].id as number;
  const code = (await h.req(ben, 'POST', `/api/me/wordlists/${bens}/share`, { on: true })).body.lists[0].shareCode as string;
  const imp = await h.req(amy, 'POST', '/api/me/wordlists/import', { code });
  assert.equal(imp.status, 409, 'an import counts toward the cap');
  assert.equal(imp.body.error, 'word_lists_full');
  assert.equal((await lists(h, amy)).length, WORD_LISTS_MAX);
  await h.close();
}

// ------------------------------------------------------------ §3 5: share codes

async function testShare(): Promise<void> {
  const h = await harness();
  const amy = await fullVia(h, 'amy', 'Amy');
  const ben = await fullVia(h, 'ben', 'Ben');
  const id = (await add(h, amy, 'Spelling bee', SPELL)).body.lists[0].id as number;
  const on = await h.req(amy, 'POST', `/api/me/wordlists/${id}/share`, { on: true });
  const code = on.body.lists[0].shareCode as string;
  assert.equal(code.length, 8);
  assert([...code].every((c) => ROOM_CODE_ALPHABET.includes(c)), `code ${code} from ROOM_CODE_ALPHABET`);
  assert.equal((await h.req(amy, 'POST', `/api/me/wordlists/${id}/share`, { on: true })).body.lists[0].shareCode, code, 'on again keeps the code');

  const imp = await h.req(ben, 'POST', '/api/me/wordlists/import', { code: `  ${code.toLowerCase()} ` });
  assert.equal(imp.status, 200, 'lower case and spaces');
  const copy = imp.body.lists[0];
  assert.equal(copy.name, 'Spelling bee');
  assert.deepEqual(copy.words, ['apple', 'banana', 'cherry']);
  assert.equal(copy.shareCode, null, 'the copy is not shared');
  assert.notEqual(copy.id, id);
  assert.deepEqual(Object.keys(copy).sort(), ['id', 'name', 'shareCode', 'updatedAt', 'words'], 'nothing about the owner');

  await h.req(amy, 'POST', `/api/me/wordlists/${id}`, { name: 'changed', text: 'zebra' });
  assert.deepEqual((await lists(h, ben))[0]!.words, ['apple', 'banana', 'cherry'], "the owner's change leaves the copy");
  const off = await h.req(amy, 'POST', `/api/me/wordlists/${id}/share`, { on: false });
  assert.equal(off.body.lists[0].shareCode, null);
  const gone = await h.req(ben, 'POST', '/api/me/wordlists/import', { code });
  assert.equal(gone.status, 404, 'old code after sharing off');
  assert.equal(gone.body.error, 'not_found');
  const again = (await h.req(amy, 'POST', `/api/me/wordlists/${id}/share`, { on: true })).body.lists[0].shareCode as string;
  assert.notEqual(again, code, 'a new code');
  assert.equal((await h.req(ben, 'POST', '/api/me/wordlists/import', { code })).status, 404, 'the old code stays dead');
  assert.equal((await h.req(ben, 'POST', '/api/me/wordlists/import', { code: again })).body.lists[1].name, 'changed');
  for (const bad of ['ABC', 'ABCDEFGI', 'ABCDEFGHJ', '']) assert.equal((await h.req(ben, 'POST', '/api/me/wordlists/import', { code: bad })).status, 404, `code ${bad}`);
  assert.equal((await h.req(ben, 'POST', '/api/me/wordlists/import', { code: 12345678 })).status, 400, 'code not a string');
  await h.req(amy, 'DELETE', `/api/me/wordlists/${id}`);
  assert.equal((await h.req(ben, 'POST', '/api/me/wordlists/import', { code: again })).status, 404, 'deleted list: code gone');
  assert.equal((await lists(h, ben)).length, 2, "Ben's copies survive the original's deletion");
  await h.close();
}

// ------------------------------------------------------------ §3 6: import rate limit

async function testImportLimit(): Promise<void> {
  const h = await harness({ ...DEFAULT_LIMITS, auth: 1e4, api: 1e4 });
  const amy = await fullVia(h, 'amy', 'Amy');
  for (let i = 0; i < DEFAULT_LIMITS.wordlist; i++) assert.equal((await h.req(amy, 'POST', '/api/me/wordlists/import', { code: 'ABCDEFGH' })).status, 404, `guess ${i + 1}`);
  const r = await h.req(amy, 'POST', '/api/me/wordlists/import', { code: 'ABCDEFGH' });
  assert.equal(r.status, 429, `the ${DEFAULT_LIMITS.wordlist + 1}th import in a minute`);
  assert.equal(r.body.error, 'rate_limited');
  assert.equal((await add(h, amy, 'still fine', SPELL)).status, 200, 'other word-list calls are class api');
  await h.close();
}

// ------------------------------------------------------------ §3 7: deletion and the snapshot

async function testDeleteAndStrip(): Promise<void> {
  const h = await harness();
  const amy = await fullVia(h, 'amy', 'Amy');
  const ben = await fullVia(h, 'ben', 'Ben');
  const amyId = await userId(h, amy);
  await add(h, amy, 'a', SPELL);
  await add(h, amy, 'b', SPELL);
  await add(h, ben, 'c', SPELL);
  assert.equal((await h.req(amy, 'DELETE', '/api/me')).status, 204);
  assert.equal(count(h.db, 'SELECT COUNT(*) n FROM word_lists WHERE user_id = ?', amyId), 0, "the deleted account's lists are gone");
  assert.equal(count(h.db, 'SELECT COUNT(*) n FROM word_lists'), 1, "Ben's stays");
  assert(stripAccountData(h.db));
  assert.equal(count(h.db, 'SELECT COUNT(*) n FROM word_lists'), 0, 'snapshot: word_lists emptied');
  await h.close();
}

// ------------------------------------------------------------ §3 8: migration 017 over a 016 database

function testMigration017(): void {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 16)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-11-01T00:00:00.000Z';
  const uid = Number((db.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at) VALUES ('full', 'Old', ?, ?) RETURNING id").get(t0, t0) as any).id);
  assert.equal(migrate(db), MIGRATIONS.filter((x) => x.version > 16).length, 'migrate applies 017');
  db.prepare("INSERT INTO word_lists (user_id, name, words, created_at, updated_at) VALUES (?, 'n', 'apple', ?, ?)").run(uid, t0, t0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM word_lists WHERE user_id = ?', uid), 1, 'the old account can save');
  assert.equal(count(db, 'SELECT COUNT(*) n FROM users'), 1, 'users untouched');
  assert.equal(migrate(db), 0, 'a second run does nothing');
  db.close();
}

const quiet = (fn: () => Promise<void>) => async () => {
  const log = console.log;
  console.log = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
  }
};

test('word lists: who may save, parsing, names', quiet(testSaveAndParse));
test('word lists: cap, edit, delete, ownership', quiet(testCapAndEdit));
test('word lists: share codes and imports', quiet(testShare));
test('word lists: import rate limit', quiet(testImportLimit));
test('word lists: account deletion and snapshot', quiet(testDeleteAndStrip));
test('word lists: migration 017', testMigration017);
