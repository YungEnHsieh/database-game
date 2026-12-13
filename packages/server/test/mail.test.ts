/**
 * v2.30 mailbox (spec v2.30 §6): player ↔ GM threads, ADMIN_USER_IDS, read marks,
 * validation, daily caps and the mail rate limit, privacy of the GM view, account
 * deletion and retention; v2.30.1 (§7): system mail, coin attachments and claims,
 * migration 009 over 008 data; SPEC-settings-page §1.7: gem attachments, migration 015 over
 * old mail; SPEC-launch-fixes §1.5: writing needs a full account, guests only receive. In-memory databases and FakeProviders only.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { MAIL_TEXT_MAX } from '@typewizard/shared';
import { MIGRATIONS } from '../src/db/migrations.js';
import { migrate, openDb, stripAccountData } from '../src/db/open.js';
import { coinMismatches } from '../src/db/read.js';
import { Sessions } from '../src/auth/session.js';
import { MailQueries } from '../src/db/mail.js';
import { loadAuthConfig, type AuthConfig, type ProviderId } from '../src/auth/config.js';
import { FakeProvider, type Profile } from '../src/auth/providers.js';
import { createAuth, type Auth } from '../src/auth/routes.js';
import type { LimitClass } from '../src/auth/ratelimit.js';

const count = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const DAY = 86_400_000;

// ------------------------------------------------------------ harness (as test/auth.test.ts)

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
const PROFILES: Record<string, Profile> = { wen: profile('g-wen', 'Wen'), bob: profile('g-bob', 'Bob'), gina: profile('g-gina', 'Gina'), otto: profile('g-otto', 'Otto') };

interface Harness {
  db: DatabaseSync;
  auth: Auth;
  base: string;
  clock: { now: number };
  req(jar: Jar | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
  /** ADMIN_USER_IDS as parsed: tests add the GM's id once the account exists. */
  config: AuthConfig;
}

async function harness(o: { db?: DatabaseSync; limits?: Record<LimitClass, number> } = {}): Promise<Harness> {
  const db = o.db ?? openDb(':memory:');
  const clock = { now: Date.UTC(2026, 10, 3, 12) };
  const fakes = new Map<ProviderId, FakeProvider>([['google', new FakeProvider('google', PROFILES)]]);
  let auth!: Auth;
  const server: Server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end('static');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32), ADMIN_USER_IDS: ' 999999 , x ' }), credentials: {} };
  auth = createAuth(db, { config, providers: fakes, now: () => clock.now, timers: false, limits: o.limits ?? { auth: 1e4, handle: 1e4, api: 1e4, mail: 1e4 } });
  return {
    db,
    auth,
    base,
    clock,
    config,
    async req(jar, method, path, body) {
      const headers: Record<string, string> = { origin: base, 'user-agent': 'mail-test/1.0' };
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
    },
  };
}

async function guest(h: Harness): Promise<Jar> {
  const j = new Jar();
  assert((await h.req(j, 'POST', '/api/auth/guest')).status === 200, 'guest created');
  return j;
}

const me = async (h: Harness, j: Jar) => (await h.req(j, 'GET', '/api/me')).body;
const send = (h: Harness, j: Jar, text = 'the frost staff feels slow', category = 'balance') => h.req(j, 'POST', '/api/mail', { category, text, version: '2.30.0' });

// ------------------------------------------------------------ 1–6, 8, 9: the flow

