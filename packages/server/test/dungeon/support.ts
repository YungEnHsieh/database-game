/** docs/SPEC-pve-m1-slice.md §6.1, docs/SPEC-pve-m2-stage1.md §7.1: a dungeon run on a fake clock and a seeded rng, and what the tests read from it. */
import assert from 'node:assert/strict';
import {
  DUNGEON,
  MONSTERS,
  NO_COSMETICS,
  STAGES,
  TICK_MS,
  moveAt,
  spawnEdge,
  stanceAt,
  type DungeonMonster,
  type DungeonS2C,
  type DungeonStance,
  type DungeonWeaponId,
  type MonsterKind,
  type MonsterMove,
  type Side,
  type StageDef,
  type WaveDef,
} from '@typewizard/shared';
import { DungeonRoom, type DungeonOptions, type Monster } from '../../src/dungeon/DungeonRoom.js';
import { segDist } from '../../src/dungeon/geometry.js';
import { words } from '../support/duel.js';
import { seeded } from '../support/seed.js';

export type Dg<T extends DungeonS2C['t']> = Extract<DungeonS2C, { t: T }>;

/** woods-1's circles and start with other waves (a scenario's own); the last wave is the boss wave. */
export function stageWith(waves: WaveDef[]): StageDef {
  return { ...STAGES['woods-1'], waves, bossWave: waves.length - 1 };
}

/** `n` monsters all entering at `atMs` (default: the wave's start) from `side`, next wave at the latest `limitMs`. */
export function wave(n: number, limitMs = 0, atMs = 0, kind: MonsterKind = 'mossling', side: Side = 'left'): WaveDef {
  return { spawns: Array.from({ length: n }, () => ({ atMs, kind, side })), limitMs };
}

export interface RunOpts {
  weapon?: DungeonWeaponId;
  stage?: StageDef;
  seed: number;
  /** The room's rng (default: seeded(seed)); a scenario that steers a spawn point hands in its own (`steered`). */
  rng?: () => number;
  level?: number;
  /** Called after every tick (invariants). */
  check?: (room: DungeonRoom) => void;
  /** The room's own record of inputs and submits (DungeonOptions.onEvent). */
  onEvent?: DungeonOptions['onEvent'];
}

export function run(opts: RunOpts) {
  const clock = { now: 5_000_000 };
  /** `at`: the clock when it was sent (a tick's, or a submit's); `ev`: the room's time of what it is about (DungeonEvent.at). */
  const log: { at: number; msg: DungeonS2C; ev?: number }[] = [];
  const room = new DungeonRoom({
    stage: opts.stage ?? STAGES['woods-1'],
    weapon: opts.weapon ?? 'wand',
    wizard: { nick: 'You', level: opts.level ?? 1, cosmetics: NO_COSMETICS },
    words,
    clock: () => clock.now,
    rng: opts.rng ?? seeded(opts.seed),
    send: (msg) => log.push({ at: clock.now, msg }),
    onEvent: (e) => {
      // (the room hands every message to send, then to onEvent: it is the latest entry)
      if (e.kind === 'msg' && log.at(-1)?.msg === e.msg) log.at(-1)!.ev = e.at;
      opts.onEvent?.(e);
    },
  });
  /** One tick of TICK_MS. */
  const tick = () => {
    clock.now += TICK_MS;
    room.tick(clock.now);
    opts.check?.(room);
  };
  /** Ticks for `ms` (stops early at the end). */
  const step = (ms: number) => {
    const end = clock.now + ms;
    while (clock.now < end && !room.ended) tick();
  };
  /** Ticks until `cond` holds (at most `ms`). */
  const until = (cond: () => boolean, ms: number, what: string) => {
    const end = clock.now + ms;
    while (!cond() && clock.now < end && !room.ended) tick();
    assert(cond(), `${what} (within ${ms} ms)`);
  };
  const all = <T extends DungeonS2C['t']>(t: T, from = 0) => log.slice(from).filter((l) => l.msg.t === t).map((l) => l.msg as Dg<T>);
  const last = <T extends DungeonS2C['t']>(t: T) => all(t).at(-1);
  /** The message types sent since `from`, in order (dgTick left out). */
  const types = (from: number) => log.slice(from).map((l) => l.msg.t).filter((t) => t !== 'dgTick');
  const submit = (text: string) => room.handleSubmit(text, clock.now);
  const circle = (id = room.wizard.circleId) => room.circles[id]!;
  /** Through the countdown: playing, wave 0 started. */
  const play = () => until(() => room.phase === 'playing', DUNGEON.COUNTDOWN_MS + TICK_MS, 'the countdown ends');
  /** Ticks until `n` monsters are out. */
  const spawned = (n: number) => until(() => room.monsters.length >= n, 20_000, `${n} monsters entered`);
  const mon = (id: number): Monster | undefined => room.monsters.find((m) => m.id === id);
  /** Where monster `m` is now (moveAt). */
  const pos = (m: Monster) => moveAt(m.move, clock.now);
  return { clock, log, room, tick, step, until, all, last, types, submit, circle, play, spawned, mon, pos };
}

