/**
 * docs/SPEC-pve-entrance.md §4.1 1 and §1.2 (appendix decision 13): `/api/me`'s `dungeon` — docs/SPEC-pve-launch.md §1:
 * whenever the server has its account database, wired as index.ts does (`openPlayerDungeons` on the match sink); without one
 * (MATCH_DB=0) there are no accounts and no dungeon
 * (docs/SPEC-no-newcomer-gates.md §1.4: a brand-new account too); every stage with data; the live run's stage. Through the real account API and /ws with a
 * guest session (the real cookie path). In-memory database, loopback only. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { NEWCOMER_MATCHES, STAGES, TICK_MS, type S2C } from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { openPlayerDungeons } from '../../src/db/dungeon.js';
import { SqliteSink } from '../../src/db/store.js';
import { loadAuthConfig, type AuthConfig } from '../../src/auth/config.js';
import { createAuth, type Auth } from '../../src/auth/routes.js';
import { DEFAULT_LIMITS } from '../../src/auth/ratelimit.js';
import { Grimoire } from '../../src/dungeon/grimoire.js';
import { Matchmaker } from '../../src/Matchmaker.js';
import { attachWebSocket } from '../../src/ws.js';
import { Jar } from '../support/mail.js';
import { words } from '../support/duel.js';
import { quickStage } from './entrance-support.js';

/** The server as index.ts wires it: `database` false is MATCH_DB=0 (no match sink → no accounts, no run directory). */
async function harness(database: boolean) {
  const sink = database ? new SqliteSink(openDb(':memory:'), { quiet: true }) : null;
  const db = sink?.db ?? null;
  const clock = { now: Date.UTC(2026, 10, 26, 12) };
  const book = new Grimoire(words);
  const runs = openPlayerDungeons(sink, words, book, { clock: () => clock.now, realtime: false, stages: { 'woods-1': quickStage(1) } }, { quiet: true });
  let auth!: Auth;
  const server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  auth = createAuth(db, { config, now: () => clock.now, timers: false, limits: { ...DEFAULT_LIMITS, auth: 10_000, handle: 10_000, api: 10_000 }, dungeon: runs ? { live: (id) => runs.liveStage(id), book } : undefined });
  const mm = new Matchmaker(words, { realtime: false });
  const wss = attachWebSocket(server, mm, auth, undefined, { total: 0, perIp: 0 }, () => {}, { dungeons: runs });
  const req = async (jar: Jar, method: string, path: string) => {
    const res = await fetch(base + path, { method, headers: { origin: base, ...(jar.cookies.size ? { cookie: jar.header() } : {}) } });
    jar.store(res);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const guest = async () => {
    const j = new Jar();
    assert.equal((await req(j, 'POST', '/api/auth/guest')).status, 200);
    return j;
  };
  const socket = async (jar: Jar) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { ...(jar.cookies.size ? { cookie: jar.header() } : {}), origin: base } });
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    let n = 0;
    const sync = async () => {
      const k = ++n;
      ws.send(JSON.stringify({ t: 'ping', n: k }));
      for (let i = 0; i < 300 && !got.some((m) => m.t === 'pong' && m.n === k); i++) await new Promise((r) => setTimeout(r, 10));
    };
    return { ws, got, sync, send: (m: unknown) => ws.send(JSON.stringify(m)) };
  };
  const close = async () => {
    wss.close();
    runs?.closeAll();
    mm.closeAll();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { db, clock, runs, book, req, guest, socket, close };
}

