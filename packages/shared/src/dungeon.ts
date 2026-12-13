/**
 * The dungeon (PvE) contract between server and client — stage data, constants, state, messages and the one function
 * that says where a monster is (`moveAt`). Laid down by docs/SPEC-pve-m1-slice.md §3, changed by
 * docs/SPEC-pve-m2-stage1.md §3. Rules: docs/SPEC-pve-ground-rules.md. Times are server time (ms); positions are world
 * coordinates inside the stage's `field` (x to the right, y downwards: the top edge is y = 0). The dev page's messages: a server
 * without DUNGEON=1 answers them with `error dungeon_off`. The frost, thunder and vine staffs and the
 * two controls on monsters (freeze, stun): docs/SPEC-pve-staffs.md (its appendix has the order of their messages).
 * The player path (on whenever the server has its account database, docs/SPEC-pve-launch.md §1: `enter` / `abandon`, the reward, the chapter's unlock order, `/api/me`'s `dungeon`):
 * docs/SPEC-pve-entrance.md (its appendix `附錄：合約` has the messages in order and who does what). Stage 2 (孢子窪: the
 * sporebloom's ranged shot, the greathorn's charge, `woods-2`): docs/SPEC-pve-stage2.md (its appendix `附錄：合約` has the
 * messages in order, the decisions and who does what). The camera's frame and where monsters enter:
 * docs/SPEC-pve-vision.md §2–§3; no vision, no fog, a client hears of a monster as it enters: docs/SPEC-pve-full-view.md. The stumpback's summon (the root spike is gone):
 * docs/SPEC-pve-stump-summon.md. The camera at 35° (tilt 0.574) and the numbers set again for it: docs/SPEC-pve-view-35.md
 * (§1 the camera, §3 the difficulty).
 */
import { PLAYER_MAX_HP, RAGE_MAX, VINE_WAKE_MS, WORLD_H, WORLD_W } from './constants.js';
import type { Cosmetics } from './cosmetics.js';
import { TypingSpeed } from './metrics.js';
import type { PlayerAward } from './progression.js';
import type { GraceName } from './protocol.js';

// ---------- §3.1 stage data and constants ----------

export type StageId = 'woods-1' | 'woods-2' | 'woods-3';
/** `bloom` = 孢子花 (sporebloom), `stag` = 大角鹿 (greathorn): docs/SPEC-pve-stage2.md §1. */
export type MonsterKind = 'mossling' | 'stump' | 'bloom' | 'stag';
/** One of the four sides a monster enters from (docs/SPEC-pve-vision.md §3: just outside the camera's frame on that side, `spawnEdge`). */
export type Side = 'top' | 'right' | 'bottom' | 'left';
/**
 * The blows a monster can wind up: `melee` hits the circle it stands at;
 * `shot` (docs/SPEC-pve-stage2.md §1.1, a rooted sporebloom's spore) hits a marked circle within its range; `charge`
 * (§1.2, the greathorn) dashes along a fixed line through a marked circle. `summon` (docs/SPEC-pve-stump-summon.md) is
 * no blow: the stumpback stands still for its telegraph, then mosslings come out of the ground beside it (`circleId` -1,
 * no `dgStrike`). The root spike (M2 §4.2) is gone with that spec.
 */
export type MonsterAttack = 'melee' | 'shot' | 'charge' | 'summon';
/**
 * Every staff (docs/SPEC-pve-staffs.md §1.1). Their numbers are the match's (`WEAPONS[id]`: power, speedMul, castMs,
 * ult.power, ult.freezeMs, ult.stunMs, ult.markMs); what each one does on the ground map: docs/SPEC-pve-ground-rules.md
 * §1.8 and docs/SPEC-pve-staffs.md §1.3–§1.5.
 */
export type DungeonWeaponId = 'wand' | 'fire' | 'frost' | 'thunder' | 'vine';
/** The same list as values: the server refuses any other weapon on `start`, the page lists these. */
export const DUNGEON_WEAPONS: readonly DungeonWeaponId[] = ['wand', 'fire', 'frost', 'thunder', 'vine'];
/** docs/SPEC-star-staff.md (trial): a staff the dungeon has no rules for yet enters with the wand. */
export function dungeonWeapon(w: string): DungeonWeaponId {
  return (DUNGEON_WEAPONS as readonly string[]).includes(w) ? (w as DungeonWeaponId) : 'wand';
}

export interface MonsterDef {
  kind: MonsterKind;
  hp: number;
  /** World units per second. */
  speed: number;
  /** Body radius (standing at the circle's edge, its centre is DUNGEON.CIRCLE_R + radius from the circle's centre). */
  radius: number;
  /** Letters in its name [min, max] (both ends included), drawn from this run's word list. */
  nameLen: readonly [number, number];
  /**
   * The melee blow at the edge of the wizard's circle; absent (docs/SPEC-pve-stage2.md §4: the sporebloom and the
   * greathorn): it has none — it never takes a place round a circle (M2 §4.5) and never winds up a `melee`.
   */
  melee?: {
    /** The HP taken, as is (monsters have no attack). */
    dmg: number;
    /** From reaching the circle's edge (or the end of the last blow) to the blow landing; a wizard who teleports away meanwhile is missed. */
    windupMs: number;
    /** From the blow landing to the next wind-up. */
    restMs: number;
  };
  /**
   * Summon (docs/SPEC-pve-stump-summon.md); absent: it has none. Every so often it stands still for `telegraphMs`
   * (`dgWindup` 'summon'), then min(`count`, `maxAlive` − its own summons still alive) monsters of `kind` appear around it,
   * on the circle of radius its radius + theirs + DUNGEON.MONSTER_SPACE. A freeze or stun during the telegraph cancels
   * that summon.
   */
  summon?: {
    kind: MonsterKind;
    /** How many a summon brings (fewer when `maxAlive` leaves less room). */
    count: number;
    /** Its own summons alive at once, at most; at the cap it waits for one to fall. */
    maxAlive: number;
    /** The earliest first summon, after it entered. */
    firstMs: number;
    /** From a summon completing (or being cancelled) to the earliest next one. */
    everyMs: number;
    /** Standing still from the `dgWindup` to the monsters appearing. */
    telegraphMs: number;
  };
  /**
   * docs/SPEC-pve-stage2.md §1.1, the sporebloom's ranged shot; absent: it has none. It walks towards the wizard's circle
   * until that circle's centre is within `range` of its own (`inRange`; the route cut by `cutAtRange`), then roots (stance
   * `rooted`) and shoots while rooted; the wizard landing out of range makes it uproot (`uprooting`, `uprootMs`) and walk
   * again. Appendix 附錄：合約 of that spec has the whole cycle and its messages.
   */
  shot?: {
    /** The bloom's centre to the centre of the wizard's circle, at most this (`inRange`). */
    range: number;
    /** The HP taken, as is. */
    dmg: number;
    /** From the marked circle lighting up (`dgWindup`, the cast) to the spore landing (`dgStrike`). */
    telegraphMs: number;
    /**
     * From one cast to the earliest next cast (a shot every this long while rooted). docs/SPEC-pve-spore-flies.md §2: a
     * control neither cancels a spore already cast nor restarts this (the next cast: not before the control's end either).
     */
    cooldownMs: number;
    /** From rooting (each time it roots) to the earliest first cast. */
    firstMs: number;
    /** Pulling its roots up (stance `uprooting`): standing still this long, then it walks. */
    uprootMs: number;
  };
  /**
   * docs/SPEC-pve-stage2.md §1.2, the greathorn's charge; absent: it has none. It walks towards the wizard's circle until
   * that circle's centre is within `trigger` of its own, stops and telegraphs a line of `length` through that circle's
   * centre (`chargeLine`), dashes along it at `speed` (a route with `MonsterMove.charge`), then stands winded (stance
   * `winded`, `windedMs`). `trigger` < `length`: it always overshoots the circle by at least `length − trigger`.
   */
  charge?: {
    /** The dash's length, every time the same (shorter only where the field's edge cuts it, `chargeLine`). */
    length: number;
    /** It stops and telegraphs once its centre is at most this far from the centre of the wizard's circle (`inRange`). */
    trigger: number;
    /** The HP taken, as is. */
    dmg: number;
    /** From the line appearing (`dgWindup`) to the dash starting (`ChargeLine.dashAt`). */
    telegraphMs: number;
    /** World units per second during the dash (no frost slow: it is no walk). */
    speed: number;
    /** From the dash's end to it walking (or telegraphing) again; it stands still meanwhile. */
    windedMs: number;
  };
}

/**
 * One monster entering: `atMs` after the wave's start, at a random point of the run's `spawnEdge` on `side` (just outside
 * the camera's frame; at least DUNGEON.SPAWN_MIN_DIST from the wizard's circle).
 */
export interface SpawnDef {
  atMs: number;
  kind: MonsterKind;
  side: Side;
}

export interface WaveDef {
  /** Every monster of the wave, ascending by `atMs`. */
  spawns: readonly SpawnDef[];
  /**
   * This long after the wave started, the next wave starts whether this one is cleared or not (the boss wave too). The
   * last wave ignores it (written 0). Monsters a monster of this wave summons belong to this wave: it is cleared when
   * they have all left too.
   */
  limitMs: number;
}

export interface StageDef {
  id: StageId;
  /**
   * The ground's size (world units; docs/SPEC-pve-vision.md §3): far larger than what the camera shows — it holds the
   * frame and the spawn lines round it (`fieldHoldsFrame`; sized for a wider frame once, kept: docs/SPEC-pve-full-view.md §3). Spawn points, places, walking and a
   * charge's line stay inside it.
   */
  field: { w: number; h: number };
  circles: readonly { x: number; y: number }[];
  /** The circle the wizard starts on (an index into `circles`). */
  start: number;
  /** Letters in a circle's name [min, max] (both ends included), drawn from this run's word list. */
  circleNameLen: readonly [number, number];
  waves: readonly WaveDef[];
  /**
   * The boss wave (an index into `waves`; the last one in woods-1 and woods-2): the monsters of kind `boss` its `spawns`
   * list get the big HP bar at the top of the screen. Monsters they summon (`dgSpawn.from` set) do not, nor the other kinds
   * entering in that wave (docs/SPEC-pve-stage2.md §2: woods-2's boss wave also brings sporeblooms; docs/SPEC-pve-view-35.md
   * §3: woods-1's two mosslings).
   * docs/SPEC-pve-stage3.md §2: absent, with `boss` — the stage has no boss (woods-3): no big bar, its last wave is
   * announced as any other. Both are there or neither is. No rule of the room reads them.
   */
  bossWave?: number;
  /** docs/SPEC-pve-stage2.md §2, §4: the boss's kind (woods-1: the stumpback — so its big bar is as before). */
  boss?: MonsterKind;
  /** The long inscription typed after the last wave is cleared (phase 'inscription'): lowercase English words, no punctuation. */
  inscription: readonly string[];
}

