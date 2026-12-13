import { ATTACK_BASE, NAME_GRACE_MS, NO_COSMETICS, PLAYER_MAX_HP, RAGE_HIT_DEALT, RAGE_MAX, RESPAWN_MS, SHIELD_BREAK_INVULN_MS, SHIELD_CD_MS, SHIELD_MS, TELEPORT_CHANNEL_PER_STACK_MS, TELEPORT_DELAY_MS, WEAPONS, caseKey, classifyTarget, findIsland, isAllCaps, shotArriveMs, type GameMode, type Island, type PlayerState, type S2C, type Shot, type WeaponId } from '@typewizard/shared';
import type { ClientState } from '../state.js';

/** Island names the tutorial cycles through (every use renames the island, like the real game). */
const NAMES = ['anchor', 'breeze', 'coral', 'dune', 'ember', 'falcon', 'glacier', 'harbor', 'island', 'jungle', 'koala', 'lagoon', 'marble', 'nebula', 'oasis', 'pebble'];
type Seat = { id: string; nick: string; weapon: WeaponId; island: number };
/**
 * Where the six islands sit in the 1600×900 world: pushed to the edges, so the lobby's centre panel, left
 * menu and bottom-left card do not sit on top of them (the middle column goes to the top and bottom).
 */
/**
 * docs/SPEC-tutorial-split.md §1.6: the six islands kept well inside the 1600 × 900 world (labels above the wizards,
 * plates and the step bar below): you on the left (3), the opponent far off on the right (4), the empty island to
 * teleport to at the top in the middle (1: open sea under its plate, where its label goes).
 */
// docs/SPEC-tutorial-headline.md §21: the side columns spread wider (was 470 / 1130 and 380 / 1220)
const SPOTS = [
  [420, 285],
  [800, 205],
  [1180, 285],
  [300, 545],
  [1300, 545],
  [800, 650],
];
/** v2.34 /tutorial: you (wand) against one wand wizard, on the islands named dune and ember. */
const TUTORIAL_SEATS: Seat[] = [
  { id: 'demo1', nick: 'You', weapon: 'wand', island: 3 },
  { id: 'demo2', nick: 'Enemy', weapon: 'wand', island: 4 },
];
/** v2.34: the tutorial's opponent fires one wand bolt this often (10 WPM) — v2.34.5: only in step 4, the first one this long into it. */
const TUTORIAL_SHOT_MS = 6000;
const TUTORIAL_FIRST_SHOT_MS = 1500;
/** v2.34.5 step 2: the empty island to teleport to — docs/SPEC-tutorial-split.md §1.6: the top middle one. */
const TUTORIAL_EMPTY = 1;
/** v2.34.5 step 4: the clock stops this long before the opponent's bolt lands. */
const TUTORIAL_FREEZE_LEAD_MS = 400;
/** The steps where the opponent shoots at you and the clock stops before it lands: 2 (teleport away, docs/SPEC-tutorial-split.md) and 4 (shield). */
const frozenStep = (n: number) => n === 2 || n === 4;
/** docs/SPEC-tutorial-split.md §1.1–1.2: the free fights (3: the first part's, until the opponent falls; 5: the second
 *  part's, until your resonance fills) — the opponent stands still and fires one slow bolt this often, typed this slowly. */
const FREE_SHOT_MS = 5000;
const FREE_LETTER_MS = 320;
/** §1.1: in step 3 the opponent falls to this many of your bolts. */
const FREE_KILL_HITS = 3;
/** §1.2: in step 5 your bolts fill resonance this many times faster (three of them fill it). */
const FREE_RAGE_MULT = 2;

export interface DemoOptions {
  /** v2.34 /tutorial (docs/SPEC-demo-sandbox.md §1.6: the director is the tutorial's only — /demo runs a sandbox room now). */
  tutorial?: boolean;
  /** v2.34.5 /tutorial: the game clock `now` reads, which step 4 stops before the bolt lands (Net.pause / resume). */
  clock?: { pause(at?: number): void; resume(): void };
}

