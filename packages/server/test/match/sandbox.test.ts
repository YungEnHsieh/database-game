/** docs/SPEC-demo-sandbox.md §3.2: /demo's sandbox room — the real Room on a clock that can stop, no DB. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { RAGE_MAX, RESPAWN_MS, TICK_MS, WEAPONS, scaledDamage, shotArriveMs, type S2C, type Shot, type WeaponId } from '@typewizard/shared';
import { Matchmaker } from '../../src/Matchmaker.js';
import { Sandbox } from '../../src/Sandbox.js';
import { attachWebSocket } from '../../src/ws.js';
import type { MatchSink } from '../../src/db/sink.js';
import { words } from '../support/duel.js';
import { checkInvariants } from '../support/invariants.js';

type Msg<T extends S2C['t']> = Extract<S2C, { t: T }>;

/** A sandbox on a fake real-time clock, started straight into play (wand against wand unless told). */
function sandbox(me: WeaponId = 'wand', bot: WeaponId = 'wand') {
  const real = { now: 7_000_000 };
  const log: { at: number; msg: S2C }[] = [];
  const sb = new Sandbox({ send: (msg) => log.push({ at: real.now, msg }) }, words, { realNow: () => real.now, realtime: false });
  const send = (m: Record<string, unknown>) => sb.handle(m);
  send({ op: 'start', me, bot });
  const room = sb.room!;
  assert(room && room.phase === 'playing', 'start without countdown → playing at once');
  const meId = log.find((l): l is { at: number; msg: Msg<'welcome'> } => l.msg.t === 'welcome')!.msg.selfId;
  const botId = room.players().find((p) => p.id !== meId)!.id;
  const A = () => room.getPlayer(meId)!;
  const B = () => room.getPlayer(botId)!;
  const step = (ms: number) => {
    const end = real.now + ms;
    while (real.now < end) {
      real.now += TICK_MS;
      sb.tick();
      if (!room.closed) checkInvariants(room, sb.clock());
    }
  };
  const all = <T extends S2C['t']>(t: T, from = 0) => log.slice(from).filter((l) => l.msg.t === t).map((l) => l.msg as Msg<T>);
  const land = () => {
    for (let i = 0; i < 400 && room.shots.length; i++) step(TICK_MS);
    assert.equal(room.shots.length, 0, 'every shot landed');
  };
  const isl = (pid: string) => room.islandById(room.getPlayer(pid)!.islandId)!;
  return { real, log, sb, room, send, meId, botId, A, B, step, all, land, isl };
}

test('sandbox: off without SANDBOX=1; on, it never touches the sink, the matchmaker or the rooms', async () => {
  const writes: unknown[] = [];
  const sink: MatchSink = { write: (m) => (writes.push(m), null) };
  const mm = new Matchmaker(words, { realtime: false, sink });
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie: () => null, wsOriginOk: () => true });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const was = process.env.SANDBOX;
  try {
    const ws = new WebSocket(url);
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
      assert(cond(), what);
    };
    delete process.env.SANDBOX;
    ws.send(JSON.stringify({ t: 'sandbox', op: 'start', me: 'wand', bot: 'fire' }));
    await until(() => got.some((m) => m.t === 'error' && m.code === 'sandbox_off'), 'no SANDBOX → error sandbox_off');
    ws.send(JSON.stringify({ t: 'ping', n: 1 }));
    await until(() => got.some((m) => m.t === 'pong'), 'pong after the refused start');
    assert(!got.some((m) => m.t === 'welcome' || m.t === 'sandbox'), 'no SANDBOX: no room, no sandbox state');
    process.env.SANDBOX = '1';
    ws.send(JSON.stringify({ t: 'sandbox', op: 'start', me: 'wand', bot: 'fire' }));
    await until(() => got.some((m) => m.t === 'welcome') && got.some((m) => m.t === 'sandbox'), 'SANDBOX=1 → sandbox state + welcome');
    const selfId = got.find((m): m is Msg<'welcome'> => m.t === 'welcome')!.selfId;
    ws.send(JSON.stringify({ t: 'sandbox', op: 'end', winner: 'me' }));
    await until(() => got.some((m) => m.t === 'end'), 'end winner me → end');
    const end = got.find((m): m is Msg<'end'> => m.t === 'end')!;
    assert.equal(end.ranking[0]!.pid, selfId, 'I am ranked first');
    assert.equal(end.award, undefined, 'no award');
    assert.equal(writes.length, 0, 'the sink was never called');
    assert.equal(mm.roomCount, 0, 'the matchmaker has no room');
    assert.equal(mm.queueLength('duel'), 0, 'nobody queued');
    ws.close();
  } finally {
    if (was === undefined) delete process.env.SANDBOX;
    else process.env.SANDBOX = was;
    wss.close();
    server.close();
  }
});

