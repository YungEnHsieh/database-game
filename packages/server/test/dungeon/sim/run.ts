/**
 * docs/SPEC-pve-m3-sim.md §1.2: one dungeon run played by a fake typist — a real `DungeonRoom` on a fake clock with a
 * seeded rng, ticked every TICK_MS. The typist reads only what a client could know: `state()` when it decides, and the
 * messages the room sends (never the room's own fields). No network, no database.
 *
 * `wpm` is the speed a player SEES on the PvP results screen (`summarize().wpm`: letters over the time between keys,
 * gaps over PAUSE_MS left out). The typist types like the PvP bot of the live profile (server/src/bot/timing.ts,
 * typist.ts), at a model speed `w`:
 * - the pause before a word: `wordPauseMs(body, w)` from the previous submit's press (or now and then, with
 *   `body.idle.chance`, an idle stretch of `body.idle.ms`), the first key at the end of it;
 * - each further key, and the submit after the last letter: `Timing.letterMs` (= 60000 ÷ (w × 5) ÷ `body.burst`)
 *   × the bot's ±30 % jitter (0.7 + 0.6 × a draw, here from the run's rng);
 * - the submit goes to the room on the first tick at or after its press (never while a teleport channels: held until
 *   it lands).
 * `w` is set so that this typist, typing PvP words (the standard list) back to back, shows `wpm` on the PvP results
 * (`modelWpm`: found by bisection on the model's own measured wpm; the bot without its letter typos and backspaces reads
 * up to ~3 above its set speed at 15–30, so `w` is a little under `wpm` there). In the dungeon the same person shows a
 * lower wpm on the PvP formula — the names are 4–5 letters, so the fixed pause before a word weighs more, and short
 * waits for a target count as typing time — `SimResult.runWpm` measures that from the run's own keys.
 *
 * docs/SPEC-pve-card-wpm.md: every key pressed during play goes to the room too (`handleInput`, the buffer as typed, with
 * the press as `cts`; a dropped word's letters, then the buffer cleared), with the submit's press as its `cts`, so the
 * room's own `dgEnd.wpm` (`SimResult.cardWpm`) can be checked against `runWpm` — the two read the same keys and should
 * agree (they part only where the room judges a submit as the typist did not: a shield on cooldown keeps the buffer).
 *
 * With chance 1 − `acc` a word is mistyped: the same keys and time, a submit that misses, then the next word is decided
 * afresh. The target leaving or being renamed while the word is typed drops it at once (the next one is decided at
 * once, its pause counted from then). The inscription is typed word by word the same way.
 *
 * docs/SPEC-pve-full-view.md §6: the policy sees what a player sees (`Sight`, policies.ts) — a monster's name only while
 * its plate is on screen: its centre inside the camera's frame (`inFrame(dungeonFrame(circles), …)`), read from the routes
 * the room sent. A monster that just entered (on its spawn line, outside the frame) cannot be aimed at yet.
 */
import {
  BOT_PROFILES,
  DUNGEON,
  LIVE_PROFILE,
  MONSTERS,
  NO_COSMETICS,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  PAUSE_REF_WPM,
  TICK_MS,
  circlesInRange,
  dungeonFrame,
  inFrame,
  moveAt,
  moveEnd,
  summarize,
  type DungeonS2C,
  type DungeonState,
  type DungeonWeaponId,
  type MatchEvent,
  type MonsterKind,
  type MonsterMove,
  type StageDef,
} from '@typewizard/shared';
import { DungeonRoom, type DungeonOptions } from '../../../src/dungeon/DungeonRoom.js';
import { roll } from '../../../src/bot/random.js';
import { Timing, wordPauseMs } from '../../../src/bot/timing.js';
import { seeded } from '../../support/seed.js';
import type { Intent, Player, Sight, TypistInfo } from './policies.js';

/** The body the typist types with (the live PvP bot's, fitted to real players). */
const BODY = BOT_PROFILES[LIVE_PROFILE].body;

