/**
 * docs/SPEC-pve-m1-slice.md §2.1 / §4 and docs/SPEC-pve-m2-stage1.md: one dungeon run (PvE, the ground map) —
 * authoritative, one wizard, monsters that walk to the wizard's circle and strike from its edge (and, when their data
 * says so, summon), waves, the inscription. Not a `Room` and shares no code with it beyond the shared
 * rules (`caseKey`, `scaledDamage`, the match's constants) and `NameQueue`. No clock or randomness of its own (both
 * injected), no timer (the owner calls `tick(now)` every TICK_MS), no database, nothing written anywhere: every message
 * goes to `send`, and with it (plus each input and submit) to the optional in-memory `onEvent`.
 *
 * Where a monster is (M2 §3.4): only ever `moveAt(monster.move, t)`. A monster's whole route is decided whenever it
 * changes and sent (`dgSpawn` / `dgMove`); nothing steps positions tick by tick. Everything that happens at a moment of
 * its own (a landing, a bolt arriving, a blow, a monster reaching its place, a rest ending, a summon) is handled at
 * that moment, in time order, so a run does not depend on when the ticks fall — except spawns, wave limits' spawns and
 * scorch burns and vine bites, which happen on the tick.
 *
 * docs/SPEC-pve-staffs.md: the frost, thunder and vine staffs and the two controls (freeze, stun) — every one of them acts
 * the same on every monster (no kind is looked at). docs/SPEC-pve-avoid.md: spawn points spaced from the monsters out,
 * routes round monsters standing in the open (`geometry.ts` `routeAround`), one round of re-routes when one stops there.
 *
 * docs/SPEC-pve-stage2.md (its appendix 附錄：合約 has the messages in order and the decisions cited here): the two monsters
 * with no melee and no place round a circle — the sporebloom (`shot`: walks into range, roots, marks the wizard's circle
 * every cooldownMs, uproots and follows when he lands out of range) and the greathorn (`charge`: walks to its trigger,
 * telegraphs a fixed line, dashes along it, stands winded). Ranges are measured with the shared `inRange`, routes cut with
 * `cutAtRange`, the line drawn with `chargeLine` and its blow timed with `chargeStrikeAt`.
 *
 * docs/SPEC-pve-vision.md §3: monsters enter on the stage's spawn lines (`spawnEdge`, just outside the camera's frame).
 * docs/SPEC-pve-full-view.md §4: there is no vision and nothing is hidden — a client is told of every monster the moment
 * it enters (`dgSpawn`, a wave's spawn or a summon), every message about it goes out, and `state()` / `dgTick` list every
 * monster out. docs/SPEC-pve-stump-summon.md: the stumpback summons on a clock (`startSummon`, `summonOut`); there is no
 * root spike any more.
 */
import {
  CardWpm,
  DUNGEON,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  FROST_STACKS_TO_FREEZE,
  FROST_THAW_SHATTER_DMG,
  MONSTERS,
  isFlawless,
  NAME_GRACE_MS,
  RAGE_MAX,
  RAGE_MISS,
  SCORCH_DPS,
  SHIELD_BREAK_INVULN_MS,
  SHIELD_CD_MS,
  SHIELD_MS,
  SHOT_BASE_MS,
  SHOT_SPEED,
  TELEPORT_DELAY_MS,
  TICK_MS,
  VINE_DPS_PER_LAYER,
  VINE_LIFESTEAL,
  WEAPONS,
  attackFor,
  caseKey,
  chargeLine,
  countsInGrimoire,
  chargeStrikeAt,
  cutAtRange,
  hpMaxFor,
  inRange,
  isAllCaps,
  moveAt,
  moveEnd,
  nearestFirst,
  sanitizeInput,
  scaledDamage,
  spawnEdge,
  stanceAt,
  vinesAwake,
  walkSpeed,
  type ChargeLine,
  type Cosmetics,
  type DungeonBolt,
  type DungeonCircle,
  type DungeonMonster,
  type DungeonPhase,
  type DungeonResult,
  type DungeonS2C,
  type DungeonScorch,
  type DungeonSpore,
  type DungeonStance,
  type DungeonState,
  type DungeonSubmitOutcome,
  type DungeonVine,
  type DungeonWeaponId,
  type DungeonWizard,
  type GraceName,
  type MonsterAttack,
  type MonsterDef,
  type MonsterKind,
  type MonsterMove,
  type StageDef,
} from '@typewizard/shared';
import { NameQueue } from '../islands.js';
import { apart, discsFor, restOf, ringPlaces, routeAround, segDist, spawnPoint, summonPoints, type Disc, type Pt } from './geometry.js';

/** Rings of places tried round a circle (for mosslings 9 + 16 + 22 + … places; far more than MONSTER_CAP). */
const MAX_RINGS = 12;
/**
 * `dgTick` goes out every this many ticks. Counted in ticks, not elapsed ms: a timer firing 1 ms late would otherwise
 * skip a send and leave a gap of one sync interval plus a tick.
 */
const SYNC_EVERY = Math.max(1, Math.round(DUNGEON.TICK_SYNC_MS / TICK_MS));
/** The most due events one tick may resolve (a field holds tens of monsters and bolts; this is far beyond any real tick). */
const DUE_LIMIT = 20_000;

/**
 * What a monster is doing. `walk`: along its route to `place` (or standing at its end until the arrival is handled).
 * `stand`: at its place, not striking (an outer ring), or — with no place at all (`waiting`) — waiting where it is.
 * `windup` / `rest`: a melee blow at its place at the edge of the wizard's circle. `summon` (docs/SPEC-pve-stump-summon.md):
 * standing still while a summon's telegraph runs, its place (if any) kept. `held` (docs/SPEC-pve-staffs.md §1.2): frozen
 * or stunned — standing where it is, no blow, its place (if any) kept, until both controls have run out (`release`).
 *
 * docs/SPEC-pve-stage2.md (no place ever; `walk` heads for the wizard's circle, cut at the range): a sporebloom `rooted`
 * (standing, a spore cast every cooldownMs, its `windup` the spore in flight — docs/SPEC-pve-spore-flies.md: a spore, once
 * cast, lands whatever becomes of its bloom, and outlives it in `DungeonRoom.spores`) or `uproot` (pulling its roots up until its
 * stance's `until`); a greathorn in its `charge` (telegraphing until `move.at`, the dash's start, then dashing to `end`)
 * or `winded` (until its stance's `until`). A dash and the winded stand after it are never `held`: a control lands on them
 * without stopping them (appendix, decision 11).
 */
export type MonsterState = 'walk' | 'stand' | 'windup' | 'rest' | 'summon' | 'held' | 'rooted' | 'uproot' | 'charge' | 'winded';

/** A place at a circle's edge (ring 1) or further out, for a body of radius `r`. */
export interface Place extends Pt {
  circle: number;
  ring: number;
  index: number;
  r: number;
}

/** A monster as the room keeps it (the wire form is `DungeonMonster`). */
export interface Monster {
  id: number;
  kind: MonsterKind;
  def: MonsterDef;
  /** The wave it belongs to (index); a summoned monster belongs to its summoner's. */
  wave: number;
  /** Where it was at the latest tick (= moveAt(move, that tick)): for readers only — the room always asks `moveAt`. */
  x: number;
  y: number;
  /** Its route (M2 §3.4): the only source of its position. */
  move: MonsterMove;
  /** moveEnd(move), kept with it (`setMove`): when it stands at the end of its route. */
  end: number;
  hp: number;
  hpMax: number;
  name: string;
  graceNames: GraceName[];
  state: MonsterState;
  /** The place it walks to or stands at; null when no place is left. Places taken never crowd (`apart`). */
  place: Place | null;
  /**
   * `line`: a charge's (docs/SPEC-pve-stage2.md §1.2), fixed when it appears. `from`: a spore's (`shot`) — where its bloom
   * stood at the cast (`dgWindup.from`). docs/SPEC-pve-spore-flies.md: a `shot` is the bloom's spore in flight; nothing
   * but its landing ends it (no control, no walking on), and the bloom's death hands it to `DungeonRoom.spores`.
   */
  windup: { attack: MonsterAttack; circleId: number; landsAt: number; line?: ChargeLine; from?: { x: number; y: number } } | null;
  restUntil: number;
  /**
   * docs/SPEC-pve-stump-summon.md: the earliest next summon (entered + firstMs, then a summon's completion or cancel +
   * everyMs); it starts then or as soon as nothing stops it after that (`nextDue`).
   */
  summonReadyAt: number;
  /**
   * docs/SPEC-pve-stage2.md (appendix, decision 1): a sporebloom's earliest next cast — the latest of rooting + firstMs,
   * the last cast + cooldownMs and (docs/SPEC-pve-spore-flies.md §2: a control restarts no cooldown) a control's end.
   */
  shotReadyAt: number;
  /** docs/SPEC-pve-stage2.md (decision 9): the stance last sent (`dgStance`); null: none. A timed one may be over (`stanceAt`). */
  stance: DungeonStance | null;
  /** When it entered the run (its `dgSpawn` went out then; tests read it). */
  born: number;
  /** Scorch damage carried between ticks, in HP·ms (whole HP come off). */
  burn: number;
  /** Damage of the bolts flying at it (§4.3: the name is put away once this reaches its HP). */
  incoming: number;
  /** State `stand` with no place at all (chase found none): it waits in the open (docs/SPEC-pve-avoid.md §1.2). */
  waiting: boolean;
  /** docs/SPEC-pve-staffs.md §1.3: frost stacks (0..FROST_STACKS_TO_FREEZE − 1); the next one fades at `frostDecayAt` (0: none). */
  frostStacks: number;
  frostDecayAt: number;
  /** §1.2: frozen while `at < frozenUntil`, stunned while `at < stunnedUntil` (0: never); `held` until both have passed. */
  frozenUntil: number;
  stunnedUntil: number;
  /** §1.5: vine damage carried between ticks, in HP·ms (whole HP come off). */
  bite: number;
  /** docs/SPEC-pve-entrance.md: the monster that summoned it (as `dgSpawn.from`); absent for a wave's own spawns. */
  from?: number;
}

interface Bolt {
  pub: DungeonBolt;
  dmg: number;
}

interface WaveRun {
  /** -1: not started. */
  startedAt: number;
  spawned: number;
  cleared: boolean;
}

/** The in-memory record of a run (M3's simulations listen here; not `shared/events.ts`). */
export type DungeonEvent =
  | { at: number; kind: 'msg'; msg: DungeonS2C }
  | { at: number; kind: 'input'; text: string }
  | { at: number; kind: 'submit'; text: string; outcome: SubmitOutcome };

/** `inscribe` / `inscribeMiss`: a word of the inscription typed right / wrong (phase 'inscription'). */
export type SubmitOutcome = DungeonSubmitOutcome | 'inscribe' | 'inscribeMiss';

export interface DungeonOptions {
  stage: StageDef;
  weapon: DungeonWeaponId;
  wizard: { nick: string; level: number; cosmetics: Cosmetics };
  /** This run's word list (the standard list). */
  words: readonly string[];
  clock: () => number;
  /** [0, 1); spawn points and name draws. */
  rng: () => number;
  send: (msg: DungeonS2C) => void;
  onEvent?: (e: DungeonEvent) => void;
}

/**
 * What can be due (`Due.k`); two things due at the same moment are handled in this order, then by `seq`. A control's end
 * comes before a bolt (the bolt finds the monster free), a bolt before a blow (a freeze cancels a blow landing then).
 */