/** Starting numbers, all provisional (M3 tunes them). */
export const MONSTERS: Record<MonsterKind, MonsterDef> = {
  mossling: {
    kind: 'mossling',
    hp: 100,
    speed: 60,
    radius: 20,
    // the standard list (`std`) has nothing shorter than 4 letters; shorter names need another word source (to be decided)
    nameLen: [4, 4],
    melee: { dmg: 60, windupMs: 600, restMs: 1200 },
  },
  // Stumpback (M2 §3.1): the woods-1 boss, but these numbers hold wherever it appears
  stump: {
    kind: 'stump',
    hp: 1500,
    speed: 30,
    radius: 44,
    nameLen: [4, 4],
    melee: { dmg: 200, windupMs: 1200, restMs: 1800 },
    // docs/SPEC-pve-stump-summon.md: no root spike any more; every 8 s (was 11 s: docs/SPEC-pve-view-35.md §3)
    summon: { kind: 'mossling', count: 2, maxAlive: 3, firstMs: 4000, everyMs: 8_000, telegraphMs: 1500 },
  },
  // Sporebloom (docs/SPEC-pve-stage2.md §1.1): ranged, roots within range; no melee
  bloom: {
    kind: 'bloom',
    hp: 200,
    speed: 45,
    radius: 22,
    nameLen: [4, 5],
    // range 500 (docs/SPEC-pve-vision.md §7): inside the frame's margin (DUNGEON_VIEW.MARGIN 520), so a rooted bloom is on screen
    shot: { range: 500, dmg: 90, telegraphMs: 2000, cooldownMs: 5000, firstMs: 1500, uprootMs: 1000 },
  },
  // Greathorn (§1.2): the woods-2 boss, a fixed-length charge and nothing else; no melee
  stag: {
    kind: 'stag',
    // docs/SPEC-pve-vision.md §7 (the owner, after playing: 2400 → 1000); docs/SPEC-pve-view-35.md §3: 1000 → 1500
    hp: 1500,
    speed: 50,
    radius: 40,
    nameLen: [4, 5],
    charge: { length: 900, trigger: 750, dmg: 250, telegraphMs: 2000, speed: 1500, windedMs: 2500 },
  },
};

/**
 * `n` monsters of `kind`, one every `everyMs` starting at `fromMs` (default 0); the i-th enters from `sides[i % sides.length]`
 * (one side: all from there; several: they take turns in that order).
 */
function every(n: number, everyMs: number, kind: MonsterKind, sides: readonly Side[], fromMs = 0): SpawnDef[] {
  const out: SpawnDef[] = [];
  for (let i = 0; i < n; i++) out.push({ atMs: fromMs + i * everyMs, kind, side: sides[i % sides.length]! });
  return out;
}

/** `spawns` ascending by `atMs` (a stable sort: spawns of the same moment keep the order they are listed in). */
function byTime(spawns: SpawnDef[]): SpawnDef[] {
  return spawns.map((s, i) => ({ s, i })).sort((a, b) => a.s.atMs - b.s.atMs || a.i - b.i).map((e) => e.s);
}

export const STAGES: Record<StageId, StageDef> = {
  'woods-1': {
    id: 'woods-1',
    // docs/SPEC-pve-vision.md §3: the ground is far larger than the frame; the circles keep their old places relative to
    // one another (940 apart at the top, the third 630 below the middle), moved to the ground's middle
    field: { w: 3200, h: 2800 },
    circles: [
      { x: 1130, y: 1085 },
      { x: 2070, y: 1085 },
      { x: 1600, y: 1715 },
    ],
    start: 2,
    circleNameLen: [4, 5],
    // M2 §2.1
    waves: [
      // 1: 4 mosslings from the left, one every 3 s (0 … 9 s); next wave at the latest 25 s after this one started
      { spawns: every(4, 3_000, 'mossling', ['left']), limitMs: 25_000 },
      // 2: 6 mosslings, left and right in turn, one every 2 s (0 … 10 s); at the latest 30 s
      { spawns: every(6, 2_000, 'mossling', ['left', 'right']), limitMs: 30_000 },
      // 3: 8 mosslings from the top in two bursts of 4, 0.5 s apart within a burst, the second burst starting 8 s after
      // the first (0 … 1.5 s, 8 … 9.5 s); at the latest 35 s
      {
        spawns: [...every(4, 500, 'mossling', ['top']), ...every(4, 500, 'mossling', ['top'], 8_000)],
        limitMs: 35_000,
      },
      // 4: 10 mosslings, top, right, bottom, left in turn, one every 1.5 s (0 … 13.5 s); at the latest 45 s
      { spawns: every(10, 1_500, 'mossling', ['top', 'right', 'bottom', 'left']), limitMs: 45_000 },
      // 5: the boss, one stumpback from the top at 0 s; two mosslings of the wave's own, from the left at 8 s and the right
      // at 14 s (docs/SPEC-pve-view-35.md §3); the last wave (limitMs is not read)
      { spawns: [{ atMs: 0, kind: 'stump', side: 'top' }, ...every(2, 6_000, 'mossling', ['left', 'right'], 8_000)], limitMs: 0 },
    ],
    bossWave: 4,
    boss: 'stump',
    inscription: ['let', 'the', 'quiet', 'roots', 'hold', 'this', 'ground'],
  },
  // 孢子窪 Spore Hollow (docs/SPEC-pve-stage2.md): four circles, six waves, the greathorn at the end
  'woods-2': {
    id: 'woods-2',
    // docs/SPEC-pve-vision.md §3: the same ground as woods-1
    field: { w: 3200, h: 2800 },
    // §3: a rectangle — 800 apart left to right, 600 top to bottom, 1000 corner to corner
    circles: [
      { x: 1200, y: 1100 },
      { x: 2000, y: 1100 },
      { x: 1200, y: 1700 },
      { x: 2000, y: 1700 },
    ],
    // §3: the bottom-left circle
    start: 2,
    circleNameLen: [4, 5],
    // §2 (`w` mossling, `f` bloom; times from the wave's start)
    waves: [
      // 1: 5w + 1f — 0 and 0.5 s two w from the left; 1 s the f from the top; from 4 s three w from the left, one every
      // 1.5 s (4, 5.5, 7 s); next wave at the latest 25 s after this one started
      {
        spawns: [
          ...every(2, 500, 'mossling', ['left']),
          { atMs: 1_000, kind: 'bloom', side: 'top' },
          ...every(3, 1_500, 'mossling', ['left'], 4_000),
        ],
        limitMs: 25_000,
      },
      // 2: 8w + 2f — at 0 s two f, left and right, and the first w; the w from the top and the bottom in turn, one every
      // 1.5 s (0 … 10.5 s); at the latest 30 s
      {
        spawns: [
          { atMs: 0, kind: 'bloom', side: 'left' },
          { atMs: 0, kind: 'bloom', side: 'right' },
          ...every(8, 1_500, 'mossling', ['top', 'bottom']),
        ],
        limitMs: 30_000,
      },
      // 3: 1 stumpback + 2f — the stumpback from the top at 0 s; at 10 s an f from the left and one from the right (the
      // one from the right, taken out by docs/SPEC-pve-vision.md §7, is back: docs/SPEC-pve-view-35.md §3); at the latest 45 s
      {
        spawns: [
          { atMs: 0, kind: 'stump', side: 'top' },
          { atMs: 10_000, kind: 'bloom', side: 'left' },
          { atMs: 10_000, kind: 'bloom', side: 'right' },
        ],
        limitMs: 45_000,
      },
      // 4: 10w + 3f (the owner cut it from 12w after playing; the third f, from the left at 8 s, taken out by
      // docs/SPEC-pve-vision.md §7, is back: docs/SPEC-pve-view-35.md §3) — f from the top, the right and the left at
      // 0 / 4 / 8 s (the f listed before the w of the same moment); w top,
      // right, bottom, left in turn (the turn runs on across both batches), two batches of 5, one every 1.5 s, the second
      // 8 s after the first began (0 … 6 s, 8 … 14 s); at the latest 45 s
      {
        spawns: byTime([
          { atMs: 0, kind: 'bloom', side: 'top' },
          { atMs: 4_000, kind: 'bloom', side: 'right' },
          { atMs: 8_000, kind: 'bloom', side: 'left' },
          ...every(5, 1_500, 'mossling', ['top', 'right', 'bottom', 'left']),
          ...every(5, 1_500, 'mossling', ['right', 'bottom', 'left', 'top'], 8_000),
        ]),
        limitMs: 45_000,
      },
      // (the owner took the fifth wave out after playing — 1 stumpback + 2f + 4w: a stumpback's spike reaches any circle, so
      // every stumpback on the field costs HP, too much for the stage's target speed)
      // 5, the boss: the greathorn from the top at 0 s; at 8 s an f from the left and one from the right (the stumpback
      // that came at 12 s is gone: docs/SPEC-pve-vision.md §7); the last wave (limitMs is not read)
      {
        spawns: [
          { atMs: 0, kind: 'stag', side: 'top' },
          { atMs: 8_000, kind: 'bloom', side: 'left' },
          { atMs: 8_000, kind: 'bloom', side: 'right' },
        ],
        limitMs: 0,
      },
    ],
    bossWave: 4,
    // §2: the big bar is the greathorn's alone
    boss: 'stag',
    // §7 (draft)
    inscription: ['let', 'the', 'pale', 'spores', 'sleep', 'beneath', 'stone'],
  },
  // 鹿徑 Stag Run (docs/SPEC-pve-stage3.md): four circles in a rhombus, five waves, no boss — the last
  // wave is two greathorns
  'woods-3': {
    id: 'woods-3',
    // §1: wider than the first two — the rhombus is 1200 across, and was sized for a wider frame (kept: docs/SPEC-pve-full-view.md §3)
    field: { w: 3600, h: 3200 },
    // §1: top, right, bottom, left — 1200 left to right, 900 top to bottom, 750 between neighbours
    circles: [
      { x: 1800, y: 1150 },
      { x: 2400, y: 1600 },
      { x: 1800, y: 2050 },
      { x: 1200, y: 1600 },
    ],
    // §1: the bottom circle
    start: 2,
    circleNameLen: [4, 5],
    // §4 (`w` mossling, `f` bloom; times from the wave's start; every monster enters on its own, no formations)
    waves: [
      // 1: 6w + 1f — w from the left and the right in turn, one every 1.5 s (0 … 7.5 s); at 3 s the f from the top; at the
      // latest 30 s
      {
        spawns: byTime([...every(6, 1_500, 'mossling', ['left', 'right']), { atMs: 3_000, kind: 'bloom', side: 'top' }]),
        limitMs: 30_000,
      },
      // 2: 1 stumpback + 1f + 4w — the stumpback from the top at 0 s; at 10 s the f from the left; from 14 s four w from
      // the bottom, one every 1.5 s; at the latest 60 s
      {
        spawns: [
          { atMs: 0, kind: 'stump', side: 'top' },
          { atMs: 10_000, kind: 'bloom', side: 'left' },
          ...every(4, 1_500, 'mossling', ['bottom'], 14_000),
        ],
        limitMs: 60_000,
      },
      // 3: 1 greathorn + 3w — the greathorn from the right at 0 s; from 2 s three w from the left, one every 1.5 s; at the
      // latest 50 s
      {
        spawns: [{ atMs: 0, kind: 'stag', side: 'right' }, ...every(3, 1_500, 'mossling', ['left'], 2_000)],
        limitMs: 50_000,
      },
      // 4: 9w + 2f — w from the left, the top, the right in turn, one every 1.5 s (0 … 12 s); f from the bottom at 0 s and
      // from the left at 5 s (the f listed before the w of the same moment); at the latest 50 s
      {
        spawns: byTime([
          { atMs: 0, kind: 'bloom', side: 'bottom' },
          { atMs: 5_000, kind: 'bloom', side: 'left' },
          ...every(9, 1_500, 'mossling', ['left', 'top', 'right']),
        ]),
        limitMs: 50_000,
      },
      // 5, the last: a greathorn from the top at 0 s, the second from the bottom at 20 s (both at once is too much for the
      // stage's target speed: §4; 15 s → 20 s: docs/SPEC-pve-view-35.md §3), at 20 s an f from the left too — listed before
      // the greathorn of the same moment: the bloom enters first (limitMs is not read)
      {
        spawns: [
          { atMs: 0, kind: 'stag', side: 'top' },
          { atMs: 20_000, kind: 'bloom', side: 'left' },
          { atMs: 20_000, kind: 'stag', side: 'bottom' },
        ],
        limitMs: 0,
      },
    ],
    // §2: no boss — no `bossWave`, no `boss`
    // §7 (draft)
    inscription: ['let', 'the', 'old', 'paths', 'cross', 'here', 'in', 'peace'],
  },
};