/** Simulated time a run may take (countdown, waves and inscription) before it is stopped and counted as a timeout. */
export const MAX_RUN_MS = 20 * 60_000;

/**
 * The segment the tables single out (index into `stage.waves`): the boss wave — docs/SPEC-pve-stage3.md §5: a stage with
 * no boss (no `bossWave`) has its last wave there instead, `boss` false so the tables can say so.
 */
export function lastSegment(stage: StageDef): { wave: number; boss: boolean } {
  return stage.bossWave === undefined ? { wave: stage.waves.length - 1, boss: false } : { wave: stage.bossWave, boss: true };
}

/** What the typist drives: the room's public surface (the tool may hand in the tsc-built class, the same code). */
export interface SimRoom {
  readonly ended: boolean;
  /** docs/SPEC-pve-stump-summon.md: monsters summoned so far (a count for the table). */
  readonly summonedCount: number;
  tick(now: number): void;
  handleInput(raw: unknown, now?: number, cts?: number): void;
  handleSubmit(raw: unknown, now?: number, cts?: number): void;
  state(now?: number): DungeonState;
  close(): void;
}
export type SimRoomClass = new (opts: DungeonOptions) => SimRoom;

export interface SimOptions {
  stage: StageDef;
  weapon: DungeonWeaponId;
  level: number;
  /** The PvP-results wpm the typist should show. */
  wpm: number;
  /** Chance a word is typed right. */
  acc: number;
  /** Makes this run's player (POLICIES[id]). */
  policy: (info: TypistInfo) => Player;
  /** The run's seed: the room's rng and the typist's draws both come from it. */
  seed: number;
  words: readonly string[];
  maxMs?: number;
  /** The room class (default: DungeonRoom from the source). */
  Room?: SimRoomClass;
  /** Every message the room sends, with the clock (looking into a run). */
  trace?: (now: number, msg: DungeonS2C) => void;
}

/** The typist at model speed `w`: the bot's key interval and pause before a word, drawn from `rng`. */
function typingModel(w: number, rng: () => number) {
  const letterMs = new Timing(BODY, w).letterMs;
  return {
    letterMs,
    key: () => letterMs * (0.7 + rng() * 0.6),
    gap: () => (BODY.idle.chance > 0 && rng() < BODY.idle.chance ? roll(BODY.idle.ms, rng) : wordPauseMs(BODY, w, rng)),
  };
}

const PID = 'sim';
const metaOf = (durationMs: number, weapon: DungeonWeaponId = 'wand', level = 1) => ({
  mode: 'duel' as const,
  islands: 0,
  islandNames: [],
  durationMs,
  players: [{ pid: PID, nick: 'Sim', human: true, clientId: null, userAgent: null, botProfile: null, botWpm: null, weapon, joinedAtMs: 0, level }],
});

/**
 * The PvP results' wpm (`summarize().wpm`) of the typist at model speed `w` typing `count` words of the standard list
 * back to back (each word's pause from the previous submit, as in a duel), with the draws of `seed`.
 */
export function pvpWpm(w: number, words: readonly string[], seed: number, count = 3000): number {
  const rng = seeded(seed);
  const m = typingModel(w, rng);
  const events: MatchEvent[] = [];
  let t = 1000;
  for (let i = 0; i < count; i++) {
    const word = words[Math.floor(rng() * words.length)]!;
    t += m.gap();
    for (let k = 0; k < word.length; k++) {
      if (k) t += m.key();
      events.push({ seq: events.length, t, type: 'input', pid: PID, cts: t, len: k + 1, delta: 1, caps: false });
    }
    t += m.key();
    events.push({ seq: events.length, t, type: 'submit', pid: PID, cts: t, outcome: 'ok' });
  }
  return summarize(events, metaOf(t)).players[0]!.wpm ?? 0;
}