const LAND = 0;
const RELEASE = 1;
const ARRIVE = 2;
const STRIKE = 3;
const REACH = 4;
const RESTED = 5;
/** docs/SPEC-pve-stump-summon.md: a summon starts (after a melee blow's moments: a stomp winding up comes first). */
const SUMMON = 6;
const DECAY = 7;
/**
 * docs/SPEC-pve-stage2.md: a greathorn's dash reaches its end, its winded stand ends, a sporebloom's uprooting ends, a
 * rooted sporebloom casts. After everything above (the appendix's 其他 table: a landing, a control's end, a bolt, a blow
 * first).
 */
const DASHED = 8;
const WINDED = 9;
const UPROOTED = 10;
const CAST = 11;

/** Something due at a moment of its own (see the file comment); same moment: by `k`, then `seq`. */
interface Due {
  at: number;
  k: number;
  seq: number;
  /** The monster it is about (none for a landing or a bolt). */
  m: Monster | null;
  b: Bolt | null;
  /** docs/SPEC-pve-spore-flies.md: a STRIKE of a spore whose bloom has left (`m` null then). */
  sp: DungeonSpore | null;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
/** Rage is kept to 6 decimals (RES_PER_HP_LOST is a fraction), so 25 × 4 is 100, not 99.999…. */
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const copyMove = (m: MonsterMove): MonsterMove => {
  const out: MonsterMove = { at: m.at, speed: m.speed, path: m.path.map(([x, y]) => [x, y]) };
  if (m.charge) out.charge = true;
  return out;
};
/** docs/SPEC-pve-stage2.md: a wind-up as sent (a charge's line copied point by point). */
const copyWindup = (w: NonNullable<Monster['windup']>): NonNullable<DungeonMonster['windup']> => {
  const out: NonNullable<DungeonMonster['windup']> = { attack: w.attack, circleId: w.circleId, landsAt: w.landsAt };
  if (w.line) out.line = { from: [w.line.from[0], w.line.from[1]], to: [w.line.to[0], w.line.to[1]], dashAt: w.line.dashAt };
  return out;
};
/** docs/SPEC-pve-staffs.md §1.2: a held monster moves (or winds up) again once both controls have run out. */
const heldUntil = (m: Monster) => Math.max(m.frozenUntil, m.stunnedUntil);
/** A soft obstacle's disc id (docs/SPEC-pve-avoid.md §1.2): this + the monster's id, clear of the circles' ids. */
const SOFT_ID = 1_000_000;

export class DungeonRoom {
  readonly stage: StageDef;
  phase: DungeonPhase = 'countdown';
  phaseEndsAt: number;
  /** The latest wave started; -1 in the countdown. */
  wave = -1;
  waveEndsAt = 0;
  playStartedAt = 0;
  /** M2 §3.3: when every wave was cleared (the clock of `dgEnd.ms` stops there); 0 before. */
  clearedAt = 0;
  readonly circles: DungeonCircle[];
  readonly monsters: Monster[] = [];
  readonly wizard: DungeonWizard;
  readonly scorches: DungeonScorch[] = [];
  /** docs/SPEC-pve-staffs.md §1.5: vine patches still growing. */
  readonly vines: DungeonVine[] = [];
  /**
   * docs/SPEC-pve-spore-flies.md: the spores in flight whose bloom has left the field (a living bloom's is its `windup`).
   * Each lands on its circle at its `landsAt` (`dgStrike` with the bloom's id); empty from 'inscription' on.
   */
  readonly spores: DungeonSpore[] = [];
  closed = false;
  /** Counters for `dgEnd` (nothing from the inscription counts). */
  submits = 0;
  misses = 0;
  chars = 0;
  dmgTaken = 0;
  /** M2 §4.6: inscription words typed so far. */
  inscribed = 0;
  /**
   * docs/SPEC-pve-entrance.md (appendix, decision 6): the waves cleared so far — one per `dgWaveCleared` (a wave pushed on
   * by its time limit but not cleared does not count). Every wave once the run is cleared.
   */
  wavesCleared = 0;
  /** How the run ended (`dgEnd.result`); null while it runs. */
  result: DungeonResult | null = null;
  /** docs/SPEC-pve-stump-summon.md: monsters summoned so far (the sim counts them). */
  summonedCount = 0;

  /** docs/SPEC-pve-grimoire.md §1: how many times each word (lower case) was typed right this run (`countsInGrimoire`). */
  private readonly typed = new Map<string, number>();
  private readonly bolts: Bolt[] = [];
  private readonly waves: WaveRun[];
  private readonly circleNames: NameQueue;
  private readonly monsterNames = new Map<MonsterKind, NameQueue>();
  private readonly places = new Map<string, Place[]>();
  private readonly discs = new Map<number, Disc[]>();
  /** Where each monster that left was then (a bolt still flying at it lands there, §4.4). */
  private readonly goneAt = new Map<number, Pt>();
  /** The shield went up at (a blow landing earlier than this is not blocked, though resolved later). */
  private shieldFrom = 0;
  /** docs/SPEC-pve-staffs.md §1.5: lifesteal carried between bites (whole HP heal). */
  private healCarry = 0;
  /** docs/SPEC-pve-card-wpm.md: `dgEnd.wpm`, fed during phase 'playing' only. */
  private readonly cardWpm = new CardWpm();
  private lastTick: number;
  /** Ticks since the room was made (also during the countdown); every SYNC_EVERY-th one sends `dgTick`. */
  private ticks = 0;
  private seq = 0;
  /** The time of whatever is being handled (events carry it). */
  private at: number;
  /**
   * Everything up to this moment has been handled (the latest due event's time, or the latest tick's end): a summon whose
   * time has come but was held back (a stomp, a control, its summons at the cap) starts no earlier than this (`nextDue`).
   */
  private settled: number;

  constructor(private readonly opts: DungeonOptions) {
    const now = opts.clock();
    this.at = now;
    this.settled = now;
    this.stage = opts.stage;
    this.phaseEndsAt = now + DUNGEON.COUNTDOWN_MS;
    this.lastTick = now;
    this.waves = opts.stage.waves.map(() => ({ startedAt: -1, spawned: 0, cleared: false }));
    // M2 §4.4: circle names from the words whose length is within circleNameLen
    const [lo, hi] = opts.stage.circleNameLen;
    const fit = opts.words.filter((w) => w.length >= lo && w.length <= hi);
    this.circleNames = new NameQueue(fit.length ? fit : opts.words, opts.rng);
    // §4.2: every current name first, then every next name; none repeats
    const live = new Set<string>();
    const draw = () => {
      const n = this.draw(this.circleNames, live);
      live.add(n);
      return n;
    };
    const names = opts.stage.circles.map(draw);
    const next = opts.stage.circles.map(draw);
    this.circles = opts.stage.circles.map((c, id) => ({ id, x: c.x, y: c.y, name: names[id]!, nextName: next[id]!, graceNames: [] }));
    const hpMax = hpMaxFor(opts.wizard.level);
    this.wizard = {
      nick: opts.wizard.nick,
      weapon: opts.weapon,
      level: opts.wizard.level,
      hp: hpMax,
      hpMax,
      attack: attackFor(opts.wizard.level),
      rage: 0,
      input: '',
      circleId: opts.stage.start,
      teleportTo: null,
      teleportAt: 0,
      landedAt: now,
      shieldUntil: 0,
      shieldBroken: false,
      shieldCdUntil: 0,
      cosmetics: { ...opts.wizard.cosmetics, weaponSkins: { ...opts.wizard.cosmetics.weaponSkins } },
    };
    this.emit({ t: 'dgWelcome', state: this.state(now) });
  }

  /** The run is over: cleared or failed (phase), or given up / aborted (`stop`; the phase stays where it was). */
  get ended(): boolean {
    return this.result !== null;
  }

  /** The whole state (dgWelcome; tests). */
  state(now = this.opts.clock()): DungeonState {
    return {
      stage: this.stage.id,
      phase: this.phase,
      phaseEndsAt: this.phase === 'countdown' ? this.phaseEndsAt : 0,
      now,
      wave: this.wave,
      waveEndsAt: this.waveEndsAt,
      playStartedAt: this.playStartedAt,
      clearedAt: this.clearedAt,
      circles: this.circles.map((c) => ({ ...c, graceNames: c.graceNames.map((g) => ({ ...g })) })),
      // docs/SPEC-pve-full-view.md §4: every monster out. docs/SPEC-pve-entrance.md: a summoned monster carries its
      // summoner (a resumed client tells the boss wave's own from it)
      monsters: this.monsters.map((m) => (m.from === undefined ? this.pub(m, now) : { ...this.pub(m, now), from: m.from })),
      wizard: { ...this.wizard, cosmetics: { ...this.wizard.cosmetics, weaponSkins: { ...this.wizard.cosmetics.weaponSkins } } },
      bolts: this.bolts.map((b) => ({ ...b.pub })),
      scorches: this.scorches.filter((s) => s.until > now).map((s) => ({ ...s })),
      vines: this.vines.filter((v) => v.until > now).map((v) => ({ ...v })),
      // docs/SPEC-pve-spore-flies.md (appendix): only when there is one — a state without is exactly as before
      ...(this.spores.length ? { spores: this.spores.map((s) => ({ ...s, from: { ...s.from } })) } : {}),
      inscription: this.phase === 'inscription' ? { words: [...this.stage.inscription], done: this.inscribed } : null,
      // docs/SPEC-pve-flawless.md §4: a client taken back knows whether the run is still flawless
      dmgTaken: this.dmgTaken,
    };
  }

  /** Where monster `m` stands at `at`, as sent (one decimal: `dgWindup.from`). */
  private spot(m: Monster, at: number): { x: number; y: number } {
    const p = moveAt(m.move, at);
    return { x: r1(p.x), y: r1(p.y) };
  }

  /** docs/SPEC-pve-full-view.md §4: monster `m` entered at `at` — its dgSpawn, the first message that carries its id. */
  private sendSpawn(m: Monster, at: number): void {
    const monster = this.pub(m, at);
    this.emit(m.from === undefined ? { t: 'dgSpawn', monster } : { t: 'dgSpawn', monster, from: m.from });
  }

  /** docs/SPEC-pve-grimoire.md §1: the run's words typed right and how many times (the inscription's never); read-only. */
  get typedRight(): ReadonlyMap<string, number> {
    return this.typed;
  }

  /** Bolts in flight (tests). */
  get flying(): readonly DungeonBolt[] {
    return this.bolts.map((b) => b.pub);
  }

  /** Where monster `m` is at `t` (= moveAt; tests and readers). */
  where(m: Monster, t: number): Pt {
    return moveAt(m.move, t);
  }

  close(): void {
    this.closed = true;
  }

  /**
   * docs/SPEC-pve-entrance.md §1.8 (player runs only): the run ends here as given up (`abandon`, or no connection for
   * DUNGEON.OFFLINE_ABANDON_MS) or aborted (the restart drain ran out of time) — `dgEnd` alone (no `dgPhase`; the phase
   * stays), its `ms` up to now (the clock stopped at the last wave cleared stays stopped; 0 in the countdown), and the
   * room takes nothing more. Nothing once the run has ended or was closed.
   */
  stop(result: 'abandoned' | 'aborted', now = this.opts.clock()): void {
    if (this.closed || this.ended) return;
    this.at = now;
    this.result = result;
    this.emitEnd(result, this.clearedAt || now);
    this.closed = true;
  }