async function testFlow(): Promise<void> {
  const h = await harness();
  const db = h.db;
  // 1. no session → 401; a full account writes (guests: testGuest); nothing unread
  assert((await h.req(null, 'GET', '/api/mail')).status === 401, 'GET /api/mail without a session: 401');
  assert((await h.req(null, 'POST', '/api/mail', { category: 'bug', text: 'x' })).status === 401, 'POST /api/mail without a session: 401');
  assert((await h.req(null, 'GET', '/api/gm/mail')).status === 401, 'GET /api/gm/mail without a session: 401');
  const g = await fullVia(h, 'gina', 'Gina');
  const created = await send(h, g);
  assert(created.status === 201 && typeof created.body.id === 'number', `POST /api/mail: 201 (${JSON.stringify(created)})`);
  const tid = created.body.id as number;
  const m0 = await me(h, g);
  assert(m0.mail?.unread === 0 && m0.admin === false, `/api/me: mail.unread 0, admin false (${JSON.stringify(m0.mail)})`);
  const row = db.prepare('SELECT * FROM mail_messages WHERE thread_id = ?').get(tid) as any;
  assert(row.sender === 'player' && row.version === '2.30.0' && row.user_agent === 'mail-test/1.0' && /^[0-9a-f]{16}$/.test(row.ip_hash), 'player message keeps version / UA / ip_hash');

  // 2. own thread visible, someone else's 404
  const list = (await h.req(g, 'GET', '/api/mail')).body;
  assert(list.unread === 0 && list.threads.length === 1 && list.threads[0].id === tid && list.threads[0].status === 'new', `GET /api/mail lists the thread (${JSON.stringify(list)})`);
  assert(list.threads[0].preview === 'the frost staff feels slow' && list.threads[0].category === 'balance', 'preview / category');
  const view = await h.req(g, 'GET', `/api/mail/${tid}`);
  assert(view.status === 200 && view.body.messages.length === 1 && view.body.messages[0].text === 'the frost staff feels slow', 'GET own thread');
  assert(Object.keys(view.body.messages[0]).sort().join() === 'at,claimed,coins,gems,id,sender,text', `player view: id / sender / text / at / coins / gems / claimed only (${Object.keys(view.body.messages[0])})`);
  const other = await fullVia(h, 'otto', 'Otto');
  assert((await h.req(other, 'GET', `/api/mail/${tid}`)).status === 404, "someone else's thread: 404");
  assert((await h.req(other, 'POST', `/api/mail/${tid}/reply`, { text: 'hi' })).status === 404, "reply to someone else's thread: 404");
  assert((await h.req(g, 'GET', '/api/mail/999999')).status === 404, 'unknown thread: 404');

  // 3. ADMIN_USER_IDS: Wen's id is listed → GM; another full account is not; a guest is not even when its id is listed
  const wen = await fullVia(h, 'wen', 'Wen', true);
  const bob = await fullVia(h, 'bob', 'Bobby');
  assert((await me(h, wen)).admin === true, 'Wen: admin true');
  assert((await me(h, bob)).admin === false, 'Bobby: admin false');
  const listedGuest = await guest(h);
  const gid = (await me(h, listedGuest)).user.id as number;
  h.config.adminUserIds.add(gid);
  assert((await me(h, listedGuest)).admin === false, 'a guest whose id is listed is still not a GM');
  h.config.adminUserIds.delete(gid);
  assert((await me(h, wen)).mail.gmNew === 1, '/me mail.gmNew 1 for the GM (one new ticket)');
  assert(!('gmNew' in (await me(h, bob)).mail), 'non-admin /me has no mail.gmNew');
  for (const j of [g, bob]) {
    assert((await h.req(j, 'GET', '/api/gm/mail')).status === 403, 'non-admin GET /api/gm/mail: 403');
    const r = await h.req(j, 'POST', `/api/gm/mail/${tid}/reply`, { text: 'x' });
    assert(r.status === 403 && r.body.error === 'forbidden', 'non-admin GM reply: 403 forbidden');
  }

  // 4. GM reply → answered, the player sees 1 unread; reading clears it; the player replies → new
  const inbox = (await h.req(wen, 'GET', '/api/gm/mail')).body;
  assert(inbox.threads.length === 1 && inbox.threads[0].id === tid && inbox.threads[0].unread === 1 && inbox.threads[0].user.kind === 'full', `GM inbox (${JSON.stringify(inbox)})`);
  const gv = await h.req(wen, 'GET', `/api/gm/mail/${tid}`);
  assert(gv.status === 200 && gv.body.messages[0].version === '2.30.0' && gv.body.messages[0].userAgent === 'mail-test/1.0', 'GM view: version / UA');
  assert((await h.req(wen, 'GET', '/api/gm/mail')).body.threads[0].unread === 0, 'GM read marks the player message');
  // 8. no ip_hash, no email anywhere in the GM responses
  for (const b of [inbox, gv.body]) assert(!/ip_?hash|email/i.test(JSON.stringify(b)), `GM response has no ip_hash / email (${JSON.stringify(b)})`);
  assert(!('ipHash' in gv.body.messages[0]) && !('email' in gv.body.user) && Object.keys(gv.body.user).sort().join() === 'createdAt,handle,id,kind,level', 'GM user keys');
  const rep = await h.req(wen, 'POST', `/api/gm/mail/${tid}/reply`, { text: '  we will look at it  ' });
  assert(rep.status === 201, 'GM reply: 201');
  assert((await h.req(g, 'GET', '/api/mail')).body.threads[0].status === 'answered', 'thread answered');
  assert((await me(h, g)).mail.unread === 1, '/me mail.unread 1 after the GM reply');
  const read = (await h.req(g, 'GET', `/api/mail/${tid}`)).body;
  assert(read.messages[1].sender === 'gm' && read.messages[1].text === 'we will look at it', 'GM text trimmed, sender gm');
  assert((await me(h, g)).mail.unread === 0 && (await h.req(g, 'GET', '/api/mail')).body.threads[0].unread === 0, 'reading clears the unread count');
  assert((await h.req(g, 'POST', `/api/mail/${tid}/reply`, { text: 'thanks' })).status === 201, 'player reply: 201');
  assert((await h.req(g, 'GET', '/api/mail')).body.threads[0].status === 'new', 'player reply → new');
  assert((await h.req(wen, 'GET', '/api/gm/mail?status=new')).body.threads.length === 1, 'GM ?status=new');
  assert((await h.req(wen, 'GET', '/api/gm/mail?status=answered')).body.threads.length === 0, 'GM ?status=answered');

  // 5. GM close → the player cannot reply (409); the GM still can (→ answered)
  assert((await h.req(wen, 'POST', `/api/gm/mail/${tid}/close`)).status === 200, 'GM close: 200');
  assert((await h.req(g, 'GET', '/api/mail')).body.threads[0].status === 'closed', 'closed');
  const late = await h.req(g, 'POST', `/api/mail/${tid}/reply`, { text: 'one more thing' });
  assert(late.status === 409 && late.body.error === 'closed', 'reply to a closed thread: 409 closed');
  assert((await h.req(wen, 'GET', '/api/gm/mail?status=closed')).body.threads.length === 1, 'GM ?status=closed');
  assert((await h.req(wen, 'POST', `/api/gm/mail/${tid}/reply`, { text: 'reopened' })).status === 201, 'GM reply to a closed thread: 201');
  assert((await h.req(g, 'GET', '/api/mail')).body.threads[0].status === 'answered', 'GM reply reopens as answered');
  assert((await h.req(wen, 'GET', '/api/gm/mail?status=all')).body.threads.length === 1, 'GM ?status=all');

  // 6. validation
  for (const [what, body] of [
    ['empty text', { category: 'bug', text: '   ' }],
    ['2001 characters', { category: 'bug', text: 'x'.repeat(MAIL_TEXT_MAX + 1) }],
    ['no text', { category: 'bug' }],
    ['bad category', { category: 'rant', text: 'hello' }],
  ] as const) {
    const r = await h.req(g, 'POST', '/api/mail', body);
    assert(r.status === 400 && (r.body.error === 'text' || r.body.error === 'category'), `${what}: 400 (${JSON.stringify(r)})`);
  }
  assert((await h.req(g, 'POST', '/api/mail', { category: 'rant', text: 'hello' })).body.error === 'category', 'bad category: error category');
  assert((await h.req(g, 'POST', '/api/mail', { category: 'idea', text: '字'.repeat(MAIL_TEXT_MAX) })).status === 201, '2000 CJK characters fit the 8 KB body');
  assert((await h.req(g, 'POST', `/api/mail/${tid}/reply`, { text: '' })).status === 400, 'empty reply: 400');
  assert((await h.req(wen, 'POST', `/api/gm/mail/${tid}/reply`, { text: 'x'.repeat(MAIL_TEXT_MAX + 1) })).status === 400, 'GM 2001 characters: 400');

  // 9. deleting the account takes its mail
  const mine = count(db, 'SELECT COUNT(*) n FROM mail_threads t JOIN users u ON u.id = t.user_id WHERE u.id = ?', m0.user.id);
  assert(mine === 2, `the account has 2 threads (got ${mine})`);
  assert((await h.req(g, 'DELETE', '/api/me')).status === 204, 'delete the account');
  assert(count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE user_id = ?', m0.user.id) === 0, 'deleted account: no threads');
  assert(count(db, 'SELECT COUNT(*) n FROM mail_messages') === 0, 'deleted account: no messages');

  // snapshot: mail text blanked
  await send(h, other, 'secret text');
  assert(stripAccountData(db) && count(db, "SELECT COUNT(*) n FROM mail_messages WHERE text <> ''") === 0 && count(db, 'SELECT COUNT(*) n FROM mail_messages') === 1, 'snapshot blanks mail text');
  await h.close();
  db.close();
}

/** A full account via the fake Google provider (`j` holding a guest session: that guest upgrades); `admin` adds its users.id to ADMIN_USER_IDS (ids are only known once the row exists). */
async function fullVia(h: Harness, code: string, handle: string, admin = false, j = new Jar()): Promise<Jar> {
  const s = await fetch(`${h.base}/api/auth/login/google`, { redirect: 'manual', headers: { cookie: j.header() } });
  j.store(s);
  const state = new URL(s.headers.get('location')!).searchParams.get('state')!;
  const cb = await fetch(`${h.base}/api/auth/callback/google?code=${code}&state=${state}`, { redirect: 'manual', headers: { cookie: j.header() } });
  j.store(cb);
  assert(cb.status === 302, `callback ${code}: 302`);
  const r = await h.req(j, 'POST', '/api/me/handle', { handle });
  assert(r.status === 200, `handle ${handle} (${JSON.stringify(r)})`);
  if (admin) h.config.adminUserIds.add((await me(h, j)).user.id as number);
  return j;
}

// ------------------------------------------------------------ SPEC-launch-fixes §1.5: guests only receive

async function testGuest(): Promise<void> {
  const h = await harness();
  const db = h.db;
  const wen = await fullVia(h, 'wen', 'Wen', true);
  const g = await guest(h);
  const gid = (await me(h, g)).user.id as number;
  const q = new MailQueries(db);
  const at = new Date(h.clock.now).toISOString();
  // A thread the guest wrote before this spec (straight into the DB).
  const old = q.create(gid, 'bug', 'written as a guest', { version: null, userAgent: null, ipHash: null }, at);
  const messages = () => count(db, 'SELECT COUNT(*) n FROM mail_messages');
  const before = messages();
  const daily = q.daily(gid, new Date(h.clock.now - DAY).toISOString());

  const w = await send(h, g);
  assert(w.status === 403 && w.body.error === 'account_required', `guest POST /api/mail: 403 account_required (${JSON.stringify(w)})`);
  const r = await h.req(g, 'POST', `/api/mail/${old}/reply`, { text: 'more' });
  assert(r.status === 403 && r.body.error === 'account_required', `guest reply to its own thread: 403 account_required (${JSON.stringify(r)})`);
  assert(messages() === before && count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE user_id = ?', gid) === 1, 'nothing written');
  assert(JSON.stringify(q.daily(gid, new Date(h.clock.now - DAY).toISOString())) === JSON.stringify(daily), 'the daily caps count nothing');

  // Still receives: broadcasts and their coins.
  const bc = await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'welcome', coins: 40 });
  const list = (await h.req(g, 'GET', '/api/mail')).body;
  assert(list.threads.some((t: any) => t.id === bc.body.id) && list.threads.some((t: any) => t.id === old), `guest lists the broadcast and its old thread (${JSON.stringify(list)})`);
  const msg = (await h.req(g, 'GET', `/api/mail/${bc.body.id}`)).body.messages[0];
  const c = await h.req(g, 'POST', `/api/mail/claim/${msg.id}`);
  assert(c.status === 200 && c.body.coins === 40, `guest claims the broadcast coins (${JSON.stringify(c)})`);

  // The old thread: readable, the GM answers, the guest reads the answer.
  assert((await h.req(g, 'GET', `/api/mail/${old}`)).body.messages[0].text === 'written as a guest', 'guest reads its old thread');
  assert((await h.req(wen, 'POST', `/api/gm/mail/${old}/reply`, { text: 'answered' })).status === 201, 'GM replies to a guest thread: 201');
  const v = (await h.req(g, 'GET', `/api/mail/${old}`)).body;
  assert(v.messages.length === 2 && v.messages[1].sender === 'gm' && v.messages[1].text === 'answered', 'guest sees the GM reply');

  // Upgraded (same user id): the same thread takes replies again.
  await fullVia(h, 'gina', 'Gina', false, g);
  assert((await me(h, g)).user.id === gid, 'upgrade keeps the user id');
  assert((await h.req(g, 'POST', `/api/mail/${old}/reply`, { text: 'thanks' })).status === 201, 'after the upgrade: reply 201');
  await h.close();
  db.close();
}

