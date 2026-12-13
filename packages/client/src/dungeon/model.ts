/**
 * docs/SPEC-pve-m1-slice.md §3, docs/SPEC-pve-m2-stage1.md §3: the client's mirror of one dungeon run, built only from the
 * server's messages (or the local fake room's — the model cannot tell them apart). Pure (no DOM, no Pixi): `apply` is the
 * reducer, `drainFx` hands the one-shot moments (a bolt leaving, a blow landing…) to the scene.
 *
 * M2 §3.4: a monster is where shared `moveAt(move, serverNow)` says — no delay, no interpolation between samples, no
 * extrapolation. A new way (`dgMove`) arrives a little after it started on the server, so the drawn position and the new way
 * differ by a few units: that gap is kept as an offset that fades out over GLIDE_MS (never a visible jump).
 *
 * docs/SPEC-pve-staffs.md: a monster's frost stacks and controls are what the latest `dgStatus` said; a freeze or stun runs out
 * with no message (`frozenAt` / `stunnedAt` read the time), and so does a vine patch (`until`); whether the vines are awake is
 * shared `vinesAwake` on the wizard (its `landedAt` follows each landing).
 *
 * docs/SPEC-pve-stage2.md (appendix): a sporebloom's or greathorn's stance is what the latest `dgStance` said (a timed one runs
 * out with no message: shared `stanceAt`); a greathorn's telegraph keeps its line on `windup.line`, and its dash is its way
 * (`move.charge`, starting at `line.dashAt`). A `dgWelcome` that takes a client back to a run carries all three.
 *
 * docs/SPEC-pve-full-view.md §4: a monster's `dgSpawn` comes the moment it enters, wherever that is, and no message carries
 * its id before it — the model knows every monster of the run (a message naming one it does not know is ignored).
 * docs/SPEC-pve-stump-summon.md: a stumpback's `summon` wind-up.
 *
 * docs/SPEC-pve-spore-flies.md: a sporebloom's spore is on its own from its `dgWindup` (`spores`, by the bloom's id). It is
 * removed by its own `dgStrike` (attack `shot`, that id), once its `landsAt` has passed (`shotsAt` shows none past it; a
 * `dgTick` drops it), by `dgPhase` inscription (the stage is cleared: it never lands) and by a new `dgWelcome` — never by
 * the bloom's `dgGone` nor by a `dgStatus` (a control cancels no spore).
 */
import {
  MONSTERS,
  STAGES,
  TELEPORT_DELAY_MS,
  moveAt,
  vinesAwake,
  type DungeonBolt,
  type DungeonCircle,
  type DungeonMonster,
  type DungeonPhase,
  type DungeonS2C,
  type DungeonScorch,
  type DungeonStance,
  type DungeonVine,
  type DungeonWizard,
  type ChargeLine,
  type MonsterAttack,
  type MonsterKind,
  type StageDef,
  type StageId,
} from '@typewizard/shared';

/** What the model takes: the dungeon's messages, and the `error` a server without DUNGEON=1 answers with. */
export type DgIn = DungeonS2C | { t: 'error'; code?: string };

/** M2 §3.4: how long the drawn position takes to glide onto a new way. */
export const GLIDE_MS = 100;

export interface DgMonster extends DungeonMonster {
  /** The monster that summoned it (dgSpawn.from; it rose out of the ground beside that one). */
  from?: number;
  /**
   * M2 §3.2, docs/SPEC-pve-stage2.md (appendix, decision 14): one of the boss wave's own monsters (not summoned) of the stage's
   * boss kind (`StageDef.boss`): it gets the big HP bar.
   */
  boss: boolean;
  /** Where its spore leaves from (the `dgWindup`'s `from`, else where it stood): set with a `shot` wind-up. */
  shotFrom?: { x: number; y: number };
  /** Drawn position − its way's position when the latest way arrived (server time `glideAt`); fades to 0 over GLIDE_MS. */
  glideX: number;
  glideY: number;
  glideAt: number;
}

/** docs/SPEC-pve-spore-flies.md: a spore in flight; `id`: the bloom that cast it (in the run still or not). */
export interface DgSpore {
  id: number;
  from: { x: number; y: number };
  circleId: number;
  landsAt: number;
}