export type Run = ReturnType<typeof run>;

/** One monster's entry, read off the room. */
export interface Entry {
  id: number;
  kind: MonsterKind;
  x: number;
  y: number;
  born: number;
  from?: number;
}

/**
 * Where and when every monster of the run entered, read off the room (`read()` after every tick; a wave's spawns enter on
 * a tick, their route starting where they enter).
 */
export function entryLog(r: Run) {
  const out: Entry[] = [];
  const ids = new Set<number>();
  const read = () => {
    for (const m of r.room.monsters) {
      if (ids.has(m.id)) continue;
      ids.add(m.id);
      const e: Entry = { id: m.id, kind: m.kind, ...moveAt(m.move, m.born), born: m.born };
      if (m.from !== undefined) e.from = m.from;
      out.push(e);
    }
  };
  return { out, read };
}

/** `p` lies on the stage's spawn line of `side` for a body of `radius` (between its ends). */
export function onSpawnLine(r: Run, p: { x: number; y: number }, side: Side, radius: number): boolean {
  const [a, b] = spawnEdge(r.room.stage.circles, side, radius);
  const e = 1e-6;
  const along = side === 'top' || side === 'bottom' ? Math.abs(p.y - a.y) < e && p.x >= a.x - e && p.x <= b.x + e : Math.abs(p.x - a.x) < e && p.y >= a.y - e && p.y <= b.y + e;
  return along;
}

/**
 * A seeded rng whose next draws can be set (`next.push(v)`): a scenario puts a spawn point where it wants it (a spawn
 * draws once, uniformly over the edge's qualifying part: 0.5 is its middle).
 */
export function steered(seed: number) {
  const base = seeded(seed);
  const next: number[] = [];
  return { rng: () => (next.length ? next.shift()! : base()), next };
}

/** The monster nearest the wizard's circle that can still be targeted. */
export function nearestTarget(r: Run): Monster | undefined {
  const c = r.circle();
  let best: Monster | undefined;
  let bd = Infinity;
  for (const m of r.room.monsters) {
    if (!m.name) continue;
    const p = r.pos(m);
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    if (d < bd) {
      bd = d;
      best = m;
    }
  }
  return best;
}

/**
 * A player who at once types the nearest monster's name (one submit per tick, never while a teleport channels), and in
 * the inscription types the next word.
 */
export function simAct(r: Run): void {
  const room = r.room;
  if (room.phase === 'inscription') {
    const w = room.stage.inscription[room.inscribed];
    if (w) r.submit(w);
    return;
  }
  const t = nearestTarget(r);
  if (t && room.wizard.teleportTo === null) r.submit(t.name);
}

/** Monsters standing at their places (arrived, not walking). */
export function standing(room: DungeonRoom): Monster[] {
  return room.monsters.filter((m) => m.state !== 'walk' && m.place && Math.hypot(m.x - m.place.x, m.y - m.place.y) < 1e-6);
}

/**
 * §6.1 4, M2 §7.1 5: no body inside any circle (its centre at least CIRCLE_R + its radius from the circle's centre); two
 * monsters standing at their places at least rA + rB + MONSTER_SPACE apart.
 */
export function checkGeometry(room: DungeonRoom): void {
  for (const m of room.monsters) {
    // docs/SPEC-pve-stage2.md (decision 7): a greathorn's dash crosses circles — only its two ends are checked
    if (m.move.charge && !m.move.path.some(([x, y]) => x === m.x && y === m.y)) continue;
    for (const c of room.circles) {
      const d = Math.hypot(m.x - c.x, m.y - c.y);
      assert(d >= DUNGEON.CIRCLE_R + m.def.radius - 1e-6, `monster ${m.id} (${m.kind}, ${m.state}) at (${m.x.toFixed(2)}, ${m.y.toFixed(2)}) is ${d.toFixed(3)} from circle ${c.id}`);
    }
  }
  const st = standing(room);
  for (let i = 0; i < st.length; i++) {
    for (let j = i + 1; j < st.length; j++) {
      const a = st[i]!;
      const b = st[j]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const need = a.def.radius + b.def.radius + DUNGEON.MONSTER_SPACE;
      assert(d >= need - 1e-6, `monsters ${a.id} (${a.kind}) and ${b.id} (${b.kind}) stand ${d.toFixed(3)} apart, need ${need}`);
    }
  }
}