// ------------------------------------------------------------ 7. daily caps and the mail rate limit

async function testLimits(): Promise<void> {
  const h = await harness();
  const g = await fullVia(h, 'gina', 'Gina');
  for (let i = 0; i < 5; i++) assert((await send(h, g, `thread ${i}`)).status === 201, `thread ${i + 1}: 201`);
  const sixth = await send(h, g, 'thread 6');
  assert(sixth.status === 429 && sixth.body.error === 'daily_limit', `6th thread: 429 daily_limit (${JSON.stringify(sixth)})`);
  const tid = (await h.req(g, 'GET', '/api/mail')).body.threads[0].id as number;
  for (let i = 0; i < 25; i++) assert((await h.req(g, 'POST', `/api/mail/${tid}/reply`, { text: `reply ${i}` })).status === 201, `message ${i + 6}: 201`);
  const m31 = await h.req(g, 'POST', `/api/mail/${tid}/reply`, { text: 'reply 26' });
  assert(m31.status === 429 && m31.body.error === 'daily_limit', `31st message: 429 daily_limit (${JSON.stringify(m31)})`);
  h.clock.now += DAY + 1;
  assert((await send(h, g, 'next day')).status === 201, 'a day later: allowed again');
  await h.close();
  h.db.close();

  const r = await harness({ limits: { auth: 1e4, handle: 1e4, api: 1e4, mail: 6 } });
  const j = await fullVia(r, 'gina', 'Gina');
  // One thread and five replies (under the daily caps), then the 7th POST of the minute.
  const first = await send(r, j, 'burst');
  const codes: number[] = [first.status];
  for (let i = 0; i < 5; i++) codes.push((await r.req(j, 'POST', `/api/mail/${first.body.id}/reply`, { text: `burst ${i}` })).status);
  const seventh = await r.req(j, 'POST', `/api/mail/${first.body.id}/reply`, { text: 'burst 7' });
  assert(codes.every((c) => c === 201) && seventh.status === 429 && seventh.body.error === 'rate_limited', `7th mail POST in a minute: 429 rate_limited (${codes.join(',')},${seventh.status})`);
  r.clock.now += 60_000;
  assert((await r.req(j, 'POST', `/api/mail/${first.body.id}/reply`, { text: 'later' })).status === 201, 'the mail bucket refills');
  assert((await r.req(j, 'GET', '/api/mail')).status === 200, 'GET is not in the mail bucket');
  await r.close();
  r.db.close();
}