type Step = { at: number; run: () => void };

/** Shot ids go on across directors, so a new shot never takes the id of an effect still playing. */
let shotSeq = 0;

/** The player the keyboard controls. */
const YOU = 'demo1';

function player(s: Seat): PlayerState {
  return {
    cosmetics: { ...NO_COSMETICS, weaponSkins: {} },
    id: s.id,
    nick: s.nick,
    isBot: s.id !== 'demo1',
    weapon: s.weapon,
    islandId: s.island,
    hp: PLAYER_MAX_HP,
    hpMax: PLAYER_MAX_HP,
    attack: ATTACK_BASE,
    alive: true,
    rage: 0,
    input: '',
    inputStartedAt: 0,
    stunnedUntil: 0,
    shieldUntil: 0,
    shieldBroken: false,
    shieldCdUntil: 0,
    frozenUntil: 0,
    frostStacks: 0,
    frostDecayAt: 0,
    respawnAt: 0,
    teleportTo: null,
    teleportAt: 0,
    score: 0,
    kills: 0,
    deaths: 0,
  };
}

/**
 * The /tutorial's fake server (v2.34): it feeds the client's own ClientState with the same messages a real match sends
 * (welcome, typing, shot, shotResult, action, …), so the real scene, HUD and effects draw them, and plays a fixed script —
 * you (wand) against one slow wand wizard, steps 1–5 — offline, on a guest that has never played. Only wand rules here.
 * docs/SPEC-demo-sandbox.md §1.6: /demo no longer uses it (it plays the server's real Room in a sandbox room).
 */
