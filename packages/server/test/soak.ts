/**
 * docs/SPEC-deploy-safety.md §1.5: capacity soak against a RUNNING server, over the real protocol (never the production DB:
 * see docs/OPS.md 〈容量〉).
 *   npm run soak -- --url ws://127.0.0.1:8091/ws [--rooms 50] [--seconds 120] [--ramp 20]
 * Each connection opens a practice room (`createRoom` + `practice: true`: me + one server-side bot), types nothing, and
 * opens the next one when the match ends, until time is up. The bot types, shoots and the match is recorded as usual, so
 * ticks, combat and SQLite writes cost what they cost; human input does not (it is not sent). The bot runs at the room
 * maximum (ROOM_BOT_WPM, 100 WPM): about the shots of two ~50 WPM players, and a match short enough to end (an idle
 * player dies) — so more matches, and more DB writes, per minute than real play: on the safe side.
 * Server delay: the gap between two `tick` messages of a match minus TICK_SYNC_INTERVAL_MS, per connection.
 * No Origin header: the server lets an Origin-less connection through (docs/SPEC-ws-hardening.md), as it does `ws` clients.
 *
 * docs/SPEC-soak-duel.md: `--mode duel [--wpm-min 40] [--wpm-max 100]` — each room is two real connections in a private room
 * (host createRoom, guest joinRoom, guest roomReady, host startRoom; the same room again after every match), each driven by
 * a scripted typist: one `input` per letter and a `submit` per word (70% the opponent's island, 30% another one), no
 * dodging, shields or ultimates. Both modes print the client's own event-loop delay (an overloaded client skews the sync figures).
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { ROOM_BOT_WPM, TICK_SYNC_INTERVAL_MS, decode, encode, type C2S, type Island, type PlayerState, type S2C } from '@typewizard/shared';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    rooms: { type: 'string', default: '50' },
    seconds: { type: 'string', default: '120' },
    ramp: { type: 'string', default: '20' },
    mode: { type: 'string', default: 'practice' },
    'wpm-min': { type: 'string', default: '40' },
    'wpm-max': { type: 'string', default: '100' },
  },
});
const url = args.url;
const rooms = Number(args.rooms);
const seconds = Number(args.seconds);
const ramp = Number(args.ramp);
const mode = args.mode;
const wpmMin = Number(args['wpm-min']);
const wpmMax = Number(args['wpm-max']);
if (
  !url ||
  !/^wss?:\/\//.test(url) ||
  !(rooms >= 1) ||
  !(seconds > 0) ||
  !(ramp >= 0) ||
  (mode !== 'practice' && mode !== 'duel') ||
  !(wpmMin > 0) ||
  !(wpmMax >= wpmMin)
) {
  console.error('usage: npm run soak -- --url ws://host:port/ws [--rooms 50] [--seconds 120] [--ramp 20] [--mode practice|duel] [--wpm-min 40] [--wpm-max 100]');
  process.exit(2);
}
/** No server message for this long while connected → counted as a timeout, the connection is replaced. */
const STALL_MS = 15_000;
/** `room_rate_limited` (5 creates a minute per connection): try again after this. */
const RETRY_MS = 5_000;
/** docs/SPEC-soak-duel.md §1.3: the client's own event-loop delay is sampled every this many ms. */
const LOOP_RESOLUTION_MS = 10;

const stats = { started: 0, completed: 0, closedByServer: 0, sendErrors: 0, timeouts: 0, connectErrors: 0, inputs: 0, submits: 0, peakConns: 0 };
const closeCodes = new Map<number, number>();
const errorCodes = new Map<string, number>();
const gaps: number[] = [];
const sockets = new Set<WebSocket>();
let stopping = false;

function bump<K>(m: Map<K, number>, k: K): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