// ------------------------------------------------------------ 10. retention

async function testRetention(): Promise<void> {
  const h = await harness();
  const db = h.db;
  const wen = await fullVia(h, 'wen', 'Wen', true);
  const g = await fullVia(h, 'gina', 'Gina');
  const a = (await send(h, g, 'to be closed')).body.id as number;
  const b = (await send(h, g, 'to be answered')).body.id as number;
  await h.req(wen, 'POST', `/api/gm/mail/${a}/close`);
  await h.req(wen, 'POST', `/api/gm/mail/${b}/reply`, { text: 'answer' });
  const old = new Date(h.clock.now - 91 * DAY).toISOString();
  db.prepare('UPDATE mail_threads SET updated_at = ?').run(old);
  const gone = new MailQueries(db).cleanup(h.clock.now);
  assert(gone === 1, `cleanup deletes 1 thread (got ${gone})`);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE id = ?', a) === 0 && count(db, 'SELECT COUNT(*) n FROM mail_messages WHERE thread_id = ?', a) === 0, '91-day-old closed thread and its messages gone');
  assert(count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE id = ?', b) === 1, '91-day-old answered thread kept');
  await h.close();
  db.close();
}

// ------------------------------------------------------------ v2.30.1: 11–13 system mail and coin attachments

async function testCoins(): Promise<void> {
  const h = await harness();
  const db = h.db;
  const wen = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await guest(h);
  const noMismatch = (what: string) => assert(coinMismatches(db).length === 0, `${what}: coin invariants hold (${JSON.stringify(coinMismatches(db))})`);
  const coinsOf = async (j: Jar) => (await me(h, j)).inventory.coins as number;

  // 11. a broadcast with 100 coins: both players see it, each claims once
  assert((await h.req(a, 'POST', '/api/gm/broadcast', { title: 'News', text: 'v2.30.1 is out' })).status === 403, 'a player cannot broadcast: 403');
  const bc = await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'maintenance done — sorry for the wait', coins: 100 });
  assert(bc.status === 201 && typeof bc.body.id === 'number', `GM broadcast: 201 (${JSON.stringify(bc)})`);
  const ticket = (await send(h, a, 'my own question')).body.id as number;
  for (const [j, who] of [[a, 'a'], [b, 'b']] as const) {
    const l = (await h.req(j, 'GET', '/api/mail')).body;
    assert(l.threads[0].id === bc.body.id && l.threads[0].kind === 'broadcast' && l.threads[0].unread === 1 && l.unread === 1, `${who} sees the broadcast first, unread (${JSON.stringify(l)})`);
    const m = (await me(h, j)).mail;
    assert(m.unread === 1 && m.claimable === 1, `${who}: /me mail.unread 1, claimable 1 (${JSON.stringify(m)})`);
  }
  assert((await h.req(a, 'GET', '/api/mail')).body.threads[1].id === ticket, 'own ticket after the broadcast');
  const v = (await h.req(a, 'GET', `/api/mail/${bc.body.id}`)).body;
  const msg = v.messages[0];
  assert(v.thread.kind === 'broadcast' && msg.sender === 'system' && msg.coins === 100 && msg.claimed === false, `broadcast view (${JSON.stringify(v)})`);
  assert((await me(h, a)).mail.unread === 0 && (await h.req(a, 'GET', '/api/mail')).body.threads[0].unread === 0, 'reading the broadcast marks it read (mail_reads)');
  assert((await me(h, b)).mail.unread === 1, "b's read mark is b's own");
  const rb = await h.req(a, 'POST', `/api/mail/${bc.body.id}/reply`, { text: 'thanks' });
  assert(rb.status === 409, `reply to a broadcast: 409 (${JSON.stringify(rb)})`);
  const c1 = await h.req(a, 'POST', `/api/mail/claim/${msg.id}`);
  assert(c1.status === 200 && c1.body.coins === 100 && c1.body.inventory.coins === 100, `a claims 100 (${JSON.stringify(c1)})`);
  const c2 = await h.req(a, 'POST', `/api/mail/claim/${msg.id}`);
  assert(c2.status === 409 && c2.body.error === 'claimed', 'claiming twice: 409 claimed');
  assert((await h.req(b, 'POST', `/api/mail/claim/${msg.id}`)).status === 200 && (await coinsOf(b)) === 100, 'b claims 100 too');
  assert((await coinsOf(a)) === 100, 'a still 100');
  assert((await h.req(a, 'GET', `/api/mail/${bc.body.id}`)).body.messages[0].claimed === true, 'claimed: true afterwards');
  assert((await me(h, a)).mail.claimable === 0, 'nothing left to claim');
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE kind = 'mail' AND delta = 100 AND ref = ?", String(msg.id)) === 2, "two ledger rows of kind 'mail'");
  noMismatch('after the broadcast claims');

  // GM reply with coins: only the ticket's player may claim
  const gr = await h.req(wen, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'sorry, here is something', coins: 50 });
  assert(gr.status === 201, 'GM reply with 50 coins: 201');
  assert((await me(h, a)).mail.claimable === 1 && (await me(h, b)).mail.claimable === 0, 'claimable: the ticket player only');
  // 12. someone else claiming a ticket's coins → 404
  const nb = await h.req(b, 'POST', `/api/mail/claim/${gr.body.id}`);
  assert(nb.status === 404, `b claims a's ticket coins: 404 (${JSON.stringify(nb)})`);
  assert((await h.req(a, 'POST', `/api/mail/claim/${gr.body.id}`)).status === 200 && (await coinsOf(a)) === 150, 'a claims the 50');
  const gv = (await h.req(wen, 'GET', `/api/gm/mail/${ticket}`)).body;
  assert(gv.messages[1].coins === 50 && gv.messages[1].claimed === true, 'the GM sees the attachment claimed');
  const playerMsg = gv.messages[0].id as number;
  assert((await h.req(a, 'POST', `/api/mail/claim/${playerMsg}`)).status === 404, 'a message without coins: 404');
  assert((await h.req(a, 'POST', '/api/mail/claim/999999')).status === 404, 'unknown message: 404');
  assert((await h.req(null, 'POST', `/api/mail/claim/${gr.body.id}`)).status === 401, 'claim without a session: 401');
  assert((await h.req(wen, 'GET', `/api/gm/mail/${bc.body.id}`)).status === 404, 'a broadcast is not a GM ticket: 404');

  // 12. an expired broadcast: 410, not listed
  const short = await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'one-day gift', coins: 20, days: 1 });
  const shortMsg = (await h.req(a, 'GET', `/api/mail/${short.body.id}`)).body.messages[0].id as number;
  h.clock.now += DAY + 1;
  const ex = await h.req(b, 'POST', `/api/mail/claim/${shortMsg}`);
  assert(ex.status === 410 && ex.body.error === 'expired', `expired broadcast: 410 expired (${JSON.stringify(ex)})`);
  assert(!(await h.req(b, 'GET', '/api/mail')).body.threads.some((t: any) => t.id === short.body.id), 'expired broadcast not listed');
  assert((await h.req(b, 'GET', `/api/mail/${short.body.id}`)).status === 404, 'expired broadcast: GET 404');
  assert((await me(h, b)).mail.claimable === 0, 'expired coins are not claimable');

  // 13. coins / days out of range → 400
  for (const coins of [501, -1, 1.5, '10']) {
    const r = await h.req(wen, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'x', coins });
    assert(r.status === 400 && r.body.error === 'coins', `GM reply coins ${JSON.stringify(coins)}: 400 coins`);
  }
  assert((await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'x', coins: 501 })).body.error === 'coins', 'broadcast coins 501: 400');
  for (const days of [0, 366]) assert((await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'x', days })).body.error === 'days', `broadcast days ${days}: 400`);
  assert((await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: '' })).body.error === 'text', 'broadcast without text: 400');
  noMismatch('after everything');

  // retention: a broadcast expired more than 90 days ago goes, its claims with it
  const live = bc.body.id as number;
  db.prepare('UPDATE mail_threads SET expires_at = ? WHERE id = ?').run(new Date(h.clock.now - 91 * DAY).toISOString(), live);
  new MailQueries(db).cleanup(h.clock.now);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE id = ?', live) === 0 && count(db, 'SELECT COUNT(*) n FROM mail_claims WHERE message_id = ?', msg.id) === 0, 'old broadcast and its claims gone');
  assert(count(db, 'SELECT COUNT(*) n FROM mail_threads WHERE id = ?', short.body.id) === 1, 'a broadcast expired yesterday stays');
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE kind = 'mail'") === 3, 'the ledger keeps its rows');
  noMismatch('after the cleanup');
  await h.close();
  db.close();
}

