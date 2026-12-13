/**
 * docs/SPEC-pve-entrance.md §4.1: the player path on a fake clock — a run directory over an `:memory:` database (or no
 * sink), accounts made straight in the database, fake connections that collect what they are sent, a player that types the
 * nearest monster's name, and a /ws server on a loopback port whose sessions are a cookie → identity table.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import {
  NO_COSMETICS,
  STAGES,
  TICK_MS,
  levelOf,
  moveAt,
  unlockedWeapons,
  type DungeonS2C,
  type S2C,
  type ChapterTable,
  type StageDef,
  type StageReward,
  type WaveDef,
} from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { SqliteDungeonSink } from '../../src/db/dungeon.js';
import { DungeonRuns, type PlayerRun, type RunClient } from '../../src/dungeon/DungeonRuns.js';
import { Grimoire } from '../../src/dungeon/grimoire.js';
import type { DungeonRoom } from '../../src/dungeon/DungeonRoom.js';
import { Matchmaker } from '../../src/Matchmaker.js';
import { attachWebSocket } from '../../src/ws.js';
import type { WsIdentity } from '../../src/auth/routes.js';
import { words } from '../support/duel.js';
import { SEED, seeded } from '../support/seed.js';

export type Dg<T extends DungeonS2C['t']> = Extract<DungeonS2C, { t: T }>;

/** woods-1's map with `n` waves of one mossling each (from the left, at the wave's start), a two-word inscription. */
export function quickStage(n: number, id = 'woods-1'): StageDef {
  const waves: WaveDef[] = Array.from({ length: n }, () => ({ spawns: [{ atMs: 0, kind: 'mossling', side: 'left' }], limitMs: 600_000 }));
  return { ...STAGES['woods-1'], id: id as StageDef['id'], waves, bossWave: n - 1, inscription: ['go', 'on'] };
}

/** A stage where nothing happens for ten minutes (one mossling at 600 s): the wizard cannot die meanwhile. */
export function quietStage(): StageDef {
  return { ...STAGES['woods-1'], waves: [{ spawns: [{ atMs: 600_000, kind: 'mossling', side: 'left' }], limitMs: 0 }], bossWave: 0 };
}

/** The account as a session would see it (what ws.ts reads from `resolveCookie`). */
export interface AccountOpts {
  xp?: number;
  /** Rated public duels played (default 3; fewer than 3 is a newcomer here — matchmaking only, the dungeon does not look). */
  rated?: number;
  kind?: 'guest' | 'full';
  /** null: a full account without a handle yet. */
  handle?: string | null;
  weapons?: WsIdentity['weapons'];
}

let handles = 0;

/** A users row (its handle unique) and the identity its session resolves to. */
export function makeAccount(db: DatabaseSync, o: AccountOpts = {}): WsIdentity {
  const handle = o.handle === undefined ? `Tester${++handles}` : o.handle;
  const xp = o.xp ?? 0;
  const rated = o.rated ?? 3;
  const r = db
    .prepare("INSERT INTO users (kind, handle, created_at, last_seen_at, xp, rated_games) VALUES (?, ?, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', ?, ?)")
    .run(o.kind ?? 'guest', handle, xp, rated);
  return {
    userId: Number(r.lastInsertRowid),
    kind: o.kind ?? 'guest',
    handle,
    xp,
    rating: 1000,
    ratingDev: 350,
    recentWpm: { phone: [], desktop: [] },
    newcomer: rated < 3,
    trophies: null,
    arena: 1,
    weapons: o.weapons ?? unlockedWeapons(levelOf(xp), []),
    cosmetics: { ...NO_COSMETICS },
  };
}

/** A fake connection: everything it is sent, in order. */
export function fakeClient() {
  const got: S2C[] = [];
  const c: RunClient & { got: S2C[] } = { got, send: (m) => void got.push(m) };
  return c;
}

export const ofType = <T extends S2C['t']>(got: readonly S2C[], t: T) => got.filter((m) => m.t === t) as Extract<S2C, { t: T }>[];

/** One step of a player who types at once: the next inscription word, or the name of the targetable monster nearest my circle. */
export function act(room: DungeonRoom, submit: (text: string) => void, now: number): void {
  if (room.phase === 'inscription') {
    const w = room.stage.inscription[room.inscribed];
    if (w && room.wizard.teleportTo === null) submit(w);
    return;
  }
  if (room.phase !== 'playing' || room.wizard.teleportTo !== null) return;
  const c = room.circles[room.wizard.circleId]!;
  let best: { name: string; d: number } | null = null;
  for (const m of room.monsters) {
    if (!m.name) continue;
    const p = moveAt(m.move, now);
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    if (!best || d < best.d) best = { name: m.name, d };
  }
  if (best) submit(best.name);
}