test('docs/SPEC-pve-launch.md §1: no database — no run directory, no accounts, `enter` answers dungeon_off; with one (no environment variable) — a brand-new account has `dungeon`, every stage, the live stage', async () => {
  const off = await harness(false);
  try {
    assert.equal(off.runs, null, 'no database: no run directory');
    assert.equal((await off.req(new Jar(), 'POST', '/api/auth/guest')).status, 404, 'no accounts');
    assert.equal((await off.req(new Jar(), 'GET', '/api/me')).status, 404);
    const s = await off.socket(new Jar());
    s.send({ t: 'dungeon', op: 'enter', stage: 'woods-1', weapon: 'wand' });
    s.send({ t: 'dungeon', op: 'abandon' });
    await s.sync();
    assert.deepEqual(s.got.filter((m) => m.t === 'error').map((m) => (m as Extract<S2C, { t: 'error' }>).code), ['dungeon_off', 'dungeon_off']);
    s.ws.close();
  } finally {
    await off.close();
  }
  const h = await harness(true);
  try {
    assert.ok(h.runs, 'a database: the run directory, with no environment variable asked');
    // docs/SPEC-no-newcomer-gates.md §3 2: a brand-new account (no match played) is still a newcomer for matchmaking,
    // and has the dungeon all the same
    const g = await h.guest();
    const me1 = (await h.req(g, 'GET', '/api/me')).body;
    assert.equal(me1.newcomerLeft, NEWCOMER_MATCHES);
    assert.deepEqual(
      me1.dungeon,
      {
        stages: Object.fromEntries(Object.keys(STAGES).map((id) => [id, { clearedAt: null, clears: 0, bestMs: null }])),
        live: null,
        grimoire: { known: 0, total: h.book.total, points: 0, full: 0 },
        flawless: [],
      },
      'every stage with data, none cleared, nothing live, an empty grimoire, no flawless clear (docs/SPEC-pve-flawless.md §3)',
    );
    // §3 3: the guest's own session on /ws enters at once (no newcomer refusal): live
    const s = await h.socket(g);
    s.send({ t: 'dungeon', op: 'enter', stage: 'woods-1', weapon: 'wand' });
    await s.sync();
    assert.ok(s.got.some((m) => m.t === 'dgWelcome' && m.run?.resumed === false), 'entered with a real guest session');
    assert.deepEqual(s.got.filter((m) => m.t === 'error'), [], 'no refusal');
    assert.equal((await h.req(g, 'GET', '/api/me')).body.dungeon.live, 'woods-1');
    // cleared: the progress shows, live is null again
    const run = h.runs!.liveOf(me1.user.id)!;
    for (let i = 0; i < 2400 && run.live; i++) {
      h.clock.now += TICK_MS;
      const m = run.room.monsters.find((x) => x.name);
      if (run.room.phase === 'inscription') run.submit(run.room.stage.inscription[run.room.inscribed]);
      else if (m && run.room.phase === 'playing') run.submit(m.name);
      h.runs!.tick(h.clock.now);
    }
    await s.sync();
    const end = s.got.find((m) => m.t === 'dgEnd') as Extract<S2C, { t: 'dgEnd' }>;
    assert.equal(end.result, 'cleared');
    const me2 = (await h.req(g, 'GET', '/api/me')).body;
    assert.equal(me2.dungeon.live, null);
    assert.deepEqual(me2.dungeon.stages['woods-1'], { clearedAt: new Date(h.clock.now).toISOString(), clears: 1, bestMs: end.ms });
    assert.equal(me2.progression.xp, 300, 'the first clear’s XP is on the account');
    // docs/SPEC-pve-flawless.md §2, §3: the quick player loses no HP — a first flawless clear, its 50 coins with the run's, the stage in `flawless`
    assert.equal(end.flawless, true);
    assert.equal(me2.inventory.coins, 150, 'and its coins (the first clear’s 100 and the first flawless clear’s 50)');
    assert.deepEqual(me2.dungeon.flawless, ['woods-1']);
    s.ws.close();
  } finally {
    await h.close();
  }
});

test('docs/SPEC-pve-open-entry-art.md §1: /api/auth/providers says `dungeon: true` whenever the server has its account database (docs/SPEC-pve-launch.md §1; no session needed)', async () => {
  const off = await harness(false);
  try {
    const r = await off.req(new Jar(), 'GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { enabled: false, providers: [] }, 'no database: no dungeon field');
  } finally {
    await off.close();
  }
  const h = await harness(true);
  try {
    const jar = new Jar();
    const r = await h.req(jar, 'GET', '/api/auth/providers');
    assert.deepEqual(r.body, { enabled: true, providers: [], dungeon: true });
    assert.equal(jar.cookies.size, 0, 'reading it makes no session');
    // the visitor's first request after it: a guest account, whose body already carries `dungeon` (the lobby goes on from this)
    const g = await h.req(jar, 'POST', '/api/auth/guest');
    assert.equal(g.body.user.kind, 'guest');
    assert.ok(g.body.dungeon, 'the new guest has the dungeon at once');
  } finally {
    await h.close();
  }
});