/** `teleportStartedAt` as a match's ClientPlayer keeps it (the channel's length for the wizard's animation). */
export type DgWizard = DungeonWizard & { teleportStartedAt?: number };

export type DgEnd = Extract<DungeonS2C, { t: 'dgEnd' }>;
type BoltResult = Extract<DungeonS2C, { t: 'dgBoltResult' }>;
type Strike = Extract<DungeonS2C, { t: 'dgStrike' }>;
type Status = Extract<DungeonS2C, { t: 'dgStatus' }>;

/** One-shot moments for the scene (sounds and effects), in arrival order. */
export type DgFx =
  | { kind: 'welcome' }
  | { kind: 'phase'; phase: DungeonPhase }
  | { kind: 'wave'; wave: number }
  | { kind: 'waveCleared'; wave: number; heal: number }
  /** It just entered (docs/SPEC-pve-full-view.md §4). `from`: the monster that summoned it. */
  | { kind: 'spawn'; id: number; from?: number }
  | { kind: 'rename'; on: 'circle' | 'monster'; id: number }
  | { kind: 'shield'; circleId: number }
  | { kind: 'teleportBegin'; from: number; to: number }
  | { kind: 'teleport'; from: number; to: number }
  | { kind: 'ult'; from: number; to: number }
  | { kind: 'bolt'; bolt: DungeonBolt }
  /** `bolt`: the bolt as it left (null if this client never saw it leave). */
  | { kind: 'boltResult'; msg: BoltResult; bolt: DungeonBolt | null }
  | { kind: 'scorch'; scorch: DungeonScorch }
  | { kind: 'vine'; vine: DungeonVine }
  /**
   * docs/SPEC-pve-staffs.md §1.2: a monster's stacks or controls changed. `was`: its three values before; `windup`: the blow
   * this cancelled (as it was), if any.
   */
  | { kind: 'status'; msg: Status; was: { frostStacks: number; frozenUntil: number; stunnedUntil: number }; windup: DungeonMonster['windup'] }
  /** (x, y): where it was drawn when it left (world units). */
  | { kind: 'gone'; id: number; cause: 'bolt' | 'scorch' | 'vine'; x: number; y: number }
  | { kind: 'windup'; id: number; attack: MonsterAttack; circleId: number; landsAt: number }
  /** docs/SPEC-pve-stage2.md: a sporebloom's or greathorn's stance changed (`was`: the one before, if any). */
  | { kind: 'stance'; id: number; stance: DungeonStance; was: DungeonStance | null }
  /** `line`: the charge's line as it was wound up, when it was one. */
  | { kind: 'strike'; msg: Strike; line?: ChargeLine }
  /** `inscription`: a wrong word of the inscription (not a typo of the fight). */
  | { kind: 'miss'; inscription: boolean }
  | { kind: 'inscribe'; done: number }
  | { kind: 'feedback'; feedback: 'shieldCd' | 'rageNotFull' }
  | { kind: 'end'; end: DgEnd };

/** The result card's four numbers (M2 §3.3), worked out exactly as `dgEnd`'s comment says. */
export interface EndNumbers {
  ms: number;
  /** 0..1; null with no submit at all. */
  accuracy: number | null;
  /** docs/SPEC-pve-card-wpm.md: the server's `dgEnd.wpm` as sent (never worked out here); null: 「—」. */
  wpm: number | null;
  dmgTaken: number;
}

export function endNumbers(end: DgEnd): EndNumbers {
  return {
    ms: end.ms,
    accuracy: end.submits > 0 ? 1 - end.misses / end.submits : null,
    // (?? null: a dgEnd from a server older than the field)
    wpm: end.wpm ?? null,
    dmgTaken: end.dmgTaken,
  };
}

/** The card's WPM as shown (both result cards): one decimal; null (nothing to measure): 「—」. */
export const wpmText = (wpm: number | null): string => (wpm === null ? '—' : wpm.toFixed(1));

/**
 * M2 §3.2, docs/SPEC-pve-stage2.md (appendix, decision 14): the boss kind of wave `wave` of `def` — its `boss` in its
 * `bossWave` — or null: any other wave, or a stage with no boss (docs/SPEC-pve-stage3.md §2: woods-3 has neither field).
 */
