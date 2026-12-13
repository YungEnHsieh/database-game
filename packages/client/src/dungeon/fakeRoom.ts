/**
 * docs/SPEC-pve-m1-slice.md §2.2, docs/SPEC-pve-m2-stage1.md: `/dungeon?fake=1` — a room in the page that speaks the contract
 * (shared/dungeon.ts), so the page can be built and its look tuned without the server. It follows the rules closely enough for
 * the screen (same messages, same orders, same numbers from shared) but is not the authority: the server's DungeonRoom is.
 * Simplified on purpose:
 * - names come from the short lists below, not the server's word lists;
 * - a monster's way to its place is the straight line, bent round any circle in the way (tangent, then the rim as a
 *   polyline just outside it, M2 §3.4); no other path finding;
 * - places are searched by angle: the circle's edge first (centre at CIRCLE_R + its radius), then rings further out; any two
 *   places keep radiusA + radiusB + MONSTER_SPACE apart (M2 §4.5). One waiting outside moves in when an edge place frees up;
 * - no avoidance between walking monsters (docs/SPEC-pve-avoid.md is the server's: its routes only bend more, the client
 *   follows whatever `dgMove` says).
 *
 * The five staffs and the two controls (docs/SPEC-pve-staffs.md §1.2–§1.5, the messages in its appendix's order): frost stacks
 * slow the walk (`walkSpeed`) and fade one at a time, the third (or the frost ultimate) freezes, any bolt on a frozen monster
 * shatters it; the thunder staff's normal bolt arrives `castMs` after launch, its ultimate marks a monster and strikes it
 * `markMs` later wherever it is, stunning it; a vine seed grows a patch where it lands that bites (`vinesAwake`) and heals.
 * A control stops the monster where it is, cancels the blow it was winding up (its cooldown from that moment) and holds it
 * until both controls have run out.
 *
 * docs/SPEC-pve-stage2.md: the sporebloom (walks into range, roots, marks the wizard's circle every cooldownMs, uproots when the
 * wizard lands out of range) and the greathorn (walks into its trigger, telegraphs a fixed line, dashes along it, stands
 * winded) follow the two tables of its appendix, message for message; range, the cut of a way, the charge's line and the
 * moment it passes the circle come only from shared `inRange`, `cutAtRange`, `chargeLine`, `chargeStrikeAt`. Simplified: no
 * re-routing of other monsters when one stops (重排, docs/SPEC-pve-avoid.md §1.3 is the server's, as above).
 *
 * docs/SPEC-pve-spore-flies.md: a spore, once cast (dgWindup shot), is on its own (`spores`) — it lands on the circle it
 * marked at its `landsAt` (dgStrike with the bloom's id) whatever becomes of the bloom: felled (its dgGone, the dgStrike
 * later), held by a control (no `cancelled`, its cooldown not restarted), uprooting. Only the stage's end (the
 * inscription) takes it away.
 *
 * Positions come only from `moveAt(move, now)` (M2 §3.4): every change of way is a new `move`, sent as `dgMove`.
 *
 * docs/SPEC-pve-vision.md §3: monsters enter on the shared `spawnEdge` just outside the camera's frame.
 * docs/SPEC-pve-full-view.md §4 (and its appendix's message order): the client is told of a monster the moment it enters —
 * its `dgSpawn`, before any other message carrying its id — and of everything about it from then on; `dgTick` lists every
 * monster. No light, no hiding, no exposure.
 *
 * docs/SPEC-pve-stump-summon.md: the stumpback summons mosslings on a clock (rules 1–7 there); it has no root spike.
 *
 * Pure (no DOM): the caller gives the clock, the random source and where messages go, and calls `tick()` every FAKE_TICK_MS.
 */
import {
  CardWpm,
  DUNGEON,
  DUNGEON_WEAPONS,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  FROST_STACKS_TO_FREEZE,
  FROST_THAW_SHATTER_DMG,
  MONSTERS,
  NAME_GRACE_MS,
  NO_COSMETICS,
  RAGE_MAX,
  RAGE_MISS,
  SCORCH_DPS,
  SHIELD_BREAK_INVULN_MS,
  SHIELD_CD_MS,
  SHIELD_MS,
  SHOT_BASE_MS,
  SHOT_SPEED,
  STAGES,
  TELEPORT_DELAY_MS,
  VINE_DPS_PER_LAYER,
  VINE_LIFESTEAL,
  WEAPONS,
  attackFor,
  caseKey,
  chargeLine,
  chargeStrikeAt,
  cutAtRange,
  hpMaxFor,
  inRange,
  isAllCaps,
  moveAt,
  moveEnd,
  nearestFirst,
  scaledDamage,
  spawnEdge,
  vinesAwake,
  walkSpeed,
  type C2S,
  type ChargeLine,
  type Cosmetics,
  type DungeonBolt,
  type DungeonC2S,
  type DungeonCircle,
  type DungeonMonster,
  type DungeonS2C,
  type DungeonScorch,
  type DungeonStance,
  type DungeonState,
  type DungeonSubmitOutcome,
  type DungeonVine,
  type GraceName,
  type MonsterAttack,
  type MonsterDef,
  type MonsterKind,
  type MonsterMove,
  type Side,
  type StageDef,
  isFlawless,
} from '@typewizard/shared';

/** The internal step (the server's TICK_MS); dgTick goes out every DUNGEON.TICK_SYNC_MS. */
export const FAKE_TICK_MS = 50;
/** As the server: dgTick every this many ticks — counted, not measured, so a timer a millisecond late never skips one. */
const SYNC_EVERY = Math.max(1, Math.round(DUNGEON.TICK_SYNC_MS / FAKE_TICK_MS));

/** What the fake room takes: the dungeon's own messages, and typing (input / submit) like the server routes it to the dungeon. */
export type FakeIn = DungeonC2S | Extract<C2S, { t: 'input' | 'submit' }>;

/**
 * Four- and five-letter words for names (monsters take MONSTERS[kind].nameLen, circles StageDef.circleNameLen); the dev
 * stub's grimoire is the ones of them the book holds (docs/SPEC-pve-grimoire.md §2).
 */
export const WORDS = (
  'able acid aged also area army away baby back ball band bank base bath bear beat bell belt best bird blow blue boat body bold bone book boot born boss both bowl ' +
  'burn bush busy cake calm camp card care cart case cash cast cell chip city clay club coal coat code cold cook cool cope copy core cost crew crop dark data ' +
  'dawn deal dear deep deer desk dial dish dock door dose down drag draw drop drum duck dust duty earn east easy edge exit face fact fair fall farm fast ' +
  'fear feed feel file fill film find fine fire firm fish flag flat flow foam fold folk food foot fork form fort free frog fuel full fund gain game gate gear ' +
  'gift girl glad glow goal gold golf good grab gray grew grid grow gulf hair half hall hand hang hard harm hawk head heat herb hero hill hint hold hole home hook ' +
  'hope horn host hour huge hunt idea inch iron item jazz join joke jump jury keen keep kick kind king kite knee knot lake lamp land lane last late lava lawn lead ' +
  'leaf lean left lens life lift like lily lime line link lion list load loan lock loft long look loop lord loud luck lung mail main make mall malt many maps mask ' +
  'amber arrow birch blaze bloom brook cedar chalk charm cliff cloud coral crane creek crown dream drift eagle ember fable field flame flint frost glade grain ' +
  'grove haven hazel heart honey ivory jewel knoll lemon light lilac maple marsh meadow mirth moose north oasis ocean olive orbit otter pearl petal pilot pine ' +
  'plume quail quest raven ridge river robin sable shade shell shore slate spire spark stone storm swift thorn tiger torch trail tulip umber vapor vigil whale'
).split(' ');
const wordsOf = (len: readonly [number, number]) => WORDS.filter((w) => w.length >= len[0] && w.length <= len[1]);

/** A circle's rim walked as a polyline: corners at most this far apart (radians), each just outside the rim (M2 §3.4). */
const ARC_STEP = 0.35;
/** Rings outside a circle's edge, this far apart (centres), searched for a place when the edge is full. */
const OUTER_STEP = 28;
/** Angles tried round a ring when looking for a place (each side of the way it comes from). */
const PLACE_TRIES = 180;

interface Pt {
  x: number;
  y: number;
}

/** Where a monster stands (or will): at circle `circleId`'s edge (`edge`: it can strike) or on a ring further out (it waits). */
interface Place extends Pt {
  circleId: number;
  edge: boolean;
}

/** docs/SPEC-pve-spore-flies.md: a spore in flight — on its own from the cast, its bloom (`monsterId`) still out or not. */
interface Spore {
  monsterId: number;
  circleId: number;
  landsAt: number;
  dmg: number;
  /** Where the bloom stood at the cast (its dgWindup's `from`). */
  from: Pt;
}

interface MonsterSim {
  m: DungeonMonster;
  def: MonsterDef;
  wave: number;
  place: Place | null;
  /**
   * walk: along its move to its place; wait: standing at a place outside the edge; windup: a melee blow coming (`until`);
   * rest: after a blow (`until`: the next wind-up); summon (docs/SPEC-pve-stump-summon.md): standing still, its monsters
   * come out at `until` (`restUntil`: the rest it broke off, at its circle's edge).
   * docs/SPEC-pve-stage2.md — a sporebloom: walk (towards the wizard's circle, its way cut at its range); rooted (its spore
   * in flight, if any, is in the room's `spores`: docs/SPEC-pve-spore-flies.md); uproot (walks again at `until`). A greathorn: walk (cut at its trigger); charge
   * (from the telegraph to the dash's end: its `move` is the dash); winded (`until`).
   */
  mode: 'walk' | 'wait' | 'windup' | 'rest' | 'summon' | 'rooted' | 'uproot' | 'charge' | 'winded';
  until: number;
  /** The monster that summoned it (its dgSpawn's `from`). */
  by?: number;
  /** docs/SPEC-pve-stump-summon.md: the earliest next summon (firstMs after it entered, then everyMs after one completes or is cancelled). */
  summonDue: number;
  /** The rest a summon broke off (its blow due again then; 0: none). */
  restUntil: number;
  /**
   * A sporebloom's (docs/SPEC-pve-stage2.md appendix, decision 1): when it last rooted and began its last cast — its next
   * cast is the later of those + firstMs / cooldownMs (docs/SPEC-pve-spore-flies.md §2: a control restarts no cooldown).
   */
  rootedAt: number;
  castAt: number;
  /** A greathorn's charge under way (decision 4): the marked circle, when it passes its centre, whether that was judged. */
  chargeCircle: number;
  strikeAt: number;
  struck: boolean;
  /** Bolt damage in flight at it (§4.3: names hide once this fells it). */
  pending: number;
  /** Scorch damage not yet taken (fractions add up, whole points come off, §4.4). */
  burn: number;
  /** Vine bites not yet taken (as `burn`, docs/SPEC-pve-staffs.md §1.5). */
  bite: number;
  /** When its frost stacks last changed (one fades FROST_STACK_DECAY_MS later, docs/SPEC-pve-staffs.md §1.3). */
  frostAt: number;
  /**
   * docs/SPEC-pve-staffs.md §1.2: frozen or stunned, standing where the control caught it (its place kept, `mode` the one to
   * pick up afterwards); let go on the first tick both controls have run out.
   */
  held: boolean;
}