export const DUNGEON = {
  /** Radius of a circle (the ground it guards); no monster's body ever enters it. */
  CIRCLE_R: 70,
  COUNTDOWN_MS: 3000,
  /** `dgTick` (HP and rage, no positions) goes out every this many ms (counted in server ticks, not elapsed time). */
  TICK_SYNC_MS: 100,
  /** Resonance (rage): a normal bolt hit. */
  RES_HIT: 14,
  /** Resonance: the shield blocked a blow. */
  RES_BLOCK: 8,
  /** Resonance per HP lost (a level-1 wizard's whole HP bar = one ultimate). */
  RES_PER_HP_LOST: RAGE_MAX / PLAYER_MAX_HP,
  /** HP healed for each wave cleared (a share of the HP cap). */
  HEAL_PER_WAVE: 0.15,
  /** Scorch radius of a fire-staff normal bolt, and of its ultimate. */
  SCORCH_R: 90,
  ULT_SCORCH_R: 220,
  /** Monsters enter at least this far from the circle the wizard stands on. */
  SPAWN_MIN_DIST: 500,
  /**
   * Room between bodies (M2 §4.5): two monsters standing still at their places keep their centres at least
   * radiusA + radiusB + MONSTER_SPACE apart (two mosslings: 56, M1's old MONSTER_GAP), leaving room for the name plates.
   * Summoned monsters appear this far beyond the summoner's body too (MonsterDef.summon).
   */
  MONSTER_SPACE: 16,
  /** Safety cap: with this many monsters out, monsters still to enter wait for a free place. A stage should never reach it. */
  MONSTER_CAP: 60,
  // The frost, thunder and vine staffs (docs/SPEC-pve-staffs.md) read the match's constants for everything the match
  // already has: FROST_STACKS_TO_FREEZE, FROST_STACK_FREEZE_MS, FROST_STACK_DECAY_MS, FROST_THAW_SHATTER_DMG (a power),
  // VINE_DPS_PER_LAYER (a power), VINE_LIFESTEAL, VINE_WAKE_MS, and WEAPONS[id]. Only what the ground map adds is here.
  /** Walking speed lost per frost stack, as a share of the monster's own speed (`walkSpeed`). Provisional. */
  FROST_SLOW_PER_STACK: 0.25,
  /** Radius of the vine patch a vine seed grows where it lands (as SCORCH_R). */
  VINE_R: 90,
  /** A vine patch lasts this long from the landing (`DungeonVine.until`). Provisional. */
  VINE_PATCH_MS: 15_000,
  /**
   * docs/SPEC-pve-entrance.md §1.8: a player run with no connection for this long (counted from the moment the last one
   * let go of it; taking it back starts the count over) is given up — result 'abandoned', no reward. Dev runs: none.
   */
  OFFLINE_ABANDON_MS: 180_000,
  /**
   * docs/SPEC-pve-staffs.md §1.5: the vine ultimate throws at most this many seeds, one per monster (fewer monsters: fewer
   * seeds), picked by `nearestFirst`. Provisional.
   */
  VINE_ULT_SEEDS: 5,
} as const;

// ---------- §3.2 state ----------

/**
 * countdown → playing (the waves) → inscription (after the last wave — the boss wave — is cleared: no monsters, no bolts,
 * no scorches, no way to fail, no time limit) → cleared; or playing → failed (HP 0).
 */
export type DungeonPhase = 'countdown' | 'playing' | 'inscription' | 'cleared' | 'failed';

export interface DungeonCircle {
  id: number;
  x: number;
  y: number;
  name: string;
  nextName: string;
  graceNames: GraceName[];
}

/**
 * How a monster moves (M2 §3.4): from server time `at` on it walks from `path[0]` along the polyline at `speed` world
 * units per second and stops at the last point. A one-point path is standing still. `path` has at least one point; no
 * segment cuts into a circle (but a charge's, below). Where it is at any moment is `moveAt(move, now)` — on the server and
 * on the client alike.
 */
export interface MonsterMove {
  at: number;
  speed: number;
  path: [number, number][];
  /**
   * docs/SPEC-pve-stage2.md (appendix, decisions 6–7): this route is a greathorn's dash — sent with its telegraph, `at` the
   * dash's start (`ChargeLine.dashAt`, still to come: until then `moveAt` stands it at `path[0]`), `path` the two points of
   * its `ChargeLine`, `speed` its `charge.speed`. The one route that may cross circles; never slowed by frost, never
   * re-routed. Absent: an ordinary route.
   */
  charge?: true;
}

/**
 * docs/SPEC-pve-stage2.md §1.2: a greathorn's telegraphed line (`chargeLine`), fixed when it appears — from where it
 * stands, through the centre of the marked circle, to the dash's end. The dash starts at `dashAt` (the telegraph's end).
 */
export interface ChargeLine {
  from: [number, number];
  to: [number, number];
  dashAt: number;
}

/**
 * docs/SPEC-pve-stage2.md §4 (appendix, decision 9): what a sporebloom or a greathorn is doing besides walking and winding
 * up — `rooted` (a bloom standing rooted; `until` 0: until it uproots), `uprooting` (a bloom pulling its roots up, standing
 * still until `until`), `winded` (a greathorn after its dash, standing still until `until`). `since`: when it began. A
 * timed stance is over at `until` with no message (as a freeze, `stanceAt`). Stage 1's monsters never have one.
 */
export type MonsterStance = 'rooted' | 'uprooting' | 'winded';
export interface DungeonStance {
  kind: MonsterStance;
  since: number;
  /** `rooted`: 0. `uprooting`: since + shot.uprootMs. `winded`: since + charge.windedMs. */
  until: number;
}

export interface DungeonMonster {
  id: number;
  kind: MonsterKind;
  /** Where it was when this message was sent (= moveAt(move, that moment)); for the first frame only, then follow `move`. */
  x: number;
  y: number;
  /** Its current path; replaced by every `dgMove`. */
  move: MonsterMove;
  hp: number;
  hpMax: number;
  /** Empty: bolts already in flight are enough to fell it, so it cannot be targeted any more (§4.3). */
  name: string;
  graceNames: GraceName[];
  /**
   * Winding up: which blow, at which circle and when it lands; null when not. `melee`: the circle it stands at the edge
   * of; `shot`: the marked circle (it stands still until `landsAt`). `charge` (docs/SPEC-pve-stage2.md): the
   * marked circle, `landsAt` the moment the dash passes its centre (`chargeStrikeAt`, the `dgStrike`), `line` the
   * telegraphed line (present for `charge` only). A freeze or stun cancels it (`dgStatus.cancelled`: null from then on) —
   * except a charge whose dash has started (`now >= line.dashAt`), which nothing stops, and (docs/SPEC-pve-spore-flies.md)
   * a `shot`: a spore, once cast, lands at `landsAt` whatever becomes of its bloom — this stays the bloom's spore in flight
   * while the bloom lives (frozen, stunned, uprooting or walking on too); after its death the spore is in
   * `DungeonState.spores`.
   */
  windup: { attack: MonsterAttack; circleId: number; landsAt: number; line?: ChargeLine } | null;
  /**
   * docs/SPEC-pve-stage2.md: the sporebloom's or greathorn's stance (`DungeonStance`); absent: none (a timed one that is
   * over is left out). Replaced by every `dgStance`.
   */
  stance?: DungeonStance;
  /**
   * The monster that summoned it (as `dgSpawn.from`); absent for a wave's own spawns. docs/SPEC-pve-entrance.md: in a
   * `dgWelcome` that takes a client back to a run under way, this is how it tells the boss wave's own monsters (the big HP
   * bar) from the ones they summoned.
   */
  from?: number;
  /**
   * Frost stacks, 0..FROST_STACKS_TO_FREEZE − 1 (as `PlayerState.frostStacks`): each one slows its walking by
   * DUNGEON.FROST_SLOW_PER_STACK (`walkSpeed`). The stack that would reach FROST_STACKS_TO_FREEZE freezes it and resets
   * this to 0; one fades FROST_STACK_DECAY_MS after the latest change. Changed only by `dgStatus`.
   */
  frostStacks: number;
  /**
   * Frozen while `now < frozenUntil` (as `PlayerState.frozenUntil`, server time); 0: never frozen. A freeze running out
   * sends nothing (the value stays, in the past); a shatter sets it to the moment of the shatter. Changed only by `dgStatus`.
   */
  frozenUntil: number;
  /**
   * Stunned while `now < stunnedUntil` (as `PlayerState.stunnedUntil`, server time); 0: never stunned. A stun running out
   * sends nothing. A monster moves and winds up again only once both controls have run out. Changed only by `dgStatus`.
   */
  stunnedUntil: number;
}

/**
 * Fields that mean the same as in `PlayerState` keep its names and meaning (HP, rage, teleport, shield, cosmetics); the
 * position is `circleId`. The rest of `PlayerState` is not here: a client feeding its existing wizard view adapts it.
 */
export interface DungeonWizard {
  nick: string;
  weapon: DungeonWeaponId;
  level: number;
  hp: number;
  hpMax: number;
  attack: number;
  /** 0..RAGE_MAX (the UI calls it resonance). */
  rage: number;
  input: string;
  circleId: number;
  teleportTo: number | null;
  teleportAt: number;
  /**
   * Server time the wizard arrived on `circleId`: the landing of the latest teleport (`dgAction teleport.at`), or — never
   * teleported — the moment the run was created (`dgWelcome`'s `state.now`). Not changed by starting a teleport (that is
   * `teleportTo`). Only read through `vinesAwake`.
   */
  landedAt: number;
  /** The shield (or, once `shieldBroken`, the short invulnerability after the block) is up while `now < shieldUntil`. */
  shieldUntil: number;
  shieldBroken: boolean;
  shieldCdUntil: number;
  cosmetics: Cosmetics;
}