// ------------------------------------------------------------ SPEC-settings-page §3 10–12: gem attachments

async function testGems(): Promise<void> {
  const h = await harness();
  const db = h.db;
  const wen = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await guest(h);
  const gemRows = () => count(db, "SELECT COUNT(*) n FROM gem_ledger WHERE kind = 'mail'");

  // 10. a broadcast with 100 coins and 20 gems: each player claims both once
  const bc = await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'sorry about the outage', coins: 100, gems: 20 });
  assert(bc.status === 201, `broadcast with gems: 201 (${JSON.stringify(bc)})`);
  const msg = (await h.req(a, 'GET', `/api/mail/${bc.body.id}`)).body.messages[0];
  assert(msg.coins === 100 && msg.gems === 20, `the message carries both (${JSON.stringify(msg)})`);
  for (const [j, who] of [[a, 'a'], [b, 'b']] as const) {
    const c = await h.req(j, 'POST', `/api/mail/claim/${msg.id}`);
    assert(c.status === 200 && c.body.coins === 100 && c.body.gems === 20 && c.body.inventory.gems === 20, `${who} claims 100 coins + 20 gems (${JSON.stringify(c)})`);
    assert((await h.req(j, 'POST', `/api/mail/claim/${msg.id}`)).status === 409, `${who} claims twice: 409`);
  }
  assert(gemRows() === 2, "two gem_ledger rows of kind 'mail'");

  // 11. a GM reply with gems only: the ticket's player claims it, nobody else
  const ticket = (await send(h, a, 'please help')).body.id as number;
  const gr = await h.req(wen, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'here', gems: 5 });
  assert(gr.status === 201, 'GM reply with 5 gems: 201');
  assert((await me(h, a)).mail.claimable === 1 && (await me(h, b)).mail.claimable === 0, 'claimable counts a gems-only attachment, for the ticket player only');
  assert((await h.req(b, 'POST', `/api/mail/claim/${gr.body.id}`)).status === 404, "b claims a's gems: 404");
  const c = await h.req(a, 'POST', `/api/mail/claim/${gr.body.id}`);
  assert(c.status === 200 && c.body.coins === 0 && c.body.gems === 5 && c.body.inventory.gems === 25, `a claims 5 gems (${JSON.stringify(c.body)})`);
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE ref = ?", String(gr.body.id)) === 0, 'no coin ledger row for a gems-only claim');

  // 12. gems out of range → 400
  for (const gems of [101, -1, 1.5]) {
    assert((await h.req(wen, 'POST', '/api/gm/broadcast', { title: 'News', text: 'x', gems })).body.error === 'gems', `broadcast gems ${gems}: 400`);
    assert((await h.req(wen, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'x', gems })).body.error === 'gems', `reply gems ${gems}: 400`);
  }
  assert(coinMismatches(db).length === 0, `coin / gem invariants hold (${JSON.stringify(coinMismatches(db))})`);
  await h.close();
  db.close();
}