/**
 * M2 §7.1 8: what a client knows of the monsters — the routes from dgWelcome, dgSpawn and dgMove — read off the log as it
 * grows. `check(t)` asserts that, for every monster of the room, moveAt of the route the client holds equals the room's
 * own moveAt at time `t` (not before the latest route began). Every route received is checked as it arrives: it starts
 * where the monster was (no jump), it keeps clear of every circle grown by the body's radius, it stays in the field.
 * docs/SPEC-pve-staffs.md §4.1 8: the frost stacks and controls the client holds (dgSpawn, then dgStatus) equal the room's.
 * docs/SPEC-pve-stage2.md §10.6: a greathorn's dash (`move.charge`) is the one route that may cross circles; the stance
 * the client holds (dgWelcome / dgSpawn, then dgStance) reads the room's at any moment (`stanceAt`), and so does the
 * wind-up (dgWindup; gone with dgStrike, a `cancelled` dgStatus or dgGone).
 * docs/SPEC-pve-spore-flies.md: a spore is on its own from its dgWindup — the client holds it until its dgStrike (which may
 * name a bloom that has left) or the inscription; no dgStatus cancels one; the ones whose bloom has left are the room's
 * `spores`, and `state()` carries them.
 *
 * docs/SPEC-pve-full-view.md §4: the client knows every monster out — its dgSpawn is the first message that carries its
 * id (no dgMove, dgStance, dgStatus, dgWindup, dgStrike, dgRename, dgBolt, dgTick or dgGone names one it was not told
 * of), and goes out as it enters: no stance and no wind-up yet (decision 16), where its route starts. A spore's dgWindup
 * carries `from`. Nothing of the old vision is sent: no `born`, no `exposedUntil`, no `vision`, no `darkWindups`.
 */