  // ---------------------------------------------------------------- input (§4.1)

  /**
   * The whole typing buffer after each change (only kept; nothing is judged or sent). `cts`: the client's time of the key
   * (the message's `cts`; 0: none, `now` stands in), for the card's WPM only (docs/SPEC-pve-card-wpm.md).
   */
  handleInput(raw: unknown, now = this.opts.clock(), cts = 0): void {
    if (this.closed || (this.phase !== 'playing' && this.phase !== 'inscription')) return;
    this.at = now;
    const text = sanitizeInput(raw);
    if (text === this.wizard.input) return;
    // docs/SPEC-pve-card-wpm.md: the clock's span only (the inscription's keys never count)
    if (this.phase === 'playing') this.cardWpm.input(cts > 0 ? cts : now, text.length - this.wizard.input.length);
    this.wizard.input = text;
    this.opts.onEvent?.({ at: now, kind: 'input', text });
  }

  /**
   * Space / Enter: the only place a word is judged. As in a match: ignored in the countdown, after the end and while a
   * teleport channels. `cts` as in `handleInput`.
   */
  handleSubmit(raw: unknown, now = this.opts.clock(), cts = 0): void {
    if (this.closed) return;
    if (this.phase === 'inscription') return this.inscribe(raw, now);
    if (this.phase !== 'playing') return;
    const w = this.wizard;
    if (w.teleportTo !== null) return;
    const text = sanitizeInput(raw);
    if (!text) return;
    this.at = now;
    this.submits++;
    const key = caseKey(text);
    const monster = key === null ? undefined : this.findMonster(key, now);
    const circle = key === null || monster ? undefined : this.findCircle(key, now);
    const word = text.toLowerCase();
    const outcome = (o: DungeonSubmitOutcome) => {
      this.opts.onEvent?.({ at: now, kind: 'submit', text, outcome: o });
      this.cardWpm.submit(cts > 0 ? cts : now, o);
      // docs/SPEC-pve-grimoire.md §1: a bolt, a teleport, a shield or an ultimate counts once for its word
      if (countsInGrimoire(o)) this.typed.set(word, (this.typed.get(word) ?? 0) + 1);
    };
    if (!monster && !circle) {
      outcome('miss');
      return this.miss(true);
    }
    if (isAllCaps(text)) {
      if (w.rage < RAGE_MAX) {
        // as in a match: feedback first, then a miss that costs no rage
        outcome('rageNotFull');
        this.emit({ t: 'dgFeedback', kind: 'rageNotFull' });
        return this.miss(false);
      }
      outcome('ult');
      this.chars += text.length;
      w.rage = 0;
      w.input = '';
      const wd = WEAPONS[w.weapon];
      if (monster) {
        this.emit({ t: 'dgAction', kind: 'ult', from: w.circleId, to: -1, word, rage: 0 });
        // docs/SPEC-pve-staffs.md §1.5: the vine staff throws its seeds — the typed monster's first, the rest nearest my circle
        if (wd.onHit.vine) return this.sow(monster, this.circles[w.circleId]!, word, now);
        return this.shoot(monster, word, true, now);
      }
      const c = circle!;
      this.emit({ t: 'dgAction', kind: 'ult', from: w.circleId, to: c.id, word, rage: 0 });
      if (wd.onHit.vine && this.monsters.length) {
        // §1.5 (my circle or another): the seeds go to the monsters nearest that circle
        this.sow(undefined, c, word, now);
      } else if (wd.ult.markMs !== undefined) {
        // docs/SPEC-pve-staffs.md §1.4 (my circle or another): a mark on the monster nearest that circle; none out: nothing
        const m = this.nearestTo(c, now);
        if (m) {
          m.incoming += this.launch(m, moveAt(m.move, now), word, true, now);
          if (m.incoming >= m.hp && m.name) this.lock(m, now);
        }
      } else if (c.id !== w.circleId || wd.onHit.vine) {
        // it flies to that circle's centre: a fire ultimate scorches there, a vine seed grows there when no monster is out
        // (my own circle too, §1.5); a wand's or frost staff's is wasted
        this.launch(null, c, word, true, now);
      } else if (wd.ult.scorchMs) {
        // self-cast: only the area effect — the fire staff's ultimate scorch round my own circle; wand and frost: nothing
        this.scorch(c.x, c.y, DUNGEON.ULT_SCORCH_R, wd.ult.scorchMs, now);
      }
      return this.renameCircle(c, now);
    }
    if (monster) {
      outcome('shot');
      this.chars += text.length;
      w.input = '';
      return this.shoot(monster, word, false, now);
    }
    const c = circle!;
    if (c.id === w.circleId) {
      if (now < w.shieldCdUntil) {
        // the buffer stays as typed
        outcome('shieldCd');
        w.input = text;
        this.emit({ t: 'dgFeedback', kind: 'shieldCd' });
        return;
      }
      outcome('shield');
      this.chars += text.length;
      w.input = '';
      w.shieldUntil = now + SHIELD_MS;
      w.shieldBroken = false;
      w.shieldCdUntil = now + SHIELD_CD_MS;
      this.shieldFrom = now;
      this.emit({ t: 'dgAction', kind: 'shield', from: c.id, to: c.id, word, until: w.shieldUntil, cdUntil: w.shieldCdUntil });
      return this.renameCircle(c, now);
    }
    outcome('teleport');
    this.chars += text.length;
    w.input = '';
    w.teleportTo = c.id;
    w.teleportAt = now + TELEPORT_DELAY_MS;
    this.emit({ t: 'dgAction', kind: 'teleportBegin', from: w.circleId, to: c.id, word, at: w.teleportAt, startedAt: now });
    this.renameCircle(c, now);
  }

  /**
   * M2 §4.6: phase 'inscription' — the current word typed (any case) moves on (`dgInscribe`; the last one: `cleared` and
   * `dgEnd`); anything else is a `dgMiss` that changes nothing. Neither counts in `dgEnd`. Ignored while a teleport channels.
   */
  private inscribe(raw: unknown, now: number): void {
    const w = this.wizard;
    if (w.teleportTo !== null) return;
    const text = sanitizeInput(raw);
    if (!text) return;
    this.at = now;
    const words = this.stage.inscription;
    w.input = '';
    if (text.toLowerCase() !== words[this.inscribed]) {
      this.opts.onEvent?.({ at: now, kind: 'submit', text, outcome: 'inscribeMiss' });
      this.emit({ t: 'dgMiss', rage: w.rage });
      return;
    }
    this.opts.onEvent?.({ at: now, kind: 'submit', text, outcome: 'inscribe' });
    this.inscribed++;
    this.emit({ t: 'dgInscribe', done: this.inscribed });
    if (this.inscribed >= words.length) this.end('cleared', now);
  }

  /** §3.3 cheat (dev): HP and / or rage set to these (clamped). HP 0 fails the run (not in the inscription: nothing fails there). Nothing after the end. */
  set(hp: number | undefined, rage: number | undefined, now = this.opts.clock()): void {
    if (this.closed || this.ended) return;
    this.at = now;
    const w = this.wizard;
    if (rage !== undefined) w.rage = r6(Math.max(0, Math.min(RAGE_MAX, rage)));
    if (hp !== undefined) {
      w.hp = Math.max(0, Math.min(w.hpMax, Math.round(hp)));
      if (w.hp === 0 && this.phase !== 'inscription') this.end('failed', now);
    }
  }

  /** A typo (`cost`: RAGE_MISS off, never below 0, nothing at full), or the miss after `rageNotFull` (no cost). */
  private miss(cost: boolean): void {
    const w = this.wizard;
    if (cost) {
      this.misses++;
      if (w.rage < RAGE_MAX) w.rage = r6(Math.max(0, w.rage - RAGE_MISS));
    }
    w.input = '';
    this.emit({ t: 'dgMiss', rage: w.rage });
  }

  private findMonster(key: string, now: number): Monster | undefined {
    return this.monsters.find((m) => m.name === key) ?? this.monsters.find((m) => m.graceNames.some((g) => now < g.until && g.name === key));
  }

  private findCircle(key: string, now: number): DungeonCircle | undefined {
    return this.circles.find((c) => c.name === key) ?? this.circles.find((c) => c.graceNames.some((g) => now < g.until && g.name === key));
  }

  /**
   * docs/SPEC-pve-staffs.md §1.4 (the planner's rule): the monster nearest circle `c` (centre to centre) whose name is not
   * put away; only when every name is put away, the nearest of all. Ties: the lower id. None out: undefined.
   */
  private nearestTo(c: Pt, now: number): Monster | undefined {
    return this.nearest(this.monsters, c, now)[0];
  }