/**
 * A bolt (normal or ultimate) between `dgBolt` and its `dgBoltResult`. The thunder staff's are no flying bolts: a normal
 * one is a flash that strikes `castMs` after launch; its ultimate is a mark on monster `monsterId` that follows it and
 * strikes `markMs` after launch wherever the monster is then (the client draws the mark, then the lightning).
 */
export interface DungeonBolt {
  id: number;
  /**
   * The target is a monster (`monsterId`) or a point (`monsterId` null: an ultimate typed at a circle — a wand, fire or
   * vine ultimate at that circle's centre, the wizard's own circle included for the vine). A thunder ultimate typed at a
   * circle targets the monster nearest that circle at the cast (with no monster out there is no bolt at all).
   */
  monsterId: number | null;
  /**
   * Launched from the wizard's circle at that moment; aimed at (x, y), the target's position at launch (the client then
   * draws it chasing the monster; a thunder mark follows the monster from the start).
   */
  fromCircle: number;
  x: number;
  y: number;
  weapon: DungeonWeaponId;
  ult: boolean;
  word: string;
  launchAt: number;
  /**
   * Server time of the `dgBoltResult`: launch + the flight (the match's formula, fixed at launch); thunder: launch +
   * `WEAPONS.thunder.castMs` (normal, whatever the distance) or + `WEAPONS.thunder.ult.markMs` (ultimate: the strike).
   */
  arriveAt: number;
}

export interface DungeonScorch {
  id: number;
  x: number;
  y: number;
  r: number;
  from: number;
  until: number;
}

/**
 * A vine patch (docs/SPEC-pve-staffs.md §1.5): grown where a vine seed landed (its `dgBoltResult`'s x, y) — where it
 * struck the monster, where the monster was when it left, or the centre of the circle an ultimate was typed at. While
 * `vinesAwake`, each patch bites every monster whose centre is at most `r` from (x, y) (as a scorch) for
 * scaledDamage(VINE_DPS_PER_LAYER, attack) a second, each patch on its own (a monster in two patches is bitten twice);
 * VINE_LIFESTEAL of what it takes heals the wizard, up to `hpMax`. Gone at `until` with no message.
 */
export interface DungeonVine {
  id: number;
  x: number;
  y: number;
  /** DUNGEON.VINE_R. */
  r: number;
  /** The landing. */
  from: number;
  /** from + DUNGEON.VINE_PATCH_MS. */
  until: number;
}

/**
 * docs/SPEC-pve-spore-flies.md (appendix): a spore in flight whose sporebloom has left the field. It lands on circle
 * `circleId` at `landsAt` (`dgStrike` with `monsterId`, attack `shot`), exactly as if the bloom still stood.
 */
export interface DungeonSpore {
  /** The bloom that cast it (no longer among `monsters`). */
  monsterId: number;
  circleId: number;
  landsAt: number;
  /** Where the bloom stood at the cast (the `dgWindup`'s `from`): the flight is drawn from there. */
  from: { x: number; y: number };
}

export interface DungeonState {
  stage: StageId;
  phase: DungeonPhase;
  /** countdown: when play starts; otherwise 0. */
  phaseEndsAt: number;
  now: number;
  /** The latest wave started (from 0); -1 during the countdown; from 'inscription' on, the last wave. */
  wave: number;
  /** The latest time the next wave starts; 0 in the last wave, during the countdown and from 'inscription' on. */
  waveEndsAt: number;
  /**
   * docs/SPEC-pve-entrance.md (a client taken back to a run rebuilds its clock from these): when play started (the
   * countdown's end; 0 during the countdown), and when the last wave was cleared (the inscription began; the run's clock,
   * `dgEnd.ms`, stops there; 0 before).
   */
  playStartedAt: number;
  clearedAt: number;
  circles: DungeonCircle[];
  monsters: DungeonMonster[];
  wizard: DungeonWizard;
  bolts: DungeonBolt[];
  scorches: DungeonScorch[];
  /** Vine patches still growing (`until` after `now`); empty from 'inscription' on. */
  vines: DungeonVine[];
  /**
   * docs/SPEC-pve-spore-flies.md (appendix): the spores in flight whose bloom has left the field; absent: none (a living
   * bloom's spore is its `windup`). Never present from 'inscription' on.
   */
  spores?: DungeonSpore[];
  /** Phase 'inscription': the stage's `inscription` words and how many are typed so far (0..words.length); otherwise null. */
  inscription: { words: string[]; done: number } | null;
  /**
   * docs/SPEC-pve-flawless.md §4: the HP lost so far (as `dgEnd.dmgTaken`): a client taken back to a run knows whether it is
   * still flawless (the HUD's gem). Absent: a server before it.
   */
  dmgTaken?: number;
}

// ---------- §3.3 messages ----------

export type DungeonC2S =
  /** Dev path (DUNGEON=1, the /dungeon page): a run of this connection's own — no seat, no reward, nothing written. */
  | { t: 'dungeon'; op: 'start'; stage: StageId; weapon: DungeonWeaponId }
  /** Dev path: end this connection's dev run. Ignored by a player run (only `abandon` ends one). */
  | { t: 'dungeon'; op: 'leave' }
  /** Cheat (dev path only): set the HP or the rage to this value (clamped to the legal range). A player run ignores it. */
  | { t: 'dungeon'; op: 'set'; hp?: number; rage?: number }
  /**
   * docs/SPEC-pve-entrance.md (DUNGEON_OPEN=1): the player path — enter stage `stage` holding `weapon`, the account's current
   * staff (localStorage `tw.weapon`; an unknown id reads as the wand, `parseWeapon`). Accepted: `dgWelcome` with `run`
   * (`resumed: false`). A live run or public match of this account takes this connection back instead. Refusals: an
   * `error` (appendix 附錄：合約).
   */
  | { t: 'dungeon'; op: 'enter'; stage: StageId; weapon: DungeonWeaponId }
  /**
   * docs/SPEC-pve-entrance.md §1.8: give up the player run this connection holds (the 離開 key, confirmed): `dgEnd`
   * result 'abandoned' (with `award`, all zero). This connection holds none: `error no_seat`.
   */
  | { t: 'dungeon'; op: 'abandon' };
// Typing and submitting reuse the existing { t: 'input' } and { t: 'submit' }. The existing { t: 'resume' } also takes a
// connection back to its account's live player run (docs/SPEC-pve-entrance.md).