export function bossOf(def: Pick<StageDef, 'bossWave' | 'boss'>, wave: number): MonsterKind | null {
  return def.boss !== undefined && def.bossWave !== undefined && wave === def.bossWave ? def.boss : null;
}

/**
 * The banner as wave `wave` (0-based) of `def` starts (both /dungeon and /run): the boss wave's is its boss's name (`boss`,
 * drawn bigger and red), every other wave's — every wave of a stage with no boss — its number (`n`, from 1).
 */
export function waveBanner(def: Pick<StageDef, 'bossWave' | 'boss'>, wave: number): { boss: MonsterKind } | { boss: null; n: number } {
  const boss = bossOf(def, wave);
  return boss !== null ? { boss } : { boss: null, n: wave + 1 };
}

export class DungeonModel {
  /** null: no run yet (before the first dgWelcome). */
  phase: DungeonPhase | null = null;
  stage: StageId | null = null;
  phaseEndsAt = 0;
  wave = -1;
  waveEndsAt = 0;
  /** Server time the latest dgWave arrived (the page's wave banner). */
  waveAt = 0;
  circles: DungeonCircle[] = [];
  readonly monsters = new Map<number, DgMonster>();
  /** docs/SPEC-pve-spore-flies.md: the spores in flight, by the id of the bloom that cast each (see the file comment). */
  readonly spores = new Map<number, DgSpore>();
  wizard: DgWizard | null = null;
  readonly bolts = new Map<number, DungeonBolt>();
  scorches: DungeonScorch[] = [];
  /** docs/SPEC-pve-staffs.md §1.5: vine patches still growing (dropped once past `until`, at the next dgTick). */
  vines: DungeonVine[] = [];
  /** Phase 'inscription' (and after it): the words and how many are typed. */
  inscription: { words: string[]; done: number } | null = null;
  end: DgEnd | null = null;
  /** Server time the dgEnd arrived. */
  endAt = 0;
  /** The server answered `error dungeon_off` (no DUNGEON=1). */
  off = false;
  /** Server time of the newest dgTick (0: none this run). */
  lastTick = 0;
  /** When the run started (dgPhase 'playing'), for the page's clock. */
  playingSince = 0;
  /** When the inscription started (the page's clock stops there, M2 §3.3). */
  inscriptionSince = 0;
  /**
   * docs/SPEC-pve-flawless.md §4: the HP this run has lost (the welcome's `dmgTaken`, then every `dgStrike` hit); null:
   * not known (a welcome from a server that sends none) — no gem then.
   */
  dmgTaken: number | null = null;
  /** Server time of the first HP lost that this client saw (the gem shatters then); 0: none, −1: lost before the welcome. */
  hurtAt = 0;
  private fx: DgFx[] = [];

  circle(id: number): DungeonCircle | undefined {
    return this.circles.find((c) => c.id === id);
  }

  /** Where monster `id` is drawn at server time `t`: on its way (`moveAt`), plus what is left of the glide onto it. */
  monsterAt(id: number, t: number): { x: number; y: number } | null {
    const m = this.monsters.get(id);
    return m ? drawnAt(m, t) : null;
  }

  /** docs/SPEC-pve-staffs.md §1.5: whether the vine patches bite (and are drawn awake) at server time `t`. */
  vinesAwake(t: number): boolean {
    return !!this.wizard && vinesAwake(this.wizard, t);
  }

  /** The one-shot moments since the last call. */
  drainFx(): DgFx[] {
    const out = this.fx;
    this.fx = [];
    return out;
  }

  /** Forget the run (leaving the page, or before a new start). `off` stays. */
  reset(): void {
    this.phase = null;
    this.stage = null;
    this.phaseEndsAt = 0;
    this.wave = -1;
    this.waveEndsAt = 0;
    this.waveAt = 0;
    this.circles = [];
    this.monsters.clear();
    this.spores.clear();
    this.wizard = null;
    this.bolts.clear();
    this.scorches = [];
    this.vines = [];
    this.inscription = null;
    this.end = null;
    this.endAt = 0;
    this.lastTick = 0;
    this.playingSince = 0;
    this.inscriptionSince = 0;
    this.dmgTaken = null;
    this.hurtAt = 0;
    this.fx = [];
  }