/** The later of a monster's two controls: it is held while `now` is before this. */
const heldUntil = (m: DungeonMonster): number => Math.max(m.frozenUntil, m.stunnedUntil);

/**
 * The rest of a way from where it is at `now` (that point first, then the corners still ahead), for the same way walked on at
 * another speed (docs/SPEC-pve-staffs.md §1.3: a frost stack added or faded while it walks).
 */
export function restOfPath(move: MonsterMove, now: number): [number, number][] {
  const p = moveAt(move, now);
  const { path } = move;
  let left = now > move.at && move.speed > 0 ? (move.speed * (now - move.at)) / 1000 : 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (left < len) return [[p.x, p.y], ...path.slice(i).map((q): [number, number] => [q[0], q[1]])];
    left -= len;
  }
  return [[p.x, p.y]];
}

interface BoltSim {
  b: DungeonBolt;
  dmg: number;
}

const dist = (ax: number, ay: number, bx: number, by: number): number => Math.hypot(bx - ax, by - ay);
const TAU = Math.PI * 2;
const norm = (a: number): number => {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
};

/** A circle grown by a body's radius: its centre is kept at least `r` from the disc's centre. */
interface Disc extends Pt {
  r: number;
}

function segDist(a: Pt, b: Pt, d: Pt): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((d.x - a.x) * vx + (d.y - a.y) * vy) / l2)) : 0;
  return Math.hypot(a.x + t * vx - d.x, a.y + t * vy - d.y);
}

/** The disc nearest along a→b that the segment cuts into, if any. */
function firstBlocker(a: Pt, b: Pt, discs: readonly Disc[]): Disc | null {
  let best: Disc | null = null;
  let bestD = Infinity;
  for (const d of discs) {
    if (segDist(a, b, d) >= d.r - 1e-6) continue;
    const da = dist(a.x, a.y, d.x, d.y);
    if (da < bestD) {
      bestD = da;
      best = d;
    }
  }
  return best;
}

/**
 * M2 §3.4: the polyline from `from` to `goal` for a body kept outside every disc. Straight while the way is clear; else to the
 * tangent point on the shorter side, round the rim (corners at radius r ÷ cos(step ÷ 2), so every chord stays outside), and on
 * from where the goal comes into sight. A goal on a rim (a place at that circle's edge) is reached by a last short step in.
 */
export function route(from: Pt, goal: Pt, discs: readonly Disc[]): [number, number][] {
  const path: [number, number][] = [[from.x, from.y]];
  let p = from;
  /** The rim just walked (to walk on along it while the way to the next rim would cut back into it). */
  let prev: { d: Disc; dir: number; a: number; step: number; rv: number } | null = null;
  for (let i = 0; i < 8; i++) {
    let d = firstBlocker(p, goal, discs);
    if (!d) break;
    const dirOf = (o: Disc) => ((p.x - o.x) * (goal.y - o.y) - (p.y - o.y) * (goal.x - o.x) >= 0 ? 1 : -1);
    const tangentOf = (o: Disc, dir: number, q: Pt) => {
      const cd = dist(q.x, q.y, o.x, o.y);
      return Math.atan2(q.y - o.y, q.x - o.x) + (cd > o.r ? dir * Math.acos(o.r / cd) : 0);
    };
    const near = (o: Disc, a: number): Pt => ({ x: o.x + o.r * 1.01 * Math.cos(a), y: o.y + o.r * 1.01 * Math.sin(a) });
    // another circle in the way to this one's tangent point: round that one first
    for (let j = 0; j < 3; j++) {
      const t = near(d, tangentOf(d, dirOf(d), p));
      const d2 = firstBlocker(p, t, discs.filter((o) => o !== d && o !== prev?.d));
      if (!d2) break;
      d = d2;
    }
    const dir = dirOf(d);
    const tangent = (q: Pt) => tangentOf(d!, dir, q);
    let a0 = tangent(p);
    // leaving the last rim for this one: walk on along the last rim until the way here clears it
    for (let k = 0; prev && k < 40; k++) {
      if (segDist(p, near(d, a0), prev.d) >= prev.d.r - 1e-6) break;
      prev.a += prev.dir * prev.step;
      p = { x: prev.d.x + prev.rv * Math.cos(prev.a), y: prev.d.y + prev.rv * Math.sin(prev.a) };
      path.push([p.x, p.y]);
      a0 = tangent(p);
    }
    const gd = dist(goal.x, goal.y, d.x, d.y);
    const ga = Math.atan2(goal.y - d.y, goal.x - d.x);
    const onRim = gd <= d.r + 1e-6;
    let sweep = Infinity;
    for (const e of onRim ? [ga] : [ga + Math.acos(d.r / gd), ga - Math.acos(d.r / gd)]) sweep = Math.min(sweep, norm(dir * (e - a0)));
    const n = Math.max(1, Math.ceil(sweep / ARC_STEP));
    const step = sweep / n;
    const rv = (d.r / Math.cos(step / 2)) * 1.001 + 1e-3;
    for (let k = 0; k <= n; k++) {
      const a = a0 + dir * step * k;
      path.push([d.x + rv * Math.cos(a), d.y + rv * Math.sin(a)]);
    }
    const last = path[path.length - 1]!;
    p = { x: last[0], y: last[1] };
    prev = { d, dir, a: a0 + dir * sweep, step: Math.max(step, 0.05), rv: (d.r / Math.cos(Math.max(step, 0.05) / 2)) * 1.001 + 1e-3 };
    if (onRim) break;
  }
  const last = path[path.length - 1]!;
  if (last[0] !== goal.x || last[1] !== goal.y) path.push([goal.x, goal.y]);
  // a zero-length start (already there) leaves one point: standing
  return path.length === 2 && path[0]![0] === path[1]![0] && path[0]![1] === path[1]![1] ? [path[0]!] : path;
}

export class FakeDungeonRoom {
  private st: DungeonState | null = null;
  private def: StageDef | null = null;
  private sims = new Map<number, MonsterSim>();
  private boltsIn: BoltSim[] = [];
  /** Where each monster that left was last (a bolt still flying at it lands there, `gone`). */
  private lastSeen = new Map<number, Pt>();
  private waveStart: number[] = [];
  private spawned: number[] = [];
  private waveCleared: boolean[] = [];
  private nextId = 1;
  private lastTick = 0;
  /** Ticks since the run started; every SYNC_EVERY-th sends dgTick. */
  private ticks = 0;
  private playingSince = 0;
  /** dgEnd.ms: frozen when the last wave is cleared (the inscription does not count, M2 §3.3). */
  private runMs = 0;
  private teleportWord = '';
  /** The last landing (a blow due before it, resolved in the same tick, still finds the wizard on the circle left). */
  private landing: { at: number; from: number } | null = null;
  /** docs/SPEC-pve-spore-flies.md: every spore in flight (a living bloom's and those whose bloom has left). */
  private spores: Spore[] = [];
  /** A place was freed: monsters waiting outside may move in. */
  private placesFreed = false;
  /** Vine lifesteal not yet healed (fractions add up, whole points heal). */
  private heal = 0;
  private submits = 0;
  private misses = 0;
  private chars = 0;
  private dmgTaken = 0;
  /** docs/SPEC-pve-card-wpm.md: dgEnd.wpm, the server's own accumulator, fed during phase 'playing' only. */
  private card = new CardWpm();

  constructor(
    private readonly clock: () => number,
    private readonly rng: () => number,
    private readonly out: (msg: DungeonS2C) => void,
    private readonly who: { nick: string; level: number; cosmetics: Cosmetics } = { nick: 'You', level: 1, cosmetics: NO_COSMETICS },
    /**
     * Dev only (`/dungeon?fake=1&wave=5`): play starts at this wave (from 0), the ones before it counted as cleared with no
     * heal — to look at the boss (the only monster a frost or thunder bolt does not fell at once) without playing up to it.
     */
    public firstWave = 0,
  ) {}

  /** The state as the server would describe it now (tests). Monsters' x / y are where they were at the last tick. */
  get state(): DungeonState | null {
    return this.st;
  }

  /** docs/SPEC-pve-card-wpm.md: the run's `dgEnd.wpm` so far (the entrance dev stub ends runs of its own with it). */
  get wpm(): number | null {
    return this.card.wpm;
  }

  /** Where every monster wants to stand (tests: the standing rule). */
  places(): { id: number; kind: MonsterKind; place: Place | null; mode: MonsterSim['mode'] }[] {
    return [...this.sims.values()].map((s) => ({ id: s.m.id, kind: s.m.kind, place: s.place, mode: s.mode }));
  }