export type DungeonS2C =
  /**
   * The whole state. Dev path: the first message after `start`, phase 'countdown'. Player path (`run` present): after an
   * accepted `enter` (phase 'countdown', `resumed: false`), or when this connection is taken back to its account's live run
   * (on connecting, on `join`, `enter` or `resume`; any phase but 'cleared' / 'failed'; `resumed: true`) — everything a
   * client needs to carry on drawing and typing is in `state`.
   */
  | { t: 'dgWelcome'; state: DungeonState; run?: DungeonRunInfo }
  /** Every DUNGEON.TICK_SYNC_MS: the wizard's HP and rage, and [id, hp] of every living monster. No positions: those come from `moveAt`. */
  | { t: 'dgTick'; now: number; hp: number; rage: number; monsters: [number, number][] }
  /**
   * The phase changed. Entering 'inscription': every bolt, scorch and vine patch — and every spore still in flight
   * (docs/SPEC-pve-spore-flies.md: it never lands, no `dgStrike`) — is gone (no further message says so) and
   * the state's `inscription` is { words: the stage's inscription, done: 0 }.
   */
  | { t: 'dgPhase'; phase: DungeonPhase; phaseEndsAt: number }
  /** A wave starts. */
  | { t: 'dgWave'; wave: number; waveEndsAt: number }
  /** Every monster of a wave has left: how much HP was healed, and the HP after it. */
  | { t: 'dgWaveCleared'; wave: number; heal: number; hp: number }
  /**
   * A monster entered. `from`: the monster that summoned it (it comes out of the ground beside that one); absent for a wave's
   * own spawns. Its `stance` is absent and its `windup` null: a sporebloom or greathorn entering already in range roots or
   * telegraphs in the messages right after (docs/SPEC-pve-stage2.md, appendix).
   *
   * docs/SPEC-pve-full-view.md §4: sent the moment it enters, wherever that is (monsters enter just outside the camera's
   * frame); no message carries its id before this one.
   */
  | { t: 'dgSpawn'; monster: DungeonMonster; from?: number }
  /**
   * A monster's path changed (e.g. the wizard landed on another circle, its place changed, it stopped to summon or
   * walks on after one; a frost stack added or faded while it walks — the rest of the same path from where it is, at the
   * new `walkSpeed`; frozen or stunned while it walks — a one-point path; a control ran out — on its way again; another
   * monster stopped in its way — docs/SPEC-pve-avoid.md §1.3; docs/SPEC-pve-stage2.md: a sporebloom walks on after
   * uprooting, a greathorn's dash with its telegraph (`move.charge`, `at` still to come) or the dash withdrawn by a control —
   * a one-point path). Replaces `DungeonMonster.move`; the client glides the drawn position onto the new path over ~100 ms.
   */
  | { t: 'dgMove'; monsterId: number; move: MonsterMove }
  /** A name changed (`name` empty: that monster cannot be targeted any more). Only circles have a nextName. */
  | { t: 'dgRename'; on: 'circle' | 'monster'; id: number; name: string; nextName?: string; graceNames: GraceName[]; at: number }
  /**
   * A successful submit that is no shot; the fields mean what they mean in the match's `action`. `from` / `to` are circle ids:
   * shield: both are my circle, with `until` and `cdUntil`.
   * teleportBegin: with `startedAt` and the landing time `at`; teleport: landed, with `at`.
   * ult: one for every ultimate; `to` is the target circle (my own for a self-cast), or -1 when the target is a monster.
   */
  | {
      t: 'dgAction';
      kind: 'shield' | 'teleportBegin' | 'teleport' | 'ult';
      from: number;
      to: number;
      word: string;
      at?: number;
      startedAt?: number;
      until?: number;
      cdUntil?: number;
      /** kind 'ult': the rage after casting it (0). */
      rage?: number;
    }
  /** A bolt left the staff (ultimates too). */
  | { t: 'dgBolt'; bolt: DungeonBolt }
  /**
   * A bolt arrived (a thunder ultimate: the lightning struck). `hit`: it struck (`dmg`, the monster's HP after it `hp`);
   * `gone`: the target left before it arrived; `ground`: the target was a point — both with `dmg` and `hp` 0. (`x`, `y`)
   * is where it landed (`gone`: where the monster was when it left). `rage` is always the wizard's rage right now.
   * `shatter` (`hit` only): present only when this hit shattered the monster's ice — the extra damage
   * scaledDamage(FROST_THAW_SHATTER_DMG, attack), on top of `dmg` (`hp` is after both; it adds no frost stack). Whatever
   * the hit did to the monster's controls follows as `dgStatus`.
   */
  | {
      t: 'dgBoltResult';
      boltId: number;
      monsterId: number | null;
      result: 'hit' | 'gone' | 'ground';
      x: number;
      y: number;
      dmg: number;
      hp: number;
      rage: number;
      shatter?: number;
    }
  | { t: 'dgScorch'; scorch: DungeonScorch }
  /** A vine seed landed (right after its `dgBoltResult`) and grew a patch. None when one runs out: it is gone at `until`. */
  | { t: 'dgVine'; vine: DungeonVine }
  /**
   * A monster's frost stacks or controls changed (docs/SPEC-pve-staffs.md §1.2–§1.4): a frost stack added by a hit or
   * faded, frozen (third stack or frost ultimate), stunned (thunder ultimate), its ice shattered. The three fields are its
   * values after the change (they replace `DungeonMonster`'s). `cancelled`: the blow it was winding up that this control
   * cancelled (its `windup` is null from now; for `charge` the line goes
   * and a one-point `dgMove` follows; no `dgStrike` follows); absent: none (a charge whose dash has started is never
   * cancelled; docs/SPEC-pve-spore-flies.md: nor is a spore already cast — never `shot`). Not sent when a freeze or stun simply runs out (the client reads the times) nor for a monster that the same hit
   * fells (only `dgGone`). `at`: when it happened (server time).
   */
  | { t: 'dgStatus'; monsterId: number; frostStacks: number; frozenUntil: number; stunnedUntil: number; cancelled?: MonsterAttack; at: number }
  /**
   * A monster left (its HP reached 0): to a bolt (a shatter included), a scorch's burn or a vine's bite.
   * docs/SPEC-pve-spore-flies.md: a sporebloom's spore in flight flies on — its mark stays and its `dgStrike` still comes
   * at `landsAt`, carrying this id.
   */
  | { t: 'dgGone'; monsterId: number; cause: 'bolt' | 'scorch' | 'vine' }
  /**
   * A monster starts winding up. `melee`: it raises its arm at the edge of `circleId`.
   * `shot` (docs/SPEC-pve-stage2.md §1.1): a rooted sporebloom marks circle `circleId`, the spore lands at `landsAt`.
   * `charge` (§1.2): right after the dash's `dgMove` (`move.charge`), the greathorn lowers its head; `line` (present for
   * `charge` only) is drawn from it through circle `circleId`'s centre to the dash's end, the dash starts at
   * `line.dashAt` and passes that centre at `landsAt` (the `dgStrike`). Never while it is frozen or stunned; a control
   * cancels it (`dgStatus.cancelled`) — a charge only before `line.dashAt`, a `shot` never (docs/SPEC-pve-spore-flies.md:
   * the spore is on its own from this message on, whatever becomes of the bloom).
   * `summon` (docs/SPEC-pve-stump-summon.md): the stumpback stands still (a one-point `dgMove` first when it walked),
   * `circleId` -1; at `landsAt` its mosslings appear (`dgSpawn` with `from`, no `dgStrike`).
   * `from` is where the monster stands — always there for `shot` (the spore's flight is drawn from it).
   */
  | { t: 'dgWindup'; monsterId: number; attack: MonsterAttack; circleId: number; landsAt: number; line?: ChargeLine; from?: { x: number; y: number } }
  /**
   * The blow landed (`shot`: the spore fell on it; `charge`: the
   * dash passed its centre). `hit`: `dmg` taken; `blocked`: the shield blocked it (it broke; `shieldUntil` is when the
   * invulnerability ends); `missed`: the wizard was no longer on that circle. `hp` / `rage` are the wizard's after it. A
   * charge whose monster left before `landsAt` never lands: no `dgStrike`. docs/SPEC-pve-spore-flies.md: a `shot` always
   * lands — `monsterId` may name a sporebloom that has already left (`dgGone`) — unless the stage was cleared first
   * (`dgPhase` inscription).
   */
  | { t: 'dgStrike'; monsterId: number; attack: MonsterAttack; circleId: number; result: 'hit' | 'blocked' | 'missed'; dmg: number; hp: number; rage: number; shieldUntil?: number }
  /**
   * docs/SPEC-pve-stage2.md (appendix): a sporebloom's or greathorn's stance changed — `stance` replaces
   * `DungeonMonster.stance` (`rooted`, `uprooting`, `winded`); `at`: when (server time). A timed stance running out sends
   * nothing (`stanceAt` reads `until`); what the monster does next comes as its own message (`dgMove`, `dgWindup`, or
   * another `dgStance`).
   */
  | { t: 'dgStance'; monsterId: number; stance: DungeonStance; at: number }
  /** A miss (typo). In phase 'inscription': a wrong word — `rage` unchanged, not counted in `dgEnd.misses`. */
  | { t: 'dgMiss'; rage: number }
  /** Phase 'inscription': the current word was typed right; `done` words are typed now. The last one is followed by `dgPhase cleared` and `dgEnd`. */
  | { t: 'dgInscribe'; done: number }
  /**
   * A submit that neither worked nor counts as a miss: my own circle while the shield is on cooldown (the buffer is
   * kept), CAPS without full rage (followed by a `dgMiss` that takes no rage).
   */
  | { t: 'dgFeedback'; kind: 'shieldCd' | 'rageNotFull' }
  /**
   * The end (right after `dgPhase`). The result card's four numbers (M2 §3.3) come from these; nothing from the
   * inscription phase counts in any of them.
   * - `ms`: from the countdown's end to the last wave (the boss wave) cleared — the inscription is not included; failed:
   *   to HP 0. Shown as the time.
   * - `wave`: the latest wave started (from 0).
   * - `submits`: every judged submit (both `dgFeedback` kinds included; the ones ignored during the countdown or a
   *   teleport's cast are not). Accuracy = 1 − misses ÷ submits.
   * - `misses`: typos only (not the rage-not-full kind).
   * - `chars`: the letters of every submit that worked (a bolt, a teleport, a shield, an ultimate: its word's length;
   *   not misses, not `dgFeedback`). Kept (the run's row stores it); no longer the card's WPM.
   * - `wpm` (docs/SPEC-pve-card-wpm.md): the PvP results' `wpm` of the keys and submits of the same span as `ms`
   *   (`CardWpm`: letters over typing time, gaps over PAUSE_MS left out), one decimal; null: nothing to measure (no two
   *   keys within PAUSE_MS). Shown as WPM (null: 「—」).
   * - `dmgTaken`: the HP actually lost (after shields; not the `set` cheat). Shown as damage taken.
   *
   * docs/SPEC-pve-entrance.md (player path only): `result` 'abandoned' (this connection's `abandon`; no `dgPhase` before it)
   * or 'aborted' (the server's restart drain ran out of time; no `dgPhase` before it; shown as 「這場不計」) — `ms` then runs
   * to that moment (0 in the countdown). `award`: this run's reward and the account's XP / level / coins around it, present
   * on every player run's `dgEnd` once written (absent: a dev run, or nothing was written — no sink, a failed write).
   */
  | {
      t: 'dgEnd';
      result: DungeonResult;
      ms: number;
      wave: number;
      submits: number;
      misses: number;
      chars: number;
      wpm: number | null;
      dmgTaken: number;
      /**
       * docs/SPEC-pve-flawless.md §1, §3: present (true) when this run is a flawless clear — `result` 'cleared' and
       * `dmgTaken` 0 (`isFlawless`); absent otherwise (and from servers before it). Dev runs carry it too.
       */
      flawless?: true;
      award?: DungeonAward;
    };
// The order of the messages one submit produces: docs/SPEC-pve-m1-slice.md §3.3; the frost, thunder and vine staffs' and
// the controls': docs/SPEC-pve-staffs.md, appendix; the sporebloom's and the greathorn's: docs/SPEC-pve-stage2.md, appendix.

// ---------- docs/SPEC-pve-card-wpm.md: the result card's WPM ----------

/** What a judged submit during play did (the server's and the fake room's words for it; the inscription's never count). */
export type DungeonSubmitOutcome = 'shot' | 'teleport' | 'shield' | 'ult' | 'shieldCd' | 'rageNotFull' | 'miss';

/**
 * docs/SPEC-pve-card-wpm.md: `dgEnd.wpm` — a run's keys and submits read as a match's `input` / `submit` events and
 * measured by the PvP results' own accumulator (metrics `TypingSpeed`, the one `summarize` keeps per player). A worked
 * submit (bolt, teleport, shield, ultimate) is the match's `ok`; a typo `miss`; CAPS without full rage `rageNotFull`; my
 * own circle on cooldown `shieldCd` (the buffer stays, as in a match). Constant memory. Fed by the server's room, the
 * client's fake room (and through the room, the simulator) only while the run's clock runs (phase 'playing').
 */
export class CardWpm {
  private readonly speed = new TypingSpeed();

  /** The typing buffer changed at `cts` by `delta` letters (new − old length; > 0 letters added). Unchanged text is no call. */
  input(cts: number, delta: number): void {
    this.speed.input(cts, delta);
  }

  /** A judged submit at `cts`. */
  submit(cts: number, outcome: DungeonSubmitOutcome): void {
    this.speed.submit(cts, outcome === 'miss' || outcome === 'rageNotFull' || outcome === 'shieldCd' ? outcome : 'ok');
  }

  /** `dgEnd.wpm`. */
  get wpm(): number | null {
    return this.speed.wpm;
  }
}

// ---------- M2 §3.4 where a monster is ----------

/**
 * Where a monster following `move` is at server time `now`: the point `speed × (now − at) ÷ 1000` along `path` from
 * `path[0]`, clamped to the path (`now` before `at`: `path[0]`; past the end: the last point). A one-point path or speed 0
 * is standing still; zero-length segments are skipped. The ONE position function: the server decides with it, the client
 * draws with it. Throws on an empty path.
 */
export function moveAt(move: MonsterMove, now: number): { x: number; y: number } {
  const { path } = move;
  if (path.length === 0) throw new RangeError('moveAt: empty path');
  let left = now > move.at && move.speed > 0 ? (move.speed * (now - move.at)) / 1000 : 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (left < len) {
      const f = left / len;
      return { x: ax + (bx - ax) * f, y: ay + (by - ay) * f };
    }
    left -= len;
  }
  const [x, y] = path[path.length - 1]!;
  return { x, y };
}

/**
 * The server time from which `moveAt(move, ·)` no longer changes: when it reaches the last point. `at` for a one-point
 * path, a path of zero length, or speed 0 (it never leaves `path[0]`). Throws on an empty path.
 */
export function moveEnd(move: MonsterMove): number {
  const { path } = move;
  if (path.length === 0) throw new RangeError('moveEnd: empty path');
  let len = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    len += Math.hypot(bx - ax, by - ay);
  }
  return len > 0 && move.speed > 0 ? move.at + (len * 1000) / move.speed : move.at;
}

// ---------- docs/SPEC-pve-staffs.md: frost slow, vines awake ----------

/**
 * A monster's walking speed (world units per second) with `frostStacks` frost stacks: `def.speed` × (1 − stacks ×
 * DUNGEON.FROST_SLOW_PER_STACK), never below 0. Only walking: wind-ups, rests and telegraphs keep their times. The server
 * puts it into every `MonsterMove.speed` it sends (the client reads `move.speed`, never recomputes a route).
 */