  /**
   * docs/SPEC-pve-vision.md §1: every spore in the air at server time `t`, from where it
   * leaves to the circle it marked, landing at `landsAt` (the scene draws its flight and the circle's mark).
   */
  shotsAt(t: number): DgSpore[] {
    const out: DgSpore[] = [];
    // docs/SPEC-pve-spore-flies.md: every spore cast and not landed, its bloom still in the run or not
    for (const sp of this.spores.values()) if (sp.landsAt > t) out.push({ ...sp, from: { ...sp.from } });
    return out;
  }

  /** Every charge's line wound up: its circle and the line (the scene fades it after `dashAt`). */
  chargeLines(): { id: number; circleId: number; line: ChargeLine; radius: number }[] {
    const out: { id: number; circleId: number; line: ChargeLine; radius: number }[] = [];
    for (const m of this.monsters.values()) {
      const wu = m.windup;
      if (wu?.attack === 'charge' && wu.line) out.push({ id: m.id, circleId: wu.circleId, line: wu.line, radius: MONSTERS[m.kind].radius });
    }
    return out;
  }

  /**
   * M2 §3.2, decision 14: whether a monster entering now (not summoned) is the boss wave's boss (`bossOf`; woods-2's
   * boss wave also brings sporeblooms and a stumpback, which get no big bar; woods-3 has no boss: never).
   */
  private isBoss(m: DungeonMonster, from: number | undefined): boolean {
    if (from !== undefined || !this.stage) return false;
    return bossOf(STAGES[this.stage], this.wave) === m.kind;
  }

  private addMonster(m: DungeonMonster, at: number, from: number | undefined): void {
    this.monsters.set(m.id, {
      ...m,
      move: copyMove(m.move),
      graceNames: [...m.graceNames],
      windup: m.windup ? copyWindup(m.windup) : null,
      ...(m.stance ? { stance: { ...m.stance } } : {}),
      ...(from !== undefined ? { from } : {}),
      // a spore already in the air (a welcome back to a run) leaves from where it stands (rooted)
      ...(m.windup?.attack === 'shot' ? { shotFrom: { x: m.x, y: m.y } } : {}),
      boss: this.isBoss(m, from),
      glideX: 0,
      glideY: 0,
      glideAt: at,
    });
  }