/** The draws `modelWpm` calibrates with (fixed: the same model speed every run). */
const CALIBRATION_SEED = 0x5eed;
const modelCache = new Map<number, number>();

/** The model speed `w` at which the typist shows `wpm` on the PvP results (`pvpWpm` with fixed draws; bisection, cached). */
export function modelWpm(wpm: number, words: readonly string[]): number {
  let w = modelCache.get(wpm);
  if (w !== undefined) return w;
  let lo = wpm / 2;
  let hi = wpm * 2;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (pvpWpm(mid, words, CALIBRATION_SEED, 1500) < wpm) lo = mid;
    else hi = mid;
  }
  w = (lo + hi) / 2;
  modelCache.set(wpm, w);
  return w;
}

/** The typist's expected pause before a word at model speed `w` (the median of `wordPauseMs`, within its bounds). */
function pauseMedian(wpm: number): number {
  const p = BODY.pauseMs;
  const med = 'median' in p ? p.median : (p[0] + p[1]) / 2;
  return Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, (med * PAUSE_REF_WPM) / wpm));
}

/** docs/SPEC-pve-avoid.md §1.5: the simulated time between two overlap samples. */
export const OVERLAP_SAMPLE_MS = 100;

/**
 * docs/SPEC-pve-avoid.md §0 / §1.5: how much monsters overlapped in a run, read off the messages (the routes a client
 * holds). Sampled every OVERLAP_SAMPLE_MS of play; a pair overlaps when its centres are less than half the sum of the two
 * radii apart. `causes` counts the overlapping pair-samples by the first that applies: one or both `standing` (its route
 * has ended: at a place, telegraphing, controlled, waiting); else one or both `rerouted` (a dgMove since it entered);
 * else both still on the route they entered with — `entryClose` when, the moment the later of the two entered, they were
 * nearer than rA + rB + MONSTER_SPACE, else `entryMet` (far apart then; their ways met later).
 */
export interface Overlap {
  /** Samples with two or more monsters out. */
  samples: number;
  /** Of those, samples where some pair overlapped. */
  overlapped: number;
  /** The longest run of consecutive samples one pair overlapped, in ms. */
  longestMs: number;
  causes: { entryClose: number; entryMet: number; rerouted: number; standing: number };
}

/** HP lost, by what dealt it. */
export interface DamageBy {
  /** Melee blows, by the kind that struck (the stumpback's is the stomp; the sporebloom and the greathorn have none: 0). */
  melee: Record<MonsterKind, number>;
  /** docs/SPEC-pve-stage2.md §5: the sporebloom's spores, the greathorn's charges. */
  shot: number;
  charge: number;
}

/** Blows that landed, by result (dgStrike). */
export interface Landed {
  hit: number;
  blocked: number;
  missed: number;
}

export interface SimResult {
  /** `timeout`: still running after `maxMs` of simulated time (counts as not cleared). */
  result: 'cleared' | 'failed' | 'timeout';
  /** dgEnd: the time on the result card (cleared: to the boss wave cleared; failed: to HP 0); timeout: 0. */
  ms: number;
  /** dgEnd: the latest wave started (from 0); timeout: the latest wave seen. */
  wave: number;
  dmgTaken: number;
  submits: number;
  misses: number;
  chars: number;
  /** Successful ultimates, teleports (cast), shields (raised). */
  ults: number;
  teleports: number;
  shields: number;
  /** docs/SPEC-pve-stage2.md §5: spores that fell and charges that passed their circle, by result. */
  spores: Landed;
  charges: Landed;
  /**
   * docs/SPEC-pve-full-view.md §6: for each mossling that reached a circle (its first melee wind-up), how long it had been
   * inside the camera's frame — its name plate on screen — before (ms).
   */
  plateMs: number[];
  /** docs/SPEC-pve-stump-summon.md: monsters summoned in the run (the room's count). */
  summoned: number;
  /** §5: how many times a sporebloom rooted (dgStance rooted), and the circles its range covered then, summed (`circlesInRange`). */
  rootings: number;
  rootCover: number;
  /** HP lost per wave (index = wave in progress when the blow landed). */
  dmgByWave: DamageBy[];
  /** The wizard's HP when each wave started (-1: never reached). */
  hpAtWave: number[];
  /** Simulated time of the whole run, countdown and inscription included. */
  simMs: number;
  /** `summarize().wpm` of the typist's own keys and submits during play (the PvP formula on this run); null: no keys. */
  runWpm: number | null;
  /** docs/SPEC-pve-card-wpm.md: `dgEnd.wpm`, the room's measure of the same keys (the result card's WPM); timeout: null. */
  cardWpm: number | null;
  /** docs/SPEC-pve-avoid.md §1.5. */
  overlap: Overlap;
}

