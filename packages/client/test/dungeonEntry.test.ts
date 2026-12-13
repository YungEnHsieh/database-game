/**
 * docs/SPEC-pve-open-entry-art.md §1: the 副本 card for a visitor with no session (/api/auth/providers' `dungeon`), and
 * START's walk to the chapter map (Account.enterDungeon: the guest account first, /api/me's `dungeon` read back, or stay).
 * `fetch`, `location` and `document` are small fakes; no server, no DB.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account } from '../src/account/model.js';
import { dungeonCardShown } from '../src/lobbyEntries.js';
import { initPlatform } from '../src/platform.js';

const g = globalThis as Record<string, unknown>;
g.location = { search: '', href: 'https://typewizard.games/', pathname: '/', hash: '' };
g.document = { addEventListener: () => {}, visibilityState: 'visible' };
initPlatform({ search: '', framed: false, storage: { get: () => null, set: () => {} }, replaceSearch: () => {} });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const guestMe = (dungeon: boolean) => ({ user: { id: 7, kind: 'guest', handle: 'Guest_0007' }, handleRequired: false, ...(dungeon ? { dungeon: { stages: {}, live: null } } : {}) });

/** A fake server: what /api/auth/providers says, how POST /api/auth/guest answers, what /api/me says once there is a session. */
function server(o: { providersDungeon: boolean; guest: 'ok' | 'bare' | 'fail'; meDungeon?: boolean }) {
  const calls: string[] = [];
  let session = false;
  g.fetch = async (path: string, init: { method?: string } = {}) => {
    calls.push(`${init.method} ${path}`);
    if (path === '/api/auth/providers') return json(200, { enabled: true, providers: [], ...(o.providersDungeon ? { dungeon: true } : {}) });
    if (path === '/api/auth/guest') {
      await new Promise((r) => setTimeout(r, 5));
      if (o.guest === 'fail') return json(500, { error: 'internal' });
      session = true;
      return json(200, guestMe(o.guest === 'ok'));
    }
    if (path === '/api/me') return session ? json(200, guestMe(o.meDungeon ?? o.guest === 'ok')) : json(401, { error: 'unauthorized' });
    return json(204, {});
  };
  return calls;
}

test('the 副本 card: a session goes by its own /api/me, a visitor without one by /api/auth/providers', () => {
  assert.equal(dungeonCardShown(null, true), true, 'no session, the server opens the dungeon');
  assert.equal(dungeonCardShown(null, false), false, 'no session, the flag is off');
  assert.equal(dungeonCardShown({ dungeon: { stages: {} } }, false), true, 'a session with `dungeon`');
  assert.equal(dungeonCardShown({}, true), false, 'a session without `dungeon`: /api/me decides, not providers');
});

test('init: `dungeon` from /api/auth/providers (absent → false)', async () => {
  server({ providersDungeon: true, guest: 'ok' });
  const on = new Account();
  await on.init();
  assert.equal(on.state.get().dungeon, true);
  assert.equal(on.me, null);
  server({ providersDungeon: false, guest: 'ok' });
  const off = new Account();
  await off.init();
  assert.equal(off.state.get().dungeon, false);
});

test('enterDungeon: no session → one guest account, the socket re-made, then true with `dungeon` on /api/me; two STARTs make one guest', async () => {
  const calls = server({ providersDungeon: true, guest: 'ok' });
  const a = new Account();
  let reconnects = 0;
  let meAtReconnect: unknown = null;
  a.onSessionChanged = async () => {
    reconnects++;
    meAtReconnect = a.me;
  };
  await a.init();
  const [x, y] = await Promise.all([a.enterDungeon(), a.enterDungeon()]);
  assert.deepEqual([x, y], [true, true]);
  assert.equal(calls.filter((c) => c === 'POST /api/auth/guest').length, 1, 'one guest');
  assert.equal(reconnects, 1, 'the session change was awaited once');
  assert.ok(meAtReconnect, 'the session was known before the socket was re-made');
  assert.equal(a.me?.user.kind, 'guest');
  assert.ok(a.me?.dungeon);
  assert.equal(a.state.get().notice, null, 'nothing to say');
  // and again with the session: straight through, no second guest
  assert.equal(await a.enterDungeon(), true);
  assert.equal(calls.filter((c) => c === 'POST /api/auth/guest').length, 1);
});

test('enterDungeon: the guest’s body has no `dungeon` → /api/me is read once more', async () => {
  const calls = server({ providersDungeon: true, guest: 'bare', meDungeon: true });
  const a = new Account();
  await a.init();
  assert.equal(await a.enterDungeon(), true);
  assert.equal(calls.filter((c) => c === 'GET /api/me').length, 2, 'init’s read and the one after the guest');
  assert.ok(a.me?.dungeon);
});

test('enterDungeon: the guest account cannot be made → false and an error notice (stay in the lobby)', async () => {
  server({ providersDungeon: true, guest: 'fail' });
  const a = new Account();
  await a.init();
  assert.equal(await a.enterDungeon(), false);
  assert.equal(a.me, null);
  assert.equal(a.state.get().notice?.error, true);
  // the next START tries again (nothing is stuck)
  server({ providersDungeon: true, guest: 'ok' });
  assert.equal(await a.enterDungeon(), true);
});

test('enterDungeon: a session whose /api/me has no `dungeon` (closed since) → false and an error notice', async () => {
  server({ providersDungeon: true, guest: 'bare', meDungeon: false });
  const a = new Account();
  await a.init();
  assert.equal(await a.enterDungeon(), false);
  assert.equal(a.me?.user.kind, 'guest');
  assert.equal(a.state.get().notice?.error, true);
});