  /** Apply one message. `at`: the server time it arrived (a new way glides from where the monster is drawn at that moment). */
  apply(msg: DgIn, at: number): void {
    if (msg.t === 'error') {
      if (msg.code === 'dungeon_off') this.off = true;
      return;
    }
    if (msg.t === 'dgWelcome') {
      const s = msg.state;
      this.reset();
      this.off = false;
      this.stage = s.stage;
      this.phase = s.phase;
      this.phaseEndsAt = s.phaseEndsAt;
      this.wave = s.wave;
      this.waveEndsAt = s.waveEndsAt;
      this.circles = s.circles.map((c) => ({ ...c, graceNames: [...c.graceNames] }));
      // a teleport channelling when the welcome was sent (a run taken back): it started TELEPORT_DELAY_MS before it lands
      // (appendix, decision 17)
      this.wizard = { ...s.wizard, ...(s.wizard.teleportTo !== null ? { teleportStartedAt: s.wizard.teleportAt - TELEPORT_DELAY_MS } : {}) };
      // docs/SPEC-pve-entrance.md: taken back to a run under way, the clock is rebuilt from when play started and when the
      // last wave was cleared (both 0 when not yet); a monster with `from` was summoned — the boss bar is for the others
      this.playingSince = s.playStartedAt;
      this.inscriptionSince = s.clearedAt;
      this.dmgTaken = s.dmgTaken ?? null;
      this.hurtAt = s.dmgTaken ? -1 : 0;
      for (const m of s.monsters) this.addMonster(m, s.now, m.from);
      // docs/SPEC-pve-spore-flies.md: the spores in flight — a living bloom's is its wind-up (it leaves from where the bloom
      // stands), the ones whose bloom has left come in `spores`
      for (const m of s.monsters) if (m.windup?.attack === 'shot') this.spores.set(m.id, { id: m.id, from: { x: m.x, y: m.y }, circleId: m.windup.circleId, landsAt: m.windup.landsAt });
      for (const sp of s.spores ?? []) this.spores.set(sp.monsterId, { id: sp.monsterId, from: { ...sp.from }, circleId: sp.circleId, landsAt: sp.landsAt });
      for (const b of s.bolts) this.bolts.set(b.id, b);
      this.scorches = [...s.scorches];
      this.vines = [...s.vines];
      this.inscription = s.inscription ? { words: [...s.inscription.words], done: s.inscription.done } : null;
      this.lastTick = s.now;
      this.fx.push({ kind: 'welcome' });
      return;
    }
    // Everything else belongs to the run a dgWelcome opened.
    const w = this.wizard;
    if (!w) return;
    switch (msg.t) {
      case 'dgTick': {
        this.lastTick = Math.max(this.lastTick, msg.now);
        w.hp = msg.hp;
        w.rage = msg.rage;
        for (const [id, hp] of msg.monsters) {
          const m = this.monsters.get(id);
          if (m) m.hp = hp;
        }
        // docs/SPEC-pve-stump-summon.md: a summon has no dgStrike — its wind-up is over at `landsAt` (its monsters are out)
        for (const m of this.monsters.values()) if (m.windup?.attack === 'summon' && m.windup.landsAt <= msg.now) m.windup = null;
        // docs/SPEC-pve-spore-flies.md: a spore past its landing whose dgStrike never came (never, but not kept for ever)
        for (const sp of [...this.spores.values()]) if (sp.landsAt <= msg.now) this.spores.delete(sp.id);
        this.scorches = this.scorches.filter((s) => s.until > msg.now);
        this.vines = this.vines.filter((v) => v.until > msg.now);
        break;
      }
      case 'dgPhase':
        this.phase = msg.phase;
        this.phaseEndsAt = msg.phaseEndsAt;
        if (msg.phase === 'playing') this.playingSince = this.lastTick || at;
        if (msg.phase === 'inscription') {
          // M2 §3.2: every bolt, scorch and vine patch is gone (no message says so); the words are the stage's
          this.inscriptionSince = at;
          this.bolts.clear();
          this.scorches = [];
          this.vines = [];
          // docs/SPEC-pve-spore-flies.md: the stage is cleared — a spore still in flight never lands
          this.spores.clear();
          this.waveEndsAt = 0;
          this.inscription = { words: this.stage ? [...STAGES[this.stage].inscription] : [], done: 0 };
        }
        this.fx.push({ kind: 'phase', phase: msg.phase });
        break;
      case 'dgWave':
        this.wave = msg.wave;
        this.waveEndsAt = msg.waveEndsAt;
        this.waveAt = at;
        this.fx.push({ kind: 'wave', wave: msg.wave });
        break;
      case 'dgWaveCleared':
        w.hp = msg.hp;
        this.fx.push({ kind: 'waveCleared', wave: msg.wave, heal: msg.heal });
        break;
      case 'dgSpawn':
        // docs/SPEC-pve-full-view.md §4: it just entered
        this.addMonster(msg.monster, at, msg.from);
        this.fx.push({ kind: 'spawn', id: msg.monster.id, ...(msg.from !== undefined ? { from: msg.from } : {}) });
        break;
      case 'dgMove': {
        const m = this.monsters.get(msg.monsterId);
        if (!m) break;
        const was = drawnAt(m, at);
        // a greathorn's dash keeps `charge` (it starts at `at`, still to come: it stands at path[0] until then)
        m.move = copyMove(msg.move);
        const now = moveAt(m.move, at);
        m.glideX = was.x - now.x;
        m.glideY = was.y - now.y;
        m.glideAt = at;
        break;
      }
      case 'dgRename': {
        const o = msg.on === 'circle' ? this.circle(msg.id) : this.monsters.get(msg.id);
        if (!o) break;
        o.name = msg.name;
        o.graceNames = [...msg.graceNames];
        if (msg.on === 'circle' && msg.nextName !== undefined) (o as DungeonCircle).nextName = msg.nextName;
        this.fx.push({ kind: 'rename', on: msg.on, id: msg.id });
        break;
      }
      case 'dgAction':
        if (msg.kind === 'shield') {
          w.shieldUntil = msg.until ?? w.shieldUntil;
          w.shieldBroken = false;
          w.shieldCdUntil = msg.cdUntil ?? w.shieldCdUntil;
          this.fx.push({ kind: 'shield', circleId: msg.from });
        } else if (msg.kind === 'teleportBegin') {
          w.teleportTo = msg.to;
          w.teleportAt = msg.at ?? at;
          w.teleportStartedAt = msg.startedAt ?? at;
          this.fx.push({ kind: 'teleportBegin', from: msg.from, to: msg.to });
        } else if (msg.kind === 'teleport') {
          w.circleId = msg.to;
          w.teleportTo = null;
          // docs/SPEC-pve-staffs.md §1.5: the vines count their wake from the landing
          w.landedAt = msg.at ?? at;
          w.teleportStartedAt = undefined;
          this.fx.push({ kind: 'teleport', from: msg.from, to: msg.to });
        } else {
          w.rage = msg.rage ?? 0;
          this.fx.push({ kind: 'ult', from: msg.from, to: msg.to });
        }
        break;
      case 'dgBolt':
        this.bolts.set(msg.bolt.id, msg.bolt);
        this.fx.push({ kind: 'bolt', bolt: msg.bolt });
        break;
      case 'dgBoltResult': {
        const bolt = this.bolts.get(msg.boltId) ?? null;
        this.bolts.delete(msg.boltId);
        w.rage = msg.rage;
        if (msg.result === 'hit' && msg.monsterId !== null) {
          const m = this.monsters.get(msg.monsterId);
          if (m) m.hp = msg.hp;
        }
        this.fx.push({ kind: 'boltResult', msg, bolt });
        break;
      }
      case 'dgScorch':
        this.scorches.push(msg.scorch);
        this.fx.push({ kind: 'scorch', scorch: msg.scorch });
        break;
      case 'dgVine':
        this.vines.push(msg.vine);
        this.fx.push({ kind: 'vine', vine: msg.vine });
        break;
      case 'dgStatus': {
        const m = this.monsters.get(msg.monsterId);
        if (!m) break;
        const was = { frostStacks: m.frostStacks, frozenUntil: m.frozenUntil, stunnedUntil: m.stunnedUntil };
        const windup = msg.cancelled ? m.windup : null;
        m.frostStacks = msg.frostStacks;
        m.frozenUntil = msg.frozenUntil;
        m.stunnedUntil = msg.stunnedUntil;
        // the blow it was winding up is cancelled: no dgStrike follows (the raised arm and a greathorn's line go at once —
        // its withdrawn dash comes as a one-point dgMove). docs/SPEC-pve-spore-flies.md: never a spore — `spores` is not
        // touched here
        if (msg.cancelled) m.windup = null;
        this.fx.push({ kind: 'status', msg, was, windup });
        break;
      }
      case 'dgGone': {
        const m = this.monsters.get(msg.monsterId);
        if (!m) break;
        const last = drawnAt(m, at);
        // (docs/SPEC-pve-spore-flies.md: its spore in flight stays in `spores` until its dgStrike)
        this.monsters.delete(msg.monsterId);
        this.fx.push({ kind: 'gone', id: msg.monsterId, cause: msg.cause, x: last.x, y: last.y });
        break;
      }
      case 'dgWindup': {
        const m = this.monsters.get(msg.monsterId);
        // (a monster the model does not know: never sent, docs/SPEC-pve-full-view.md §4 — ignored)
        if (!m) break;
        m.windup = copyWindup(msg);
        if (msg.attack === 'shot') {
          m.shotFrom = msg.from ? { ...msg.from } : drawnAt(m, at);
          this.spores.set(m.id, { id: m.id, from: { ...m.shotFrom }, circleId: msg.circleId, landsAt: msg.landsAt });
        }
        this.fx.push({ kind: 'windup', id: msg.monsterId, attack: msg.attack, circleId: msg.circleId, landsAt: msg.landsAt });
        break;
      }
      case 'dgStance': {
        const m = this.monsters.get(msg.monsterId);
        if (!m) break;
        const was = m.stance ?? null;
        m.stance = { ...msg.stance };
        this.fx.push({ kind: 'stance', id: msg.monsterId, stance: m.stance, was });
        break;
      }
      case 'dgStrike': {
        const m = this.monsters.get(msg.monsterId);
        const line = m?.windup?.line;
        if (m) m.windup = null;
        // docs/SPEC-pve-spore-flies.md: the spore landed (its bloom may be long gone: `m` undefined)
        if (msg.attack === 'shot') this.spores.delete(msg.monsterId);
        w.hp = msg.hp;
        w.rage = msg.rage;
        if (msg.result === 'hit' && msg.dmg > 0 && this.dmgTaken !== null) {
          if (this.dmgTaken === 0 && this.hurtAt === 0) this.hurtAt = at;
          this.dmgTaken += msg.dmg;
        }
        if (msg.result === 'blocked') {
          w.shieldBroken = true;
          if (msg.shieldUntil !== undefined) w.shieldUntil = msg.shieldUntil;
        }
        this.fx.push({ kind: 'strike', msg, ...(line ? { line } : {}) });
        break;
      }
      case 'dgMiss':
        w.rage = msg.rage;
        this.fx.push({ kind: 'miss', inscription: this.phase === 'inscription' });
        break;
      case 'dgInscribe':
        if (this.inscription) this.inscription.done = msg.done;
        this.fx.push({ kind: 'inscribe', done: msg.done });
        break;
      case 'dgFeedback':
        this.fx.push({ kind: 'feedback', feedback: msg.kind });
        break;
      case 'dgEnd':
        this.end = msg;
        this.endAt = at;
        this.fx.push({ kind: 'end', end: msg });
        break;
    }
  }
}