/** A monster as the overlap sampler knows it (from dgSpawn / dgMove). */
interface Seen {
  move: MonsterMove;
  r: number;
  rerouted: boolean;
}

/**
 * docs/SPEC-pve-avoid.md §1.5: watches the routes the room sends and samples them (`sample(now)` every
 * OVERLAP_SAMPLE_MS of play). Positions are `moveAt` of the routes received — the room's own positions by definition.
 */
function overlapMeter() {
  const seen = new Map<number, Seen>();
  /** Pairs (lower id first) whose later monster entered nearer than rA + rB + MONSTER_SPACE to the other. */
  const closeAtEntry = new Set<string>();
  /** Consecutive overlapping samples per pair. */
  const streak = new Map<string, number>();
  const o: Overlap = { samples: 0, overlapped: 0, longestMs: 0, causes: { entryClose: 0, entryMet: 0, rerouted: 0, standing: 0 } };
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const see = (msg: DungeonS2C) => {
    if (msg.t === 'dgSpawn') {
      const m = msg.monster;
      const r = MONSTERS[m.kind].radius;
      // where everyone was the moment it entered (its route starts then)
      const at = m.move.at;
      const p = moveAt(m.move, at);
      for (const [id, s] of seen) {
        const q = moveAt(s.move, at);
        if (Math.hypot(p.x - q.x, p.y - q.y) < r + s.r + DUNGEON.MONSTER_SPACE) closeAtEntry.add(key(id, m.id));
      }
      seen.set(m.id, { move: m.move, r, rerouted: false });
    } else if (msg.t === 'dgMove') {
      const s = seen.get(msg.monsterId);
      if (s) (s.move = msg.move), (s.rerouted = true);
    } else if (msg.t === 'dgGone') seen.delete(msg.monsterId);
  };
  const sample = (now: number) => {
    if (seen.size < 2) {
      streak.clear();
      return;
    }
    o.samples++;
    const out = [...seen].map(([id, s]) => ({ id, s, p: moveAt(s.move, now), standing: now >= moveEnd(s.move) }));
    let any = false;
    const hit = new Set<string>();
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!;
        const b = out[j]!;
        if (Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) >= 0.5 * (a.s.r + b.s.r)) continue;
        any = true;
        const k = key(a.id, b.id);
        hit.add(k);
        const n = (streak.get(k) ?? 0) + 1;
        streak.set(k, n);
        o.longestMs = Math.max(o.longestMs, n * OVERLAP_SAMPLE_MS);
        if (a.standing || b.standing) o.causes.standing++;
        else if (a.s.rerouted || b.s.rerouted) o.causes.rerouted++;
        else if (closeAtEntry.has(k)) o.causes.entryClose++;
        else o.causes.entryMet++;
      }
    }
    for (const k of [...streak.keys()]) if (!hit.has(k)) streak.delete(k);
    if (any) o.overlapped++;
  };
  return { see, sample, result: o };
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** A word being typed. */
interface Typing {
  intent: Intent | { kind: 'inscribe'; word: string };
  /** When each key is pressed (one per letter). */
  keys: number[];
  /** When the submit is pressed (one key interval after the last letter). */
  submitAt: number;
  typo: boolean;
  /** Dropped: its target left or was renamed. */
  dropped: boolean;
}