export interface RunsOpts {
  /** false: no sink (nothing written). */
  sink?: boolean;
  stages?: Record<string, StageDef>;
  chapters?: ChapterTable;
  rewards?: Record<string, StageReward>;
  seed?: number;
}

/** A run directory on a fake clock over a fresh `:memory:` database. */
export function runsHarness(o: RunsOpts = {}) {
  const db = openDb(':memory:');
  const clock = { now: Date.UTC(2026, 10, 26, 12) };
  const sink = o.sink === false ? null : new SqliteDungeonSink(db, new Grimoire(words), { quiet: true });
  const runs = new DungeonRuns(words, { sink, clock: () => clock.now, rng: seeded(o.seed ?? SEED), realtime: false, stages: o.stages, chapters: o.chapters, rewards: o.rewards, version: () => 'test' });
  const tick = () => {
    clock.now += TICK_MS;
    runs.tick(clock.now);
  };
  /** Ticks for `ms`. */
  const step = (ms: number) => {
    const end = clock.now + ms;
    while (clock.now < end) tick();
  };
  /** Ticks (the player of `run` typing when `typing`) until `cond` holds, at most `ms`. */
  const until = (cond: () => boolean, ms: number, what: string, run?: PlayerRun) => {
    const end = clock.now + ms;
    while (!cond() && clock.now < end) {
      if (run && run.live) act(run.room, (t) => run.submit(t), clock.now);
      tick();
    }
    assert(cond(), `${what} (within ${ms} ms, SEED=${o.seed ?? SEED})`);
  };
  const enter = (client: RunClient, user: WsIdentity, stage = 'woods-1') =>
    runs.start(client, user.userId, stage as 'woods-1', 'wand', { nick: user.handle ?? 'x', level: levelOf(user.xp), cosmetics: user.cosmetics });
  const row = (id: string) => db.prepare('SELECT * FROM dungeon_runs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  const count = (sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
  return { db, clock, runs, tick, step, until, enter, row, count, account: (a: AccountOpts = {}) => makeAccount(db, a) };
}

export interface WsOpts extends RunsOpts {
  /** false: the /ws server gets no run directory, as a server without its account database (docs/SPEC-pve-launch.md §1). */
  open?: boolean;
  /** DUNGEON=1 for the test (default off). */
  dev?: boolean;
}

/** A /ws server on a loopback port (no rate limit), the run directory on a fake clock, sessions by cookie. */
export async function wsHarness(o: WsOpts = {}) {
  const h = runsHarness(o);
  const ids = new Map<string, WsIdentity>();
  const mm = new Matchmaker(words, { realtime: false });
  const http = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const auth = { resolveCookie: (c: string | undefined) => (c ? (ids.get(c) ?? null) : null), wsOriginOk: () => true };
  const wss = attachWebSocket(http, mm, auth, undefined, { total: 0, perIp: 0 }, () => {}, { dungeons: o.open === false ? null : h.runs });
  const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}/ws`;
  const was = process.env.DUNGEON;
  if (o.dev) process.env.DUNGEON = '1';
  else delete process.env.DUNGEON;
  const sockets: WebSocket[] = [];
  /** An account whose session cookie is returned. */
  const account = (a: AccountOpts = {}) => {
    const id = h.account(a);
    const cookie = `tw_session=u${id.userId}`;
    ids.set(cookie, id);
    return { id, cookie };
  };
  const connect = async (cookie?: string) => {
    const ws = new WebSocket(url, cookie ? { headers: { cookie } } : {});
    sockets.push(ws);
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
    const waitFor = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
      assert(cond(), what);
    };
    let n = 0;
    /** A round trip: everything sent before it has been handled, everything sent to me before its answer has arrived. */
    const sync = async () => {
      const k = ++n;
      send({ t: 'ping', n: k });
      await waitFor(() => got.some((m) => m.t === 'pong' && m.n === k), 'pong');
    };
    const errors = () => got.filter((m) => m.t === 'error').map((m) => (m as Extract<S2C, { t: 'error' }>).code);
    const close = async () => {
      ws.close();
      await new Promise((r) => ws.once('close', r));
      // the server sees it a moment later
      await new Promise((r) => setTimeout(r, 30));
    };
    return { ws, got, send, sync, errors, close, all: <T extends S2C['t']>(t: T) => ofType(got, t) };
  };
  const close = () => {
    for (const s of sockets) s.terminate();
    if (was === undefined) delete process.env.DUNGEON;
    else process.env.DUNGEON = was;
    wss.close();
    http.close();
    h.runs.closeAll();
    mm.closeAll();
  };
  return { ...h, mm, account, connect, close };
}