export function clientMirror(r: Run) {
  const moves = new Map<number, MonsterMove>();
  const statuses = new Map<number, [number, number, number]>();
  const kinds = new Map<number, MonsterKind>();
  const stances = new Map<number, DungeonStance | undefined>();
  const windups = new Map<number, DungeonMonster['windup']>();
  /** docs/SPEC-pve-spore-flies.md: the spores in flight, by the bloom that cast each: [circleId, landsAt]. */
  const spores = new Map<number, [number, number]>();
  /** Every id the client was ever told of (a bolt still flying at a gone one may land later). */
  const told = new Set<number>();
  const { w, h } = r.room.stage.field;
  let read = 0;
  let routes = 0;
  let points = 0;
  let spawns = 0;
  const checkRoute = (id: number, mv: MonsterMove, what: string) => {
    routes++;
    const rad = MONSTERS[kinds.get(id)!].radius;
    assert(mv.path.length > 0, `${what}: an empty route`);
    for (const [x, y] of mv.path) {
      points++;
      assert(x >= -1e-6 && x <= w + 1e-6 && y >= -1e-6 && y <= h + 1e-6, `${what}: monster ${id}'s route point (${x}, ${y}) is off the field`);
    }
    if (mv.charge) {
      // decision 7: through circles — but both its ends outside every one
      for (const [x, y] of mv.path) for (const c of r.room.circles) assert(Math.hypot(x - c.x, y - c.y) >= DUNGEON.CIRCLE_R + rad - 1e-6, `${what}: monster ${id}'s dash ends in circle ${c.id}`);
      return;
    }
    for (const c of r.room.circles) {
      const need = DUNGEON.CIRCLE_R + rad - 1e-6;
      for (let i = 0; i < mv.path.length; i++) {
        const [ax, ay] = mv.path[i]!;
        const [bx, by] = mv.path[Math.min(i + 1, mv.path.length - 1)]!;
        const d = segDist({ x: ax, y: ay }, { x: bx, y: by }, c);
        assert(d >= need, `${what}: monster ${id}'s route segment ${i} comes ${d.toFixed(4)} from circle ${c.id} (need ${need + 1e-6})`);
      }
    }
  };
  /** The message names monster `id`: the client must know it. */
  const known = (id: number, what: string) => assert(moves.has(id), `${what} names monster ${id}, which the client was never told of (or that left)`);
  const sync = () => {
    for (; read < r.log.length; read++) {
      const { msg, at, ev } = r.log[read]!;
      if (msg.t === 'dgWelcome') {
        for (const m of msg.state.monsters) {
          kinds.set(m.id, m.kind);
          moves.set(m.id, m.move);
          told.add(m.id);
          statuses.set(m.id, [m.frostStacks, m.frozenUntil, m.stunnedUntil]);
          stances.set(m.id, m.stance);
          windups.set(m.id, m.windup);
          if (m.windup?.attack === 'shot') spores.set(m.id, [m.windup.circleId, m.windup.landsAt]);
          assert(!('exposedUntil' in m), 'dgWelcome: no exposedUntil');
        }
        for (const sp of msg.state.spores ?? []) spores.set(sp.monsterId, [sp.circleId, sp.landsAt]);
        assert(!('vision' in msg.state) && !('darkWindups' in msg.state), 'dgWelcome: no vision, no darkWindups');
      } else if (msg.t === 'dgStatus') {
        known(msg.monsterId, 'dgStatus');
        statuses.set(msg.monsterId, [msg.frostStacks, msg.frozenUntil, msg.stunnedUntil]);
        if (msg.cancelled) {
          assert.notEqual(msg.cancelled, 'shot', 'no control cancels a spore (docs/SPEC-pve-spore-flies.md)');
          assert.equal(windups.get(msg.monsterId)?.attack, msg.cancelled, `dgStatus cancels monster ${msg.monsterId}'s ${msg.cancelled}`);
          windups.set(msg.monsterId, null);
        }
      } else if (msg.t === 'dgStance') {
        known(msg.monsterId, 'dgStance');
        stances.set(msg.monsterId, msg.stance);
      } else if (msg.t === 'dgWindup') {
        const { attack, circleId, landsAt, line } = msg;
        if (attack === 'shot') assert(msg.from, 'a spore’s dgWindup carries where it comes from');
        known(msg.monsterId, 'dgWindup');
        if (attack === 'shot') {
          assert(!spores.has(msg.monsterId), `monster ${msg.monsterId} casts a second spore while its first still flies`);
          spores.set(msg.monsterId, [circleId, landsAt]);
        }
        windups.set(msg.monsterId, line ? { attack, circleId, landsAt, line } : { attack, circleId, landsAt });
      } else if (msg.t === 'dgStrike') {
        if (msg.attack === 'shot') {
          // its bloom may have left: the spore is what the client must hold, landing when and where it was marked
          const sp = spores.get(msg.monsterId);
          assert(sp, `dgStrike shot of monster ${msg.monsterId}: the client holds no spore of it`);
          assert.deepEqual([msg.circleId, ev ?? at], sp, 'the spore lands on the circle it marked, at its landsAt');
          spores.delete(msg.monsterId);
          if (moves.has(msg.monsterId)) windups.set(msg.monsterId, null);
        } else {
          known(msg.monsterId, 'dgStrike');
          windups.set(msg.monsterId, null);
        }
        assert(!('exposedUntil' in msg), 'dgStrike: no exposedUntil');
      } else if (msg.t === 'dgSpawn') {
        const m = msg.monster;
        assert(!told.has(m.id), `a second dgSpawn of monster ${m.id}`);
        spawns++;
        kinds.set(m.id, m.kind);
        moves.set(m.id, m.move);
        told.add(m.id);
        statuses.set(m.id, [m.frostStacks, m.frozenUntil, m.stunnedUntil]);
        assert(!('born' in msg), 'dgSpawn: no born');
        assert(!('exposedUntil' in m), 'dgSpawn: no exposedUntil');
        // sent as it enters: its route begins now (the room's time of the entry), where it stands
        assert.equal(m.move.at, ev ?? at, `dgSpawn of monster ${m.id}: its route starts as it enters`);
        // decision 16: a monster entering is doing nothing yet
        assert.equal(m.stance, undefined, 'dgSpawn carries no stance');
        assert.equal(m.windup, null, 'dgSpawn carries no wind-up');
        assert.deepEqual([m.frostStacks, m.frozenUntil, m.stunnedUntil, m.hp], [0, 0, 0, m.hpMax], 'dgSpawn: untouched');
        stances.set(m.id, m.stance);
        windups.set(m.id, m.windup);
        checkRoute(m.id, m.move, 'dgSpawn');
        const [x0, y0] = m.move.path[0]!;
        assert(Math.abs(x0 - m.x) < 0.06 && Math.abs(y0 - m.y) < 0.06, 'dgSpawn: x, y is where its route starts');
      } else if (msg.t === 'dgMove') {
        const old = moves.get(msg.monsterId);
        assert(old, `dgMove for unknown monster ${msg.monsterId}`);
        const at = moveAt(old, msg.move.at);
        const [x0, y0] = msg.move.path[0]!;
        assert(Math.hypot(at.x - x0, at.y - y0) < 1e-6, `dgMove: monster ${msg.monsterId}'s new route starts at (${x0}, ${y0}), it was at (${at.x}, ${at.y})`);
        moves.set(msg.monsterId, msg.move);
        checkRoute(msg.monsterId, msg.move, 'dgMove');
      } else if (msg.t === 'dgRename') {
        if (msg.on === 'monster') known(msg.id, 'dgRename');
      } else if (msg.t === 'dgBolt') {
        if (msg.bolt.monsterId !== null) known(msg.bolt.monsterId, 'dgBolt');
      } else if (msg.t === 'dgBoltResult') {
        if (msg.monsterId !== null) assert(told.has(msg.monsterId), `dgBoltResult names monster ${msg.monsterId}, never told of`);
      } else if (msg.t === 'dgTick') {
        assert.deepEqual(msg.monsters.map(([id]) => id), [...moves.keys()], 'dgTick lists every monster out');
      } else if (msg.t === 'dgPhase') {
        // the stage cleared: a spore still in flight never lands
        if (msg.phase === 'inscription') spores.clear();
      } else if (msg.t === 'dgGone') {
        known(msg.monsterId, 'dgGone');
        moves.delete(msg.monsterId);
        statuses.delete(msg.monsterId);
        stances.delete(msg.monsterId);
        windups.delete(msg.monsterId);
      }
    }
  };
  /** Positions agree at `t`. */
  const check = (t: number) => {
    sync();
    assert.equal(moves.size, r.room.monsters.length, 'the client knows every monster out and no other');
    for (const m of r.room.monsters) {
      const mv = moves.get(m.id);
      assert(mv, `the client has no route for monster ${m.id}`);
      const tt = Math.max(t, mv.at, m.move.at);
      const a = moveAt(mv, tt);
      const b = moveAt(m.move, tt);
      assert(a.x === b.x && a.y === b.y, `monster ${m.id} at ${tt}: client (${a.x}, ${a.y}), room (${b.x}, ${b.y})`);
      assert.deepEqual(statuses.get(m.id), [m.frostStacks, m.frozenUntil, m.stunnedUntil], `monster ${m.id}: stacks and controls`);
      const cs = stances.get(m.id);
      const now = stanceAt(cs, t);
      assert.equal(now, stanceAt(m.stance, t), `monster ${m.id} (${m.kind}, ${m.state}) at ${t}: the client's stance`);
      if (now) assert.deepEqual(cs, m.stance, `monster ${m.id}: the stance's times`);
      // a summon's wind-up has no message at its end (docs/SPEC-pve-stump-summon.md, appendix): over at landsAt
      const held = windups.get(m.id) ?? null;
      const cw = held && held.attack === 'summon' && held.landsAt <= r.clock.now ? null : held;
      const rw = m.windup ? { attack: m.windup.attack, circleId: m.windup.circleId, landsAt: m.windup.landsAt, ...(m.windup.line ? { line: m.windup.line } : {}) } : null;
      assert.deepEqual(cw, rw, `monster ${m.id} (${m.kind}, ${m.state}) at ${t}: the client's wind-up`);
    }
    // docs/SPEC-pve-spore-flies.md: the spores the client holds whose bloom has left are the room's, and a dgWelcome now
    // would carry exactly those
    const orphans = [...spores].filter(([id]) => !moves.has(id)).map(([id, [circleId, landsAt]]) => ({ monsterId: id, circleId, landsAt }));
    const bare = (l: readonly { monsterId: number; circleId: number; landsAt: number }[]) => l.map((x) => ({ monsterId: x.monsterId, circleId: x.circleId, landsAt: x.landsAt })).sort((a, b) => a.monsterId - b.monsterId);
    assert.deepEqual(bare(orphans), bare(r.room.spores), 'the spores whose bloom has left');
    assert.deepEqual(bare(r.room.state(r.clock.now).spores ?? []), bare(r.room.spores), 'state() carries them');
    // what a dgWelcome would hand a client now: every monster out
    assert.deepEqual(r.room.state(r.clock.now).monsters.map((m) => m.id), r.room.monsters.map((m) => m.id), 'state() lists every monster');
  };
  return { sync, check, stats: () => ({ routes, points, spawns }) };
}