export class DemoDirector {
  private steps: Step[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextName = 0;
  private lastRound = 0;
  private readonly seats = TUTORIAL_SEATS;
  private readonly clock: DemoOptions['clock'];
  /** v2.34: the tutorial step being played (1–5; docs/SPEC-first-match-path.md §1.1: it starts on 1, no intro step). */
  tutorialStep = 1;
  tutorialPassed = false;
  /** v2.34.5 step 4: the clock is stopped, waiting for your shield; docs/SPEC-tutorial-split.md step 2: for your teleport;
   *  step 5: for your ultimate (resonance just filled). */
  private clockStopped = false;
  /** docs/SPEC-tutorial-split.md §1.2: step 5's resonance filled — the free fight is over, the ultimate is taught. */
  private ultPaused = false;
  /** §1.2: when step 5's resonance was first seen full with none of your bolts in the air (null: not yet). */
  /**
   * v2.34: the current step was passed ('pass', once per step), or step 4's bolt was not blocked ('retry');
   * v2.34.5: step 4's clock just stopped ('freeze').
   */
  onTutorial: ((e: 'pass' | 'retry' | 'freeze' | 'sent') => void) | null = null;
  /**
   * docs/SPEC-newcomer-path.md §1.2: per step (index = step − 1), the words submitted and the ones that did nothing for
   * the step — a miss, another island, the lock's hint, a shield on cooldown, capitals without full rage.
   */
  readonly tutorialCounts: { submits: number; misses: number }[] = [];

  constructor(
    private readonly state: ClientState,
    private readonly now: () => number,
    opts: DemoOptions = {},
  ) {
    this.clock = opts.clock;
  }

  private get room() {
    return this.state.room!;
  }

  private send(msg: S2C): void {
    this.state.apply(msg);
  }

  private later(ms: number, run: () => void): void {
    this.steps.push({ at: this.now() + ms, run });
  }

  private p(id: string): PlayerState | undefined {
    return this.state.player(id);
  }

  private alive(): PlayerState[] {
    return this.room.players.filter((x) => x.alive);
  }

  private others(pid: string): PlayerState[] {
    return this.alive().filter((x) => x.id !== pid);
  }

  start(): void {
    const t = this.now();
    const islands: Island[] = SPOTS.map(([x, y], id) => ({
      id,
      x: x!,
      y: y!,
      name: NAMES[id]!,
      nextName: NAMES[id + SPOTS.length]!,
      graceNames: [],
      ownerId: this.seats.find((s) => s.island === id)?.id ?? null,
      vacatedAt: 0,
      vacatedBy: null,
      scorches: [],
      vines: [],
      renamedAt: 0,
    }));
    this.nextName = 2 * SPOTS.length;
    this.send({
      t: 'welcome',
      selfId: YOU,
      state: {
        mode: 'duel' as GameMode,
        phase: 'playing',
        phaseEndsAt: t + 10 * 60_000,
        countdownStartedAt: t - 4000,
        now: t,
        islands,
        players: this.seats.map((s) => player(s)),
        shots: [],
      },
    });
    this.timer = setInterval(() => this.step(), 60);
  }

  /**
   * v2.34: go to tutorial step `n`; step 5 fills your rage and leaves the opponent one ultimate's worth of hp.
   * v2.34.5: step 4 starts the opponent's bolts (the first TUTORIAL_FIRST_SHOT_MS in); docs/SPEC-tutorial-split.md §1.1:
   * so does step 2 (the bolt you teleport away from).
   */
  setTutorialStep(n: number): void {
    this.tutorialStep = n;
    this.tutorialPassed = false;
    const me = this.p(YOU);
    const foe = this.others(YOU)[0];
    if (frozenStep(n)) this.lastRound = this.now() - TUTORIAL_SHOT_MS + TUTORIAL_FIRST_SHOT_MS;
    if (n === 4) this.freshShield();
    // docs/SPEC-tutorial-split.md §1.1: the first free fight — the opponent falls to FREE_KILL_HITS of your bolts
    if (n === 3 && me && foe) {
      this.lastRound = this.now();
      this.send({ t: 'tick', players: [{ id: foe.id, hp: FREE_KILL_HITS * WEAPONS.wand.power, rage: foe.rage }] });
    }
    // §1.2: the second free fight starts from empty resonance; it fills faster (FREE_RAGE_MULT), then the clock stops
    if (n === 5 && me) {
      this.lastRound = this.now();
      this.ultPaused = false;
      this.send({ t: 'tick', players: [{ id: YOU, hp: me.hp, rage: 0 }] });
    }
  }

  /** docs/SPEC-tutorial-split.md §1.2: your shield ready — no cooldown, none up (the shield step must always take one). */
  private freshShield(): void {
    const me = this.p(YOU);
    if (!me) return;
    me.shieldCdUntil = 0;
    me.shieldUntil = 0;
    me.shieldBroken = false;
  }

  /** §1.1–1.2: a free fight is on (no lock: any island does what it does in a match). */
  private get free(): boolean {
    return this.tutorialStep === 3 || (this.tutorialStep === 5 && !this.ultPaused);
  }

  /** v2.34.5: the island the current step is about (1, 5: the opponent's; 2: the empty one; 4: yours; 3, the free fight: none). */
  tutorialIsland(): Island | undefined {
    const step = this.tutorialStep;
    const seat = step === 4 ? this.p(YOU) : step === 1 || step === 5 ? this.room.players.find((x) => x.id !== YOU) : undefined;
    return seat ? this.room.islands[seat.islandId] : step === 2 ? this.room.islands[TUTORIAL_EMPTY] : undefined;
  }

  /** v2.34.5 the lock: the one island a submit may name now (steps 2 and 4: only once the clock has stopped). */
  private tutorialTarget(): Island | undefined {
    return frozenStep(this.tutorialStep) && !this.clockStopped ? undefined : this.tutorialIsland();
  }

  /** v2.34.5: the tutorial's results — the `end` a match sends (no record): you first with the kill, Enemy second. */
  tutorialEnd(): void {
    const ranking = [...this.room.players]
      .sort((a, b) => Number(b.id === YOU) - Number(a.id === YOU))
      .map((x) => ({ pid: x.id, nick: x.nick, weapon: x.weapon, score: x.score, kills: x.id === YOU ? 1 : 0, hp: Math.max(0, x.hp) }));
    this.send({ t: 'end', ranking });
  }

  /**
   * docs/SPEC-tutorial-split.md §1.1: the opponent, knocked out at the end of the first part, comes back once (full hp) for
   * the second part — on the island it fell on if that one is free, else on the free island farthest from you (you may
   * have teleported onto its island while it was down, or be on your way there).
   */
  respawnFoe(): void {
    const foe = this.room.players.find((x) => x.id !== YOU);
    const me = this.p(YOU);
    if (!foe || foe.alive || !me) return;
    const taken = new Set([me.islandId, ...(me.teleportTo !== null ? [me.teleportTo] : [])]);
    const mine = this.room.islands[me.islandId]!;
    const free = this.room.islands.filter((i) => !taken.has(i.id));
    const at = !taken.has(foe.islandId)
      ? foe.islandId
      : free.reduce((a, b) => (Math.hypot(b.x - mine.x, b.y - mine.y) > Math.hypot(a.x - mine.x, a.y - mine.y) ? b : a)).id;
    this.send({ t: 'respawn', pid: foe.id, islandId: at, at: this.now(), shieldUntil: 0 });
  }

  /** v2.34: step `step` is done; only once, only while it is the current step. */
  passTutorial(step: number): void {
    if (this.tutorialStep !== step || this.tutorialPassed) return;
    this.tutorialPassed = true;
    this.onTutorial?.('pass');
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.steps = [];
  }

  private step(): void {
    const t = this.now();
    if (!this.state.room) return;
    if (this.room.phase === 'playing') this.room.phaseEndsAt = t + 10 * 60_000;
    const due = this.steps.filter((s) => s.at <= t).sort((a, b) => a.at - b.at);
    this.steps = this.steps.filter((s) => s.at > t);
    for (const s of due) {
      // v2.34.5: an earlier step may have stopped the clock (step 4) — what is not due on it waits.
      if (s.at > this.now()) this.steps.push(s);
      else s.run();
    }
    if (frozenStep(this.tutorialStep) && !this.tutorialPassed && t - this.lastRound > TUTORIAL_SHOT_MS) {
      this.lastRound = t;
      const me = this.p(YOU);
      const foe = this.others(YOU)[0];
      const step = this.tutorialStep;
      // v2.34.5: the clock stops just before the bolt lands, until your shield is up (step 2: until you teleport; the
      // channel, TELEPORT_DELAY_MS, is shorter than TUTORIAL_FREEZE_LEAD_MS, so you are gone before it lands).
      if (me && foe)
        this.attack(foe, me, false, (shot) =>
          this.later(Math.max(0, shot.arriveAt - this.now() - TUTORIAL_FREEZE_LEAD_MS), () => {
            if (this.tutorialStep !== step || this.tutorialPassed) return;
            // docs/SPEC-tutorial-split.md §1.2: the shield step stops the clock waiting for a shield — a cooldown (or a
            // shield) left from just before would never run out on a stopped clock: clear them, so the shield always comes up
            if (step === 4) this.freshShield();
            this.clockStopped = true;
            this.clock?.pause(shot.arriveAt - TUTORIAL_FREEZE_LEAD_MS);
            this.onTutorial?.('freeze');
          }),
        );
    }
    // docs/SPEC-tutorial-split.md §1.1–1.2: the free fights — the opponent stands still and fires a slow bolt now and then
    const me = this.p(YOU);
    const foe = this.others(YOU)[0];
    if (this.free && !this.tutorialPassed && me && foe && t - this.lastRound > FREE_SHOT_MS) {
      this.lastRound = t;
      this.attack(foe, me, false, undefined, FREE_LETTER_MS);
    }
    // §1.2: resonance full in the second free fight — docs/SPEC-tutorial-headline.md §7: the clock stops the moment the
    // bar fills (the full-resonance ring and the plates' glints run on the wall clock, so they still play out); the
    // opponent is left one ultimate's worth of hp. A bolt still in the air waits, see-through, until the ultimate is away.
    if (this.tutorialStep === 5 && !this.ultPaused && me && foe && me.rage >= RAGE_MAX) {
      this.ultPaused = true;
      this.clockStopped = true;
      this.clock?.pause(t);
      this.send({ t: 'tick', players: [{ id: foe.id, hp: Math.min(foe.hp, WEAPONS.wand.ult.power ?? foe.hp), rage: foe.rage }] });
      this.onTutorial?.('freeze');
    }
  }

  /**
   * Your keyboard: judge a submitted word like the server does and answer with the same
   * messages (shot, shield, teleport, miss, feedback).
   */
  submit(word: string): void {
    const me = this.p(YOU);
    if (!me || !me.alive || !this.state.room) return;
    // docs/SPEC-newcomer-path.md §1.2: counted for the step on screen; `judge` says whether it did anything for the step.
    const c = (this.tutorialCounts[this.tutorialStep - 1] ??= { submits: 0, misses: 0 });
    c.submits++;
    if (!this.judge(me, word)) c.misses++;
    // docs/SPEC-tutorial-split.md §1.10: the name a step asked for was sent (not a free fight's) — its cues can go now,
    // before the bolt lands or the teleport ends
    else if (!this.free) this.onTutorial?.('sent');
  }

  /** `submit`'s answer, as the server would give it; true = the word did what the step asks (shot, teleport, shield, ultimate). */
  private judge(me: PlayerState, word: string): boolean {
    const t = this.now();
    // v2.34.5 the lock: a step with nothing to type (step 3, step 4 before the clock stops) answers every
    // word with the hint; otherwise only the step's island counts (step 5: in capitals) — another island's name is a
    // hint and nothing happens, a word naming no island is a miss as usual.
    // docs/SPEC-tutorial-split.md §1.1–1.2: in a free fight there is no lock — every word is judged as in a match
    const free = this.free;
    const want = free ? undefined : this.tutorialTarget();
    if (!free && !want) {
      this.send({ t: 'feedback', pid: YOU, kind: 'tutorialTarget' });
      return false;
    }
    const isl = findIsland(this.room.islands, word, t);
    if (!isl || caseKey(word) === null) {
      this.send({ t: 'miss', pid: YOU, stunnedUntil: 0 });
      // docs/SPEC-newcomer-path.md §1.10: a word naming no island gets the same line as another island's name.
      if (want) this.send({ t: 'feedback', pid: YOU, kind: 'tutorialTarget', target: this.tutorialStep === 5 ? want.name.toUpperCase() : want.name });
      return false;
    }
    if (want && (isl.id !== want.id || (this.tutorialStep === 5 && !isAllCaps(word)))) {
      this.send({ t: 'feedback', pid: YOU, kind: 'tutorialTarget', target: this.tutorialStep === 5 ? want.name.toUpperCase() : want.name });
      return false;
    }
    const kind = classifyTarget(isl, me, (pid) => !!this.p(pid)?.alive, t);
    // docs/SPEC-tutorial-split.md §1.2: no ultimate in a free fight — not even with full resonance in the moment before
    // the clock stops; it is taught (and taken) only once the clock has stopped
    if (free && isAllCaps(word)) {
      this.send({ t: 'feedback', pid: YOU, kind: 'tutorialTarget' });
      return false;
    }
    if (isAllCaps(word)) {
      if (me.rage < RAGE_MAX) {
        this.send({ t: 'feedback', pid: YOU, kind: 'rageNotFull' });
        this.send({ t: 'miss', pid: YOU, stunnedUntil: me.stunnedUntil });
        return false;
      }
      if (kind === 'own') {
        // v2.37: the ultimate cast on yourself (no area effect here).
        me.rage = 0;
        this.send({ t: 'action', pid: YOU, kind: 'ult', weapon: me.weapon, from: me.islandId, to: isl.id, word });
        return true;
      }
      const ult = !!this.fireShot(me, isl.id, word, true);
      if (ult && this.clockStopped) {
        // docs/SPEC-tutorial-split.md §1.2: the ultimate is away; time runs on and it lands on the opponent
        this.clockStopped = false;
        this.clock?.resume();
      }
      return ult;
    }
    if (kind === 'enemy') return !!this.fireShot(me, isl.id, word, false);
    if (kind === 'own') {
      if (t < me.shieldCdUntil) {
        this.send({ t: 'feedback', pid: YOU, kind: 'shieldCd' });
        return false;
      }
      this.shield(me);
      if (this.clockStopped) {
        // v2.34.5 step 4: the shield is up (until the stopped instant + 1.5 s); time runs on and the bolt lands on it.
        this.clockStopped = false;
        this.clock?.resume();
      }
      return true;
    }
    this.teleport(me, isl);
    if (this.clockStopped) {
      // docs/SPEC-tutorial-split.md step 2: the teleport is under way; time runs on and the bolt lands on the empty island.
      this.clockStopped = false;
      this.clock?.resume();
    }
    return true;
  }

  /** Type the target's name letter by letter (the bubble over the head, the wizard turning), then fire. */
  private attack(from: PlayerState, to: PlayerState, ult: boolean, onFired?: (shot: Shot) => void, letterMs = 110): void {
    if (!from.alive || !to.alive) return;
    // docs/SPEC-tutorial-split.md §1.6: the bolt goes to the island whose name was typed (as the server judges it), not
    // to wherever the target stands once the word is done — teleporting away while it types is a dodge
    const target = to.islandId;
    const isl = this.room.islands[target]!;
    const word = ult ? isl.name.toUpperCase() : isl.name;
    this.typeThen(from, word, letterMs, () => {
      const shot = this.fireShot(from, target, word, ult);
      if (shot) onFired?.(shot);
    });
  }

  /** The bubble over `from` fills letter by letter (`letterMs` each), then `run` happens: what every action looks like in a real match. */
  private typeThen(from: PlayerState, word: string, letterMs: number, run: () => void): void {
    for (let i = 1; i <= word.length; i++) this.later(i * letterMs, () => this.send({ t: 'typing', pid: from.id, text: word.slice(0, i) }));
    this.later(word.length * letterMs + 140, () => {
      if (from.alive) run();
    });
  }

  private fireShot(from: PlayerState, toIsland: number, word: string, ult: boolean): Shot | null {
    if (!from.alive) return null;
    const a = this.room.islands[from.islandId]!;
    const b = this.room.islands[toIsland]!;
    const w = WEAPONS[from.weapon];
    const t = this.now();
    const flight = shotArriveMs(a, b, w);
    const shot: Shot = {
      id: ++shotSeq,
      pid: from.id,
      from: a.id,
      to: b.id,
      word,
      dmg: ult ? (w.ult.power ?? w.power * 2) : w.power,
      weapon: from.weapon,
      ult,
      launchAt: t,
      arriveAt: t + flight,
    };
    // docs/SPEC-tutorial-split.md §1.2: as on the server, resonance comes when the bolt hits (land), not when it leaves
    this.send({ t: 'shot', shot, rage: ult ? 0 : from.rage });
    this.rename(b.id, t);
    this.later(flight, () => this.land(shot));
    return shot;
  }

  private land(shot: Shot): void {
    const t = this.now();
    const victim = this.room.players.find((x) => x.alive && x.islandId === shot.to && x.id !== shot.pid);
    if (!victim) {
      this.send({ t: 'shotResult', shotId: shot.id, pid: shot.pid, to: shot.to, result: 'dodged', dmg: 0 });
      return;
    }
    if (t < victim.shieldUntil) {
      this.send({ t: 'shotResult', shotId: shot.id, pid: shot.pid, to: shot.to, result: 'blocked', dmg: 0, victimId: victim.id, shieldBroken: true, victimShieldUntil: t + SHIELD_BREAK_INVULN_MS });
      if (victim.id === YOU) this.passTutorial(4);
      return;
    }
    // v2.34: you never die in the tutorial; the opponent only to your bolts in the first free fight (step 3,
    // docs/SPEC-tutorial-split.md §1.1) and to your ultimate in step 5.
    const kills = shot.pid === YOU && victim.id !== YOU && (this.tutorialStep === 3 || (this.tutorialStep === 5 && shot.ult));
    const floor = kills ? 0 : 1;
    const hp = Math.max(floor, victim.hp - shot.dmg);
    this.send({ t: 'shotResult', shotId: shot.id, pid: shot.pid, to: shot.to, result: 'hit', dmg: shot.dmg, victimId: victim.id, victimHp: hp });
    // Like the server: the victim's hp comes with the periodic `tick` (SPEC-rage-skill: being hit gives no rage); the
    // shooter's resonance rises now (docs/SPEC-tutorial-split.md §1.2: faster for your bolts in the second free fight)
    const shooter = this.p(shot.pid);
    const gain = shot.ult ? 0 : RAGE_HIT_DEALT * (shot.pid === YOU && this.tutorialStep === 5 ? FREE_RAGE_MULT : 1);
    const players = [{ id: victim.id, hp, rage: victim.rage }];
    if (shooter && gain > 0) players.push({ id: shooter.id, hp: shooter.hp, rage: Math.min(RAGE_MAX, shooter.rage + gain) });
    this.send({ t: 'tick', players });
    if (shot.pid === YOU) this.passTutorial(1);
    if (victim.id === YOU && frozenStep(this.tutorialStep) && !this.tutorialPassed) this.onTutorial?.('retry');
    if (hp <= 0) {
      this.send({ t: 'death', pid: victim.id, killerId: shot.pid, cause: 'shot', respawnAt: t + RESPAWN_MS });
      this.passTutorial(this.tutorialStep);
    }
  }

  private shield(who: PlayerState): void {
    const t = this.now();
    this.send({ t: 'action', pid: who.id, kind: 'shield', weapon: who.weapon, from: who.islandId, to: who.islandId, word: '', until: t + SHIELD_MS, cdUntil: t + SHIELD_CD_MS });
    this.rename(who.islandId, t);
  }

  private teleport(who: PlayerState, to: Island): void {
    const t = this.now();
    // Like the server: the channel is 0.3 s plus 0.3 s per frost stack I carry (counted when I send the word).
    const channel = TELEPORT_DELAY_MS + who.frostStacks * TELEPORT_CHANNEL_PER_STACK_MS;
    this.send({ t: 'action', pid: who.id, kind: 'teleportBegin', weapon: who.weapon, from: who.islandId, to: to.id, word: to.name, at: t + channel, startedAt: t });
    this.rename(to.id, t);
    const from = who.islandId;
    this.later(channel, () => {
      this.send({ t: 'action', pid: who.id, kind: 'teleport', weapon: who.weapon, from, to: to.id, word: to.name, at: this.now() });
      if (who.id === YOU) this.passTutorial(2);
    });
  }

  private rename(islandId: number, t: number): void {
    const isl = this.room.islands[islandId];
    if (!isl) return;
    const inUse = new Set(this.room.islands.flatMap((i) => [i.name, i.nextName]));
    let nextName = NAMES[this.nextName++ % NAMES.length]!;
    for (let i = 0; inUse.has(nextName) && i < NAMES.length; i++) nextName = NAMES[this.nextName++ % NAMES.length]!;
    this.send({ t: 'rename', islandId, name: isl.nextName, nextName, graceNames: [{ name: isl.name, until: t + NAME_GRACE_MS }], at: t });
  }
}
