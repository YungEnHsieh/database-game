/** docs/SPEC-pve-m1-slice.md §6.1 10–11: the `dungeon` message on /ws, and the match code left alone. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import type { S2C } from '@typewizard/shared';
import { Matchmaker } from '../../src/Matchmaker.js';
import { attachWebSocket } from '../../src/ws.js';
import type { MatchSink } from '../../src/db/sink.js';
import { words } from '../support/duel.js';

/** A /ws server on a loopback port with fresh state; DUNGEON / SANDBOX as given for the test. */
async function server(env: { DUNGEON?: string; SANDBOX?: string }) {
  const writes: unknown[] = [];
  const sink: MatchSink = { write: (m) => (writes.push(m), null) };
  const mm = new Matchmaker(words, { realtime: false, sink });
  const http = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(http, mm, { resolveCookie: () => null, wsOriginOk: () => true });
  const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}/ws`;
  const was = { DUNGEON: process.env.DUNGEON, SANDBOX: process.env.SANDBOX };
  for (const k of ['DUNGEON', 'SANDBOX'] as const) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  const sockets: WebSocket[] = [];
  const connect = async () => {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
      assert(cond(), what);
    };
    /** A round trip: everything sent before it has been handled. */
    let n = 0;
    const sync = async () => {
      const k = ++n;
      send({ t: 'ping', n: k });
      await until(() => got.some((m) => m.t === 'pong' && m.n === k), 'pong');
    };
    const index = (t: S2C['t']) => got.findIndex((m) => m.t === t);
    const after = (i: number, t: S2C['t']) => got.slice(i + 1).filter((m) => m.t === t).length;
    return { ws, got, send, until, sync, index, after };
  };
  const close = () => {
    for (const s of sockets) s.close();
    for (const k of ['DUNGEON', 'SANDBOX'] as const) {
      if (was[k] === undefined) delete process.env[k];
      else process.env[k] = was[k];
    }
    wss.close();
    http.close();
  };
  return { connect, close, mm, writes };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('§6.1 10: without DUNGEON=1 every dungeon message answers only error dungeon_off', async () => {
  const s = await server({ SANDBOX: '1' });
  try {
    const c = await s.connect();
    for (const op of ['start', 'leave', 'set']) c.send({ t: 'dungeon', op, stage: 'woods-1', weapon: 'wand', hp: 1 });
    await c.sync();
    const offs = c.got.filter((m) => m.t === 'error' && m.code === 'dungeon_off');
    assert.equal(offs.length, 3, 'one error per message');
    assert(!c.got.some((m) => m.t.startsWith('dg')), 'no run');
  } finally {
    s.close();
  }
});

test('§6.1 10: a start opens a run (dgWelcome first); a bad stage or weapon is ignored; input / submit reach it; set is silent', async () => {
  const s = await server({ DUNGEON: '1' });
  try {
    const c = await s.connect();
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-9', weapon: 'wand' });
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'sword' });
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-1' });
    c.send({ t: 'dungeon', op: 'start', stage: '__proto__', weapon: 'wand' });
    await c.sync();
    assert.equal(c.got.filter((m) => m.t !== 'pong').length, 0, 'ignored, no answer');
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'fire' });
    await c.until(() => c.got.some((m) => m.t === 'dgWelcome'), 'dgWelcome');
    const welcome = c.got.find((m): m is Extract<S2C, { t: 'dgWelcome' }> => m.t === 'dgWelcome')!;
    assert.equal(c.got.filter((m) => m.t !== 'pong')[0], welcome, 'the first message after start');
    assert.equal(welcome.state.phase, 'countdown');
    assert.equal(welcome.state.wizard.weapon, 'fire');
    assert.equal(welcome.state.wizard.level, 1, 'no session: level 1');
    assert.equal(welcome.state.wave, -1);
    await c.until(() => c.got.some((m) => m.t === 'dgTick'), 'dgTick');
    // set: no answer of its own; the next dgTick carries it
    c.send({ t: 'dungeon', op: 'set', hp: 777, rage: 30 });
    c.send({ t: 'dungeon', op: 'set', hp: 'x' });
    await c.sync();
    const mark = c.got.length;
    await c.until(() => c.got.slice(mark).some((m) => m.t === 'dgTick'), 'a dgTick after the set');
    const tk = c.got.slice(mark).find((m): m is Extract<S2C, { t: 'dgTick' }> => m.t === 'dgTick')!;
    assert.deepEqual([tk.hp, tk.rage], [777, 30]);
    // play: my input and submit go to the run (a typo answers dgMiss)
    await c.until(() => c.got.some((m) => m.t === 'dgPhase'), 'playing');
    c.send({ t: 'input', text: 'qqq', cts: 1 });
    c.send({ t: 'submit', text: 'qqqzzzz', cts: 1 });
    await c.until(() => c.got.some((m) => m.t === 'dgMiss'), 'dgMiss');
    assert.equal(s.writes.length, 0, 'nothing written');
    assert.equal(s.mm.roomCount, 0);
    assert.equal(s.mm.queueLength('duel'), 0);
  } finally {
    s.close();
  }
});

test('§6.1 10: opening a run closes the sandbox and the other way round; its own leave, join, createRoom and joinRoom close the run', async () => {
  const s = await server({ DUNGEON: '1', SANDBOX: '1' });
  try {
    const c = await s.connect();
    // sandbox, then a run: the sandbox room stops (no more match ticks or snapshots after dgWelcome)
    c.send({ t: 'sandbox', op: 'start', me: 'wand', bot: 'wand' });
    await c.until(() => c.got.some((m) => m.t === 'welcome'), 'sandbox welcome');
    await c.until(() => c.got.some((m) => m.t === 'tick'), 'sandbox ticks');
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'wand' });
    await c.until(() => c.got.some((m) => m.t === 'dgWelcome'), 'dgWelcome');
    await sleep(600);
    const dw = c.index('dgWelcome');
    assert.equal(c.after(dw, 'tick') + c.after(dw, 'snapshot'), 0, 'the sandbox is closed');
    assert(c.after(dw, 'dgTick') > 0, 'the run ticks');
    // no match: input / submit go to the run, not the sandbox
    c.send({ t: 'submit', text: 'qqqzzzz', cts: 1 });
    await sleep(3200);
    c.send({ t: 'submit', text: 'qqqzzzz', cts: 1 });
    await c.until(() => c.got.some((m) => m.t === 'dgMiss'), 'the run took it');
    assert(!c.got.slice(dw).some((m) => m.t === 'miss'), 'the sandbox did not');
    // a sandbox start closes the run
    c.send({ t: 'sandbox', op: 'start', me: 'wand', bot: 'wand' });
    await c.until(() => c.got.filter((m) => m.t === 'welcome').length === 2, 'the second sandbox welcome');
    await sleep(400);
    const sw = c.got.lastIndexOf(c.got.filter((m) => m.t === 'welcome')[1]!);
    assert.equal(c.after(sw, 'dgTick'), 0, 'the run is closed');
    // a run again, then join (or a room, or its own leave): the run closes
    for (const close of [{ t: 'join', mode: 'duel', weapon: 'wand' }, { t: 'dungeon', op: 'leave' }, { t: 'createRoom', settings: {} }, { t: 'joinRoom', code: 'ZZZZZ' }]) {
      c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'wand' });
      const before = c.got.filter((m) => m.t === 'dgWelcome').length;
      await c.until(() => c.got.filter((m) => m.t === 'dgWelcome').length > before, 'dgWelcome');
      await c.until(() => c.after(c.got.lastIndexOf(c.got.filter((m) => m.t === 'dgWelcome').at(-1)!), 'dgTick') > 0, 'it ticks');
      c.send(close);
      await c.sync();
      const mark = c.got.length;
      await sleep(350);
      assert.equal(c.got.slice(mark).filter((m) => m.t === 'dgTick').length, 0, `${close.t}${'op' in close ? ' ' + close.op : ''} closes the run`);
      c.send({ t: 'leave' });
      c.send({ t: 'leaveRoom' });
      await c.sync();
    }
    // closing the socket closes the run (nothing left ticking: the process exits normally after the test)
    c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'wand' });
    await c.until(() => c.got.filter((m) => m.t === 'dgWelcome').length === 6, 'dgWelcome');
    c.ws.close();
    await sleep(100);
  } finally {
    s.close();
  }
});

test('§6.1 11: the dungeon code imports none of Room, combat, Bot or Matchmaker (and only NameQueue from islands)', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/dungeon');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert(files.includes('DungeonRoom.ts'));
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8');
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
    for (const i of imports) {
      assert(!/(^|\/)(Room|combat|Bot|Matchmaker|Rooms|Sandbox)\.js$/.test(i), `${f} imports ${i}`);
      assert(!/sqlite|\/db\//.test(i), `${f} imports ${i} (nothing is written)`);
    }
    if (imports.includes('../islands.js')) assert.match(src, /import \{ NameQueue \} from '\.\.\/islands\.js'/, `${f}: only NameQueue from islands`);
  }
  const room = readFileSync(join(dir, 'DungeonRoom.ts'), 'utf8');
  for (const banned of ['Date.now', 'Math.random', 'setInterval', 'setTimeout']) assert(!room.includes(banned), `DungeonRoom.ts uses ${banned}`);
});