test('sandbox: hp 0 kills (cause dev), the dead respawn after RESPAWN_MS, the room plays on', () => {
  const { send, all, step, B, botId, room, sb } = sandbox();
  send({ op: 'set', who: 'bot', hp: 0 });
  const death = all('death').at(-1);
  assert(death && death.pid === botId && death.cause === 'dev' && death.killerId === null, 'set hp 0 → death (dev, no killer)');
  assert.equal(death.respawnAt, sb.clock() + RESPAWN_MS);
  assert(!B().alive && room.phase === 'playing', 'still playing (no duel KO)');
  step(RESPAWN_MS - 2 * TICK_MS);
  assert(!all('respawn').length, 'not before RESPAWN_MS');
  step(3 * TICK_MS);
  assert(all('respawn').some((m) => m.pid === botId) && B().alive && B().hp === B().hpMax, 'respawned with full hp');
  assert.equal(room.phase, 'playing');
  // invalid messages are ignored whole
  send({ op: 'set', who: 'bot', hp: 'x' });
  send({ op: 'set', who: 'nobody', hp: 0 });
  send({ op: 'set', who: 'bot', hp: 0, weapon: 'sword' });
  assert(B().alive, 'malformed sets did nothing');
});

test("sandbox: the bot's shot is the shot a player typing that name makes; stunned, nothing", () => {
  const { send, all, land, A, B, meId, botId, room, isl, step, sb } = sandbox('wand', 'wand');
  // me → the bot's island, then the bot → mine: same weapon and distance, same shot
  const before = all('shot').length;
  room.handleSubmit(meId, isl(botId).name, 0, sb.clock());
  land();
  send({ op: 'bot', act: 'shot' });
  const [mine, its] = all('shot').slice(before).map((m) => m.shot) as [Shot, Shot];
  assert.equal(its.pid, botId);
  assert.equal(its.weapon, 'wand');
  assert.equal(its.dmg, mine.dmg);
  assert.equal(its.dmg, scaledDamage(WEAPONS.wand.power, B().attack));
  assert.equal(its.arriveAt - its.launchAt, mine.arriveAt - mine.launchAt);
  assert.equal(its.arriveAt - its.launchAt, shotArriveMs(room.islandById(its.from)!, room.islandById(its.to)!, WEAPONS.wand));
  const hp = A().hp;
  land();
  assert.equal(A().hp, hp - its.dmg, 'it lands for its damage');
  // `caps`: rage full, my island's name in capitals typed and not sent; again: taken back
  const shots = all('shot').length;
  send({ op: 'bot', act: 'caps' });
  assert.equal(B().input, isl(meId).name.toUpperCase());
  assert.equal(B().rage, RAGE_MAX);
  send({ op: 'bot', act: 'caps' });
  assert.equal(B().input, '');
  assert.equal(all('shot').length, shots, 'nothing was cast');
  // my thunder ultimate stuns the bot; its shot meanwhile is ignored like any submit while stunned
  send({ op: 'set', who: 'me', weapon: 'thunder', rage: RAGE_MAX });
  room.handleSubmit(meId, isl(botId).name.toUpperCase(), 0, sb.clock());
  land();
  assert(B().stunnedUntil > sb.clock(), 'the bot is stunned');
  const n = all('shot').length;
  send({ op: 'bot', act: 'shot' });
  assert.equal(all('shot').length, n, 'no shot while stunned');
  step(WEAPONS.thunder.ult.stunMs! + TICK_MS);
  send({ op: 'bot', act: 'shot' });
  assert.equal(all('shot').length, n + 1, 'after the stun it shoots');
});

test('sandbox: bot ult from zero rage, rage 0 after; selfUlt / shield / teleport go through the rules', () => {
  const { send, all, B, botId, step, isl, room } = sandbox('wand', 'fire');
  assert.equal(B().rage, 0);
  send({ op: 'bot', act: 'ult' });
  const ult = all('shot').at(-1)!.shot;
  assert(ult.ult && ult.pid === botId, 'the ultimate flew');
  assert.equal(B().rage, 0, 'rage spent');
  send({ op: 'bot', act: 'selfUlt' });
  assert(all('action').some((a) => a.kind === 'ult' && a.pid === botId), 'self-cast ultimate');
  send({ op: 'bot', act: 'shield' });
  assert(all('action').some((a) => a.kind === 'shield' && a.pid === botId), 'shield');
  const from = isl(botId).id;
  send({ op: 'bot', act: 'teleport' });
  assert(all('action').some((a) => a.kind === 'teleportBegin' && a.pid === botId), 'teleport');
  step(1000);
  assert.notEqual(B().islandId, from, 'landed elsewhere');
  assert.equal(room.phase, 'playing');
});