  /** `monsters` in `nearestFirst` order round `c` at `now` (positions by moveAt). */
  private nearest(monsters: readonly Monster[], c: Pt, now: number): Monster[] {
    return nearestFirst(monsters, (m) => ({ id: m.id, name: m.name, ...moveAt(m.move, now) }), c);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.5: the vine ultimate — up to DUNGEON.VINE_ULT_SEEDS ordinary seeds, one per monster: the
   * typed monster's first (if one was typed), then the monsters nearest `c` (`nearestFirst`). Every dgBolt first, then the
   * renames in the same order: the typed monster takes a new name (or none, when the bolts in flight fell it); another
   * monster's name is put away only when the bolts in flight fell it. The caller renames a typed circle after this.
   */
  private sow(typed: Monster | undefined, c: Pt, word: string, now: number): void {
    const rest = this.nearest(typed ? this.monsters.filter((m) => m !== typed) : this.monsters, c, now);
    const targets = (typed ? [typed, ...rest] : rest).slice(0, DUNGEON.VINE_ULT_SEEDS);
    for (const m of targets) m.incoming += this.launch(m, moveAt(m.move, now), word, true, now);
    for (const m of targets) {
      if (m === typed) {
        if (m.incoming >= m.hp) this.lock(m, now);
        else this.renameMonster(m, now);
      } else if (m.name && m.incoming >= m.hp) this.lock(m, now);
    }
  }

  // ---------------------------------------------------------------- bolts (§4.3, §4.4)

  /** A bolt at a monster: launched, then the monster renamed — or, when the bolts flying at it are enough to fell it, its name put away. */
  private shoot(m: Monster, word: string, ult: boolean, now: number): void {
    const dmg = this.launch(m, moveAt(m.move, now), word, ult, now);
    m.incoming += dmg;
    if (m.incoming >= m.hp) this.lock(m, now);
    else this.renameMonster(m, now);
  }

  /** Launch from my circle at `target` (a monster's position now, or a point: `m` null). Returns the bolt's damage. */
  private launch(m: Monster | null, target: Pt, word: string, ult: boolean, now: number): number {
    const w = this.wizard;
    const from = this.circles[w.circleId]!;
    const wd = WEAPONS[w.weapon];
    const dist = Math.hypot(target.x - from.x, target.y - from.y);
    // fixed at launch (§4.3), the match's formula — except a fixed cast (thunder: `castMs`, whatever the distance) and a
    // mark's strike (thunder's ultimate: `markMs`, docs/SPEC-pve-staffs.md §1.4)
    const flight = (ult ? wd.ult.markMs : wd.castMs) ?? Math.round((SHOT_BASE_MS + dist / SHOT_SPEED) / wd.speedMul);
    // docs/SPEC-pve-staffs.md §1.5: every seed of the vine ultimate is an ordinary seed (its power), as the fake room has it
    const dmg = scaledDamage(ult && !wd.onHit.vine ? (wd.ult.power ?? wd.power) : wd.power, w.attack);
    const pub: DungeonBolt = {
      id: ++this.seq,
      monsterId: m ? m.id : null,
      fromCircle: from.id,
      x: r1(target.x),
      y: r1(target.y),
      weapon: w.weapon,
      ult,
      word,
      launchAt: now,
      arriveAt: now + flight,
    };
    this.bolts.push({ pub, dmg });
    this.emit({ t: 'dgBolt', bolt: { ...pub } });
    return dmg;
  }

  private arrive(b: Bolt, at: number): void {
    const i = this.bolts.indexOf(b);
    if (i < 0) return;
    this.bolts.splice(i, 1);
    const w = this.wizard;
    const { pub } = b;
    const wd = WEAPONS[pub.weapon];
    const scorchMs = pub.ult ? wd.ult.scorchMs : wd.onHit.scorchMs;
    const scorchR = pub.ult ? DUNGEON.ULT_SCORCH_R : DUNGEON.SCORCH_R;
    // docs/SPEC-pve-staffs.md §1.5: a vine staff's bolt is a seed, its ultimate too; it grows a patch wherever it lands
    const seed = !!wd.onHit.vine;
    const base = { t: 'dgBoltResult' as const, boltId: pub.id, monsterId: pub.monsterId };
    if (pub.monsterId === null) {
      this.emit({ ...base, result: 'ground', x: pub.x, y: pub.y, dmg: 0, hp: 0, rage: w.rage });
      if (scorchMs) this.scorch(pub.x, pub.y, scorchR, scorchMs, at);
      if (seed) this.grow(pub.x, pub.y, at);
      return;
    }
    const m = this.monsters.find((x) => x.id === pub.monsterId);
    if (!m) {
      // it left before the bolt arrived (a thunder mark: before the strike): no transfer to another; a fire bolt still
      // burns, a seed still grows, where it was
      const p = this.goneAt.get(pub.monsterId) ?? { x: pub.x, y: pub.y };
      this.emit({ ...base, result: 'gone', x: r1(p.x), y: r1(p.y), dmg: 0, hp: 0, rage: w.rage });
      if (scorchMs) this.scorch(p.x, p.y, scorchR, scorchMs, at);
      if (seed) this.grow(p.x, p.y, at);
      return;
    }
    const p = moveAt(m.move, at);
    m.incoming -= b.dmg;
    // §1.3: any bolt that hits a frozen monster shatters its ice — thawed, and FROST_THAW_SHATTER_DMG on top
    const shatter = at < m.frozenUntil ? scaledDamage(FROST_THAW_SHATTER_DMG, w.attack) : 0;
    m.hp = Math.max(0, m.hp - b.dmg - shatter);
    if (!pub.ult) this.addRage(DUNGEON.RES_HIT);
    const hit = { ...base, result: 'hit' as const, x: r1(p.x), y: r1(p.y), dmg: b.dmg, hp: m.hp, rage: w.rage };
    this.emit(shatter ? { ...hit, shatter } : hit);
    if (scorchMs) this.scorch(p.x, p.y, scorchR, scorchMs, at);
    if (seed) this.grow(p.x, p.y, at);
    // a hit never interrupts what the monster is doing (only a control does); at 0 HP it leaves — a shatter's damage
    // included, and with no dgStatus —, else its stacks and controls change
    if (m.hp === 0) return this.gone(m, 'bolt', at);
    this.afflict(m, at, {
      shatter: shatter > 0,
      // a shattering bolt adds no stack (as in a match)
      stack: !pub.ult && !!wd.onHit.frostStack && !shatter,
      freezeMs: pub.ult ? wd.ult.freezeMs : undefined,
      stunMs: pub.ult ? wd.ult.stunMs : undefined,
    });
    // the shatter took more than the bolt: the bolts still flying may now suffice
    if (m.name && m.incoming >= m.hp) this.lock(m, at);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.2–§1.4: what a hit (that left it alive) did to monster `m`'s frost stacks and controls —
   * one `dgStatus` with the values after it (and the blow it cancelled), then: stopped where it is (`hold`); or, its ice
   * shattered with no stun left, on its way again (`release`); or, a stack added while it walks, the rest of its route at
   * the new speed.
   */
  private afflict(m: Monster, at: number, e: { shatter: boolean; stack: boolean; freezeMs?: number; stunMs?: number }): void {
    if (!e.shatter && !e.stack && !e.freezeMs && !e.stunMs) return;
    const was = m.state === 'held';
    const stacks = m.frostStacks;
    if (e.shatter) m.frozenUntil = at;
    if (e.stack) {
      if (m.frostStacks + 1 >= FROST_STACKS_TO_FREEZE) this.freeze(m, at, FROST_STACK_FREEZE_MS);
      else {
        m.frostStacks++;
        m.frostDecayAt = at + FROST_STACK_DECAY_MS;
      }
    }
    if (e.freezeMs) this.freeze(m, at, e.freezeMs);
    // never shortened (as in a match)
    if (e.stunMs) m.stunnedUntil = Math.max(m.stunnedUntil, at + e.stunMs);
    const held = at < heldUntil(m);
    // docs/SPEC-pve-stage2.md (appendix): a charge whose dash has started (`at >= line.dashAt`) is never cancelled;
    // docs/SPEC-pve-spore-flies.md §2: nor is a spore already cast
    const wu = m.windup;
    const cancelled = held && !was && wu && wu.attack !== 'shot' && !(wu.line && at >= wu.line.dashAt) ? wu.attack : undefined;
    this.status(m, at, cancelled);
    if (held && !was) this.hold(m, at);
    else if (!held && was) this.release(m, at);
    else if (m.frostStacks !== stacks) this.respeed(m, at);
  }

  /** §1.3: frozen for `ms` from `at` (never shortened), its stacks gone. */
  private freeze(m: Monster, at: number, ms: number): void {
    m.frostStacks = 0;
    m.frostDecayAt = 0;
    m.frozenUntil = Math.max(m.frozenUntil, at + ms);
  }

  private status(m: Monster, at: number, cancelled?: MonsterAttack): void {
    const msg = { t: 'dgStatus' as const, monsterId: m.id, frostStacks: m.frostStacks, frozenUntil: m.frozenUntil, stunnedUntil: m.stunnedUntil, at };
    this.emit(cancelled ? { ...msg, cancelled } : msg);
  }

  /** §1.3: one frost stack fades (FROST_STACK_DECAY_MS after the latest change); walking, it goes on faster. */
  private decay(m: Monster, at: number): void {
    m.frostStacks--;
    m.frostDecayAt = m.frostStacks > 0 ? at + FROST_STACK_DECAY_MS : 0;
    this.status(m, at);
    this.respeed(m, at);
  }

  /** §1.3: its speed changed — walking, the rest of the same route from where it is, at its new walkSpeed (dgMove). */
  private respeed(m: Monster, at: number): void {
    if (m.state === 'walk' && m.end > at) this.setMove(m, at, restOf(m.move, at), true);
  }

  /**
   * §1.2: frozen or stunned — it stands where it is (walking: a one-point route), its place kept; the blow it was winding
   * up is cancelled and that blow's cooldown runs from now (melee: `restMs`; a summon, docs/SPEC-pve-stump-summon.md rule
   * 4: `everyMs`). Stopped mid-route it
   * stands in the open: the monsters walking through it go round (docs/SPEC-pve-avoid.md §1.3).
   *
   * docs/SPEC-pve-stage2.md (appendix): a sporebloom's stance is kept (`release` reads it, decision 3) — and,
   * docs/SPEC-pve-spore-flies.md §2, so is its spore in flight (it lands at its time) and its cooldown (from the cast, not
   * from now); a greathorn's telegraph is cancelled with no cooldown (decision 12) and
   * the dash's route, sent with it, withdrawn (a one-point dgMove; it stood there already: nobody re-routes). A dash that
   * has started and the winded stand after it go on (decision 11): the control only counts its time.
   */
  private hold(m: Monster, at: number): void {
    if (m.state === 'winded' || (m.state === 'charge' && at >= m.move.at)) return;
    const walking = m.state === 'walk' && m.end > at;
    const aiming = m.state === 'charge';
    if (m.windup && m.windup.attack !== 'shot') {
      if (m.windup.attack === 'melee') m.restUntil = at + m.def.melee!.restMs;
      else if (m.windup.attack === 'summon') m.summonReadyAt = at + m.def.summon!.everyMs;
      m.windup = null;
    }
    m.state = 'held';
    if (aiming) {
      const p = moveAt(m.move, at);
      return this.setMove(m, at, [[p.x, p.y]], true);
    }
    if (!walking) return;
    const p = moveAt(m.move, at);
    this.setMove(m, at, [[p.x, p.y]], true);
    this.giveWay(m, at);
  }

  /**
   * §1.2: both controls have run out (or its ice shattered with no stun). At the edge of the wizard's circle, on its place:
   * the next wind-up once its rest is over. Otherwise: after the wizard, where he stands now (a new place, a new route).
   */
  private release(m: Monster, at: number): void {
    if (m.def.shot) return this.freeBloom(m, at);
    if (m.def.charge) return this.freeStag(m, at);
    const pl = m.place;
    if (pl && pl.ring === 1 && pl.circle === this.wizard.circleId && this.atPlace(m, at)) {
      if (at >= m.restUntil) return this.windup(m, at);
      m.state = 'rest';
      return;
    }
    this.chase(m, at);
  }

  /** It stands on its place (not just heading there). */
  private atPlace(m: Monster, at: number): boolean {
    if (!m.place) return false;
    const p = moveAt(m.move, at);
    return Math.hypot(p.x - m.place.x, p.y - m.place.y) < 1e-6;
  }

  private scorch(x: number, y: number, r: number, ms: number, from: number): void {
    const s: DungeonScorch = { id: ++this.seq, x: r1(x), y: r1(y), r, from, until: from + ms };
    this.scorches.push(s);
    this.emit({ t: 'dgScorch', scorch: { ...s } });
  }

  /** docs/SPEC-pve-staffs.md §1.5: a seed landed at (x, y) — a vine patch of VINE_R for VINE_PATCH_MS. */
  private grow(x: number, y: number, from: number): void {
    const v: DungeonVine = { id: ++this.seq, x: r1(x), y: r1(y), r: DUNGEON.VINE_R, from, until: from + DUNGEON.VINE_PATCH_MS };
    this.vines.push(v);
    this.emit({ t: 'dgVine', vine: { ...v } });
  }

  // ---------------------------------------------------------------- names (§4.2)

  /** Every name in use: current names, circles' next names, old names still in grace. */
  private liveNames(now: number): Set<string> {
    const live = new Set<string>();
    for (const c of this.circles) {
      live.add(c.name).add(c.nextName);
      for (const g of c.graceNames) if (now < g.until) live.add(g.name);
    }
    for (const m of this.monsters) {
      if (m.name) live.add(m.name);
      for (const g of m.graceNames) if (now < g.until) live.add(g.name);
    }
    return live;
  }

  /**
   * A name unlike every live one. NameQueue reads `live` only when a round runs out, and circles and monsters draw from
   * two queues over overlapping lists, so a drawn word that is live is skipped.
   */
  private draw(q: NameQueue, live: Set<string>): string {
    let w = q.next(live);
    for (let i = 0; i < 1000 && live.has(w); i++) w = q.next(live);
    return w;
  }

  private monsterQueue(def: MonsterDef): NameQueue {
    let q = this.monsterNames.get(def.kind);
    if (!q) {
      const [lo, hi] = def.nameLen;
      const fit = this.opts.words.filter((w) => w.length >= lo && w.length <= hi);
      q = new NameQueue(fit.length ? fit : this.opts.words, this.opts.rng);
      this.monsterNames.set(def.kind, q);
    }
    return q;
  }

  private renameCircle(c: DungeonCircle, now: number): void {
    const live = this.liveNames(now);
    c.graceNames = c.graceNames.filter((g) => now < g.until);
    c.graceNames.push({ name: c.name, until: now + NAME_GRACE_MS });
    c.name = c.nextName;
    c.nextName = this.draw(this.circleNames, live);
    this.emit({ t: 'dgRename', on: 'circle', id: c.id, name: c.name, nextName: c.nextName, graceNames: c.graceNames.map((g) => ({ ...g })), at: now });
  }

  private renameMonster(m: Monster, now: number): void {
    const live = this.liveNames(now);
    m.graceNames = m.graceNames.filter((g) => now < g.until);
    m.graceNames.push({ name: m.name, until: now + NAME_GRACE_MS });
    m.name = this.draw(this.monsterQueue(m.def), live);
    this.emit({ t: 'dgRename', on: 'monster', id: m.id, name: m.name, graceNames: m.graceNames.map((g) => ({ ...g })), at: now });
  }

  /** §4.3: bolts in flight are enough to fell it — the name (and any old one in grace) is put away. */
  private lock(m: Monster, now: number): void {
    m.name = '';
    m.graceNames = [];
    this.emit({ t: 'dgRename', on: 'monster', id: m.id, name: '', graceNames: [], at: now });
  }

  // ---------------------------------------------------------------- the clock

  /** One step, every TICK_MS. */
  tick(now: number): void {
    if (this.closed || this.ended) return;
    this.at = now;
    if (this.phase === 'countdown' && now >= this.phaseEndsAt) this.begin(this.phaseEndsAt);
    if (this.phase === 'playing') {
      const dt = Math.max(0, now - Math.max(this.lastTick, this.playStartedAt));
      this.resolveDue(now);
      if (this.phase === 'playing') this.waveLimits(now);
      if (this.phase === 'playing') this.spawnDue(now);
      if (this.phase === 'playing') this.resolveDue(now);
      if (this.phase === 'playing') this.burn(now, dt);
      if (this.phase === 'playing') this.bite(now, dt);
    } else if (this.phase === 'inscription') {
      // a teleport cast as the last monster fell still lands (nothing else moves here)
      const w = this.wizard;
      if (w.teleportTo !== null && w.teleportAt <= now) {
        this.at = w.teleportAt;
        this.land(w.teleportAt);
      }
    }
    this.at = now;
    this.settled = now;
    for (const m of this.monsters) {
      const p = moveAt(m.move, now);
      m.x = p.x;
      m.y = p.y;
    }
    this.lastTick = now;
    this.ticks++;
    if (!this.ended && this.ticks % SYNC_EVERY === 0) {
      const w = this.wizard;
      const monsters = this.monsters.map((m): [number, number] => [m.id, m.hp]);
      this.emit({ t: 'dgTick', now, hp: w.hp, rage: w.rage, monsters });
    }
  }

  private begin(at: number): void {
    this.phase = 'playing';
    this.phaseEndsAt = 0;
    this.playStartedAt = at;
    this.emit({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 });
    this.startWave(0, at);
  }

  private end(result: 'cleared' | 'failed', at: number): void {
    if (this.ended) return;
    this.phase = result;
    this.result = result;
    this.phaseEndsAt = 0;
    this.emit({ t: 'dgPhase', phase: result, phaseEndsAt: 0 });
    // M2 §3.3: the clock stops when the last wave is cleared (the inscription is not timed), or at HP 0
    this.emitEnd(result, result === 'cleared' ? this.clearedAt : at);
  }

  /** `dgEnd` with the clock stopped at `stop`. */
  private emitEnd(result: DungeonResult, stop: number): void {
    this.emit({
      t: 'dgEnd',
      result,
      // whole ms: arrivals are computed times (moveEnd), not tick times
      ms: this.playStartedAt ? Math.round(Math.max(0, stop - this.playStartedAt)) : 0,
      wave: this.wave,
      submits: this.submits,
      misses: this.misses,
      chars: this.chars,
      wpm: this.cardWpm.wpm,
      dmgTaken: this.dmgTaken,
      // docs/SPEC-pve-flawless.md §1: judged here, once, at the end
      ...(isFlawless(result, this.dmgTaken) ? { flawless: true as const } : {}),
    });
  }

  /** M2 §4.6: every wave cleared — the clock stops, bolts and scorches are gone, the inscription begins. */
  private beginInscription(at: number): void {
    this.clearedAt = at;
    this.phase = 'inscription';
    this.phaseEndsAt = 0;
    this.waveEndsAt = 0;
    this.bolts.length = 0;
    this.scorches.length = 0;
    this.vines.length = 0;
    // docs/SPEC-pve-spore-flies.md: the stage is cleared at the last monster's death — a spore still in flight never lands
    this.spores.length = 0;
    this.inscribed = 0;
    this.emit({ t: 'dgPhase', phase: 'inscription', phaseEndsAt: 0 });
  }

  /** The earliest thing due by `now` (see the file comment), or null. No closure per candidate: this runs once per event. */
  private nextDue(now: number): Due | null {
    let at = Infinity;
    let k = 0;
    let seq = 0;
    let dm: Monster | null = null;
    let db: Bolt | null = null;
    let dsp: DungeonSpore | null = null;
    const offer = (a: number, kk: number, s: number, m: Monster | null, b: Bolt | null, sp: DungeonSpore | null = null) => {
      if (a > now) return;
      if (a < at || (a === at && (kk < k || (kk === k && s < seq)))) {
        at = a;
        k = kk;
        seq = s;
        dm = m;
        db = b;
        dsp = sp;
      }
    };
    const w = this.wizard;
    if (w.teleportTo !== null) offer(w.teleportAt, LAND, 0, null, null);
    // docs/SPEC-pve-staffs.md §1.2: both controls ran out (before a bolt of the same moment: that one finds it free)
    for (const m of this.monsters) if (m.state === 'held') offer(heldUntil(m), RELEASE, m.id, m, null);
    for (const b of this.bolts) offer(b.pub.arriveAt, ARRIVE, b.pub.id, null, b);
    // docs/SPEC-pve-spore-flies.md: a spore whose bloom has left — in the order its bloom's blow would have had
    for (const sp of this.spores) offer(sp.landsAt, STRIKE, sp.monsterId, null, null, sp);
    for (const m of this.monsters) {
      if (m.windup) offer(m.windup.landsAt, STRIKE, m.id, m, null);
      // docs/SPEC-pve-stump-summon.md rules 1, 3, 5: its time has come, it is not held, not winding up a stomp (nor a
      // summon), and fewer of its summons than maxAlive are alive — from the moment all of that holds (`settled`: nothing
      // that could have changed it is left unhandled before then)
      const sm = m.def.summon;
      if (sm && !m.windup && (m.state === 'walk' || m.state === 'stand' || m.state === 'rest') && this.summonsAlive(m) < sm.maxAlive) {
        offer(Math.max(m.summonReadyAt, this.settled), SUMMON, m.id, m, null);
      }
      if (m.state === 'walk') {
        // docs/SPEC-pve-stage2.md: a sporebloom or greathorn has no place; the end of its route is where its range begins
        if (m.place || !m.def.melee) offer(m.end, REACH, m.id, m, null);
      } else if (m.state === 'rest') offer(m.restUntil, RESTED, m.id, m, null);
      else if (m.state === 'rooted') {
        if (!m.windup) offer(m.shotReadyAt, CAST, m.id, m, null);
      } else if (m.state === 'uproot') offer(m.stance!.until, UPROOTED, m.id, m, null);
      else if (m.state === 'charge') offer(m.end, DASHED, m.id, m, null);
      else if (m.state === 'winded') offer(m.stance!.until, WINDED, m.id, m, null);
      if (m.frostDecayAt) offer(m.frostDecayAt, DECAY, m.id, m, null);
    }
    return at === Infinity ? null : { at, k, seq, m: dm, b: db, sp: dsp };
  }

  /** Handles what `d` says is due. */
  private run(d: Due): void {
    const m = d.m!;
    switch (d.k) {
      case LAND:
        return this.land(d.at);
      case RELEASE:
        return this.release(m, d.at);
      case ARRIVE:
        return this.arrive(d.b!, d.at);
      case STRIKE:
        return d.sp ? this.sporeFalls(d.sp, d.at) : this.strike(m, d.at);
      case REACH:
        return this.reach(m, d.at);
      case RESTED:
        return this.rested(m, d.at);
      case SUMMON:
        return this.startSummon(m, d.at);
      case DECAY:
        return this.decay(m, d.at);
      case DASHED:
        return this.dashed(m, d.at);
      case WINDED:
        return this.rewind(m, d.at);
      case UPROOTED:
        return this.uprooted(m, d.at);
      case CAST:
        return this.castShot(m, d.at);
    }
  }

  /** Everything due by `now`, one at a time in time order (each one may change what is due next). */
  private resolveDue(now: number): void {
    for (let i = 0; ; i++) {
      const d = this.nextDue(now);
      if (!d) break;
      // far more due events in one tick than any field can have: one of them keeps coming due without time moving on (a
      // bug). The run is stopped ('aborted', no reward) instead of spinning for ever — it would stall every other room too.
      if (i >= DUE_LIMIT) {
        console.error(`[dungeon] ${DUE_LIMIT} due events in one tick (stage ${this.stage.id}, wave ${this.wave}, kind ${d.k}${d.m ? `, ${d.m.def.kind} ${d.m.state}` : ''}): the run is aborted`);
        this.at = now;
        return this.stop('aborted', now);
      }
      this.at = d.at;
      this.run(d);
      this.settled = d.at;
      if (this.phase !== 'playing') break;
    }
    this.at = now;
  }

  /**
   * The teleport lands: every monster not winding up a blow or a summon turns to the new circle (§4.5) — and not one held
   * by a control either: it turns when the control ends (docs/SPEC-pve-staffs.md §1.2), its place kept until then.
   */
  private land(at: number): void {
    const w = this.wizard;
    const from = w.circleId;
    const to = w.teleportTo!;
    w.teleportTo = null;
    w.teleportAt = 0;
    w.landedAt = at;
    w.circleId = to;
    this.emit({ t: 'dgAction', kind: 'teleport', from, to, word: this.circles[to]!.name, at });
    const c = this.circles[to]!;
    const chasing = this.monsters.filter((m) => this.turns(m));
    const d = (m: Monster) => {
      const p = moveAt(m.move, at);
      return Math.hypot(p.x - c.x, p.y - c.y);
    };
    chasing.sort((a, b) => d(a) - d(b) || a.id - b.id);
    for (const m of chasing) m.place = null;
    for (let i = 0; i < chasing.length; i++) {
      const m = chasing[i]!;
      if (m.def.melee) this.chase(m, at);
      else this.turn(m, at, chasing, i);
    }
  }

  /**
   * The landing turns `m`: a monster with a melee blow unless it winds one up, telegraphs a summon or is held (§4.5);
   * docs/SPEC-pve-stage2.md (appendix): a sporebloom walking, or rooted with no spore of its own in flight; a greathorn walking.
   */
  private turns(m: Monster): boolean {
    if (m.def.melee) return m.state !== 'windup' && m.state !== 'summon' && m.state !== 'held';
    return m.state === 'walk' || (m.state === 'rooted' && !m.windup);
  }

  /**
   * docs/SPEC-pve-stage2.md (appendix, the landing's rows): sporebloom or greathorn `turning[i]` (in the landing's
   * nearest-first order). Rooted: still in range, nothing; out of range, it uproots. Walking: towards the new circle, cut at
   * its range — or, already within it, a one-point dgMove, then it roots (dgStance) or telegraphs (dgMove, dgWindup), then
   * the monsters walking through it re-route (those still to turn at this landing will route round it anyway).
   */
  private turn(m: Monster, at: number, turning: readonly Monster[], i: number): void {
    if (m.state === 'rooted') {
      if (!this.inReach(m, at)) this.uproot(m, at);
      return;
    }
    if (!this.inReach(m, at)) return this.walkOn(m, at);
    const p = moveAt(m.move, at);
    this.setMove(m, at, [[p.x, p.y]], true);
    if (m.def.shot) this.root(m, at);
    else this.aim(m, at);
    this.giveWay(m, at, new Set(turning.slice(i + 1)));
  }

  /**
   * A blow lands (§4.5; M2 §4.1): a melee blow on the circle it stands at — if the wizard is still there. Then: after a
   * melee blow a rest (or after the wizard at once). docs/SPEC-pve-stage2.md: a spore on the circle it marked, then — the
   * wizard's circle out of range now — the bloom uproots; a charge as its dash passes the marked circle's centre
   * (decision 4), the dash running on. docs/SPEC-pve-stump-summon.md: a summon's telegraph ran out — no blow (`summoned`).
   */
  private strike(m: Monster, at: number): void {
    const wu = m.windup!;
    m.windup = null;
    if (wu.attack === 'summon') return this.summoned(m, at);
    const w = this.wizard;
    const d = m.def;
    const dmg = wu.attack === 'shot' ? d.shot!.dmg : wu.attack === 'charge' ? d.charge!.dmg : d.melee!.dmg;
    if (!this.blow(m.id, wu.attack, wu.circleId, dmg, at)) return;
    if (wu.attack === 'shot') {
      // docs/SPEC-pve-spore-flies.md: only a bloom still standing rooted — one held by a control waits for its end
      // (`freeBloom`), one that uprooted meanwhile (a control's end with the wizard out of range) is on its way already
      if (m.state === 'rooted' && !this.inReach(m, at)) this.uproot(m, at);
      return;
    }
    if (wu.attack === 'charge') return;
    if (w.circleId === wu.circleId) {
      m.state = 'rest';
      m.restUntil = at + m.def.melee!.restMs;
    } else {
      // the wizard is gone: after him at once
      m.place = null;
      this.chase(m, at);
    }
  }

  /** docs/SPEC-pve-spore-flies.md: a spore whose bloom has left lands on the circle it marked, exactly as any other. */
  private sporeFalls(sp: DungeonSpore, at: number): void {
    const i = this.spores.indexOf(sp);
    if (i >= 0) this.spores.splice(i, 1);
    this.blow(sp.monsterId, 'shot', sp.circleId, MONSTERS.bloom.shot!.dmg, at);
  }

  /**
   * The blow of monster `monsterId` (a spore's bloom may have left: docs/SPEC-pve-spore-flies.md) falls on circle
   * `circleId` — `dgStrike`: missed (the wizard elsewhere), blocked, or `dmg` taken. False: it ended the run (HP 0).
   */
  private blow(monsterId: number, attack: MonsterAttack, circleId: number, dmg: number, at: number): boolean {
    const w = this.wizard;
    const base = { t: 'dgStrike' as const, monsterId, attack, circleId };
    if (w.circleId !== circleId) {
      this.emit({ ...base, result: 'missed', dmg: 0, hp: w.hp, rage: w.rage });
    } else if (this.shieldFrom <= at && at < w.shieldUntil) {
      // as a match's one-hit shield: the first block breaks it, the short invulnerability after it blocks too. Only the
      // block that breaks it gives rage (§4.6): with a ring of monsters, the blows soaked while invulnerable would
      // otherwise be a rage farm.
      if (!w.shieldBroken) {
        w.shieldBroken = true;
        w.shieldUntil = at + SHIELD_BREAK_INVULN_MS;
        this.addRage(DUNGEON.RES_BLOCK);
      }
      this.emit({ ...base, result: 'blocked', dmg: 0, hp: w.hp, rage: w.rage, shieldUntil: w.shieldUntil });
    } else {
      const lost = Math.min(w.hp, dmg);
      w.hp -= lost;
      this.dmgTaken += lost;
      this.addRage(lost * DUNGEON.RES_PER_HP_LOST);
      this.emit({ ...base, result: 'hit', dmg: lost, hp: w.hp, rage: w.rage });
      if (w.hp === 0) {
        this.end('failed', at);
        return false;
      }
    }
    return true;
  }

  private addRage(n: number): void {
    this.wizard.rage = r6(Math.max(0, Math.min(RAGE_MAX, this.wizard.rage + n)));
  }

  // ---------------------------------------------------------------- waves (§4.7, M2 §2)

  private startWave(i: number, at: number): void {
    this.wave = i;
    this.waves[i]!.startedAt = at;
    this.waveEndsAt = i < this.waves.length - 1 ? at + this.stage.waves[i]!.limitMs : 0;
    this.emit({ t: 'dgWave', wave: i, waveEndsAt: this.waveEndsAt });
  }

  /** The latest wave's limit passed: the next one starts (at the limit). */
  private waveLimits(now: number): void {
    while (this.wave < this.waves.length - 1 && now >= this.waveEndsAt) this.startWave(this.wave + 1, this.waveEndsAt);
  }

  /** Monsters whose time has come enter (never held back below MONSTER_CAP). */
  private spawnDue(now: number): void {
    for (let i = 0; i <= this.wave; i++) {
      const run = this.waves[i]!;
      const spawns = this.stage.waves[i]!.spawns;
      while (run.spawned < spawns.length && run.startedAt + spawns[run.spawned]!.atMs <= now) {
        if (this.monsters.length >= DUNGEON.MONSTER_CAP) return;
        const s = spawns[run.spawned]!;
        const def = MONSTERS[s.kind];
        // docs/SPEC-pve-vision.md §3, docs/SPEC-pve-full-view.md §3: a random point of that side's spawn line (just
        // outside the camera's frame), far enough from the wizard's circle — and (docs/SPEC-pve-avoid.md §1.1) clear of
        // every monster out by rA + rB + MONSTER_SPACE
        const bodies = this.monsters.map((m) => ({ ...moveAt(m.move, now), r: m.def.radius }));
        const { w, h } = this.stage.field;
        // (inside the field on every real stage, `fieldHoldsFrame`; on a smaller ground — a test's — kept on it)
        const ends = spawnEdge(this.stage.circles, s.side, def.radius).map((q) => ({ x: Math.max(0, Math.min(w, q.x)), y: Math.max(0, Math.min(h, q.y)) })) as [Pt, Pt];
        const p = spawnPoint(this.opts.rng, ends, this.circles[this.wizard.circleId]!, this.discsFor(def.radius), bodies, def.radius);
        this.spawn(s.kind, i, p, now);
        run.spawned++;
      }
    }
  }

  /**
   * A monster enters at `p` (on its way at once); `from`: its summoner. docs/SPEC-pve-full-view.md §4: its dgSpawn
   * goes out now, wherever it enters — with its first route, before anything else about it.
   */
  private spawn(kind: MonsterKind, wave: number, p: Pt, at: number, from?: number): void {
    const def = MONSTERS[kind];
    const m: Monster = {
      id: ++this.seq,
      kind,
      def,
      wave,
      x: p.x,
      y: p.y,
      move: { at, speed: def.speed, path: [[p.x, p.y]] },
      end: at,
      hp: def.hp,
      hpMax: def.hp,
      name: this.draw(this.monsterQueue(def), this.liveNames(at)),
      graceNames: [],
      state: 'walk',
      place: null,
      windup: null,
      restUntil: 0,
      summonReadyAt: at + (def.summon?.firstMs ?? 0),
      shotReadyAt: 0,
      stance: null,
      born: at,
      burn: 0,
      incoming: 0,
      waiting: false,
      frostStacks: 0,
      frostDecayAt: 0,
      frozenUntil: 0,
      stunnedUntil: 0,
      bite: 0,
    };
    if (from !== undefined) m.from = from;
    this.monsters.push(m);
    if (def.melee) this.chase(m, at, false);
    else this.walkOn(m, at, false);
    this.sendSpawn(m, at);
    // docs/SPEC-pve-stage2.md (decision 16): entering within range (a one-point route), it roots or telegraphs at once,
    // right after its dgSpawn; then the monsters walking through it re-route
    if (def.melee || !this.inReach(m, at)) return;
    if (def.shot) this.root(m, at);
    else this.aim(m, at);
    this.giveWay(m, at);
  }

  /** docs/SPEC-pve-stump-summon.md: the monsters `m` summoned that are still out. */
  private summonsAlive(m: Monster): number {
    let n = 0;
    for (const o of this.monsters) if (o.from === m.id) n++;
    return n;
  }

  /**
   * docs/SPEC-pve-stump-summon.md rule 1 (appendix): a summon starts — walking, it stops where it is (a one-point dgMove),
   * its place kept; then dgWindup summon (circleId -1) and it stands for telegraphMs. Stopped in the open, the monsters
   * walking through it go round (docs/SPEC-pve-avoid.md §1.3).
   */
  private startSummon(m: Monster, at: number): void {
    const walking = m.state === 'walk' && m.end > at;
    if (walking) {
      const p = moveAt(m.move, at);
      this.setMove(m, at, [[p.x, p.y]], true);
    }
    m.state = 'summon';
    m.waiting = false;
    m.windup = { attack: 'summon', circleId: -1, landsAt: at + m.def.summon!.telegraphMs };
    this.emit({ t: 'dgWindup', monsterId: m.id, attack: 'summon', circleId: -1, landsAt: m.windup.landsAt });
    if (!this.atPlace(m, at)) this.giveWay(m, at);
  }

  /**
   * The summon's telegraph ran out (rules 1, 2): its monsters come out (`summonOut`), the next summon no sooner than
   * everyMs from now, and it goes on as a control's end would have it (`release`: the next stomp or a rest at the
   * wizard's edge, else after him).
   */
  private summoned(m: Monster, at: number): void {
    this.summonOut(m, at);
    m.summonReadyAt = at + m.def.summon!.everyMs;
    this.release(m, at);
  }

  /**
   * Rule 2: min(count, maxAlive − its summons alive) monsters come out of the ground round it at once — evenly on the
   * circle of its radius + theirs + MONSTER_SPACE, the first towards the wizard's circle; points in a circle or off the
   * field slide along it to the nearest legal one (M2 §4.3). They belong to its wave.
   */
  private summonOut(m: Monster, at: number): void {
    const s = m.def.summon!;
    const n = Math.min(s.count, s.maxAlive - this.summonsAlive(m));
    if (n <= 0) return;
    const def = MONSTERS[s.kind];
    const c = moveAt(m.move, at);
    const wiz = this.circles[this.wizard.circleId]!;
    const discs = this.discsFor(def.radius);
    const { w, h } = this.stage.field;
    const legal = (p: Pt) => p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h && discs.every((d) => Math.hypot(p.x - d.x, p.y - d.y) >= d.r);
    const R = m.def.radius + def.radius + DUNGEON.MONSTER_SPACE;
    const pts = summonPoints(c, R, n, Math.atan2(wiz.y - c.y, wiz.x - c.x), 2 * def.radius + DUNGEON.MONSTER_SPACE, legal);
    this.summonedCount += pts.length;
    for (const p of pts) this.spawn(s.kind, m.wave, p, at, m.id);
  }

  /** A monster left (HP 0): its place is free, and its wave may be cleared. */
  private gone(m: Monster, cause: 'bolt' | 'scorch' | 'vine', at: number): void {
    const i = this.monsters.indexOf(m);
    if (i < 0) return;
    this.monsters.splice(i, 1);
    this.goneAt.set(m.id, moveAt(m.move, at));
    m.place = null;
    // docs/SPEC-pve-spore-flies.md: its spore in flight flies on without it
    const wu = m.windup;
    if (wu?.attack === 'shot') this.spores.push({ monsterId: m.id, circleId: wu.circleId, landsAt: wu.landsAt, from: { ...wu.from! } });
    m.windup = null;
    this.emit({ t: 'dgGone', monsterId: m.id, cause });
    this.checkWave(m.wave, at);
    if (this.phase === 'playing') this.moveIn(at);
  }

  /**
   * Every monster of wave `i` has entered and left: heal (every wave, the boss wave too); the next wave starts if it was
   * the latest; every wave cleared: the inscription.
   */
  private checkWave(i: number, at: number): void {
    const run = this.waves[i]!;
    if (run.cleared || run.startedAt < 0 || run.spawned < this.stage.waves[i]!.spawns.length) return;
    if (this.monsters.some((m) => m.wave === i)) return;
    run.cleared = true;
    this.wavesCleared++;
    const w = this.wizard;
    const heal = Math.max(0, Math.min(w.hpMax - w.hp, Math.round(w.hpMax * DUNGEON.HEAL_PER_WAVE)));
    w.hp += heal;
    this.emit({ t: 'dgWaveCleared', wave: i, heal, hp: w.hp });
    if (this.waves.every((r) => r.cleared)) return this.beginInscription(at);
    if (i === this.wave && i < this.waves.length - 1) this.startWave(i + 1, at);
  }

  // ---------------------------------------------------------------- scorch (§4.4)

  /** Every monster inside a burning scorch loses scaledDamage(SCORCH_DPS, attack) a second (windows do not add up, as on an island). */
  private burn(now: number, dt: number): void {
    const burning = this.scorches.filter((s) => now >= s.from && now < s.until);
    const dps = scaledDamage(SCORCH_DPS, this.wizard.attack);
    for (const m of [...this.monsters]) {
      if (!this.monsters.includes(m)) continue;
      const p = moveAt(m.move, now);
      if (!burning.some((s) => Math.hypot(p.x - s.x, p.y - s.y) <= s.r)) {
        m.burn = 0;
        continue;
      }
      m.burn += dps * dt;
      const d = Math.floor(m.burn / 1000);
      if (d <= 0) continue;
      m.burn -= d * 1000;
      m.hp = Math.max(0, m.hp - d);
      if (m.hp === 0) {
        this.gone(m, 'scorch', now);
        if (this.phase !== 'playing') return;
        continue;
      }
      if (m.name && m.incoming >= m.hp) this.lock(m, now); // the bolts already flying now suffice
    }
    for (let i = this.scorches.length - 1; i >= 0; i--) if (this.scorches[i]!.until <= now) this.scorches.splice(i, 1);
  }

  /**
   * docs/SPEC-pve-staffs.md §1.5: while the vines are awake (`vinesAwake`, read on the tick as the scorch's burn is),
   * every growing patch bites every monster whose centre is within its radius for scaledDamage(VINE_DPS_PER_LAYER, attack)
   * a second — each patch on its own, so a monster in two patches is bitten twice. VINE_LIFESTEAL of the HP it takes
   * heals the wizard (never past hpMax). No resonance. A bite may put a name away or fell (`vine`).
   */
  private bite(now: number, dt: number): void {
    if (!this.vines.length) return;
    const w = this.wizard;
    if (vinesAwake(w, now)) {
      const growing = this.vines.filter((v) => now >= v.from && now < v.until);
      const dps = scaledDamage(VINE_DPS_PER_LAYER, w.attack);
      for (const m of [...this.monsters]) {
        if (!this.monsters.includes(m)) continue;
        const p = moveAt(m.move, now);
        let n = 0;
        for (const v of growing) if (Math.hypot(p.x - v.x, p.y - v.y) <= v.r) n++;
        if (!n) {
          m.bite = 0;
          continue;
        }
        m.bite += n * dps * dt;
        const d = Math.floor(m.bite / 1000);
        if (d <= 0) continue;
        m.bite -= d * 1000;
        const took = Math.min(m.hp, d);
        m.hp -= took;
        this.healCarry += took * VINE_LIFESTEAL;
        const heal = Math.floor(this.healCarry);
        this.healCarry -= heal;
        w.hp = Math.min(w.hpMax, w.hp + heal);
        if (m.hp === 0) {
          this.gone(m, 'vine', now);
          if (this.phase !== 'playing') return;
          continue;
        }
        if (m.name && m.incoming >= m.hp) this.lock(m, now); // the bolts already flying now suffice
      }
    }
    for (let i = this.vines.length - 1; i >= 0; i--) if (this.vines[i]!.until <= now) this.vines.splice(i, 1);
  }

  // ---------------------------------------------------------------- walking and places (§4.5, M2 §3.4 / §4.5)

  private discsFor(radius: number): Disc[] {
    let d = this.discs.get(radius);
    if (!d) this.discs.set(radius, (d = discsFor(this.stage.circles, radius)));
    return d;
  }

  private placesOf(circle: number, ring: number, radius: number): Place[] {
    const key = `${circle}:${ring}:${radius}`;
    let ps = this.places.get(key);
    if (!ps) {
      const c = this.stage.circles[circle]!;
      ps = ringPlaces(c, ring, radius, this.stage.circles, this.stage.field).map((p, index) => ({ ...p, circle, ring, index, r: radius }));
      this.places.set(key, ps);
    }
    return ps;
  }

  /** Place `p` keeps clear of every place taken (by any monster but `self`, at any circle). */
  private free(p: Place, self: Monster): boolean {
    return this.monsters.every((o) => o === self || !o.place || apart(o.place, p));
  }

  /**
   * M2 §3.4: `m` follows `path` from `at` on, at its walking speed with its frost stacks (docs/SPEC-pve-staffs.md §1.3,
   * `walkSpeed`) — dgMove unless it is entering (its dgSpawn carries the route).
   */
  private setMove(m: Monster, at: number, path: [number, number][], announce: boolean): void {
    m.move = { at, speed: walkSpeed(m.def, m.frostStacks), path };
    m.end = moveEnd(m.move);
    if (announce) this.emit({ t: 'dgMove', monsterId: m.id, move: copyMove(m.move) });
  }

  /**
   * docs/SPEC-pve-avoid.md §1.2: monster `o` stands in the open — telegraphing a summon (docs/SPEC-pve-stump-summon.md)
   * or held by a control anywhere but on its place, or waiting with no place. Monsters at the places round a circle are never obstacles. docs/SPEC-pve-stage2.md
   * (decision 10): and a sporebloom rooted or uprooting, a greathorn telegraphing (not dashing) or winded.
   */
  private inOpen(o: Monster, at: number): boolean {
    return (
      (o.state === 'summon' && !this.atPlace(o, at)) ||
      (o.state === 'stand' && o.waiting) ||
      (o.state === 'held' && !this.atPlace(o, at)) ||
      o.state === 'rooted' ||
      o.state === 'uproot' ||
      o.state === 'winded' ||
      (o.state === 'charge' && at < o.move.at)
    );
  }

  /** §1.2: the way from `from` to `to` for `m`: round the circles (hard) and round the monsters standing in the open (soft). */
  private way(m: Monster, from: Pt, to: Pt, at: number): [number, number][] {
    const soft: Disc[] = [];
    for (const o of this.monsters) {
      if (o === m || !this.inOpen(o, at)) continue;
      const p = moveAt(o.move, at);
      soft.push({ id: SOFT_ID + o.id, x: p.x, y: p.y, r: o.def.radius + m.def.radius });
    }
    return routeAround(from, to, this.discsFor(m.def.radius), soft, this.stage.field);
  }

  /**
   * docs/SPEC-pve-avoid.md §1.3: `stopped` just stopped in the open — every monster still walking whose rest of the route
   * passes through it (nearer than the two radii) gets one new route to the same end, nearest first. One round only: those
   * new routes make nobody else re-route. `knew`: monsters routed already with `stopped` standing there (left alone).
   */
  private giveWay(stopped: Monster, at: number, knew?: ReadonlySet<Monster>): void {
    const s = moveAt(stopped.move, at);
    const crossing: { m: Monster; d: number }[] = [];
    for (const m of this.monsters) {
      if (m === stopped || m.state !== 'walk' || m.end <= at || knew?.has(m)) continue;
      const need = m.def.radius + stopped.def.radius;
      const rest = restOf(m.move, at);
      let near = false;
      for (let i = 1; i < rest.length && !near; i++) {
        const [ax, ay] = rest[i - 1]!;
        const [bx, by] = rest[i]!;
        // a cheap box test first: most segments are nowhere near
        if (Math.min(ax, bx) - need > s.x || Math.max(ax, bx) + need < s.x || Math.min(ay, by) - need > s.y || Math.max(ay, by) + need < s.y) continue;
        near = segDist({ x: ax, y: ay }, { x: bx, y: by }, s) < need;
      }
      if (near) crossing.push({ m, d: Math.hypot(rest[0]![0] - s.x, rest[0]![1] - s.y) });
    }
    crossing.sort((a, b) => a.d - b.d || a.m.id - b.m.id);
    for (const { m } of crossing) {
      const p = moveAt(m.move, at);
      const [ex, ey] = m.move.path[m.move.path.length - 1]!;
      this.setMove(m, at, this.way(m, p, { x: ex, y: ey }, at), true);
    }
  }

  /** Head for the wizard's circle: the free place nearest to me on the innermost ring that has one; none at all: wait here. */
  private chase(m: Monster, at: number, announce = true): void {
    // docs/SPEC-pve-stage2.md (decision 8): no place for a monster with no melee blow
    if (!m.def.melee) return this.walkOn(m, at, announce);
    m.state = 'walk';
    m.windup = null;
    m.restUntil = 0;
    m.place = null;
    m.waiting = false;
    const p = moveAt(m.move, at);
    const circle = this.wizard.circleId;
    for (let ring = 1; ring <= MAX_RINGS && !m.place; ring++) {
      let bd = Infinity;
      for (const s of this.placesOf(circle, ring, m.def.radius)) {
        if (!this.free(s, m)) continue;
        const d = Math.hypot(s.x - p.x, s.y - p.y);
        if (d < bd) {
          bd = d;
          m.place = s;
        }
      }
    }
    if (m.place) return this.setMove(m, at, this.way(m, p, m.place, at), announce);
    // no place at all (far beyond MONSTER_CAP): it waits where it is
    m.state = 'stand';
    m.waiting = true;
    this.setMove(m, at, [[p.x, p.y]], announce);
  }

  /**
   * It reached its place: at the edge of the wizard's circle it winds up at once; further out it stands.
   * docs/SPEC-pve-stage2.md (appendix): a sporebloom or greathorn reached the end of its route (cut at its range): it roots
   * (dgStance) or telegraphs (dgMove, dgWindup), then the monsters walking through it re-route.
   */
  private reach(m: Monster, at: number): void {
    if (!m.def.melee) {
      // (the route always ends within range: never, but on its way again rather than stuck)
      if (!this.inReach(m, at)) return this.walkOn(m, at);
      if (m.def.shot) this.root(m, at);
      else this.aim(m, at);
      return this.giveWay(m, at);
    }
    m.state = 'stand';
    const pl = m.place!;
    if (pl.ring === 1 && pl.circle === this.wizard.circleId) this.windup(m, at);
  }

  /** A rest ended: the next wind-up, or — the wizard gone — after him. */
  private rested(m: Monster, at: number): void {
    const pl = m.place;
    if (pl && pl.ring === 1 && pl.circle === this.wizard.circleId) this.windup(m, at);
    else this.chase(m, at);
  }

  /** A melee blow at its place (only monsters with one ever take a place: docs/SPEC-pve-stage2.md, decision 8). */
  private windup(m: Monster, from: number): void {
    const melee = m.def.melee!;
    m.state = 'windup';
    m.windup = { attack: 'melee', circleId: m.place!.circle, landsAt: from + melee.windupMs };
    this.emit({ t: 'dgWindup', monsterId: m.id, attack: 'melee', circleId: m.windup.circleId, landsAt: m.windup.landsAt });
  }

  /**
   * Places nearer the wizard's circle came free: ring by ring from the edge, the monster waiting further out (or with no
   * place) nearest to a free place of its size takes it, until none fits. A monster only ever moves inwards, so nobody
   * shuffles; a big body waits until a gap wide enough for it opens. Returns the monsters it moved.
   */
  private moveIn(at: number): Set<Monster> {
    const moved = new Set<Monster>();
    const circle = this.wizard.circleId;
    // (docs/SPEC-pve-stage2.md, decision 8: a monster with no melee blow never takes a place)
    const waiting = () =>
      this.monsters.filter((m) => m.def.melee && (m.state === 'walk' || m.state === 'stand') && (!m.place || (m.place.circle === circle && m.place.ring > 1)));
    if (!waiting().length) return moved;
    for (let ring = 1; ring < MAX_RINGS; ring++) {
      for (;;) {
        let best: { m: Monster; s: Place; d: number } | null = null;
        for (const m of waiting()) {
          if (m.place && m.place.ring <= ring) continue;
          const p = moveAt(m.move, at);
          for (const s of this.placesOf(circle, ring, m.def.radius)) {
            const d = Math.hypot(s.x - p.x, s.y - p.y);
            if (best && d >= best.d) continue;
            if (this.free(s, m)) best = { m, s, d };
          }
        }
        if (!best) break;
        const { m, s } = best;
        const p = moveAt(m.move, at);
        m.place = s;
        m.state = 'walk';
        m.restUntil = 0;
        m.waiting = false;
        this.setMove(m, at, this.way(m, p, s, at), true);
        moved.add(m);
      }
    }
    return moved;
  }

  // ---------------------------------------------------------------- sporebloom and greathorn (docs/SPEC-pve-stage2.md)

  /** §1.1 / §1.2: where it stops — a sporebloom's range, a greathorn's trigger. */
  private reachOf(m: Monster): number {
    return m.def.shot ? m.def.shot.range : m.def.charge!.trigger;
  }

  /** Decision 13: its centre is within its range of the centre of the wizard's circle now (a channelling wizard: the old one). */
  private inReach(m: Monster, at: number): boolean {
    return inRange(moveAt(m.move, at), this.circles[this.wizard.circleId]!, this.reachOf(m));
  }

  /**
   * Decision 8: on its way to the wizard's circle — the way (`way`, round circles and monsters in the open) to the point of
   * that circle's edge nearest it, cut where its range begins (`cutAtRange`): it never reaches the edge. Already within
   * range: a one-point route (the caller roots or telegraphs it). dgMove when `announce`.
   */
  private walkOn(m: Monster, at: number, announce = true): void {
    m.state = 'walk';
    // (docs/SPEC-pve-spore-flies.md: a bloom walking on after a control's end keeps its spore in flight)
    if (m.windup?.attack !== 'shot') m.windup = null;
    m.stance = null;
    m.place = null;
    m.waiting = false;
    const p = moveAt(m.move, at);
    const c = this.circles[this.wizard.circleId]!;
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    const k = d > 0 ? (DUNGEON.CIRCLE_R + m.def.radius) / d : 0;
    const edge = { x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k };
    this.setMove(m, at, cutAtRange(this.way(m, p, edge, at), c, this.reachOf(m)), announce);
  }

  private sendStance(m: Monster, at: number): void {
    this.emit({ t: 'dgStance', monsterId: m.id, stance: { ...m.stance! }, at });
  }

  /** §1.1: it roots where it stands (dgStance rooted); its first spore no sooner than firstMs from now (decision 1). */
  private root(m: Monster, at: number): void {
    m.state = 'rooted';
    m.stance = { kind: 'rooted', since: at, until: 0 };
    m.shotReadyAt = Math.max(m.shotReadyAt, at + m.def.shot!.firstMs);
    this.sendStance(m, at);
  }

  /** §1.1: the wizard's circle is out of range — it pulls its roots up for uprootMs (dgStance uprooting), standing still. */
  private uproot(m: Monster, at: number): void {
    m.state = 'uproot';
    m.stance = { kind: 'uprooting', since: at, until: at + m.def.shot!.uprootMs };
    this.sendStance(m, at);
  }

  /** Uprooted: the wizard's circle back in range meanwhile — it roots again (firstMs anew); else on its way (dgMove). */
  private uprooted(m: Monster, at: number): void {
    if (this.inReach(m, at)) return this.root(m, at);
    this.walkOn(m, at);
  }

  /**
   * §1.1: a rooted sporebloom marks the circle the wizard stands on now (a channelling one: the old) — dgWindup shot.
   * docs/SPEC-pve-spore-flies.md: from here on the spore is on its own — it lands at `landsAt` whatever becomes of the bloom.
   */
  private castShot(m: Monster, at: number): void {
    const shot = m.def.shot!;
    // `from`, where it stands (the spore's flight is drawn from there)
    const from = this.spot(m, at);
    m.windup = { attack: 'shot', circleId: this.wizard.circleId, landsAt: at + shot.telegraphMs, from };
    m.shotReadyAt = at + shot.cooldownMs;
    this.emit({ t: 'dgWindup', monsterId: m.id, attack: 'shot', circleId: m.windup.circleId, landsAt: m.windup.landsAt, from: { ...from } });
  }

  /**
   * Both controls ran out on a sporebloom (decision 3): rooted — still in range, it stands rooted (no message; its next
   * spore when its cooldown allows — from its last cast, docs/SPEC-pve-spore-flies.md §2 — and not before now), else it uproots; uprooting — it uproots anew, the whole uprootMs; walking — on its
   * way, or rooted where it stands when already in range (it stood there already: nobody re-routes).
   */
  private freeBloom(m: Monster, at: number): void {
    const kind = m.stance?.kind;
    if (kind === 'rooted') {
      if (!this.inReach(m, at)) return this.uproot(m, at);
      m.state = 'rooted';
      m.shotReadyAt = Math.max(m.shotReadyAt, at);
      return;
    }
    if (kind === 'uprooting') return this.uproot(m, at);
    if (this.inReach(m, at)) return this.root(m, at);
    this.walkOn(m, at);
  }

  /** A greathorn free again (a control's end, or its winded stand's): within its trigger it telegraphs, else it walks. */
  private freeStag(m: Monster, at: number): void {
    if (this.inReach(m, at)) return this.aim(m, at);
    this.walkOn(m, at);
  }

  /**
   * §1.2: the telegraph — the line from where it stands through the centre of the wizard's circle (`chargeLine`, decision
   * 5: the monsters whose routes have ended are the bodies its end keeps off), fixed from now on. The dash's route goes
   * out with it (decision 6: dgMove, `at` = dashAt still to come, `charge`), then dgWindup charge with the line and the
   * moment the dash passes that centre (`chargeStrikeAt`, decision 4). The caller re-routes the others when it was walking.
   */
  private aim(m: Monster, at: number): void {
    const ch = m.def.charge!;
    const p = moveAt(m.move, at);
    const c = this.circles[this.wizard.circleId]!;
    const bodies: (Pt & { r: number })[] = [];
    for (const o of this.monsters) {
      if (o === m || o.end > at) continue;
      const q = moveAt(o.move, at);
      bodies.push({ x: q.x, y: q.y, r: o.def.radius });
    }
    const line = chargeLine(p, c, ch.length, m.def.radius, this.stage.field, this.stage.circles, bodies);
    const dashAt = at + ch.telegraphMs;
    m.state = 'charge';
    m.stance = null;
    m.move = { at: dashAt, speed: ch.speed, path: [line.from, line.to], charge: true };
    m.end = moveEnd(m.move);
    this.emit({ t: 'dgMove', monsterId: m.id, move: copyMove(m.move) });
    const from: [number, number] = [line.from[0], line.from[1]];
    const to: [number, number] = [line.to[0], line.to[1]];
    m.windup = { attack: 'charge', circleId: c.id, landsAt: chargeStrikeAt(p, c, dashAt, ch.speed), line: { from, to, dashAt } };
    const wu = copyWindup(m.windup);
    this.emit({ t: 'dgWindup', monsterId: m.id, attack: 'charge', circleId: wu.circleId, landsAt: wu.landsAt, line: wu.line! });
  }

  /** §1.2: the dash reached its end — winded for windedMs from there (dgStance), standing in the open: the others re-route. */
  private dashed(m: Monster, at: number): void {
    m.state = 'winded';
    m.windup = null;
    m.stance = { kind: 'winded', since: at, until: at + m.def.charge!.windedMs };
    this.sendStance(m, at);
    this.giveWay(m, at);
  }

  /** Its winded stand ended: still held by a control (decision 11), it waits for the control's end; else it goes on. */
  private rewind(m: Monster, at: number): void {
    if (at < heldUntil(m)) {
      m.state = 'held';
      return;
    }
    this.freeStag(m, at);
  }

  // ---------------------------------------------------------------- out

  private pub(m: Monster, at: number): DungeonMonster {
    const p = moveAt(m.move, at);
    const out: DungeonMonster = {
      id: m.id,
      kind: m.kind,
      x: r1(p.x),
      y: r1(p.y),
      move: copyMove(m.move),
      hp: m.hp,
      hpMax: m.hpMax,
      name: m.name,
      graceNames: m.graceNames.map((g) => ({ ...g })),
      windup: m.windup ? copyWindup(m.windup) : null,
      frostStacks: m.frostStacks,
      frozenUntil: m.frozenUntil,
      stunnedUntil: m.stunnedUntil,
    };
    // docs/SPEC-pve-stage2.md: the stance while in effect (an over one is left out)
    if (stanceAt(m.stance, at)) out.stance = { ...m.stance! };
    return out;
  }

  private emit(msg: DungeonS2C): void {
    this.opts.send(msg);
    this.opts.onEvent?.({ at: this.at, kind: 'msg', msg });
  }
}