function open(): void {
  if (stopping) return;
  if (mode === 'duel') return openDuel();
  const ws = new WebSocket(url!, { handshakeTimeout: 10_000 });
  sockets.add(ws);
  let lastTick = 0;
  let lastMsg = Date.now();
  let failed = false;
  const send = (msg: C2S) => {
    if (ws.readyState !== WebSocket.OPEN) return void stats.sendErrors++;
    ws.send(encode(msg), (err) => err && stats.sendErrors++);
  };
  const create = () => send({ t: 'createRoom', nick: 'soak', weapon: 'wand', practice: true, settings: { botWpm: ROOM_BOT_WPM[1] } });
  const stall = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN || Date.now() - lastMsg < STALL_MS) return;
    stats.timeouts++;
    failed = true;
    ws.terminate();
  }, 1000);

  ws.on('open', create);
  ws.on('message', (data) => {
    const now = Date.now();
    lastMsg = now;
    const msg = decode<S2C>(data.toString());
    if (!msg) return;
    switch (msg.t) {
      case 'welcome':
        stats.started++;
        lastTick = 0;
        send({ t: 'ready' });
        break;
      case 'tick':
        if (lastTick) gaps.push(now - lastTick - TICK_SYNC_INTERVAL_MS);
        lastTick = now;
        break;
      case 'phase':
        lastTick = 0;
        break;
      case 'end':
        stats.completed++;
        lastTick = 0;
        if (!stopping) create();
        break;
      case 'error':
        bump(errorCodes, msg.code ?? '?');
        if (msg.code === 'room_rate_limited') setTimeout(() => !stopping && create(), RETRY_MS);
        break;
    }
  });
  ws.on('error', (err) => {
    if (ws.readyState !== WebSocket.OPEN && !failed) {
      failed = true;
      if (/timed out/i.test(err.message)) stats.timeouts++;
      else stats.connectErrors++;
    }
  });
  ws.on('close', (code) => {
    clearInterval(stall);
    sockets.delete(ws);
    if (stopping) return;
    if (!failed) {
      stats.closedByServer++;
      bump(closeCodes, code);
    }
    setTimeout(open, 1000); // keep `rooms` connections going
  });
}

// ---------------------------------------------------------------- duel mode (docs/SPEC-soak-duel.md)

/** One connection of a duel room: its socket, the match as it sees it, and its scripted typist. */
interface DuelConn {
  ws: WebSocket;
  /** Closed or given up by us (pair torn down, stall, failed handshake): not counted as closed by the server. */
  local: boolean;
  lastTick: number;
  lastMsg: number;
  selfId: string | null;
  phase: string;
  islands: Map<number, Island>;
  players: Map<string, PlayerState>;
  typist: ReturnType<typeof setTimeout> | null;
  /** The word being typed (the target island's name when picked), what is typed of it so far, and that island. */
  word: string;
  typed: string;
  targetId: number;
  /** ms per letter at this connection's speed, before the jitter. */
  letterMs: number;
}

/**
 * One duel room: a host and a guest connection. Private-room flow as the server runs it (Rooms.ts): createRoom → roomState
 * (code) → joinRoom → the guest's roomReady → canStart → startRoom → welcome on both → ready → countdown → playing → end →
 * RESULTS_MS later the match closes and a `waiting` roomState comes (ready reset) → roomReady / startRoom again.
 */