test('sandbox: pause stops the room clock; resume lands the shot after its remaining flight', () => {
  const { send, all, real, sb, step, room, log } = sandbox('wand', 'wand');
  send({ op: 'bot', act: 'shot' });
  const shot = all('shot').at(-1)!.shot;
  step(100);
  const results = all('shotResult').length;
  send({ op: 'pause' });
  const frozen = sb.clock();
  const st = all('sandbox').at(-1)!;
  assert(st.paused && st.frozenAt === frozen, 'paused state sent');
  const pausedAtReal = real.now;
  step(5000);
  assert.equal(sb.clock(), frozen, 'the clock stood still');
  assert.equal(room.shots.length, 1, 'the shot is still in flight');
  assert.equal(all('shotResult').length, results, 'nothing landed');
  const mark = log.length;
  send({ op: 'god', on: true }); // any op while paused: its snapshot carries the stopped time
  const snap = all('snapshot', mark).at(-1)!;
  assert.equal(snap.state.now, frozen, "the snapshot's time did not move");
  send({ op: 'resume' });
  const st2 = all('sandbox').at(-1)!;
  assert(!st2.paused && st2.pausedTotal === real.now - frozen, 'resume: pausedTotal grew by the pause');
  assert.equal(sb.clock(), frozen, 'resumes from the stopped instant');
  for (let i = 0; i < 200 && all('shotResult').length === results; i++) step(TICK_MS);
  const landedAt = log.findLast((l) => l.msg.t === 'shotResult')!.at;
  const remaining = shot.arriveAt - frozen;
  assert(landedAt >= pausedAtReal + 5000 + remaining && landedAt <= pausedAtReal + 5000 + remaining + TICK_MS, `landed after its remaining ${remaining} ms`);
});

test('sandbox: god survives 20 hits each way; set hp 0 still kills', () => {
  const { send, A, B, meId, botId, room, isl, land, all, sb } = sandbox('wand', 'wand');
  send({ op: 'god', on: true });
  assert(all('sandbox').at(-1)!.god, 'god on');
  for (let i = 0; i < 20; i++) {
    send({ op: 'bot', act: 'shot' });
    room.handleSubmit(meId, isl(botId).name, 0, sb.clock());
    land();
  }
  const hits = all('shotResult').filter((r) => r.result === 'hit');
  assert.equal(hits.length, 40, '40 hits');
  assert(A().alive && B().alive && A().hp === A().hpMax && B().hp === B().hpMax, 'both alive at full hp');
  send({ op: 'set', who: 'me', hp: 0 });
  assert(!A().alive, 'hp 0 kills even in god mode');
});

test('sandbox: end winner me → end, me first; set scenes: frost stacks, shield cooldown, weapon swap', () => {
  const s = sandbox('wand', 'frost');
  s.send({ op: 'set', who: 'me', frostStacks: 2 });
  assert.equal(s.A().frostStacks, 2);
  s.send({ op: 'bot', act: 'shot' });
  s.land();
  assert(s.A().frozenUntil > s.sb.clock(), 'two stacks + one frost bolt → frozen');
  s.send({ op: 'set', who: 'me', shieldCdMs: 500 });
  assert.equal(s.A().shieldCdUntil, s.sb.clock() + 500);
  s.send({ op: 'set', who: 'bot', weapon: 'vine' });
  assert.equal(s.B().weapon, 'vine');
  s.step(TICK_MS);
  assert(s.B().rooted, 'a vine bot standing still roots');
  s.send({ op: 'end', winner: 'me' });
  const end = s.all('end').at(-1)!;
  assert.equal(end.ranking[0]!.pid, s.meId, 'me first');
  assert.equal(s.room.phase, 'ended');
  s.send({ op: 'start', me: 'fire', bot: 'thunder', countdown: true });
  assert(s.room.closed && s.sb.room && s.sb.room !== s.room, 'start again → the old room closed, a new one');
  assert.equal(s.sb.room.phase, 'countdown', 'countdown: true waits for the real countdown');
  s.sb.close();
});