/** Every name a submit could hit right now (current names and old names in grace). */
function liveNames(s: DungeonState): Set<string> {
  const out = new Set<string>();
  for (const c of s.circles) {
    out.add(c.name);
    for (const g of c.graceNames) if (s.now < g.until) out.add(g.name);
  }
  for (const m of s.monsters) {
    if (m.name) out.add(m.name);
    for (const g of m.graceNames) if (s.now < g.until) out.add(g.name);
  }
  return out;
}


export function simulate(o: SimOptions): SimResult {
  const rng = seeded(o.seed);
  // the room's rng and the typist's draws: two streams from the one seed
  const roomRng = seeded((rng() * 2 ** 32) >>> 0);
  const clock = { now: 5_000_000 };
  const kinds = new Map<number, MonsterKind>();
  const zero = (): DamageBy => ({ melee: { mossling: 0, stump: 0, bloom: 0, stag: 0 }, shot: 0, charge: 0 });
  /** The routes the room sent (where a sporebloom rooted). */
  const routes = new Map<number, MonsterMove>();
  const res: SimResult = {
    result: 'timeout',
    ms: 0,
    wave: -1,
    dmgTaken: 0,
    submits: 0,
    misses: 0,
    chars: 0,
    ults: 0,
    teleports: 0,
    shields: 0,
    spores: { hit: 0, blocked: 0, missed: 0 },
    charges: { hit: 0, blocked: 0, missed: 0 },
    plateMs: [],
    summoned: 0,
    rootings: 0,
    rootCover: 0,
    dmgByWave: o.stage.waves.map(zero),
    hpAtWave: o.stage.waves.map(() => -1),
    simMs: 0,
    runWpm: null,
    cardWpm: null,
    overlap: { samples: 0, overlapped: 0, longestMs: 0, causes: { entryClose: 0, entryMet: 0, rerouted: 0, standing: 0 } },
  };
  const meter = overlapMeter();
  res.overlap = meter.result;

  // the PvP bot's typing model at the speed that shows o.wpm
  const w = modelWpm(o.wpm, o.words);
  const { letterMs, key, gap } = typingModel(w, rng);
  const player = o.policy({ wordMs: (letters) => pauseMedian(w) + letters * letterMs });

  // docs/SPEC-pve-full-view.md §6: what the player sees — a plate is on screen while its monster's centre is inside the
  // camera's frame; (mosslings) how long that has been before it reached a circle
  const frame = dungeonFrame(o.stage.circles);
  const plate = new Map<number, number>();
  /** After each tick: a mossling's time inside the frame counted. */
  const look = (now: number) => {
    for (const [id, t] of plate) {
      const route = routes.get(id);
      if (route && inFrame(frame, moveAt(route, now))) plate.set(id, t + TICK_MS);
    }
  };
  const shows = (m: DungeonState['monsters'][number]) => inFrame(frame, moveAt(m.move, clock.now));
  const sight: Sight = {
    plate: shows,
    canTarget: (m) => !!m.name && shows(m),
  };

  // (cast: set by the messages, so not narrowed to its first value)
  let phase = 'countdown' as DungeonState['phase'];
  let playFrom = 0;
  let hp = 0;
  let channeling = false;
  let cur: Typing | null = null;
  /** The press of the last submit: the next word's pause runs from it (0: from when the word is decided). */
  let gapFrom = 0;
  /** The typist's keys and submits during play, as match events (for `summarize`). */
  const events: MatchEvent[] = [];
  type Typed = { type: 'input'; cts: number; len: number; delta: number; caps: boolean } | { type: 'submit'; cts: number; outcome: 'ok' | 'miss' };
  const log = (body: Typed) => events.push({ ...body, pid: PID, seq: events.length, t: body.cts - playFrom });

  const onMsg = (msg: DungeonS2C) => {
    o.trace?.(clock.now, msg);
    player.see?.(msg, clock.now);
    meter.see(msg);
    switch (msg.t) {
      case 'dgWelcome':
        hp = msg.state.wizard.hp;
        break;
      case 'dgTick':
        hp = msg.hp;
        break;
      case 'dgPhase':
        if (msg.phase === 'playing') playFrom = clock.now;
        phase = msg.phase;
        if (cur) cur.dropped = true;
        break;
      case 'dgWave':
        res.wave = msg.wave;
        res.hpAtWave[msg.wave] = hp;
        break;
      case 'dgWaveCleared':
        hp = msg.hp;
        break;
      case 'dgSpawn':
        kinds.set(msg.monster.id, msg.monster.kind);
        routes.set(msg.monster.id, msg.monster.move);
        if (msg.monster.kind === 'mossling') plate.set(msg.monster.id, 0);
        break;
      case 'dgMove':
        routes.set(msg.monsterId, msg.move);
        break;
      case 'dgStance':
        if (msg.stance.kind === 'rooted') {
          const route = routes.get(msg.monsterId);
          const shot = MONSTERS[kinds.get(msg.monsterId)!].shot;
          if (route && shot) {
            res.rootings++;
            res.rootCover += circlesInRange(moveAt(route, msg.at), o.stage.circles, shot.range).length;
          }
        }
        break;
      case 'dgAction':
        if (msg.kind === 'teleportBegin') (channeling = true), res.teleports++;
        else if (msg.kind === 'teleport') channeling = false;
        else if (msg.kind === 'shield') res.shields++;
        else if (msg.kind === 'ult') res.ults++;
        break;
      case 'dgWindup':
        if (msg.attack === 'melee' && plate.has(msg.monsterId)) {
          res.plateMs.push(plate.get(msg.monsterId)!);
          plate.delete(msg.monsterId);
        }
        break;
      case 'dgStrike':
        hp = msg.hp;
        if (msg.attack === 'shot') res.spores[msg.result]++;
        else if (msg.attack === 'charge') res.charges[msg.result]++;
        if (msg.result === 'hit') {
          const by = res.dmgByWave[res.wave]!;
          if (msg.attack === 'melee') by.melee[kinds.get(msg.monsterId)!] += msg.dmg;
          else if (msg.attack === 'shot' || msg.attack === 'charge') by[msg.attack] += msg.dmg;
        }
        break;
      case 'dgGone':
        routes.delete(msg.monsterId);
        plate.delete(msg.monsterId);
        if (cur && 'monsterId' in cur.intent && cur.intent.monsterId === msg.monsterId) cur.dropped = true;
        break;
      case 'dgRename':
        if (!cur) break;
        if (msg.on === 'monster' && 'monsterId' in cur.intent && cur.intent.monsterId === msg.id && msg.name !== cur.intent.word.toLowerCase()) cur.dropped = true;
        if (msg.on === 'circle' && 'circleId' in cur.intent && cur.intent.circleId === msg.id && msg.name !== cur.intent.word) cur.dropped = true;
        break;
      case 'dgEnd':
        res.result = msg.result;
        res.ms = msg.ms;
        res.wave = msg.wave;
        res.dmgTaken = msg.dmgTaken;
        res.submits = msg.submits;
        res.misses = msg.misses;
        res.chars = msg.chars;
        res.cardWpm = msg.wpm;
        break;
    }
  };

  const Room = o.Room ?? DungeonRoom;
  const room = new Room({
    stage: o.stage,
    weapon: o.weapon,
    wizard: { nick: 'Sim', level: o.level, cosmetics: NO_COSMETICS },
    words: o.words,
    clock: () => clock.now,
    rng: roomRng,
    send: onMsg,
  });
  const t0 = clock.now;

  /** The word as mistyped: one letter changed (same case), and hitting no live name. */
  const mistype = (word: string): string => {
    const live = liveNames(room.state(clock.now));
    const upper = word === word.toUpperCase();
    for (let k = 0; k < 20; k++) {
      const i = Math.floor(rng() * word.length);
      let ch = word[i]!.toLowerCase();
      while (ch === word[i]!.toLowerCase()) ch = LETTERS[Math.floor(rng() * 26)]!;
      const t = word.slice(0, i) + (upper ? ch.toUpperCase() : ch) + word.slice(i + 1);
      if (!live.has(t.toLowerCase())) return t;
    }
    let t = word;
    while (live.has(t.toLowerCase())) t += upper ? 'Q' : 'q';
    return t;
  };

  /** A word decided at `now`: its first key after the pause (from the last submit's press, or from now), then key by key. */
  const start = (intent: Typing['intent'], now: number) => {
    const from = gapFrom || now;
    gapFrom = 0;
    let t = Math.max(now, from + gap());
    const keys: number[] = [];
    for (let i = 0; i < intent.word.length; i++) {
      keys.push(t);
      t += key();
    }
    cur = { intent, keys, submitAt: t, typo: rng() >= o.acc, dropped: false };
  };

  /**
   * The keys of `w` pressed by `until`, as input events (during play only), each also sent to the room (the buffer as
   * typed so far, the press as `cts`; at `now`, after the tick that reached it). Not called twice for one word.
   */
  const logKeys = (w: Typing, until: number, now: number): number => {
    const upper = w.intent.kind === 'ult';
    let n = 0;
    for (const k of w.keys) {
      if (k > until) break;
      n++;
      if (phase !== 'playing') continue;
      log({ type: 'input', cts: k, len: n, delta: 1, caps: upper });
      room.handleInput(w.intent.word.slice(0, n), now, k);
    }
    return n;
  };

  /** After every tick: drop, submit, decide. */
  const act = (now: number) => {
    if (phase !== 'playing' && phase !== 'inscription') return;
    if (cur?.dropped) {
      // what was typed is cleared; the next word's pause runs from now
      const n = logKeys(cur, now, now);
      if (n && phase === 'playing') {
        log({ type: 'input', cts: now, len: 0, delta: -n, caps: false });
        room.handleInput('', now, now);
      }
      cur = null;
    }
    if (cur && now >= cur.submitAt) {
      if (channeling) return;
      const w: Typing = cur;
      // pressed on time (within this tick), or held through a teleport's channel and pressed now
      const press = w.submitAt > now - TICK_MS ? w.submitAt : now;
      logKeys(w, Infinity, now);
      const wasPlaying = phase === 'playing';
      room.handleSubmit(w.typo ? mistype(w.intent.word) : w.intent.word, now, press);
      if (wasPlaying) log({ type: 'submit', cts: press, outcome: w.typo ? 'miss' : 'ok' });
      gapFrom = press;
      cur = null;
      if (room.ended) return;
    }
    if (cur) return;
    const s = room.state(now);
    if (s.phase === 'inscription') {
      const ins = s.inscription!;
      if (ins.done < ins.words.length) start({ kind: 'inscribe', word: ins.words[ins.done]! }, now);
      return;
    }
    const intent = player.decide(s, sight);
    if (intent) start(intent, now);
  };

  const end = t0 + (o.maxMs ?? MAX_RUN_MS);
  while (!room.ended && clock.now < end) {
    clock.now += TICK_MS;
    room.tick(clock.now);
    look(clock.now);
    if (phase === 'playing' && (clock.now - t0) % OVERLAP_SAMPLE_MS === 0) meter.sample(clock.now);
    if (!room.ended) act(clock.now);
  }
  room.close();
  res.summoned = room.summonedCount;
  res.simMs = clock.now - t0;
  res.runWpm = events.length ? summarize(events, metaOf(events[events.length - 1]!.t, o.weapon, o.level)).players[0]!.wpm : null;
  return res;
}