// ------------------------------------------------------------ SPEC-settings-page §3 13: mail written before 015 reads after it

async function testMigration015(): Promise<void> {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 14)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-11-01T00:00:00.000Z';
  const uid = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', ?, ?) RETURNING id").get(t0, t0) as any).id);
  const tid = Number((db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at) VALUES (?, 'bug', 'answered', ?, ?) RETURNING id").get(uid, t0, t0) as any).id);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at) VALUES (?, 'player', 'old question', ?)").run(tid, t0);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at, coins) VALUES (?, 'gm', 'old answer', ?, 30)").run(tid, t0);
  assert(migrate(db) === MIGRATIONS.filter((x) => x.version > 14).length, 'migrate applies 015');
  assert(count(db, 'SELECT COUNT(*) n FROM mail_messages WHERE thread_id = ? AND gems = 0', tid) === 2, 'old messages: gems 0');
  assert(count(db, 'SELECT gems n FROM users WHERE id = ?', uid) === 0, 'old users: gems 0');
  assert(new MailQueries(db).claimable(uid, t0) === 1, 'claimable unchanged: the old coin attachment only');
  assert(coinMismatches(db).length === 0, 'invariants hold after 015');
  db.close();
}

// ------------------------------------------------------------ 14. data written under 008 reads after 009