  receive(msg: FakeIn): void {
    if (msg.t === 'dungeon') {
      if (msg.op === 'start') {
        if (!Object.hasOwn(STAGES, msg.stage) || !DUNGEON_WEAPONS.includes(msg.weapon)) return; // §3.3: ignored, no answer
        this.start(msg.stage, msg.weapon);
      } else if (msg.op === 'leave') this.st = null;
      else if (msg.op === 'set' && this.st) {
        // §3.3 cheat: clamped, no answer (the next dgTick carries it)
        const w = this.st.wizard;
        if (msg.hp !== undefined && Number.isFinite(msg.hp)) w.hp = Math.max(0, Math.min(w.hpMax, Math.round(msg.hp)));
        if (msg.rage !== undefined && Number.isFinite(msg.rage)) w.rage = Math.max(0, Math.min(RAGE_MAX, msg.rage));
        // §3.3: HP set to 0 is a failure, at once (the inscription has no way to fail, M2 §4.6)
        if (w.hp <= 0 && (this.st.phase === 'playing' || this.st.phase === 'countdown')) this.finish('failed', this.clock());
      }
      return;
    }
    if (!this.st) return;
    // docs/SPEC-pve-card-wpm.md: the key's time as the message has it (as the server reads it)
    const cts = msg.cts > 0 ? msg.cts : this.clock();
    if (msg.t === 'input') {
      const w = this.st.wizard;
      if (this.st.phase === 'playing' && msg.text !== w.input) this.card.input(cts, msg.text.length - w.input.length);
      w.input = msg.text;
      return;
    }
    this.submit(msg.text, cts);
  }

  private start(stage: keyof typeof STAGES, weapon: DungeonState['wizard']['weapon']): void {
    const now = this.clock();
    const def = (this.def = STAGES[stage]);
    this.sims.clear();
    this.boltsIn = [];
    this.lastSeen.clear();
    this.waveStart = [];
    this.spawned = def.waves.map(() => 0);
    this.waveCleared = def.waves.map(() => false);
    this.nextId = 1;
    this.submits = this.misses = this.chars = this.dmgTaken = this.heal = 0;
    this.card = new CardWpm();
    this.playingSince = this.runMs = 0;
    this.landing = null;
    this.spores = [];
    this.placesFreed = false;
    const skip = Math.max(0, Math.min(def.waves.length - 1, Math.floor(this.firstWave)));
    for (let i = 0; i < skip; i++) {
      this.spawned[i] = def.waves[i]!.spawns.length;
      this.waveCleared[i] = true;
      this.waveStart[i] = now;
    }
    const hpMax = hpMaxFor(this.who.level);
    const st: DungeonState = {
      stage,
      phase: 'countdown',
      phaseEndsAt: now + DUNGEON.COUNTDOWN_MS,
      now,
      wave: -1,
      waveEndsAt: 0,
      playStartedAt: 0,
      clearedAt: 0,
      circles: [],
      monsters: [],
      wizard: {
        nick: this.who.nick,
        weapon,
        level: this.who.level,
        hp: hpMax,
        hpMax,
        attack: attackFor(this.who.level),
        rage: 0,
        input: '',
        circleId: def.start,
        teleportTo: null,
        teleportAt: 0,
        landedAt: now,
        shieldUntil: 0,
        shieldBroken: false,
        shieldCdUntil: 0,
        cosmetics: this.who.cosmetics,
      },
      bolts: [],
      scorches: [],
      vines: [],
      inscription: null,
      dmgTaken: 0,
    };
    this.st = st;
    const circleWords = wordsOf(def.circleNameLen);
    for (const [id, c] of def.circles.entries()) {
      const circle: DungeonCircle = { id, x: c.x, y: c.y, name: '', nextName: '', graceNames: [] };
      st.circles.push(circle);
      circle.name = this.word(circleWords, now);
      circle.nextName = this.word(circleWords, now);
    }
    this.lastTick = now;
    this.ticks = 0;
    this.out({ t: 'dgWelcome', state: structuredClone(st) });
  }

  /** A word no current, next or grace name uses (§4.2). */
  private word(list: readonly string[], now: number): string {
    const used = new Set<string>();
    for (const o of [...(this.st?.circles ?? []), ...(this.st?.monsters ?? [])]) {
      used.add(o.name);
      if ('nextName' in o) used.add(o.nextName);
      for (const g of o.graceNames) if (now < g.until) used.add(g.name);
    }
    const free = list.filter((w) => !used.has(w));
    const pool = free.length ? free : list;
    return pool[Math.floor(this.rng() * pool.length)]!;
  }

  private graceOf(old: GraceName[], name: string, now: number): GraceName[] {
    const kept = old.filter((g) => now < g.until);
    if (name) kept.push({ name, until: now + NAME_GRACE_MS });
    return kept;
  }

  private renameCircle(c: DungeonCircle, now: number): void {
    c.graceNames = this.graceOf(c.graceNames, c.name, now);
    c.name = c.nextName;
    c.nextName = this.word(wordsOf(this.def!.circleNameLen), now);
    this.out({ t: 'dgRename', on: 'circle', id: c.id, name: c.name, nextName: c.nextName, graceNames: [...c.graceNames], at: now });
  }

  /** §4.2 / §4.3: a monster shot at takes a new name — or none at all when the bolts in flight fell it. */
  private renameMonster(s: MonsterSim, now: number): void {
    const m = s.m;
    if (s.pending >= m.hp) {
      m.name = '';
      m.graceNames = [];
    } else {
      m.graceNames = this.graceOf(m.graceNames, m.name, now);
      m.name = this.word(wordsOf(s.def.nameLen), now);
    }
    this.out({ t: 'dgRename', on: 'monster', id: m.id, name: m.name, graceNames: [...m.graceNames], at: now });
  }

  // ---------------------------------------------------------------- §4.1 submits

  /** `cts`: the submit's time for the card's WPM (docs/SPEC-pve-card-wpm.md). */
  private submit(text: string, cts: number): void {
    const st = this.st;
    if (!st) return;
    if (st.phase === 'inscription') return this.inscribe(text);
    if (st.phase !== 'playing') return;
    const w = st.wizard;
    if (w.teleportTo !== null) return; // the client queues words during the channel
    const now = this.clock();
    const card = (o: DungeonSubmitOutcome) => this.card.submit(cts, o);
    this.submits++;
    w.input = '';
    const key = caseKey(text);
    const caps = key !== null && isAllCaps(text);
    const live = (g: GraceName) => now < g.until;
    const mon = key ? [...this.sims.values()].find((s) => s.m.name === key) ?? [...this.sims.values()].find((s) => s.m.graceNames.some((g) => live(g) && g.name === key)) : undefined;
    const circ = key && !mon ? st.circles.find((c) => c.name === key) ?? st.circles.find((c) => c.graceNames.some((g) => live(g) && g.name === key)) : undefined;
    if (caps && (mon || circ) && w.rage < RAGE_MAX) {
      // §3.3: not a miss in dgEnd's count (it is a submit)
      card('rageNotFull');
      this.out({ t: 'dgFeedback', kind: 'rageNotFull' });
      this.out({ t: 'dgMiss', rage: w.rage });
      return;
    }
    const mine = st.circles.find((c) => c.id === w.circleId)!;
    if (mon) {
      this.chars += text.length;
      card(caps ? 'ult' : 'shot');
      if (caps) {
        w.rage = 0;
        this.out({ t: 'dgAction', kind: 'ult', from: mine.id, to: -1, word: text, rage: 0 });
        // docs/SPEC-pve-staffs.md §1.5: the vine staff's seeds — the typed monster's first, the rest nearest my circle
        if (w.weapon === 'vine') return this.sow(mine, mon, mine, text, now);
      }
      this.launch(mine, mon, null, caps, text, now);
      return;
    }
    if (circ && circ.id !== mine.id) {
      this.chars += text.length;
      card(caps ? 'ult' : 'teleport');
      if (caps) {
        w.rage = 0;
        this.out({ t: 'dgAction', kind: 'ult', from: mine.id, to: circ.id, word: text, rage: 0 });
        // docs/SPEC-pve-staffs.md §1.4: the thunder staff marks the monster nearest that circle; §1.5: the vine staff's seeds
        // go to the monsters nearest it (none out: one to its centre); the others land on its centre
        if (w.weapon === 'thunder') this.markNearest(mine, circ, text, now);
        else if (w.weapon === 'vine') this.sow(mine, null, circ, text, now);
        else this.launch(mine, null, circ, true, text, now);
        return;
      }
      w.teleportTo = circ.id;
      w.teleportAt = now + TELEPORT_DELAY_MS;
      this.teleportWord = text;
      this.out({ t: 'dgAction', kind: 'teleportBegin', from: mine.id, to: circ.id, word: text, startedAt: now, at: w.teleportAt });
      this.renameCircle(circ, now);
      return;
    }
    if (circ) {
      if (caps) {
        // §4.1: a self-cast — the fire staff leaves its ultimate's scorch round me, the wand (and the frost staff) does nothing;
        // docs/SPEC-pve-staffs.md §1.4–§1.5: the thunder staff marks the monster nearest me, the vine staff's seeds go to the
        // monsters nearest me (none out: one lands on my circle's centre; its dgRename after the dgBolt); the rage is spent
        // either way
        this.chars += text.length;
        card('ult');
        w.rage = 0;
        this.out({ t: 'dgAction', kind: 'ult', from: mine.id, to: mine.id, word: text, rage: 0 });
        if (w.weapon === 'vine') return this.sow(mine, null, mine, text, now);
        if (w.weapon === 'thunder') return this.markNearest(mine, mine, text, now);
        if (w.weapon === 'fire') this.scorch(mine.x, mine.y, true, now);
        this.renameCircle(mine, now);
        return;
      }
      if (now < w.shieldCdUntil) {
        card('shieldCd');
        this.out({ t: 'dgFeedback', kind: 'shieldCd' });
        return;
      }
      this.chars += text.length;
      card('shield');
      w.shieldUntil = now + SHIELD_MS;
      w.shieldBroken = false;
      w.shieldCdUntil = now + SHIELD_CD_MS;
      this.out({ t: 'dgAction', kind: 'shield', from: mine.id, to: mine.id, word: text, until: w.shieldUntil, cdUntil: w.shieldCdUntil });
      this.renameCircle(mine, now);
      return;
    }
    // a miss: −RAGE_MISS, never below 0, nothing at full (§4.6)
    card('miss');
    this.misses++;
    if (w.rage < RAGE_MAX) w.rage = Math.max(0, w.rage - RAGE_MISS);
    this.out({ t: 'dgMiss', rage: w.rage });
  }

  /** M2 §4.6: the current word, any case — right: dgInscribe (the last one ends the run); wrong: a dgMiss that takes nothing. Counts in nothing. */
  private inscribe(text: string): void {
    const st = this.st!;
    const ins = st.inscription!;
    st.wizard.input = '';
    if (text.toLowerCase() !== ins.words[ins.done]) {
      this.out({ t: 'dgMiss', rage: st.wizard.rage });
      return;
    }
    ins.done++;
    this.out({ t: 'dgInscribe', done: ins.done });
    if (ins.done >= ins.words.length) this.finish('cleared', this.clock());
  }