export function walkSpeed(def: Pick<MonsterDef, 'speed'>, frostStacks: number): number {
  return Math.max(0, def.speed * (1 - frostStacks * DUNGEON.FROST_SLOW_PER_STACK));
}

/**
 * docs/SPEC-pve-staffs.md §1.5: the vine patches bite (and are drawn awake) at server time `now`. Asleep while a teleport
 * channels (`teleportTo` set: from the cast on) and while the shield is up (`now < shieldUntil`, the short invulnerability
 * after a block included); awake once the wizard has stood VINE_WAKE_MS since the later of the landing (`landedAt`) and
 * the shield's end (`shieldUntil`; after a block, the end of the short invulnerability — a broken shield ends there).
 * The ONE answer: the server bites with it, the client draws with it.
 */
export function vinesAwake(w: Pick<DungeonWizard, 'teleportTo' | 'landedAt' | 'shieldUntil'>, now: number): boolean {
  return w.teleportTo === null && now >= Math.max(w.landedAt, w.shieldUntil) + VINE_WAKE_MS;
}

// ---------- docs/SPEC-pve-stage2.md: range, the charge's line, stances ----------

/** A point in world units (the helpers below take any object with x, y). */
type At = { x: number; y: number };

/** Range comparisons allow this much (a route cut exactly at the range ends a hair beyond it in floating point). */
const RANGE_EPS = 1e-6;
/**
 * `cutAtRange` stops this far INSIDE the range, not on its very edge: a monster's position at the end of a route is
 * `moveAt` arithmetic, off by ~1e-6, so a point cut exactly on the edge could read as just outside — and a walker that is
 * "not yet in range" at the end of a route cut "at the range" walks a step of nothing, for ever (it froze a run).
 */
const RANGE_IN = 0.01;

/**
 * §1.1 / §1.2: point `p` (a monster's centre) is within `range` of `c` (a circle's centre): the distance at most `range`
 * (+ 1e-6). The sporebloom's range (`shot.range`) and the greathorn's trigger (`charge.trigger`) both use it. The ONE
 * answer: the server and the client's fake room both decide with it.
 */
export function inRange(p: At, c: At, range: number): boolean {
  return Math.hypot(p.x - c.x, p.y - c.y) <= range + RANGE_EPS;
}

/** §1.1, §5: the indices of `circles` within `range` of point `p` (`inRange`), in order — e.g. the circles a rooted bloom covers. */
export function circlesInRange(p: At, circles: readonly At[], range: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < circles.length; i++) if (inRange(p, circles[i]!, range)) out.push(i);
  return out;
}

/**
 * §1.1 / §1.2: route `path` cut at the first point within `range` of `c` — the part of it a sporebloom (range) or a
 * greathorn (trigger) walks before it stops. `path[0]` already within range: the one point `[path[0]]`; never within
 * range: the whole path (copied). The cut point lies RANGE_IN inside the range's edge, so `inRange` holds there and at
 * whatever `moveAt` makes of it. Throws on an empty path.
 */
export function cutAtRange(path: readonly (readonly [number, number])[], c: At, range: number): [number, number][] {
  if (path.length === 0) throw new RangeError('cutAtRange: empty path');
  const [x0, y0] = path[0]!;
  const out: [number, number][] = [[x0, y0]];
  if (inRange({ x: x0, y: y0 }, c, range)) return out;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const A = dx * dx + dy * dy;
    if (A > 0) {
      // |a + t·d − c| = range − RANGE_IN: the smaller root is where the segment enters the range (it may cross it and leave again)
      const fx = ax - c.x;
      const fy = ay - c.y;
      const B = fx * dx + fy * dy;
      const edge = Math.max(0, range - RANGE_IN);
      const C = fx * fx + fy * fy - edge * edge;
      const disc = B * B - A * C;
      if (disc >= 0) {
        const t = (-B - Math.sqrt(disc)) / A;
        if (t <= 1 && (-B + Math.sqrt(disc)) / A >= 0) {
          const k = Math.max(0, t);
          out.push([ax + dx * k, ay + dy * k]);
          return out;
        }
      }
    }
    out.push([bx, by]);
  }
  return out;
}

/**
 * §1.2 (appendix, decision 5): a greathorn's charge line. From `from` (where it stands) through `through` (the marked
 * circle's centre), `length` long — its end cut at the field's edge (the centre stays within 0..w, 0..h); then, if the end
 * lies in a circle (any of `circles`, the marked one included: centre nearer than DUNGEON.CIRCLE_R + `radius`) or
 * overlaps a body of `bodies` (the monsters standing still then: centre nearer than its r + `radius`), it slides along the
 * line to the nearest free point — forwards up to the field's edge first, else backwards, but never back past the marked
 * circle (it always goes through). No free point with the bodies: the same with the circles alone (bodies are soft, as in
 * docs/SPEC-pve-avoid.md §1.2). Still none (no stage has that): the cut end. `from` on `through` (never: no monster
 * enters a circle): a line of length 0. The ONE answer: the server and the client's fake room both draw it with this.
 */
export function chargeLine(
  from: At,
  through: At,
  length: number,
  radius: number,
  field: { w: number; h: number },
  circles: readonly At[],
  bodies: readonly { x: number; y: number; r: number }[] = [],
): { from: [number, number]; to: [number, number] } {
  const d0 = Math.hypot(through.x - from.x, through.y - from.y);
  if (d0 === 0) return { from: [from.x, from.y], to: [from.x, from.y] };
  const ux = (through.x - from.x) / d0;
  const uy = (through.y - from.y) / d0;
  const reach = (p: number, u: number, max: number) => (u > 0 ? (max - p) / u : u < 0 ? -p / u : Infinity);
  const edge = Math.max(0, Math.min(reach(from.x, ux, field.w), reach(from.y, uy, field.h)));
  const end = Math.min(length, edge);
  // past the marked circle (its centre is d0 along the line)
  const least = d0 + DUNGEON.CIRCLE_R + radius;
  /** The stretches of the line (in distance along it) where the body's centre would be inside disc (x, y, r). */
  const spans = (discs: readonly { x: number; y: number; r: number }[]) => {
    const out: [number, number][] = [];
    for (const d of discs) {
      const fx = from.x - d.x;
      const fy = from.y - d.y;
      const B = fx * ux + fy * uy;
      const disc = B * B - (fx * fx + fy * fy - d.r * d.r);
      if (disc <= 0) continue;
      const q = Math.sqrt(disc);
      out.push([-B - q, -B + q]);
    }
    return out;
  };
  const pick = (blocked: [number, number][]): number | null => {
    const free = (t: number) => blocked.every(([lo, hi]) => t <= lo + RANGE_EPS || t >= hi - RANGE_EPS);
    if (free(end)) return end;
    const ahead = blocked.map(([, hi]) => hi).filter((t) => t > end && t <= edge).sort((a, b) => a - b);
    for (const t of ahead) if (free(t)) return t;
    if (least >= end) return null;
    const back = [least, ...blocked.map(([lo]) => lo).filter((t) => t < end && t > least)].sort((a, b) => b - a);
    for (const t of back) if (free(t)) return t;
    return null;
  };
  const rings = spans(circles.map((c) => ({ x: c.x, y: c.y, r: DUNGEON.CIRCLE_R + radius })));
  const t = pick([...rings, ...spans(bodies.map((b) => ({ x: b.x, y: b.y, r: b.r + radius })))]) ?? pick(rings) ?? end;
  return { from: [from.x, from.y], to: [from.x + ux * t, from.y + uy * t] };
}

/**
 * §1.2 (appendix, decision 4): when a dash starting at `dashAt` from `from` at `speed` passes `through` (the marked
 * circle's centre, on its line) — the charge's `windup.landsAt` and the moment of its `dgStrike`.
 */
export function chargeStrikeAt(from: At, through: At, dashAt: number, speed: number): number {
  return dashAt + (Math.hypot(through.x - from.x, through.y - from.y) * 1000) / speed;
}

/**
 * The stance in effect at server time `now`: `rooted` until replaced, a timed one (`uprooting`, `winded`) while
 * `now < until`; null otherwise (none, or over). The server leaves an over one out of `DungeonMonster.stance`; the client
 * reads it with this.
 */
export function stanceAt(stance: DungeonStance | null | undefined, now: number): MonsterStance | null {
  if (!stance) return null;
  return stance.until === 0 || now < stance.until ? stance.kind : null;
}

// ---------- docs/SPEC-pve-entrance.md: the player path ----------

/**
 * How a run ended (`dgEnd.result`; the `dungeon_runs.result` column holds the same words): 通關 'cleared', 失敗 'failed'
 * (HP 0), 放棄 'abandoned' (the `abandon` message, or no connection for DUNGEON.OFFLINE_ABANDON_MS), 中止 'aborted' (the
 * restart drain ran out of time). A dev run only ever ends 'cleared' or 'failed'.
 */
export type DungeonResult = 'cleared' | 'failed' | 'abandoned' | 'aborted';

/** `dgWelcome.run`: present on the player path only — its absence is how a client tells a dev run. */
export interface DungeonRunInfo {
  /** false: a new run (an accepted `enter`); true: taken back to a run already under way. */
  resumed: boolean;
}

/** §1.6: one stage's reward numbers (starting values). */
export interface StageReward {
  /** A repeat clear's XP; split into waves × per-wave XP + the clear bonus by `xpSplit`. */
  repeatXp: number;
  repeatCoins: number;
  /** The stage's first clear on an account: these instead of the repeat clear's (not on top of them). */
  firstXp: number;
  firstCoins: number;
}

/**
 * §1.6, keyed by stage id: adding a stage is one row (the `Record` makes it one). Every stage's first clear: 300 / 100.
 */
export const DUNGEON_REWARDS: Record<StageId, StageReward> = {
  'woods-1': { repeatXp: 60, repeatCoins: 8, firstXp: 300, firstCoins: 100 },
  // docs/SPEC-pve-stage2.md §4 (its six waves are five since the owner's play-test, bfc6271): 5 waves → 10 a wave + a clear bonus of 25
  'woods-2': { repeatXp: 75, repeatCoins: 12, firstXp: 300, firstCoins: 100 },
  // docs/SPEC-pve-stage3.md §6: 5 waves → 12 a wave + a clear bonus of 30
  'woods-3': { repeatXp: 90, repeatCoins: 16, firstXp: 300, firstCoins: 100 },
};

/**
 * docs/SPEC-pve-flawless.md §2: the flawless clear's rewards (no XP). `firstCoins`: a stage's first flawless clear on an
 * account, once, in that run's coins (the same ledger row); later flawless clears of it only count. `frames`: a chapter's
 * avatar frame (shared frames.ts AVATAR_FRAMES), granted by the run that makes every stage of that chapter (every node with
 * stage data, as the chapter is now) flawless — kept for ever once granted.
 */
export const DUNGEON_FLAWLESS: { firstCoins: number; frames: Partial<Record<keyof typeof CHAPTERS, string>> } = {
  firstCoins: 50,
  frames: { woods: 'frame_woods' },
};