async function testMigration009(): Promise<void> {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 8)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-11-01T00:00:00.000Z';
  const uid = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at, coins) VALUES ('guest', ?, ?, 24) RETURNING id").get(t0, t0) as any).id);
  db.prepare("INSERT INTO coin_ledger (user_id, delta, kind, ref, at) VALUES (?, 24, 'buy', 'old', ?)").run(uid, t0);
  const tid = Number((db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at) VALUES (?, 'bug', 'answered', ?, ?) RETURNING id").get(uid, t0, t0) as any).id);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at, version, user_agent, ip_hash) VALUES (?, 'player', 'old question', ?, '2.30.0', 'ua', 'abcd')").run(tid, t0);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at) VALUES (?, 'gm', 'old answer', ?)").run(tid, t0);

  assert(migrate(db) === MIGRATIONS.filter((x) => x.version > 8).length, 'migrate applies 009 and everything after it');
  assert(Number((db.prepare('PRAGMA foreign_keys').get() as any).foreign_keys) === 1, 'foreign keys back on after the rebuild');
  assert(db.prepare('PRAGMA foreign_key_check').all().length === 0, 'no foreign key violations');
  for (const i of ['mail_threads_user', 'mail_threads_status', 'mail_threads_kind', 'mail_messages_thread', 'coin_ledger_user']) {
    assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'index' AND name = ?", i) === 1, `index ${i} rebuilt`);
  }
  assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE '%\\_new' ESCAPE '\\'") === 0, 'no *_new tables left');
  const old = db.prepare('SELECT * FROM mail_threads WHERE id = ?').get(tid) as any;
  assert(old.kind === 'ticket' && old.expires_at === null && old.user_id === uid && old.status === 'answered', `old thread kept as a ticket (${JSON.stringify(old)})`);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_messages WHERE thread_id = ? AND coins = 0', tid) === 2, 'old messages kept, coins 0');
  assert(count(db, "SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ? AND kind = 'buy' AND delta = 24", uid) === 1, 'coin_ledger rows kept');
  db.prepare("INSERT INTO coin_ledger (user_id, delta, kind, ref, at) VALUES (?, 0, 'mail', 'x', ?)").run(uid, t0);
  let bad = false;
  try {
    db.prepare("INSERT INTO coin_ledger (user_id, delta, kind, ref, at) VALUES (?, 0, 'bogus', 'x', ?)").run(uid, t0);
  } catch {
    bad = true;
  }
  assert(bad, "coin_ledger kind CHECK: 'mail' accepted, others refused");

  // GET works on the migrated rows
  const h = await harness({ db });
  const s = new Sessions(db, 30).create(uid, null, null, null, h.clock.now);
  const j = new Jar();
  j.cookies.set('tw_session', s.token);
  const l = (await h.req(j, 'GET', '/api/mail')).body;
  assert(l.unread === 1 && l.threads.length === 1 && l.threads[0].id === tid && l.threads[0].kind === 'ticket' && l.threads[0].preview === 'old question', `old thread listed (${JSON.stringify(l)})`);
  const v = (await h.req(j, 'GET', `/api/mail/${tid}`)).body;
  assert(v.messages.length === 2 && v.messages[1].text === 'old answer' && v.messages[1].coins === 0, 'old thread readable');
  assert((await me(h, j)).mail.unread === 0, 'read marks work on old rows');
  // The messages' FK follows the rebuilt thread table (cascade still works).
  db.prepare('DELETE FROM mail_threads WHERE id = ?').run(tid);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_messages') === 0, 'deleting a thread still cascades to its messages');
  await h.close();
  db.close();
}

const log = console.log;
const logError = console.error;
// Room / server logs would drown the test report.
before(() => {
  console.log = () => {};
});
after(() => {
  console.log = log;
  console.error = logError;
});
test('mail: flow', testFlow);
test('mail: guests only receive', testGuest);
test('mail: daily caps and the rate limit', testLimits);
test('mail: retention', testRetention);
test('mail: system mail and coin attachments', testCoins);
test('mail: data written under 008 reads after 009', testMigration009);
test('mail: gem attachments', testGems);
test('mail: mail written before 015 reads after it', testMigration015);