  /** §4.3: a bolt from my circle at a monster (or, an ultimate, at a circle's centre), then the monster's (or circle's) dgRename. */
  private launch(from: DungeonCircle, target: MonsterSim | null, at: DungeonCircle | null, ult: boolean, word: string, now: number): void {
    this.fly(from, target, at, ult, word, now);
    if (target) this.renameMonster(target, now);
    else this.renameCircle(at!, now);
  }

  /** §4.3: the bolt alone — launched (dgBolt), flight time fixed now, its damage counted on the target as pending. */
  private fly(from: DungeonCircle, target: MonsterSim | null, at: DungeonCircle | null, ult: boolean, word: string, now: number): void {
    const st = this.st!;
    const w = st.wizard;
    const def = WEAPONS[w.weapon];
    const tp = target ? this.pos(target, now) : at!;
    const x = tp.x;
    const y = tp.y;
    // docs/SPEC-pve-staffs.md §1.4: the thunder staff's arrive castMs (normal, whatever the distance) or markMs (ultimate) later
    const flight =
      w.weapon === 'thunder'
        ? ult
          ? (def.ult.markMs ?? 0)
          : (def.castMs ?? 0)
        : Math.round((SHOT_BASE_MS + dist(from.x, from.y, x, y) / SHOT_SPEED) / def.speedMul);
    const b: DungeonBolt = { id: this.nextId++, monsterId: target ? target.m.id : null, fromCircle: from.id, x, y, weapon: w.weapon, ult, word, launchAt: now, arriveAt: now + flight };
    // docs/SPEC-pve-staffs.md §1.5: the vine staff's ultimate is one more seed (its power)
    const dmg = scaledDamage(ult && w.weapon !== 'vine' ? (def.ult.power ?? def.power) : def.power, w.attack);
    this.boltsIn.push({ b, dmg: target ? dmg : 0 });
    st.bolts.push(b);
    this.out({ t: 'dgBolt', bolt: { ...b } });
    if (target) target.pending += dmg;
  }