/** docs/SPEC-pve-flawless.md §1: a flawless clear — the run was cleared and lost no HP (`dgEnd.dmgTaken`: after shields, not the `set` cheat). */
export function isFlawless(result: DungeonResult, dmgTaken: number): boolean {
  return result === 'cleared' && dmgTaken === 0;
}

/**
 * docs/SPEC-pve-flawless.md §2: the frame stage `stage`'s chapter grants (DUNGEON_FLAWLESS.frames) when every stage of that
 * chapter (its nodes with stage data) is in `flawless` (the account's flawless stages, this run's included); null: not all
 * of them yet, the stage in no chapter, or the chapter has no frame.
 */
export function flawlessFrame(
  stage: string,
  flawless: Iterable<string>,
  chapters: ChapterTable = CHAPTERS,
  frames: Readonly<Record<string, string | undefined>> = DUNGEON_FLAWLESS.frames,
): string | null {
  const id = chapterOf(stage, chapters);
  const frame = id === null ? undefined : frames[id];
  if (id === null || !frame) return null;
  const done = new Set(flawless);
  const stages = chapters[id]!.nodes.flatMap((n) => (n.stage === null ? [] : [n.stage]));
  return stages.length > 0 && stages.every((s) => done.has(s)) ? frame : null;
}

/** docs/SPEC-pve-flawless.md §4: how many of chapter `chapter`'s stages (nodes with stage data) are in `flawless`, of how many. */
export function chapterFlawless(chapter: string, flawless: Iterable<string>, chapters: ChapterTable = CHAPTERS): { done: number; total: number } {
  const done = new Set(flawless);
  const stages = (chapters[chapter]?.nodes ?? []).flatMap((n) => (n.stage === null ? [] : [n.stage]));
  return { done: stages.filter((s) => done.has(s)).length, total: stages.length };
}

/**
 * §1.6: per-wave XP = ⌊⅔ × repeatXp ÷ waves⌋ (integer arithmetic), the clear bonus = repeatXp − waves × per-wave.
 * woods-1 (60, 5 waves): 8 and 20; woods-2 (75, 5 waves): 10 and 25; woods-3 (90, 5 waves): 12 and 30. `waves` < 1: per-wave 0, all of it the bonus.
 */
export function xpSplit(repeatXp: number, waves: number): { perWave: number; clear: number } {
  const n = Math.floor(waves);
  const perWave = n >= 1 ? Math.floor((2 * repeatXp) / (3 * n)) : 0;
  return { perWave, clear: repeatXp - perWave * Math.max(0, n) };
}

/** A run's XP and how it is made up; `total` = waves + clear + firstClear. */
export interface DungeonXp {
  /** This stage's per-wave XP (`xpSplit`), shown even when it pays nothing. */
  perWave: number;
  /** Waves cleared × perWave (a repeat clear: every wave; a failure: the waves cleared before HP 0). */
  waves: number;
  /** A repeat clear's bonus (repeatXp − waves); 0 otherwise. */
  clear: number;
  /** The first clear's XP (StageReward.firstXp), which replaces the two above (they are 0 then); 0 otherwise. */
  firstClear: number;
  total: number;
}

/** A run's coins; `total` = clear + firstClear (a failure, give-up or abort: 0). */
export interface DungeonCoins {
  /** A repeat clear's coins. */
  clear: number;
  /** The first clear's coins (instead of `clear`, which is 0 then). */
  firstClear: number;
  total: number;
}

/** What `dungeonReward` works out (pure; no account numbers). */
export interface DungeonRewardParts {
  /** Waves cleared in the run, 0..waves (a clear: all of them). */
  wavesCleared: number;
  /** This clear is the stage's first on the account (result 'cleared' and not cleared before). */
  firstClear: boolean;
  xp: DungeonXp;
  coins: DungeonCoins;
}

/**
 * §1.6 for any reward row and wave count (the server's tests use made-up stages): cleared → the first clear's numbers
 * when `clearedBefore` is false, else the repeat clear's (every wave × per-wave + the bonus); failed → ⌊wavesCleared⌋
 * (clamped to 0..waves) × per-wave XP, 0 coins; abandoned / aborted → 0. The server pays exactly this; the client only
 * shows what the server sent (`dgEnd.award`), never calls it for a run.
 */
export function dungeonRewardFor(
  row: StageReward,
  waves: number,
  run: { result: DungeonResult; wavesCleared: number; clearedBefore: boolean },
): DungeonRewardParts {
  const n = Math.max(0, Math.floor(waves));
  const { perWave, clear } = xpSplit(row.repeatXp, n);
  const done = run.result === 'cleared' ? n : Math.min(n, Math.max(0, Number.isFinite(run.wavesCleared) ? Math.floor(run.wavesCleared) : 0));
  const none = { perWave, waves: 0, clear: 0, firstClear: 0, total: 0 };
  const noCoins = { clear: 0, firstClear: 0, total: 0 };
  if (run.result === 'cleared' && !run.clearedBefore) {
    return {
      wavesCleared: done,
      firstClear: true,
      xp: { ...none, firstClear: row.firstXp, total: row.firstXp },
      coins: { ...noCoins, firstClear: row.firstCoins, total: row.firstCoins },
    };
  }
  if (run.result === 'cleared') {
    const w = perWave * n;
    return {
      wavesCleared: done,
      firstClear: false,
      xp: { ...none, waves: w, clear, total: w + clear },
      coins: { ...noCoins, clear: row.repeatCoins, total: row.repeatCoins },
    };
  }
  if (run.result === 'failed') return { wavesCleared: done, firstClear: false, xp: { ...none, waves: perWave * done, total: perWave * done }, coins: noCoins };
  return { wavesCleared: done, firstClear: false, xp: none, coins: noCoins };
}

/** `dungeonRewardFor` with stage `stage`'s row (DUNGEON_REWARDS) and wave count (STAGES). */
export function dungeonReward(stage: StageId, run: { result: DungeonResult; wavesCleared: number; clearedBefore: boolean }): DungeonRewardParts {
  return dungeonRewardFor(DUNGEON_REWARDS[stage], STAGES[stage].waves.length, run);
}

/**
 * `dgEnd.award`: the run's reward (`dungeonReward`) and the account around it — the same before / gain / after fields as a
 * match's `PlayerAward` (xpGain = xp.total, coinGain = coins.total; a level-up is levelAfter > levelBefore).
 */
export interface DungeonAward
  extends DungeonRewardParts,
    Pick<PlayerAward, 'xpBefore' | 'xpGain' | 'xpAfter' | 'levelBefore' | 'levelAfter' | 'coinsBefore' | 'coinGain' | 'coinsAfter'> {
  /**
   * docs/SPEC-pve-grimoire.md §4: the account's grimoire after this run's words were written (the GrimoireCount fields), and
   * what this run did to it — `fresh` words (of the book) it had never held before, `gained` proficiency (a word already
   * full gains none), `filled` words that reached GRIMOIRE_FULL in this run. Absent: nothing was recorded.
   */
  grimoire?: GrimoireCount & { fresh: number; gained: number; filled: number };
  /**
   * docs/SPEC-pve-flawless.md §3: this run is the stage's first flawless clear on the account (absent: it is not — no
   * flawless clear, or not the first).
   */
  firstFlawless?: true;
  /**
   * §2, §3: the coins this run got for being flawless (DUNGEON_FLAWLESS.firstCoins on the first, else absent). Already in
   * `coinGain` / `coinsAfter` (one ledger row), not in `coins` (the stage's own reward parts).
   */
  flawlessCoins?: number;
  /** §2, §3: the avatar frame this run granted (every stage of the chapter flawless now); absent: none. */
  frame?: string;
}

/**
 * §1.4: one node of the chapter map. `stage` null: no stage data yet (drawn under fog, never open). `ring`: the six outer
 * nodes, then the one in the centre.
 */
export interface ChapterNode {
  stage: StageId | null;
  ring: 'outer' | 'centre';
}

/** §1.4: a chapter — its nodes in unlock order. Where each node sits on the map is the client's (layout), not part of this. */
export interface ChapterDef {
  nodes: readonly ChapterNode[];
}

/**
 * §1.4: the chapters, in the world's order (the order of the keys). Chapter 1 is open from the start; chapter N+1 opens
 * once the LAST node of chapter N (its centre) is cleared (`chapterOpen`). Inside a chapter: node 1 is open from the
 * start, clearing node N opens node N+1 (`chapterNodeState`).
 *
 * woods = 低語森林 (docs/SPEC-pve-ground-rules.md §1.3): the outer ring once round (node 1 first), then the centre.
 */
export const CHAPTERS = {
  woods: {
    nodes: [
      { stage: 'woods-1', ring: 'outer' },
      { stage: 'woods-2', ring: 'outer' },
      { stage: 'woods-3', ring: 'outer' },
      { stage: null, ring: 'outer' },
      { stage: null, ring: 'outer' },
      { stage: null, ring: 'outer' },
      { stage: null, ring: 'centre' },
    ],
  },
} as const satisfies Record<string, ChapterDef>;

export type ChapterId = keyof typeof CHAPTERS;

/** The chapters in the world's order. */
export const CHAPTER_IDS = Object.keys(CHAPTERS) as ChapterId[];

/** What the chapter functions read of a chapter table (tests pass made-up ones; the default is CHAPTERS). */
export type ChapterTable = Readonly<Record<string, { nodes: readonly { stage: string | null }[] }>>;

/**
 * §1.4: how node `index` of `nodes` (one chapter's) shows, given the stage ids this account has cleared — 'cleared' (lit),
 * 'open' (has stage data and is the first node or the node before it is cleared; it stirs, inviting a click), 'fog'
 * (anything else, an index out of range included). Whether the chapter itself is open is `chapterOpen`'s.
 */
export function chapterNodeState(index: number, cleared: Iterable<string>, nodes: readonly { stage: string | null }[]): 'cleared' | 'open' | 'fog' {
  const done = new Set(cleared);
  const node = nodes[index];
  if (!node || node.stage === null) return 'fog';
  if (done.has(node.stage)) return 'cleared';
  if (index === 0) return 'open';
  const prev = nodes[index - 1]!.stage;
  return prev !== null && done.has(prev) ? 'open' : 'fog';
}

/** §1.4: the chapter (a key of `chapters`) that has stage `stage` as a node; null: none. */
export function chapterOf(stage: string, chapters: ChapterTable = CHAPTERS): string | null {
  for (const [id, c] of Object.entries(chapters)) if (c.nodes.some((n) => n.stage === stage)) return id;
  return null;
}

/**
 * §1.4: chapter `chapter` can be opened — the first one always; any other once the last node of the chapter before it is
 * cleared (a last node with no stage data yet: never). An unknown id: false.
 */
export function chapterOpen(chapter: string, cleared: Iterable<string>, chapters: ChapterTable = CHAPTERS): boolean {
  const ids = Object.keys(chapters);
  const i = ids.indexOf(chapter);
  if (i < 0) return false;
  if (i === 0) return true;
  const last = chapters[ids[i - 1]!]!.nodes.at(-1)?.stage ?? null;
  return last !== null && new Set(cleared).has(last);
}