function openDuel(): void {
  let code: string | null = null;
  let torn = false;
  let startSent = false;
  let readySent = false;
  const pair: DuelConn[] = [];

  const send = (c: DuelConn, msg: C2S) => {
    if (c.ws.readyState !== WebSocket.OPEN) return void stats.sendErrors++;
    c.ws.send(encode(msg), (err) => err && stats.sendErrors++);
  };
  const create = () => send(host, { t: 'createRoom', nick: 'soak', weapon: 'wand', settings: { mode: 'duel', words: { kind: 'std' } } });
  const join = () => {
    if (code && guest.ws.readyState === WebSocket.OPEN) send(guest, { t: 'joinRoom', code, nick: 'soak', weapon: 'wand' });
  };
  /** Either connection gone: both go, and a new pair (a new room) takes their place. */
  const teardown = () => {
    if (torn) return;
    torn = true;
    for (const c of pair) {
      stopTyping(c);
      if (c.ws.readyState !== WebSocket.CLOSED) {
        c.local = true;
        c.ws.terminate();
      }
    }
    if (!stopping) setTimeout(open, 1000); // keep `rooms` rooms going
  };

  const stopTyping = (c: DuelConn) => {
    if (c.typist) clearTimeout(c.typist);
    c.typist = null;
    c.word = '';
    c.typed = '';
  };
  /** 70%: the opponent's island (a shot); else another island, neither mine nor theirs (a teleport). */
  const pick = (c: DuelConn) => {
    const mine = c.selfId ? c.players.get(c.selfId)?.islandId : undefined;
    const opp = [...c.players.values()].find((p) => p.id !== c.selfId)?.islandId;
    const others = [...c.islands.values()].filter((i) => i.id !== mine && i.id !== opp);
    const target = opp !== undefined && opp !== mine && Math.random() < 0.7 ? c.islands.get(opp) : others[Math.floor(Math.random() * others.length)];
    c.targetId = target?.id ?? -1;
    c.word = target?.name ?? '';
  };
  const step = (c: DuelConn) => {
    c.typist = null;
    if (stopping || c.phase !== 'playing' || c.ws.readyState !== WebSocket.OPEN) return;
    const schedule = (ms: number) => (c.typist = setTimeout(() => step(c), ms));
    // No word yet, or the target island was renamed under us: clear the buffer and pick again.
    if (!c.word || c.islands.get(c.targetId)?.name !== c.word) {
      if (c.typed) {
        c.typed = '';
        stats.inputs++;
        send(c, { t: 'input', text: '', cts: Date.now() });
      }
      pick(c);
      if (!c.word) return void schedule(500);
    }
    if (c.typed.length < c.word.length) {
      c.typed = c.word.slice(0, c.typed.length + 1);
      stats.inputs++;
      send(c, { t: 'input', text: c.typed, cts: Date.now() });
      schedule(c.letterMs * (0.7 + 0.6 * Math.random()));
    } else {
      stats.submits++;
      send(c, { t: 'submit', text: c.typed, cts: Date.now() });
      c.word = '';
      c.typed = '';
      schedule(200 + 400 * Math.random());
    }
  };

  const conn = (isHost: boolean): DuelConn => {
    const wpm = wpmMin + Math.random() * (wpmMax - wpmMin);
    const c: DuelConn = {
      ws: new WebSocket(url!, { handshakeTimeout: 10_000 }),
      local: false,
      lastTick: 0,
      lastMsg: Date.now(),
      selfId: null,
      phase: 'waiting',
      islands: new Map(),
      players: new Map(),
      typist: null,
      word: '',
      typed: '',
      targetId: -1,
      letterMs: 60_000 / (wpm * 5),
    };
    const ws = c.ws;
    sockets.add(ws);
    stats.peakConns = Math.max(stats.peakConns, sockets.size);
    const stall = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN || Date.now() - c.lastMsg < STALL_MS) return;
      stats.timeouts++;
      c.local = true;
      teardown();
    }, 1000);

    ws.on('open', () => (isHost ? create() : join()));
    ws.on('message', (data) => {
      const now = Date.now();
      c.lastMsg = now;
      const msg = decode<S2C>(data.toString());
      if (!msg) return;
      switch (msg.t) {
        case 'roomState': {
          const room = msg.room;
          if (isHost && !code) {
            code = room.code;
            join();
          }
          if (room.status === 'playing') {
            startSent = false;
            readySent = false;
            break;
          }
          if (isHost && room.canStart && !startSent) {
            startSent = true;
            send(c, { t: 'startRoom' });
          }
          const me = room.members.find((m) => m.id === room.youId);
          if (!isHost && me?.ready === false && !readySent) {
            readySent = true;
            send(c, { t: 'roomReady', ready: true });
          }
          break;
        }
        case 'welcome':
          if (isHost) stats.started++;
          stopTyping(c);
          c.lastTick = 0;
          c.selfId = msg.selfId;
          c.phase = msg.state.phase;
          c.islands = new Map(msg.state.islands.map((i) => [i.id, { ...i }]));
          c.players = new Map(msg.state.players.map((p) => [p.id, { ...p }]));
          send(c, { t: 'ready' });
          if (c.phase === 'playing') step(c);
          break;
        case 'tick':
          if (c.lastTick) gaps.push(now - c.lastTick - TICK_SYNC_INTERVAL_MS);
          c.lastTick = now;
          break;
        case 'phase':
          c.lastTick = 0;
          c.phase = msg.phase;
          if (msg.phase !== 'playing') stopTyping(c);
          else if (!c.typist) step(c);
          break;
        case 'rename': {
          const isl = c.islands.get(msg.islandId);
          if (isl) isl.name = msg.name;
          break;
        }
        case 'action': {
          const p = c.players.get(msg.pid);
          if (p && msg.kind === 'teleport') p.islandId = msg.to;
          break;
        }
        case 'respawn': {
          const p = c.players.get(msg.pid);
          if (p) p.islandId = msg.islandId;
          break;
        }
        case 'playerJoined':
          c.players.set(msg.player.id, { ...msg.player });
          break;
        case 'playerLeft':
          c.players.delete(msg.pid);
          break;
        case 'end':
          if (isHost) stats.completed++;
          c.lastTick = 0;
          c.phase = 'ended';
          stopTyping(c);
          break;
        case 'error':
          bump(errorCodes, msg.code ?? '?');
          if (isHost && msg.code === 'room_rate_limited') setTimeout(() => !stopping && !torn && !code && create(), RETRY_MS);
          break;
      }
    });
    ws.on('error', (err) => {
      if (ws.readyState !== WebSocket.OPEN && !c.local) {
        c.local = true;
        if (/timed out/i.test(err.message)) stats.timeouts++;
        else stats.connectErrors++;
      }
    });
    ws.on('close', (closeCode) => {
      clearInterval(stall);
      stopTyping(c);
      sockets.delete(ws);
      if (stopping) return;
      if (!c.local && !torn) {
        stats.closedByServer++;
        bump(closeCodes, closeCode);
      }
      teardown();
    });
    pair.push(c);
    return c;
  };

  const host = conn(true);
  const guest = conn(false);
}