/** A way of its own (`charge` kept). */
function copyMove(m: DungeonMonster['move']): DungeonMonster['move'] {
  return { at: m.at, speed: m.speed, path: m.path.map((p): [number, number] => [p[0], p[1]]), ...(m.charge ? { charge: true as const } : {}) };
}

/** A wind-up of its own (a greathorn's `line` kept). */
function copyWindup(w: NonNullable<DungeonMonster['windup']>): NonNullable<DungeonMonster['windup']> {
  const { line } = w;
  return { attack: w.attack, circleId: w.circleId, landsAt: w.landsAt, ...(line ? { line: { from: [line.from[0], line.from[1]], to: [line.to[0], line.to[1]], dashAt: line.dashAt } } : {}) };
}

/**
 * docs/SPEC-pve-stump-summon.md: how far a monster is through its summon's telegraph at server time `t` (0..1), or null when
 * it is not summoning (none wound up, a control cancelled it — the model drops the wind-up — or held, or it is over).
 */
export function summonAt(m: Pick<DungeonMonster, 'kind' | 'windup' | 'frozenUntil' | 'stunnedUntil'>, t: number): number | null {
  const wu = m.windup;
  const sm = MONSTERS[m.kind].summon;
  if (wu?.attack !== 'summon' || !sm || wu.landsAt <= t || frozenAt(m, t) || stunnedAt(m, t)) return null;
  return Math.max(0, Math.min(1, 1 - (wu.landsAt - t) / sm.telegraphMs));
}

/** docs/SPEC-pve-staffs.md §1.2: frozen at server time `t` (a freeze runs out with no message). */
export const frozenAt = (m: Pick<DungeonMonster, 'frozenUntil'>, t: number): boolean => t < m.frozenUntil;
/** docs/SPEC-pve-staffs.md §1.2: stunned at server time `t`. */
export const stunnedAt = (m: Pick<DungeonMonster, 'stunnedUntil'>, t: number): boolean => t < m.stunnedUntil;

/** A monster's drawn position at server time `t` (M2 §3.4): `moveAt` plus the glide's offset, fading linearly over GLIDE_MS. */
export function drawnAt(m: Pick<DgMonster, 'move' | 'glideX' | 'glideY' | 'glideAt'>, t: number): { x: number; y: number } {
  const p = moveAt(m.move, t);
  const k = 1 - Math.min(1, Math.max(0, (t - m.glideAt) / GLIDE_MS));
  return k > 0 ? { x: p.x + m.glideX * k, y: p.y + m.glideY * k } : p;
}