/**
 * §1.4, §1.8: stage `stage` may be entered (a cleared one stays open for ever): it is a node of an open chapter and its
 * state is not 'fog'. Any other id — unknown, or no node — is false. The server's `enter` check; the map and 備戰室 show
 * the same.
 */
export function stageOpen(stage: string, cleared: Iterable<string>, chapters: ChapterTable = CHAPTERS): boolean {
  const id = chapterOf(stage, chapters);
  if (id === null) return false;
  const done = new Set(cleared);
  const nodes = chapters[id]!.nodes;
  return chapterOpen(id, done, chapters) && chapterNodeState(nodes.findIndex((n) => n.stage === stage), done, nodes) !== 'fog';
}

/** `/api/me`'s `dungeon.stages[id]`: this account's record of one stage. */
export interface DungeonStageProgress {
  /** ISO time of the first clear; null: never cleared (then `clears` 0 and `bestMs` null). */
  clearedAt: string | null;
  clears: number;
  /** The fastest clear's `dgEnd.ms`; null: never cleared. */
  bestMs: number | null;
}

/**
 * `/api/me`'s `dungeon` (docs/SPEC-pve-entrance.md §1.2): present only when the server has DUNGEON_OPEN=1, for every
 * account (docs/SPEC-no-newcomer-gates.md §1.4); absent otherwise (then the lobby has no 副本 card).
 */
export interface MeDungeon {
  /** Every stage that has data (every StageId), cleared or not. */
  stages: Record<StageId, DungeonStageProgress>;
  /** The stage of this account's live run (it can go back to it); null: none. */
  live: StageId | null;
  /** docs/SPEC-pve-grimoire.md §4: the map's 魔導書 key — how far this account's book is filled. */
  grimoire: GrimoireCount;
  /**
   * docs/SPEC-pve-flawless.md §3: the stage ids this account has cleared flawless (`dungeon_progress.flawless_at` set), in
   * id order. Optional: a server before it sends none (read as []).
   */
  flawless?: StageId[];
}

/**
 * docs/SPEC-pve-grimoire.md §2: the grimoire holds the words a dungeon can name a monster or a circle with — the standard
 * list's words of these lengths (the widest span of every monster's `nameLen` and every stage's `circleNameLen`).
 */
export const GRIMOIRE_LEN: readonly [number, number] = (() => {
  const spans = [...Object.values(MONSTERS).map((m) => m.nameLen), ...Object.values(STAGES).map((s) => s.circleNameLen)];
  return [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))] as const;
})();

/** §2: `word` (lower case) is of a length the book holds. Whether it is in the book also needs the word list (`grimoireWords`). */
export function inGrimoire(word: string): boolean {
  return word.length >= GRIMOIRE_LEN[0] && word.length <= GRIMOIRE_LEN[1];
}

/** §2: the whole book — the words of `words` (the list the dungeon names from) the grimoire holds, in the list's order. */
export function grimoireWords(words: readonly string[]): string[] {
  return words.filter(inGrimoire);
}

/** §1: the submits that count once for their word — a bolt, a teleport, a shield, an ultimate (never the inscription's). */
export const GRIMOIRE_OUTCOMES: readonly DungeonSubmitOutcome[] = ['shot', 'teleport', 'shield', 'ult'];

/** §1: a judged submit of this outcome adds one to its word (lower case) in the account's grimoire. */
export function countsInGrimoire(outcome: DungeonSubmitOutcome): boolean {
  return GRIMOIRE_OUTCOMES.includes(outcome);
}

/** §3: a word typed right this many times is full (練滿); further right submits still count in the database, not here. */
export const GRIMOIRE_FULL = 10;

/** §3: a word's proficiency (熟練度) from how many times it was typed right — the count, at most GRIMOIRE_FULL. */
export function proficiency(count: number): number {
  return Math.max(0, Math.min(count, GRIMOIRE_FULL));
}

/** §3: the most proficiency `words` words can hold (a whole book, or one letter of it). */
export function grimoireMax(words: number): number {
  return words * GRIMOIRE_FULL;
}

/** §3: `points` of `max` as a whole percent, rounded DOWN (100 only when full; 0 for an empty `max`). */
export function grimoirePercent(points: number, max: number): number {
  return max > 0 ? Math.floor((points * 100) / max) : 0;
}

/**
 * §3: how far an account's book is filled, over the words the book holds now — `known` of its `total` words typed right
 * at least once, `points` the proficiency of all of them together (of `grimoireMax(total)`), `full` words at GRIMOIRE_FULL.
 */
export interface GrimoireCount {
  known: number;
  total: number;
  points: number;
  full: number;
}

/**
 * §4, `GET /api/me/grimoire`: the account's book. `words`: how many times each word was typed right (only words the book
 * holds now; a word never typed is absent; the page shows `proficiency` of it, never the count). `totals`: how many words
 * the whole book has under each first letter ('a'–'z'; a letter with none is absent).
 */
export interface GrimoireBook {
  words: Record<string, number>;
  totals: Record<string, number>;
}

/**
 * docs/SPEC-pve-staffs.md §1.4–§1.5 (appendix, decision 3): the order in which an ultimate aimed "nearest to" point `c`
 * picks monsters — first those whose name is not put away (`name` not empty), near to far (centre to `c`), then those
 * whose name is put away, near to far; equal distances: the smaller id. The thunder ultimate typed at a circle marks the
 * first; the vine ultimate throws its seeds down the list. `see` gives each item's id, name and position now. The ONE
 * answer: the server and the client's fake room both pick with it.
 */
export function nearestFirst<T>(items: readonly T[], see: (t: T) => { id: number; name: string; x: number; y: number }, c: { x: number; y: number }): T[] {
  return items
    .map((t) => {
      const v = see(t);
      return { t, id: v.id, put: v.name ? 0 : 1, d: Math.hypot(v.x - c.x, v.y - c.y) };
    })
    .sort((a, b) => a.put - b.put || a.d - b.d || a.id - b.id)
    .map((e) => e.t);
}

// ---------- docs/SPEC-pve-vision.md §2–§3, docs/SPEC-pve-full-view.md, docs/SPEC-pve-view-35.md §1: the camera's frame, where monsters enter ----------

/**
 * The camera (world units but TILT; docs/SPEC-pve-full-view.md §2, §3 — no light and no fog: everything in the frame is
 * seen). TILT: the ground's slant (screen y = world y × TILT; sin 35°, the one camera angle of docs/ART-STYLE.md §7: docs/SPEC-pve-view-35.md §1). MARGIN: how much ground the frame shows
 * beyond the circles' box on every side at the least (the frame is 16:9: at this tilt the width binds on woods-1 and
 * woods-3 — scales 0.8081 and 0.7143 — and the depth on woods-2, 0.8676; the other way shows more than MARGIN). TOP_BAND / NEAR_PAD: room kept above the far edge (tall monsters, names) and
 * under the near edge. SPAWN_OUT: monsters enter this far (plus their radius) outside the frame. SPAWN_SPREAD: a side's
 * spawn line runs this far past the circles' box at either end.
 */
export const DUNGEON_VIEW = { TILT: 0.574, MARGIN: 520, TOP_BAND: 80, NEAR_PAD: 16, SPAWN_OUT: 40, SPAWN_SPREAD: 400 } as const;

type Pt2 = { x: number; y: number };

/** The box round the circles' centres. */
function circleBox(circles: readonly Pt2[]): { x0: number; x1: number; y0: number; y1: number } {
  const xs = circles.map((c) => c.x);
  const ys = circles.map((c) => c.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/**
 * The camera for these circles, in the WORLD_W × WORLD_H frame: `scale` (frame units per world unit), the point the frame
 * is centred on (`cx`, `cy`: the middle of the circles' box; `oy`: the frame y it is drawn at), and the world the frame
 * shows (`x0`..`x1`, `y0`..`y1`). `frameProject` is the mapping.
 */
export interface DungeonFrame {
  scale: number;
  cx: number;
  cy: number;
  oy: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export function dungeonFrame(circles: readonly Pt2[]): DungeonFrame {
  const { TILT, MARGIN, TOP_BAND, NEAR_PAD } = DUNGEON_VIEW;
  const box = circleBox(circles);
  const needW = box.x1 - box.x0 + 2 * MARGIN;
  const needD = box.y1 - box.y0 + 2 * MARGIN;
  const scale = Math.min(WORLD_W / needW, WORLD_H / (needD * TILT + TOP_BAND + NEAR_PAD));
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const oy = WORLD_H / 2 + ((TOP_BAND - NEAR_PAD) / 2) * scale;
  return {
    scale,
    cx,
    cy,
    oy,
    x0: cx - WORLD_W / 2 / scale,
    x1: cx + WORLD_W / 2 / scale,
    y0: cy - oy / (TILT * scale),
    y1: cy + (WORLD_H - oy) / (TILT * scale),
  };
}

/** Where a ground point is drawn in the WORLD_W × WORLD_H frame. */
export function frameProject(f: DungeonFrame, x: number, y: number): Pt2 {
  return { x: WORLD_W / 2 + (x - f.cx) * f.scale, y: f.oy + (y - f.cy) * DUNGEON_VIEW.TILT * f.scale };
}

/** docs/SPEC-pve-full-view.md §6: ground point `p` is inside the world the frame shows (its edges included). */
export function inFrame(f: DungeonFrame, p: Pt2): boolean {
  return p.x >= f.x0 && p.x <= f.x1 && p.y >= f.y0 && p.y <= f.y1;
}

/**
 * The line a monster of body `radius` enters on from `side` — SPAWN_OUT + radius outside the frame's edge on that side,
 * running from SPAWN_SPREAD before the circles' box to SPAWN_SPREAD after it (its two ends, in the order top → bottom or
 * left → right).
 */
export function spawnEdge(circles: readonly Pt2[], side: Side, radius: number): [Pt2, Pt2] {
  const f = dungeonFrame(circles);
  const box = circleBox(circles);
  const out = DUNGEON_VIEW.SPAWN_OUT + radius;
  const spread = DUNGEON_VIEW.SPAWN_SPREAD;
  if (side === 'left' || side === 'right') {
    const x = side === 'left' ? f.x0 - out : f.x1 + out;
    return [{ x, y: box.y0 - spread }, { x, y: box.y1 + spread }];
  }
  const y = side === 'top' ? f.y0 - out : f.y1 + out;
  return [{ x: box.x0 - spread, y }, { x: box.x1 + spread, y }];
}

/** `stage`'s ground holds the camera's frame and every side's spawn line for the largest body (a test asserts it of every stage). */
export function fieldHoldsFrame(stage: StageDef): boolean {
  const radius = Math.max(...Object.values(MONSTERS).map((m) => m.radius));
  const f = dungeonFrame(stage.circles);
  if (f.x0 < 0 || f.y0 < 0 || f.x1 > stage.field.w || f.y1 > stage.field.h) return false;
  return (['top', 'right', 'bottom', 'left'] as const).every((side) =>
    spawnEdge(stage.circles, side, radius).every(
      (p) => p.x - radius >= 0 && p.x + radius <= stage.field.w && p.y - radius >= 0 && p.y + radius <= stage.field.h,
    ),
  );
}