function pct(sorted: number[], p: number): string {
  return sorted.length ? String(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]) : '-';
}

async function main(): Promise<void> {
  const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  loop.enable();
  if (mode === 'duel') console.log(`soak: ${url}, duel, ${rooms} rooms (${rooms * 2} connections), ${seconds} s (ramp ${ramp} s), ${wpmMin}–${wpmMax} WPM`);
  else console.log(`soak: ${url}, ${rooms} rooms, ${seconds} s (ramp ${ramp} s)`);
  for (let i = 0; i < rooms; i++) setTimeout(open, ((i * ramp) / rooms) * 1000);
  const t0 = Date.now();
  const progress = setInterval(() => {
    console.log(`  ${Math.round((Date.now() - t0) / 1000)} s: ${sockets.size} conns, ${stats.started} started, ${stats.completed} completed`);
  }, 10_000);
  await new Promise((r) => setTimeout(r, seconds * 1000));
  clearInterval(progress);
  loop.disable();
  stopping = true;
  // leaveRoom first: a live practice match is surrendered and the room goes, instead of lingering with an offline seat.
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) ws.send(encode({ t: 'leaveRoom' }), () => ws.close());
    else ws.terminate();
  }
  const until = Date.now() + 5000;
  while (sockets.size && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  for (const ws of sockets) ws.terminate();

  const sorted = gaps.sort((a, b) => a - b);
  const tally = (m: Map<unknown, number>) => [...m].map(([k, n]) => `${k}×${n}`).join(' ') || 'none';
  console.log(`matches: ${stats.started} started, ${stats.completed} completed`);
  console.log(`sync interval error (tick gap − ${TICK_SYNC_INTERVAL_MS} ms, ${sorted.length} samples): p50 ${pct(sorted, 50)} ms, p99 ${pct(sorted, 99)} ms, max ${sorted.at(-1) ?? '-'} ms`);
  console.log(`connections closed by the server: ${stats.closedByServer} (codes: ${tally(closeCodes)})`);
  console.log(`send failures: ${stats.sendErrors}, timeouts: ${stats.timeouts}, connect errors: ${stats.connectErrors}`);
  console.log(`server errors: ${tally(errorCodes)}`);
  if (mode === 'duel') {
    console.log(`connections: ${rooms * 2} (peak open ${stats.peakConns})`);
    const rate = (n: number) => (n / seconds).toFixed(1);
    console.log(`sent: ${stats.inputs} input (${rate(stats.inputs)}/s), ${stats.submits} submit (${rate(stats.submits)}/s)`);
  }
  // The histogram records the whole timer period (resolution included): the delay is what is over it.
  const late = (ns: number) => Math.max(0, ns / 1e6 - LOOP_RESOLUTION_MS);
  const loopP99 = late(loop.percentile(99));
  console.log(`client event loop delay: p50 ${late(loop.percentile(50)).toFixed(1)} ms, p99 ${loopP99.toFixed(1)} ms, max ${late(loop.max).toFixed(1)} ms`);
  if (loopP99 > 50) console.log('warning: soak client 本身過載，這一級的同步誤差不可採計 (client event loop p99 > 50 ms)');
  if (mode === 'duel') console.log('note: two scripted typists per room (no dodging, no shields)');
  else console.log('note: bots only — the cost of human input (input / submit messages) is not included');
  process.exit(stats.completed > 0 ? 0 : 1);
}

void main();