  /** The monsters out, in `nearestFirst` order round `c` now (the server's order: names not put away first). */
  private nearest(c: Pt, now: number, but: MonsterSim | null = null): MonsterSim[] {
    const out = [...this.sims.values()].filter((s) => s !== but);
    return nearestFirst(out, (s) => ({ id: s.m.id, name: s.m.name, ...this.pos(s, now) }), c);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.5 (appendix): the vine ultimate — up to DUNGEON.VINE_ULT_SEEDS seeds, one per monster: the
   * typed monster's first, then the monsters nearest circle `c`; every dgBolt, then the typed monster's dgRename and an
   * empty one for each other monster the bolts in flight now fell; a typed circle (`typed` null) is renamed last. No
   * monster out: one seed to `c`'s centre.
   */
  private sow(mine: DungeonCircle, typed: MonsterSim | null, c: DungeonCircle, word: string, now: number): void {
    const targets = [...(typed ? [typed] : []), ...this.nearest(c, now, typed)].slice(0, DUNGEON.VINE_ULT_SEEDS);
    if (!targets.length) return this.launch(mine, null, c, true, word, now);
    for (const s of targets) this.fly(mine, s, null, true, word, now);
    for (const s of targets) if (s === typed || (s.m.name && s.pending >= s.m.hp)) this.renameMonster(s, now);
    if (!typed) this.renameCircle(c, now);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.4 (appendix, decision 3): the thunder ultimate typed at circle `c` marks the monster nearest
   * its centre at this moment (`nearestFirst`: names not put away first; centre to centre; a tie: the smaller id) — its name
   * goes only if the bolts in flight now fell it — then the circle takes its next name. No monster out: no bolt, only the
   * rename.
   */
  private markNearest(mine: DungeonCircle, c: DungeonCircle, word: string, now: number): void {
    const st = this.st!;
    const w = st.wizard;
    const best = this.nearest(c, now)[0];
    if (best) {
      const def = WEAPONS.thunder;
      const dmg = scaledDamage(def.ult.power ?? def.power, w.attack);
      const b: DungeonBolt = { id: this.nextId++, monsterId: best.m.id, fromCircle: mine.id, x: best.m.x, y: best.m.y, weapon: 'thunder', ult: true, word, launchAt: now, arriveAt: now + (def.ult.markMs ?? 0) };
      this.boltsIn.push({ b, dmg });
      st.bolts.push(b);
      this.out({ t: 'dgBolt', bolt: { ...b } });
      best.pending += dmg;
      if (best.m.name && best.pending >= best.m.hp) this.renameMonster(best, now);
    }
    this.renameCircle(c, now);
  }

  /** docs/SPEC-pve-staffs.md §1.5: a vine seed landed at (x, y) — a patch grows there (dgVine, right after its dgBoltResult). */
  private grow(x: number, y: number, now: number): void {
    const v: DungeonVine = { id: this.nextId++, x, y, r: DUNGEON.VINE_R, from: now, until: now + DUNGEON.VINE_PATCH_MS };
    this.st!.vines.push(v);
    this.out({ t: 'dgVine', vine: { ...v } });
  }

  private scorch(x: number, y: number, ult: boolean, now: number): void {
    const def = WEAPONS.fire;
    const ms = ult ? (def.ult.scorchMs ?? 0) : (def.onHit.scorchMs ?? 0);
    const s: DungeonScorch = { id: this.nextId++, x, y, r: ult ? DUNGEON.ULT_SCORCH_R : DUNGEON.SCORCH_R, from: now, until: now + ms };
    this.st!.scorches.push(s);
    this.out({ t: 'dgScorch', scorch: { ...s } });
  }

  // ---------------------------------------------------------------- the clock

  tick(): void {
    const st = this.st;
    if (!st || this.over()) return;
    const now = this.clock();
    const dt = Math.max(0, now - this.lastTick);
    this.lastTick = now;
    st.now = now;
    if (st.phase === 'countdown') {
      if (now >= st.phaseEndsAt) {
        st.phase = 'playing';
        st.phaseEndsAt = 0;
        this.playingSince = now;
        this.out({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 });
        this.startWave(this.waveCleared.findIndex((c) => !c), now);
      }
    }
    if (st.phase === 'playing') {
      this.spawnDue(now);
      this.land(now);
      for (const s of this.sims.values()) this.pos(s, now);
      this.moveIn(now);
      this.fade(now);
      this.monsters(now);
      // a blow that took the last HP ended the run there: nothing follows its dgEnd
      if (!this.over()) this.arrive(now);
      if (!this.over()) this.burn(now, dt);
      if (!this.over()) this.bite(now, dt);
      if (!this.over()) this.waves(now);
      if (st.wizard.hp <= 0) this.finish('failed', now);
    }
    // §3.3: ticks during the countdown (and the inscription) too, none once it has ended
    this.ticks++;
    if (this.ticks % SYNC_EVERY === 0 && !this.over()) {
      this.out({ t: 'dgTick', now, hp: st.wizard.hp, rage: st.wizard.rage, monsters: st.monsters.map((m): [number, number] => [m.id, m.hp]) });
    }
  }

  private over(): boolean {
    const p = this.st?.phase;
    return p === 'cleared' || p === 'failed';
  }

  private finish(result: 'cleared' | 'failed', now: number): void {
    const st = this.st!;
    if (this.over()) return;
    if (result === 'failed') this.runMs = this.playingSince ? now - this.playingSince : 0;
    st.phase = result;
    st.phaseEndsAt = 0;
    this.out({ t: 'dgPhase', phase: result, phaseEndsAt: 0 });
    this.out({
      t: 'dgEnd',
      result,
      ms: this.runMs,
      wave: st.wave,
      submits: this.submits,
      misses: this.misses,
      chars: this.chars,
      wpm: this.card.wpm,
      dmgTaken: this.dmgTaken,
      // docs/SPEC-pve-flawless.md §1: as the server judges it
      ...(isFlawless(result, this.dmgTaken) ? { flawless: true as const } : {}),
    });
  }

  private startWave(i: number, now: number): void {
    const st = this.st!;
    const def = this.def!;
    st.wave = i;
    this.waveStart[i] = now;
    st.waveEndsAt = i < def.waves.length - 1 ? now + def.waves[i]!.limitMs : 0;
    this.out({ t: 'dgWave', wave: i, waveEndsAt: st.waveEndsAt });
  }

  private spawnDue(now: number): void {
    const st = this.st!;
    const def = this.def!;
    for (let w = 0; w <= st.wave; w++) {
      const list = def.waves[w]!.spawns;
      while (this.spawned[w]! < list.length && now - this.waveStart[w]! >= list[this.spawned[w]!]!.atMs) {
        if (st.monsters.length >= DUNGEON.MONSTER_CAP) return;
        const sp = list[this.spawned[w]!]!;
        this.spawn(sp.kind, w, this.edgePoint(sp.side, MONSTERS[sp.kind].radius), now);
        this.spawned[w]!++;
      }
    }
  }

  /**
   * docs/SPEC-pve-vision.md §3: a random point of `side`'s spawn line (shared `spawnEdge`: SPAWN_OUT + its radius outside the
   * camera's frame) at least SPAWN_MIN_DIST from the wizard's circle and clear of every other monster's body (radiusA + radiusB
   * + MONSTER_SPACE).
   */
  private edgePoint(side: Side, r: number): Pt {
    const st = this.st!;
    const now = this.clock();
    const mine = st.circles.find((c) => c.id === st.wizard.circleId)!;
    const [a, b] = spawnEdge(st.circles, side, r);
    const at = (u: number): Pt => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
    const bodies = [...this.sims.values()].map((o) => ({ ...this.pos(o, now), r: o.def.radius }));
    const ok = (p: Pt) =>
      dist(p.x, p.y, mine.x, mine.y) >= DUNGEON.SPAWN_MIN_DIST &&
      st.circles.every((c) => dist(p.x, p.y, c.x, c.y) >= DUNGEON.CIRCLE_R + r) &&
      bodies.every((o) => dist(p.x, p.y, o.x, o.y) >= r + o.r + DUNGEON.MONSTER_SPACE);
    for (let i = 0; i < 40; i++) {
      const p = at(this.rng());
      if (ok(p)) return p;
    }
    // (crowded) the point of that line farthest from the wizard
    let best = at(0);
    for (let i = 1; i <= 20; i++) {
      const p = at(i / 20);
      if (dist(p.x, p.y, mine.x, mine.y) > dist(best.x, best.y, mine.x, mine.y)) best = p;
    }
    return best;
  }

  private spawn(kind: MonsterKind, wave: number, at: Pt, now: number, from?: number): void {
    const st = this.st!;
    const def = MONSTERS[kind];
    const m: DungeonMonster = {
      id: this.nextId++,
      kind,
      x: at.x,
      y: at.y,
      move: { at: now, speed: def.speed, path: [[at.x, at.y]] },
      hp: def.hp,
      hpMax: def.hp,
      name: this.word(wordsOf(def.nameLen), now),
      graceNames: [],
      windup: null,
      frostStacks: 0,
      frozenUntil: 0,
      stunnedUntil: 0,
    };
    st.monsters.push(m);
    const s: MonsterSim = {
      m,
      def,
      wave,
      place: null,
      mode: 'walk',
      until: 0,
      ...(from !== undefined ? { by: from } : {}),
      summonDue: now + (def.summon?.firstMs ?? 0),
      restUntil: 0,
      rootedAt: 0,
      castAt: -Infinity,
      chargeCircle: -1,
      strikeAt: 0,
      struck: false,
      pending: 0,
      burn: 0,
      bite: 0,
      frostAt: 0,
      held: false,
    };
    this.sims.set(m.id, s);
    const ranged = s.def.shot || s.def.charge;
    const within = ranged ? this.approach(s, now, false) : (this.goFor(s, now, false), false);
    // docs/SPEC-pve-full-view.md §4: told of the moment it enters, wherever that is (`from`: its summoner)
    this.pos(s, now);
    this.out({ t: 'dgSpawn', monster: structuredClone(s.m), ...(from !== undefined ? { from } : {}) });
    // docs/SPEC-pve-stage2.md (appendix, decision 16): entering already in range — it roots (or telegraphs) right after
    if (within) {
      if (s.def.shot) this.root(s, now);
      else this.telegraph(s, now);
    }
  }

  // ---------------------------------------------------------------- §4.5 places and ways (M2 §3.4, §4.5)

  /** Where it is now (`moveAt`, the one position function); kept in m.x / m.y. */
  private pos(s: MonsterSim, now: number): Pt {
    const p = moveAt(s.m.move, now);
    s.m.x = p.x;
    s.m.y = p.y;
    return p;
  }

  private discs(r: number): Disc[] {
    return this.st!.circles.map((c) => ({ x: c.x, y: c.y, r: DUNGEON.CIRCLE_R + r }));
  }

  /**
   * A new way from where it is now, at its walking speed with its frost stacks (docs/SPEC-pve-staffs.md §1.3, `walkSpeed`);
   * `send`: as a dgMove (a spawn's first way rides on its dgSpawn).
   */
  private setMove(s: MonsterSim, path: [number, number][], now: number, send = true): void {
    const move: MonsterMove = { at: now, speed: walkSpeed(s.def, s.m.frostStacks), path };
    s.m.move = move;
    if (send) this.out({ t: 'dgMove', monsterId: s.m.id, move: structuredClone(move) });
  }

  /**
   * M2 §4.5: a free place at circle `c` for `s` — on the edge (centre CIRCLE_R + its radius out), else on a ring further out;
   * the angle nearest the way it comes from. Free: inside the field, outside every circle, and radiusA + radiusB +
   * MONSTER_SPACE from every other monster's place. `edgeOnly`: only the edge (null if none).
   */
  private findPlace(s: MonsterSim, c: DungeonCircle, from: Pt, edgeOnly: boolean): Place | null {
    const r = s.def.radius;
    const { w: W, h: H } = this.def!.field;
    const others = [...this.sims.values()].filter((o) => o !== s && o.place);
    const free = (x: number, y: number) =>
      x >= r &&
      x <= W - r &&
      y >= r &&
      y <= H - r &&
      this.st!.circles.every((o) => dist(x, y, o.x, o.y) >= DUNGEON.CIRCLE_R + r - 1e-9) &&
      others.every((o) => dist(x, y, o.place!.x, o.place!.y) >= r + o.def.radius + DUNGEON.MONSTER_SPACE - 1e-9);
    const a0 = Math.atan2(from.y - c.y, from.x - c.x);
    for (let ring = 0; ring <= (edgeOnly ? 0 : 30); ring++) {
      const R = DUNGEON.CIRCLE_R + r + ring * OUTER_STEP;
      const step = Math.PI / PLACE_TRIES;
      for (let k = 0; k <= PLACE_TRIES; k++) {
        for (const sgn of k ? [1, -1] : [1]) {
          const a = a0 + sgn * k * step;
          const x = c.x + R * Math.cos(a);
          const y = c.y + R * Math.sin(a);
          if (free(x, y)) return { circleId: c.id, x, y, edge: ring === 0 };
        }
      }
    }
    return null;
  }

  /** Go for the wizard's circle: a place there (kept if it has one already) and the way to it. */
  private goFor(s: MonsterSim, now: number, send = true): void {
    const st = this.st!;
    const c = st.circles.find((x) => x.id === st.wizard.circleId)!;
    const p = this.pos(s, now);
    if (!s.place || s.place.circleId !== c.id) {
      if (s.place) this.placesFreed = true;
      s.place = null;
      s.place = this.findPlace(s, c, p, false);
    }
    s.mode = 'walk';
    const goal = s.place ?? p;
    this.setMove(s, route(p, goal, this.discs(s.def.radius)), now, send);
  }

  /** §4.5: the wizard landed — every monster turns (a blow already coming still lands where it was aimed; a summon is finished first). */
  private land(now: number): void {
    const st = this.st!;
    const w = st.wizard;
    if (w.teleportTo === null || now < w.teleportAt) return;
    const from = w.circleId;
    this.landing = { at: w.teleportAt, from };
    w.circleId = w.teleportTo;
    w.teleportTo = null;
    w.landedAt = w.teleportAt;
    this.out({ t: 'dgAction', kind: 'teleport', from, to: w.circleId, word: this.teleportWord, at: w.teleportAt });
    const c = st.circles.find((x) => x.id === w.circleId)!;
    // docs/SPEC-pve-staffs.md §1.2: one held by a control turns only once it is let go; docs/SPEC-pve-stage2.md (appendix):
    // a sporebloom walking or rooted with no spore of its own in flight, a greathorn walking — the others (its spore flying,
    // uprooting, telegraphing, dashing, winded) say nothing now and look again when that is over
    const turning = [...this.sims.values()].filter((s) =>
      s.held ? false : s.def.shot ? s.mode === 'walk' || (s.mode === 'rooted' && !this.sporeOf(s.m.id)) : s.def.charge ? s.mode === 'walk' : s.mode !== 'windup' && s.mode !== 'summon',
    );
    for (const s of turning) s.place = null;
    this.placesFreed = true;
    // nearest first: they take the edge places
    for (const s of turning.sort((a, b) => dist(a.m.x, a.m.y, c.x, c.y) - dist(b.m.x, b.m.y, c.x, c.y) || a.m.id - b.m.id)) {
      if (s.def.shot) {
        // rooted: still in range, nothing (its next shot aims at the new circle); out of range, it uproots. Walking: on
        // towards the new circle, or — already in its range — it stops there and roots
        if (s.mode === 'rooted') {
          if (!this.within(s, now)) this.uproot(s, now);
        } else if (this.approach(s, now)) this.root(s, now);
      } else if (s.def.charge) {
        if (this.approach(s, now)) this.telegraph(s, now);
      } else this.goFor(s, now);
    }
  }

  /** §4.5: when a place on the edge frees up, the nearest monster waiting (or walking) further out moves in. */
  private moveIn(now: number): void {
    if (!this.placesFreed) return;
    this.placesFreed = false;
    const st = this.st!;
    const c = st.circles.find((x) => x.id === st.wizard.circleId)!;
    const outside = [...this.sims.values()]
      .filter((s) => s.place && !s.place.edge && s.place.circleId === c.id && !s.held && (s.mode === 'walk' || s.mode === 'wait'))
      .sort((a, b) => dist(a.m.x, a.m.y, c.x, c.y) - dist(b.m.x, b.m.y, c.x, c.y) || a.m.id - b.m.id);
    for (const s of outside) {
      const p = this.findPlace(s, c, { x: s.m.x, y: s.m.y }, true);
      if (!p) continue;
      s.place = p;
      s.mode = 'walk';
      this.setMove(s, route({ x: s.m.x, y: s.m.y }, p, this.discs(s.def.radius)), now);
    }
  }

  private monsters(now: number): void {
    const w = this.st!.wizard;
    // docs/SPEC-pve-spore-flies.md: the spores whose bloom has left land in the turn that bloom would have had (by id)
    const orphans = this.spores.filter((sp) => !this.sims.has(sp.monsterId)).sort((a, b) => a.monsterId - b.monsterId);
    const orphansBefore = (id: number): void => {
      while (orphans.length && orphans[0]!.monsterId < id && !this.over()) this.sporeFalls(orphans.shift()!, now);
    };
    for (const s of [...this.sims.values()]) {
      orphansBefore(s.m.id);
      if (this.over()) return;
      if (!this.sims.has(s.m.id)) continue;
      if (s.def.shot) {
        this.bloomStep(s, now);
        continue;
      }
      if (s.def.charge) {
        this.stagStep(s, now);
        continue;
      }
      if (s.held) {
        // docs/SPEC-pve-staffs.md §1.2: nothing moves or winds up until both controls have run out (no message says so)
        if (now < heldUntil(s.m)) continue;
        this.letGo(s, now);
        continue;
      }
      // docs/SPEC-pve-stump-summon.md rules 1, 3, 5: due, not raising its arm, fewer than maxAlive of its own out
      const sm = s.def.summon;
      if (sm && s.mode !== 'summon' && s.mode !== 'windup' && now >= s.summonDue && this.ownAlive(s) < sm.maxAlive) {
        this.beginSummon(s, now);
        continue;
      }
      switch (s.mode) {
        case 'windup':
          if (now >= s.until) this.strike(s, now);
          break;
        case 'summon':
          if (now >= s.until) this.completeSummon(s, now);
          break;
        case 'rest':
          if (s.place?.circleId !== w.circleId) this.goFor(s, now);
          else if (now >= s.until) this.windup(s, now);
          break;
        case 'wait':
          if (s.place?.circleId !== w.circleId) this.goFor(s, now);
          break;
        case 'walk': {
          if (s.place?.circleId !== w.circleId) {
            this.goFor(s, now);
            break;
          }
          if (now >= moveEnd(s.m.move)) {
            if (s.place?.edge) this.windup(s, now);
            else s.mode = 'wait';
          }
          break;
        }
      }
    }
    orphansBefore(Infinity);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.2: a control just caught `s` (not held before) — it is held; the blow it was winding up is
   * cancelled with its cooldown from now (a melee blow: it rests restMs; a summon, docs/SPEC-pve-stump-summon.md rule 4:
   * everyMs before the next, the rest it broke off kept). docs/SPEC-pve-spore-flies.md §2: a sporebloom's spore already cast
   * is not cancelled (it lands at its time) and its cooldown is not restarted. Returns
   * what dgStatus carries as `cancelled`, and whether it was walking (it stops: a one-point dgMove after the dgStatus).
   */
  private hold(s: MonsterSim, now: number): { cancelled?: MonsterAttack; stop: boolean } {
    s.held = true;
    const out: { cancelled?: MonsterAttack; stop: boolean } = { stop: false };
    if (s.mode === 'windup') {
      out.cancelled = 'melee';
      s.mode = 'rest';
      s.until = now + s.def.melee!.restMs;
    } else if (s.mode === 'summon') {
      out.cancelled = 'summon';
      s.mode = 'walk';
      s.until = s.restUntil;
      s.summonDue = now + s.def.summon!.everyMs;
    } else if (s.mode === 'charge' && now < s.m.move.at) {
      // the telegraph (before line.dashAt) is cancelled and its dash withdrawn (a one-point dgMove); a dash under way is not
      out.cancelled = 'charge';
      s.mode = 'walk';
      out.stop = true;
    } else if (s.mode === 'walk') out.stop = now < moveEnd(s.m.move);
    if (out.cancelled) s.m.windup = null;
    return out;
  }

  /**
   * docs/SPEC-pve-staffs.md §1.2, control over: at the edge of the wizard's circle (on its place) it rests until its rest is over
   * (a dgWindup at once if it is); anywhere else it goes for the circle the wizard stands on now (dgMove).
   */
  private letGo(s: MonsterSim, now: number): void {
    s.held = false;
    if (s.def.shot) {
      // docs/SPEC-pve-stage2.md (appendix, decision 3): uprooting — the whole uprootMs again; rooted — out of range it uproots
      // now (in range: nothing, its cooldown decides); stopped on its way — rooted if in range, else on its way
      if (s.mode === 'uproot') this.uproot(s, now);
      else if (s.mode === 'rooted') {
        if (!this.within(s, now)) this.uproot(s, now);
      } else if (this.within(s, now)) this.root(s, now);
      else this.approach(s, now);
      return;
    }
    if (s.def.charge) {
      // decision 11: a dash runs to its end and it stands winded whatever holds it; it moves again once both are over
      if (s.mode === 'charge' || (s.mode === 'winded' && now < s.until)) return;
      this.stagNext(s, now);
      return;
    }
    const w = this.st!.wizard;
    const p = this.pos(s, now);
    if (s.place && s.place.edge && s.place.circleId === w.circleId && dist(p.x, p.y, s.place.x, s.place.y) < 1e-6) {
      s.mode = 'rest';
      if (now >= s.until) this.windup(s, now);
      return;
    }
    this.goFor(s, now);
  }

  /** docs/SPEC-pve-staffs.md §1.3: still walking (its way not walked to the end): a change of speed is a new way. */
  private walking(s: MonsterSim, now: number): boolean {
    return !s.held && s.mode === 'walk' && now < moveEnd(s.m.move);
  }

  private sendStatus(s: MonsterSim, now: number, cancelled?: MonsterAttack): void {
    const m = s.m;
    this.out({ t: 'dgStatus', monsterId: m.id, frostStacks: m.frostStacks, frozenUntil: m.frozenUntil, stunnedUntil: m.stunnedUntil, ...(cancelled ? { cancelled } : {}), at: now });
  }

  /** docs/SPEC-pve-staffs.md §1.3: a frost stack fades FROST_STACK_DECAY_MS after the latest change (dgStatus; walking: the faster way). */
  private fade(now: number): void {
    for (const s of this.sims.values()) {
      if (s.m.frostStacks <= 0 || now < s.frostAt + FROST_STACK_DECAY_MS) continue;
      s.m.frostStacks--;
      s.frostAt = now;
      this.sendStatus(s, now);
      if (this.walking(s, now)) this.setMove(s, restOfPath(s.m.move, now), now);
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.2–§1.4 and its appendix: what a bolt that struck `s` (and left it alive) does to its stacks and
   * controls — the shatter already taken (`shattered`: frozenUntil = now). dgStatus, then this monster's dgMove (stopped, or
   * the same way at the new speed, or — let go by the shatter — on its way again / a dgWindup).
   */
  private afflict(s: MonsterSim, b: DungeonBolt, shattered: boolean, now: number): void {
    const m = s.m;
    const def = WEAPONS[b.weapon];
    const stacks0 = m.frostStacks;
    let changed = shattered;
    if (shattered) m.frozenUntil = now;
    const freeze = (ms: number) => {
      m.frostStacks = 0;
      m.frozenUntil = Math.max(m.frozenUntil, now + ms);
      s.frostAt = now;
      changed = true;
    };
    if (b.weapon === 'frost') {
      if (b.ult) freeze(def.ult.freezeMs ?? FROST_STACK_FREEZE_MS);
      else if (!shattered) {
        if (m.frostStacks + 1 >= FROST_STACKS_TO_FREEZE) freeze(FROST_STACK_FREEZE_MS);
        else {
          m.frostStacks++;
          s.frostAt = now;
          changed = true;
        }
      }
    } else if (b.weapon === 'thunder' && b.ult) {
      m.stunnedUntil = Math.max(m.stunnedUntil, now + (def.ult.stunMs ?? 0));
      changed = true;
    }
    if (!changed) return;
    const wasWalking = this.walking(s, now);
    const caught = !s.held && now < heldUntil(m) ? this.hold(s, now) : null;
    this.sendStatus(s, now, caught?.cancelled);
    if (caught?.stop) {
      const p = this.pos(s, now);
      this.setMove(s, [[p.x, p.y]], now);
    } else if (s.held && now >= heldUntil(m)) this.letGo(s, now);
    else if (wasWalking && m.frostStacks !== stacks0) this.setMove(s, restOfPath(m.move, now), now);
  }

  private windup(s: MonsterSim, now: number): void {
    const melee = s.def.melee!;
    s.mode = 'windup';
    s.until = now + melee.windupMs;
    s.m.windup = { attack: 'melee', circleId: s.place!.circleId, landsAt: s.until };
    this.out({ t: 'dgWindup', monsterId: s.m.id, attack: 'melee', circleId: s.place!.circleId, landsAt: s.until });
  }

  /** §4.5 / §4.6: a melee blow lands — judged by `hit`; then it rests, or (missed) goes after the wizard. */
  private strike(s: MonsterSim, now: number): void {
    const landsAt = s.until;
    s.m.windup = null;
    const result = this.hit(s.m.id, 'melee', s.place!.circleId, s.def.melee!.dmg, landsAt, now);
    if (this.over()) return;
    if (result === 'missed') this.goFor(s, now);
    else {
      s.mode = 'rest';
      s.until = now + s.def.melee!.restMs;
    }
  }

  /**
   * §4.5 / §4.6, M2 §4.2, docs/SPEC-pve-stage2.md: a blow due at `landsAt` on circle `circleId` — the wizard gone from it by
   * then: missed; shield up (or its break window): blocked; else hit. The last HP taken ends the run there (dgPhase, dgEnd).
   */
  private hit(monsterId: number, attack: MonsterAttack, circleId: number, dmg: number, landsAt: number, now: number): 'hit' | 'blocked' | 'missed' {
    const w = this.st!.wizard;
    // where the wizard stood when the blow fell (this tick may already have landed a teleport that came later)
    const stood = this.landing && this.landing.at > landsAt ? this.landing.from : w.circleId;
    if (stood !== circleId) {
      this.out({ t: 'dgStrike', monsterId, attack, circleId, result: 'missed', dmg: 0, hp: w.hp, rage: w.rage });
      return 'missed';
    }
    if (now < w.shieldUntil) {
      if (!w.shieldBroken) {
        w.shieldBroken = true;
        w.shieldUntil = now + SHIELD_BREAK_INVULN_MS;
        w.rage = Math.min(RAGE_MAX, w.rage + DUNGEON.RES_BLOCK);
      }
      this.out({ t: 'dgStrike', monsterId, attack, circleId, result: 'blocked', dmg: 0, hp: w.hp, rage: w.rage, shieldUntil: w.shieldUntil });
      return 'blocked';
    }
    const lost = Math.min(w.hp, dmg);
    w.hp -= lost;
    this.dmgTaken += lost;
    this.st!.dmgTaken = this.dmgTaken;
    w.rage = Math.min(RAGE_MAX, w.rage + lost * DUNGEON.RES_PER_HP_LOST);
    // §3.3: dmg is the HP actually lost
    this.out({ t: 'dgStrike', monsterId, attack, circleId, result: 'hit', dmg: lost, hp: w.hp, rage: w.rage });
    if (w.hp <= 0) this.finish('failed', now);
    return 'hit';
  }

  // ---------------------------------------------------------------- docs/SPEC-pve-stage2.md: the sporebloom and the greathorn

  private wizCircle(): DungeonCircle {
    const st = this.st!;
    return st.circles.find((c) => c.id === st.wizard.circleId)!;
  }

  /** How near a sporebloom (its range) or a greathorn (its trigger) wants the wizard's circle's centre. */
  private reach(s: MonsterSim): number {
    return s.def.shot ? s.def.shot.range : s.def.charge!.trigger;
  }

  /** Decision 13: its centre within its reach of the centre of the circle the wizard stands on (a teleport's cast: the old one). */
  private within(s: MonsterSim, now: number): boolean {
    return inRange(this.pos(s, now), this.wizCircle(), this.reach(s));
  }

  /**
   * Decision 8: a way towards the wizard's circle — to the point of its rim nearest it (bent round the circles in the way, as
   * any monster's), cut at its reach (`cutAtRange`). Already within: one point (standing). `send`: as a dgMove (a spawn's
   * rides on its dgSpawn). Returns whether it is within now.
   */
  private approach(s: MonsterSim, now: number, send = true): boolean {
    const c = this.wizCircle();
    const p = this.pos(s, now);
    s.mode = 'walk';
    if (inRange(p, c, this.reach(s))) {
      this.setMove(s, [[p.x, p.y]], now, send);
      return true;
    }
    const d = dist(p.x, p.y, c.x, c.y) || 1;
    const r = DUNGEON.CIRCLE_R + s.def.radius;
    const rim = { x: c.x + ((p.x - c.x) / d) * r, y: c.y + ((p.y - c.y) / d) * r };
    this.setMove(s, cutAtRange(route(p, rim, this.discs(s.def.radius)), c, this.reach(s)), now, send);
    return false;
  }

  /** A sporebloom roots where it stands (dgStance rooted, `since` now): its first cast firstMs later at the earliest. */
  private root(s: MonsterSim, now: number): void {
    s.mode = 'rooted';
    s.rootedAt = now;
    this.stance(s, { kind: 'rooted', since: now, until: 0 }, now);
  }

  /** A sporebloom pulls its roots up (dgStance uprooting, the whole uprootMs from now). */
  private uproot(s: MonsterSim, now: number): void {
    s.mode = 'uproot';
    s.until = now + s.def.shot!.uprootMs;
    this.stance(s, { kind: 'uprooting', since: now, until: s.until }, now);
  }

  private stance(s: MonsterSim, stance: DungeonStance, at: number): void {
    s.m.stance = stance;
    this.out({ t: 'dgStance', monsterId: s.m.id, stance: { ...stance }, at });
  }

  /** Decision 1, 2: a rooted sporebloom marks the circle the wizard stands on now; the spore lands telegraphMs later. */
  private cast(s: MonsterSim, now: number): void {
    const sh = s.def.shot!;
    s.castAt = now;
    const landsAt = now + sh.telegraphMs;
    const circleId = this.st!.wizard.circleId;
    s.m.windup = { attack: 'shot', circleId, landsAt };
    // docs/SPEC-pve-vision.md §4: a spore's wind-up always says where it leaves from (its flight is drawn from there)
    const p = this.pos(s, now);
    // docs/SPEC-pve-spore-flies.md: from here on the spore is on its own — it lands at `landsAt` whatever becomes of the bloom
    this.spores.push({ monsterId: s.m.id, circleId, landsAt, dmg: sh.dmg, from: { x: p.x, y: p.y } });
    this.out({ t: 'dgWindup', monsterId: s.m.id, attack: 'shot', circleId, landsAt, from: { x: p.x, y: p.y } });
  }

  /**
   * docs/SPEC-pve-spore-flies.md (appendix): the state's `spores` — the ones in flight whose bloom has left (a living bloom's
   * is its `windup`); no field when there is none, as the server's.
   */
  private orphanSpores(): void {
    const st = this.st!;
    const gone = this.spores.filter((sp) => !this.sims.has(sp.monsterId));
    if (gone.length) st.spores = gone.map((sp) => ({ monsterId: sp.monsterId, circleId: sp.circleId, landsAt: sp.landsAt, from: { ...sp.from } }));
    else delete st.spores;
  }

  /** docs/SPEC-pve-spore-flies.md: the spore of bloom `id` in flight (at most one), its bloom still out or not. */
  private sporeOf(id: number): Spore | undefined {
    return this.spores.find((sp) => sp.monsterId === id);
  }

  /**
   * docs/SPEC-pve-spore-flies.md: a spore lands (once `landsAt` has come) on the circle it marked, wherever the wizard went and
   * whatever became of its bloom (felled, held, uprooting, walking) — dgStrike with the bloom's id. Then, its bloom standing
   * rooted with the wizard's circle out of range: it uproots (one held waits for its control's end, `letGo`).
   */
  private sporeFalls(sp: Spore, now: number): void {
    if (now < sp.landsAt) return;
    this.spores = this.spores.filter((x) => x !== sp);
    this.orphanSpores();
    const s = this.sims.get(sp.monsterId);
    if (s) s.m.windup = null;
    this.hit(sp.monsterId, 'shot', sp.circleId, sp.dmg, sp.landsAt, now);
    if (this.over() || !s) return;
    if (!s.held && s.mode === 'rooted' && !this.within(s, now)) this.uproot(s, now);
  }

  /**
   * The sporebloom's table (appendix): walk → rooted (a cast every cooldownMs) → uproot → walk; held: nothing until let go.
   * docs/SPEC-pve-spore-flies.md: its spore in flight lands first, whatever the bloom is doing (held too).
   */
  private bloomStep(s: MonsterSim, now: number): void {
    const sh = s.def.shot!;
    const sp = this.sporeOf(s.m.id);
    if (sp) {
      this.sporeFalls(sp, now);
      if (this.over()) return;
    }
    if (s.held) {
      if (now >= heldUntil(s.m)) this.letGo(s, now);
      return;
    }
    switch (s.mode) {
      case 'walk':
        // its way walked: on the edge of its range — it roots
        if (now >= moveEnd(s.m.move)) {
          if (this.within(s, now)) this.root(s, now);
          else this.approach(s, now);
        }
        break;
      case 'rooted':
        if (now >= Math.max(s.rootedAt + sh.firstMs, s.castAt + sh.cooldownMs) && !this.sporeOf(s.m.id)) this.cast(s, now);
        break;
      case 'uproot':
        // uprooted (no message): on its way, or — the wizard came back in range meanwhile — rooted again
        if (now >= s.until) {
          delete s.m.stance;
          if (this.within(s, now)) this.root(s, now);
          else this.approach(s, now);
        }
        break;
    }
  }

  /**
   * Decision 5–7: a greathorn stops and telegraphs — its dash's way (`move.charge`, from `line.dashAt`) then the dgWindup
   * with the line through the centre of the wizard's circle now. The line's end keeps off the circles and off the monsters
   * standing now (their ways walked), as shared `chargeLine` says.
   */
  private telegraph(s: MonsterSim, now: number): void {
    const ch = s.def.charge!;
    const c = this.wizCircle();
    const p = this.pos(s, now);
    const bodies = [...this.sims.values()]
      .filter((o) => o !== s && moveEnd(o.m.move) <= now)
      .map((o) => {
        const q = this.pos(o, now);
        return { x: q.x, y: q.y, r: o.def.radius };
      });
    const ln = chargeLine(p, c, ch.length, s.def.radius, this.def!.field, this.st!.circles, bodies);
    const dashAt = now + ch.telegraphMs;
    const move: MonsterMove = { at: dashAt, speed: ch.speed, path: [ln.from, ln.to], charge: true };
    s.m.move = move;
    this.out({ t: 'dgMove', monsterId: s.m.id, move: structuredClone(move) });
    s.mode = 'charge';
    s.chargeCircle = c.id;
    s.strikeAt = chargeStrikeAt(p, c, dashAt, ch.speed);
    s.struck = false;
    const line: ChargeLine = { from: [ln.from[0], ln.from[1]], to: [ln.to[0], ln.to[1]], dashAt };
    s.m.windup = { attack: 'charge', circleId: c.id, landsAt: s.strikeAt, line };
    this.out({ t: 'dgWindup', monsterId: s.m.id, attack: 'charge', circleId: c.id, landsAt: s.strikeAt, line: structuredClone(line) });
  }

  /** Winded over (or a control over after it): telegraph again if the wizard's circle is within its trigger, else walk in. */
  private stagNext(s: MonsterSim, now: number): void {
    delete s.m.stance;
    if (this.within(s, now)) this.telegraph(s, now);
    else this.approach(s, now);
  }

  /** The greathorn's table (appendix): walk → charge (telegraph, dash) → winded → …; a dash runs on whatever holds it. */
  private stagStep(s: MonsterSim, now: number): void {
    const ch = s.def.charge!;
    if (s.mode === 'charge') {
      if (!s.struck && now >= s.strikeAt) {
        s.struck = true;
        s.m.windup = null;
        this.hit(s.m.id, 'charge', s.chargeCircle, ch.dmg, s.strikeAt, now);
        if (this.over()) return;
      }
      const end = moveEnd(s.m.move);
      if (now >= end) {
        s.mode = 'winded';
        s.until = end + ch.windedMs;
        this.stance(s, { kind: 'winded', since: end, until: s.until }, end);
      }
      return;
    }
    if (s.held) {
      if (now >= heldUntil(s.m)) this.letGo(s, now);
      return;
    }
    if (s.mode === 'winded') {
      if (now >= s.until) this.stagNext(s, now);
      return;
    }
    // walking: its way walked, it is on its trigger's edge
    if (now >= moveEnd(s.m.move)) this.stagNext(s, now);
  }

  // ---------------------------------------------------------------- bolts, scorch, summons, waves

  private arrive(now: number): void {
    const st = this.st!;
    const w = st.wizard;
    const due = this.boltsIn.filter((x) => x.b.arriveAt <= now).sort((a, b) => a.b.arriveAt - b.b.arriveAt || a.b.id - b.b.id);
    if (!due.length) return;
    this.boltsIn = this.boltsIn.filter((x) => x.b.arriveAt > now);
    for (const { b, dmg } of due) {
      st.bolts = st.bolts.filter((x) => x.id !== b.id);
      // what grows where it lands: the fire staff's scorch, the vine staff's patch (docs/SPEC-pve-staffs.md §1.5)
      const landed = (x: number, y: number) => {
        if (b.weapon === 'fire') this.scorch(x, y, b.ult, now);
        else if (b.weapon === 'vine') this.grow(x, y, now);
      };
      if (b.monsterId === null) {
        this.out({ t: 'dgBoltResult', boltId: b.id, monsterId: null, result: 'ground', x: b.x, y: b.y, dmg: 0, hp: 0, rage: w.rage });
        landed(b.x, b.y);
        continue;
      }
      const s = this.sims.get(b.monsterId);
      if (!s) {
        const at = this.lastSeen.get(b.monsterId) ?? { x: b.x, y: b.y };
        this.out({ t: 'dgBoltResult', boltId: b.id, monsterId: b.monsterId, result: 'gone', x: at.x, y: at.y, dmg: 0, hp: 0, rage: w.rage });
        landed(at.x, at.y);
        continue;
      }
      const p = this.pos(s, now);
      s.pending = Math.max(0, s.pending - dmg);
      // docs/SPEC-pve-staffs.md §1.3: any bolt on a frozen monster shatters the ice — extra damage, thawed
      const shatter = now < s.m.frozenUntil ? scaledDamage(FROST_THAW_SHATTER_DMG, w.attack) : 0;
      s.m.hp = Math.max(0, s.m.hp - dmg - shatter);
      if (!b.ult) w.rage = Math.min(RAGE_MAX, w.rage + DUNGEON.RES_HIT);
      this.out({ t: 'dgBoltResult', boltId: b.id, monsterId: s.m.id, result: 'hit', x: p.x, y: p.y, dmg, hp: s.m.hp, rage: w.rage, ...(shatter ? { shatter } : {}) });
      landed(p.x, p.y);
      if (s.m.hp <= 0) {
        this.gone(s, 'bolt');
        continue;
      }
      this.afflict(s, b, shatter > 0, now);
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.5: while `vinesAwake`, every patch bites every monster inside it (centre within r, as a scorch)
   * for scaledDamage(VINE_DPS_PER_LAYER, attack) a second — each patch on its own; whole points come off; VINE_LIFESTEAL of
   * what they take heals the wizard (up to hpMax). Patches past `until` are gone (no message).
   */
  private bite(now: number, dt: number): void {
    const st = this.st!;
    st.vines = st.vines.filter((v) => v.until > now);
    const w = st.wizard;
    if (!st.vines.length || !vinesAwake(w, now)) return;
    const perMs = scaledDamage(VINE_DPS_PER_LAYER, w.attack) / 1000;
    for (const s of [...this.sims.values()]) {
      if (!this.sims.has(s.m.id)) continue;
      let n = 0;
      for (const v of st.vines) if (v.from <= now && dist(v.x, v.y, s.m.x, s.m.y) <= v.r) n++;
      if (!n) continue;
      s.bite += perMs * dt * n;
      const whole = Math.min(Math.floor(s.bite), s.m.hp);
      if (!whole) continue;
      s.bite -= whole;
      s.m.hp -= whole;
      this.heal += whole * VINE_LIFESTEAL;
      const h = Math.floor(this.heal);
      this.heal -= h;
      w.hp = Math.min(w.hpMax, w.hp + h);
      if (s.m.hp <= 0) {
        this.gone(s, 'vine');
        continue;
      }
      if (s.m.name && s.pending >= s.m.hp) {
        s.m.name = '';
        s.m.graceNames = [];
        this.out({ t: 'dgRename', on: 'monster', id: s.m.id, name: '', graceNames: [], at: now });
      }
    }
  }

  private gone(s: MonsterSim, cause: 'bolt' | 'scorch' | 'vine'): void {
    const st = this.st!;
    this.sims.delete(s.m.id);
    st.monsters = st.monsters.filter((m) => m !== s.m);
    this.lastSeen.set(s.m.id, { x: s.m.x, y: s.m.y });
    if (s.place) this.placesFreed = true;
    // docs/SPEC-pve-spore-flies.md: its spore in flight flies on without it
    this.orphanSpores();
    this.out({ t: 'dgGone', monsterId: s.m.id, cause });
  }

  /** docs/SPEC-pve-stump-summon.md: the monsters `s` summoned still out. */
  private ownAlive(s: MonsterSim): number {
    let n = 0;
    for (const o of this.sims.values()) if (o.by === s.m.id) n++;
    return n;
  }

  /**
   * docs/SPEC-pve-stump-summon.md rule 1 (appendix): it stands still (a one-point dgMove first if it was walking) and winds
   * up its summon — `dgWindup summon`, circle -1, its monsters due telegraphMs later. A rest it was in is kept for after.
   */
  private beginSummon(s: MonsterSim, now: number): void {
    const sm = s.def.summon!;
    if (now < moveEnd(s.m.move)) {
      const p = this.pos(s, now);
      this.setMove(s, [[p.x, p.y]], now);
    }
    s.restUntil = s.mode === 'rest' ? s.until : 0;
    s.mode = 'summon';
    s.until = now + sm.telegraphMs;
    s.m.windup = { attack: 'summon', circleId: -1, landsAt: s.until };
    this.out({ t: 'dgWindup', monsterId: s.m.id, attack: 'summon', circleId: -1, landsAt: s.until });
  }

  /**
   * Rules 2, 7 (appendix): min(count, maxAlive − its own out) of `kind` come out round it (no dgStrike) — evenly on the circle
   * of its radius + theirs + MONSTER_SPACE, the first towards the wizard's circle; a point inside a circle or off the field
   * slides round that circle to the nearest legal one; they belong to its wave. Then it walks on (dgMove) or, standing at its
   * circle's edge, goes back to its blows (the rest it broke off, else a wind-up at once).
   */
  private completeSummon(s: MonsterSim, now: number): void {
    const sm = s.def.summon!;
    s.m.windup = null;
    s.summonDue = now + sm.everyMs;
    const n = Math.max(0, Math.min(sm.count, sm.maxAlive - this.ownAlive(s)));
    const st = this.st!;
    const kid = MONSTERS[sm.kind];
    const r = kid.radius;
    const { w: W, h: H } = this.def!.field;
    const p = this.pos(s, now);
    const D = s.def.radius + r + DUNGEON.MONSTER_SPACE;
    const mine = st.circles.find((c) => c.id === st.wizard.circleId)!;
    const base = Math.atan2(mine.y - p.y, mine.x - p.x);
    const legal = (x: number, y: number) => x >= r && x <= W - r && y >= r && y <= H - r && st.circles.every((c) => dist(x, y, c.x, c.y) >= DUNGEON.CIRCLE_R + r);
    for (let i = 0; i < n; i++) {
      const a0 = base + (i * TAU) / n;
      let at: Pt = { x: p.x + D * Math.cos(a0), y: p.y + D * Math.sin(a0) };
      for (let k = 0; k <= 180; k++) {
        const tries = k ? [a0 + (k * Math.PI) / 180, a0 - (k * Math.PI) / 180] : [a0];
        const hit = tries.map((a) => ({ x: p.x + D * Math.cos(a), y: p.y + D * Math.sin(a) })).find((q) => legal(q.x, q.y));
        if (hit) {
          at = hit;
          break;
        }
      }
      this.spawn(sm.kind, s.wave, at, now, s.m.id);
    }
    const w = st.wizard;
    if (s.place && s.place.edge && s.place.circleId === w.circleId && dist(p.x, p.y, s.place.x, s.place.y) < 1e-6) {
      s.mode = 'rest';
      s.until = s.restUntil;
      if (now >= s.until) this.windup(s, now);
      return;
    }
    this.goFor(s, now);
  }

  /** §4.4: every scorch burns every monster inside it, scaledDamage(SCORCH_DPS, attack) a second; whole points come off. */
  private burn(now: number, dt: number): void {
    const st = this.st!;
    st.scorches = st.scorches.filter((x) => x.until > now);
    if (!st.scorches.length) return;
    const perMs = scaledDamage(SCORCH_DPS, st.wizard.attack) / 1000;
    for (const s of [...this.sims.values()]) {
      if (!this.sims.has(s.m.id)) continue;
      let n = 0;
      for (const z of st.scorches) if (z.from <= now && dist(z.x, z.y, s.m.x, s.m.y) <= z.r) n++;
      if (!n) continue;
      // §4.4: inside several scorches burns as one
      s.burn += perMs * dt;
      const whole = Math.floor(s.burn);
      if (!whole) continue;
      s.burn -= whole;
      s.m.hp = Math.max(0, s.m.hp - whole);
      if (s.m.hp <= 0) {
        this.gone(s, 'scorch');
        continue;
      }
      if (s.m.name && s.pending >= s.m.hp) {
        // §4.4: burnt low enough that the bolts in flight now fell it — its name goes (§4.3)
        s.m.name = '';
        s.m.graceNames = [];
        this.out({ t: 'dgRename', on: 'monster', id: s.m.id, name: '', graceNames: [], at: now });
      }
    }
  }

  /**
   * §4.7, M2 §2: a wave is cleared once all of it has entered and left (heal, the last wave too); the next starts then or at
   * its limit; every wave cleared (the last is the boss's, where the stage has one) opens the inscription.
   */
  private waves(now: number): void {
    const st = this.st!;
    const def = this.def!;
    const w = st.wizard;
    for (let i = 0; i <= st.wave; i++) {
      if (this.waveCleared[i]) continue;
      if (this.spawned[i]! < def.waves[i]!.spawns.length) continue;
      if ([...this.sims.values()].some((s) => s.wave === i)) continue;
      this.waveCleared[i] = true;
      const heal = Math.min(w.hpMax - w.hp, Math.round(DUNGEON.HEAL_PER_WAVE * w.hpMax));
      w.hp += heal;
      this.out({ t: 'dgWaveCleared', wave: i, heal, hp: w.hp });
    }
    const cur = st.wave;
    if (cur < def.waves.length - 1) {
      if (this.waveCleared[cur] || now - this.waveStart[cur]! >= def.waves[cur]!.limitMs) this.startWave(cur + 1, now);
    } else if (this.waveCleared.every(Boolean)) this.inscription(now);
  }

  /**
   * M2 §4.6: the clock stops; bolts and scorches are gone (no message says so); the inscription starts.
   * docs/SPEC-pve-spore-flies.md: a spore still in flight is gone with them — it never lands.
   */
  private inscription(now: number): void {
    const st = this.st!;
    this.runMs = now - this.playingSince;
    this.boltsIn = [];
    this.spores = [];
    delete st.spores;
    st.bolts = [];
    st.scorches = [];
    st.vines = [];
    st.waveEndsAt = 0;
    st.phase = 'inscription';
    st.phaseEndsAt = 0;
    st.inscription = { words: [...this.def!.inscription], done: 0 };
    st.wizard.input = '';
    this.out({ t: 'dgPhase', phase: 'inscription', phaseEndsAt: 0 });
  }
}
