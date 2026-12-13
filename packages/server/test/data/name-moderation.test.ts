/**
 * SPEC-name-moderation §3 2–4 (5 is the browser walk-through) and migration 020: the account-name blocklist, its use in /api/handle/available
 * and POST /api/me/handle, and the GM ban / forced rename. In-memory databases and FakeProviders only.
 */
import '../support/setup.js';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { NameFilter } from '../../src/auth/nameFilter.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate } from '../../src/db/open.js';
import { WORDS_DIR } from '../../src/words.js';
import { fullVia, guest, harness, me, settle, type Harness, type Jar } from '../support/mail.js';

const DAY = 86_400_000;
const uidOf = async (h: Harness, j: Jar) => (await me(h, j)).user.id as number;
const words = (f: string) =>
  readFileSync(join(WORDS_DIR, f), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

/** A 6+-letter block-names.txt word that no strong stem covers (rule B on its own). */
function longWord(f: NameFilter): string {
  const plain = new NameFilter(words('block-names-strong.txt'), []);
  const w = words('block-names.txt').find((x) => x.length >= 6 && !plain.blocked(x));
  assert(w, 'block-names.txt has a 6+-letter word outside the stems');
  assert(f.blocked(w), 'that word is blocked on its own');
  return w;
}

const MUST = ['fuck', 'FuckYou', 'fuuuck', 'f_u_c_k', 'sh1t', 'xX_shit_Xx', 'Scunthorpe', 'big_ass', 'Ass2'];
const MUST_NOT = ['assassin', 'class', 'cockpit', 'Dickens', 'grape', 'Essex', 'Wizard_42', 'Hello'];

test('name-moderation 2: the blocklist rules (stems, long words, whole short segments)', () => {
  const f = NameFilter.load();
  for (const n of MUST) assert(f.blocked(n), `${n}: blocked`);
  for (const n of MUST_NOT) assert(!f.blocked(n), `${n}: allowed`);
  const w = longWord(f);
  assert(f.blocked(`Ab${w}Cd`) && f.blocked(`x_${w}9`), 'a 6+-letter list word inside a name is blocked');

  // No list files: everything passes (and the server still starts; one warning each).
  const empty = mkdtempSync(join(tmpdir(), 'tw-names-'));
  try {
    const none = NameFilter.load(empty);
    for (const n of [...MUST, ...MUST_NOT]) assert(!none.blocked(n), `${n}: allowed without the lists`);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('name-moderation 3: /api/handle/available and POST /api/me/handle refuse a blocked name', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const avail = async (n: string) => (await h.req(null, 'GET', `/api/handle/available?h=${n}`)).body;
  assert.deepEqual(await avail('fuckyou'), { ok: false, reason: 'blocked' }, 'available: fuckyou → blocked');
  assert.deepEqual(await avail('Wizard_42'), { ok: true }, 'available: Wizard_42 ok');
  assert.deepEqual(await avail('admin'), { ok: false, reason: 'reserved' }, 'the shared rules come first');

  const a = await fullVia(h, 'gina', 'Gina');
  // a fresh account without a name: clear Gina's (as the GM rename does) and try again
  h.db.prepare('UPDATE users SET handle = NULL WHERE id = ?').run(await uidOf(h, a));
  const r = await h.req(a, 'POST', '/api/me/handle', { handle: 'xX_shit_Xx' });
  assert(r.status === 400 && r.body.reason === 'blocked', `setHandle: blocked (${JSON.stringify(r)})`);
  assert((await me(h, a)).user.handle === null, 'the name stayed empty');
  assert((await h.req(a, 'POST', '/api/me/handle', { handle: 'Hello' })).status === 200, 'a normal name is fine');
});

test('name-moderation 4: GM ban and forced rename', async (t) => {
  const h = await harness();
  // the sockets opened here are not the harness's: they go first, or the server never finishes closing
  const sockets: WebSocket[] = [];
  const open = async (j: Jar) => {
    const ws = new WebSocket(h.base.replace('http', 'ws') + '/ws', { headers: { cookie: j.header(), origin: h.base } });
    sockets.push(ws);
    await new Promise((r, e) => (ws.once('open', r), ws.once('error', e)));
    return ws;
  };
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    return h.close();
  });
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const gm2 = await fullVia(h, 'sam', 'Sam', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const other = await fullVia(h, 'otto', 'Otto');
  const g = await guest(h);
  const aId = await uidOf(h, a);
  const ban = (j: Jar, id: number, days: unknown) => h.req(j, 'POST', `/api/gm/users/${id}/ban`, { days });
  const rename = (j: Jar, id: number) => h.req(j, 'POST', `/api/gm/users/${id}/rename`, {});

  // who may do it, to whom
  assert((await ban(other, aId, 7)).status === 403 && (await rename(other, aId)).status === 403, 'not a GM: 403');
  assert((await ban(gm, await uidOf(h, g), 7)).status === 400 && (await rename(gm, await uidOf(h, g))).status === 400, 'a guest: 400');
  assert((await ban(gm, await uidOf(h, gm2), 7)).status === 403 && (await rename(gm, await uidOf(h, gm2))).status === 403, 'another GM: 403');
  assert((await ban(gm, await uidOf(h, gm), 7)).status === 403, 'yourself: 403');
  assert((await ban(gm, 99_999, 7)).status === 404 && (await rename(gm, 99_999)).status === 404, 'no such account: 404');
  for (const d of [-1, 366, 1.5, '7', undefined]) assert((await ban(gm, aId, d)).status === 400, `days ${String(d)}: 400`);

  // the search shows bannedUntil
  const hit = async () => (await h.req(gm, 'GET', `/api/gm/users?q=${aId}`)).body.users.find((u: { id: number }) => u.id === aId);
  assert((await hit()).bannedUntil === null, 'not banned yet: bannedUntil null');

  // ban 7 days: the session stops working, login is refused, the open socket closes
  const ws = await open(a);
  const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
  const b = await ban(gm, aId, 7);
  assert(b.status === 200 && b.body.bannedUntil === new Date(h.clock.now + 7 * DAY).toISOString(), `ban: 200 with the end (${JSON.stringify(b)})`);
  assert((await closed) === 1008, 'the banned account’s open connection was closed');
  assert((await h.req(a, 'GET', '/api/me')).status === 401, 'its session no longer resolves');
  assert((await hit()).bannedUntil === b.body.bannedUntil, 'the search shows the ban');
  const login = async () => {
    const s = await fetch(`${h.base}/api/auth/login/google`, { redirect: 'manual' });
    const cookie = s.headers.getSetCookie()[0]!.split(';')[0]!;
    const state = new URL(s.headers.get('location')!).searchParams.get('state')!;
    return fetch(`${h.base}/api/auth/callback/google?code=gina&state=${state}`, { redirect: 'manual', headers: { cookie } });
  };
  assert((await login()).headers.get('location') === '/?auth=error&reason=banned', 'login refused: banned');

  // ban 0 lifts it: the old session works again, so does login
  const u = await ban(gm, aId, 0);
  assert(u.status === 200 && u.body.bannedUntil === null, 'unban: 200, bannedUntil null');
  assert((await h.req(a, 'GET', '/api/me')).status === 200, 'the session works again');
  assert((await login()).headers.get('location') !== '/?auth=error&reason=banned', 'login works again');

  // forced rename: handle null, the open page hears `mail` (re-reads /api/me), a new name is free, the old one is released
  let pushes = 0;
  const ws2 = await open(a);
  ws2.on('message', (d) => void (JSON.parse(String(d)).t === 'mail' && pushes++));
  assert((await rename(gm, aId)).status === 200, 'rename: 200');
  await settle();
  assert(pushes === 1, 'the open connection heard `mail`');
  const m = await me(h, a);
  assert(m.user.handle === null && m.handleRequired === true, '/api/me: handle null, a name is required');
  const coins = m.inventory.coins;
  assert((await h.req(other, 'POST', '/api/me/handle', { handle: 'Gina' })).status === 403, 'Otto (named) may not rename (closed)');
  const fresh = await fullVia(h, 'pia', 'Gina');
  assert((await me(h, fresh)).user.handle === 'Gina', 'the old name was released and taken by someone else');
  assert((await h.req(a, 'POST', '/api/me/handle', { handle: 'fuckyou' })).body.reason === 'blocked', 'the new name goes through the blocklist');
  assert((await h.req(a, 'POST', '/api/me/handle', { handle: 'Gina_2' })).status === 200, 'picking a new name works');
  assert((await me(h, a)).inventory.coins === coins, 'and is free');

  // both actions are in the log, newest first: rename (old name), unban, ban (days)
  const log = (await h.req(gm, 'GET', '/api/gm/actions')).body.actions as { action: string; userId: number; fields: string[] }[];
  assert.deepEqual(
    log.slice(0, 3).map((x) => [x.action, x.userId, x.fields]),
    [
      ['rename', aId, ['Gina']],
      ['unban', aId, []],
      ['ban', aId, ['7']],
    ],
    'gm_actions: rename, unban, ban',
  );
});

test('name-moderation: migration 020 keeps every gm_actions row and accepts ban / unban / rename', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 19)) {
    db.exec(m.sql);
    m.run?.(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const ins = db.prepare("INSERT INTO gm_actions (gm_id, action, target_user, fields, at) VALUES (1, ?, 2, ?, '2026-11-14T00:00:00.000Z')");
  ins.run('edit', '["title"]');
  assert.throws(() => ins.run('ban', '["7"]'), 'before 020: ban is refused by the CHECK');
  const rows = JSON.stringify(db.prepare('SELECT * FROM gm_actions ORDER BY id').all());
  assert(migrate(db) === MIGRATIONS.length - 19, 'migrate applies 020 onward');
  assert(JSON.stringify(db.prepare('SELECT * FROM gm_actions ORDER BY id').all()) === rows, 'the old rows are intact');
  for (const a of ['ban', 'unban', 'rename']) ins.run(a, null);
  assert.throws(() => ins.run('nuke', null), 'other actions are still refused');
  db.close();
});
