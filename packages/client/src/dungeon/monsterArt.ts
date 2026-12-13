/**
 * docs/SPEC-pve-monster-art.md: the monsters' painted pose sheets on the dungeon's stage — which pose a monster shows for
 * what it is doing (§3), how big a sheet is drawn and where its head, its plates and its contact shadow are (§2), and the
 * small motions the scene gives it (§4: every one a move, a scale, a turn, an alpha or a tint of sprites drawn once —
 * nothing here paints). Pure (no Pixi, no DOM): the scene (scene/dungeon/DungeonScene.ts) only applies these numbers.
 *
 * Units: a monster's own (inside its view, which the scene draws ACTOR_K big); times in ms.
 */
import { MONSTERS, type MonsterKind, type MonsterStance } from '@typewizard/shared';
import { MONSTER_SHEETS, type MonsterSheet } from './monsterSheets.js';

export type PoseIndex = 0 | 1 | 2 | 3;

/**
 * §2: a kind's width on the stage — its placeholder picture's (what was drawn before the sheets: the mossling's blob 2 r
 * across; the stumpback's stump and the roots at its foot, 2 r + 16; the sporebloom's leaves, 48; the greathorn from tail
 * to antler tips, 122). Pose 0 of its sheet is drawn this wide (scripts/build-dungeon-monsters.py WIDTH: the same numbers).
 */
export const WIDTH: Record<MonsterKind, number> = {
  mossling: 2 * MONSTERS.mossling.radius,
  stump: 2 * MONSTERS.stump.radius + 16,
  bloom: 48,
  stag: 122,
};

/** §3: the hit pose lasts this long after a bolt hits; the sporebloom's cast pose this long after its spore leaves. */
export const HIT_POSE_MS = 200;
export const CAST_POSE_MS = 500;
/** §4: the lunge when a blow lands, the flinch and the white flash of a hit, the fall of a felled monster. */
export const LUNGE_MS = 200;
export const LUNGE_REACH = 14;
export const RECOIL_MS = 150;
export const RECOIL_REACH = 5;
export const FLASH_MS = 120;
export const FALL_MS = 350;

/** What a monster is doing, as the scene reads it off the model (dungeon/model.ts) each frame. */
export interface PoseState {
  /** On its way (`now < moveEnd(move)`), a dash included. */
  walking: boolean;
  frozen: boolean;
  stunned: boolean;
  /** The wind-up under way (not held, not landed yet): a melee blow, a summon; null for none (a spore or a charge is not one here). */
  windup: 'melee' | 'summon' | null;
  /** shared `stanceAt`. */
  stance: MonsterStance | null;
  /** A greathorn's line is on the ground and it has not left yet / it is dashing along it. */
  telegraphing: boolean;
  dashing: boolean;
  /** ms since its spore left (the `shot` wind-up), or null. */
  castMs: number | null;
  /** ms since a bolt last hit it, or null. */
  hitMs: number | null;
  /** Its blow just landed: the lunge is under way (the wind-up's pose is kept through it). */
  lunging: boolean;
}

export const RESTING: PoseState = { walking: false, frozen: false, stunned: false, windup: null, stance: null, telegraphing: false, dashing: false, castMs: null, hitMs: null, lunging: false };

/**
 * §3, the table: the pose (its cell in the sheet) for a kind in a state. A fresh hit comes first on the kinds that have a
 * hit pose (the others keep theirs); frozen or stunned it stands (the sporebloom rooted if it is, the greathorn hanging its
 * head if stunned — or winded: its stance goes on under the ice); then what it is doing; then walking; else standing.
 */
export function poseFor(kind: MonsterKind, s: PoseState): PoseIndex {
  const hit = s.hitMs !== null && s.hitMs < HIT_POSE_MS;
  const held = s.frozen || s.stunned;
  switch (kind) {
    case 'mossling':
      if (hit) return 3;
      if (held) return 0;
      if (s.windup === 'melee' || s.lunging) return 2;
      return s.walking ? 1 : 0;
    case 'stump':
      if (held) return 0;
      if (s.windup === 'summon') return 3;
      if (s.windup === 'melee' || s.lunging) return 2;
      return s.walking ? 1 : 0;
    case 'bloom':
      if (hit) return 3;
      if (held) return s.stance === 'rooted' ? 1 : 0;
      if (s.castMs !== null && s.castMs < CAST_POSE_MS) return 2;
      if (s.stance === 'rooted') return 1;
      return 0;
    case 'stag':
      if (s.stunned || s.stance === 'winded') return 3;
      if (s.frozen) return 0;
      if (s.dashing) return 2;
      if (s.telegraphing) return 1;
      return 0;
  }
}

/**
 * §1: while a kind's sheet is not in, its placeholder is drawn — which of the placeholder's own pictures stands for a pose
 * (the sporebloom: 0 closed, 1 opened up; the greathorn: 0 head up, 1 head lowered, 2 winded; the others have one).
 */
export function placeholderPose(kind: MonsterKind, pose: PoseIndex): number {
  if (kind === 'bloom') return pose === 2 ? 1 : 0;
  if (kind === 'stag') return pose === 3 ? 2 : pose === 0 ? 0 : 1;
  return 0;
}

/** The pose a kind stands in (the height its plates never go under). */
export const STAND: Record<MonsterKind, PoseIndex> = { mossling: 0, stump: 0, bloom: 0, stag: 0 };

/** Units per px of a kind's sheet: pose 0's opaque width (`ref` px) is drawn `WIDTH[kind]` wide. */
export function sheetScale(kind: MonsterKind, sheet: MonsterSheet = MONSTER_SHEETS[kind]): number {
  return WIDTH[kind] / sheet.ref;
}

/** §2: how wide pose 0 of the sheet is on the stage — the placeholder's width. */
export function drawnWidth(kind: MonsterKind, sheet: MonsterSheet = MONSTER_SHEETS[kind]): number {
  return sheet.ref * sheetScale(kind, sheet);
}

/** A pose's height over its feet (its opaque pixels' top). */
export function poseHeight(kind: MonsterKind, pose: PoseIndex, sheet: MonsterSheet = MONSTER_SHEETS[kind]): number {
  return sheet.tops[pose] * sheetScale(kind, sheet);
}

/** The height it stands at (bolts aim at half of it; the ice block is this tall). */
export function standHeight(kind: MonsterKind, sheet: MonsterSheet = MONSTER_SHEETS[kind]): number {
  return poseHeight(kind, STAND[kind], sheet);
}

/**
 * §2: how high over the feet the HP bar and the name start in a pose — the top of that pose's picture, never lower than
 * the standing pose's (a head hung low or a wilted flower does not pull the name down onto the body; a taller pose — the
 * mossling reared up, the stumpback's raised arms — pushes it up, so it never covers the head).
 */
export function plateHeight(kind: MonsterKind, pose: PoseIndex, sheet: MonsterSheet = MONSTER_SHEETS[kind]): number {
  return Math.max(standHeight(kind, sheet), poseHeight(kind, pose, sheet));
}

/** The plates follow a change of height over about this long (they glide, they do not jump with the pose). */
export const PLATE_EASE_MS = 90;
export function easeHeight(from: number, to: number, dt: number): number {
  return to + (from - to) * Math.exp(-dt / PLATE_EASE_MS);
}

/** Where a cell's feet are inside it (a sprite's anchor): the middle of its width, `foot` px over its bottom edge. */
export function sheetAnchor(sheet: MonsterSheet): { x: number; y: number } {
  return { x: 0.5, y: 1 - sheet.foot / sheet.cell[1] };
}

/** Pose `i`'s cell in the sheet (px). */
export function poseFrame(sheet: MonsterSheet, i: PoseIndex): { x: number; y: number; w: number; h: number } {
  return { x: i * sheet.cell[0], y: 0, w: sheet.cell[0], h: sheet.cell[1] };
}

/**
 * §2: the contact shadow under a monster — a soft ellipse about as wide as its body, as deep as its footprint (its body's
 * circle, or its width if that is less) seen at the ground's slant, a little shallower (the body hides its far half). It
 * lies mostly behind the feet's line — the feet stand on its near part — and a touch to the right (docs/ART-STYLE.md §5).
 */
export const SHADOW_TINT = 0x2a1f5c;
export const SHADOW_ALPHA = 0.5;
export function shadowOf(kind: MonsterKind, tilt: number): { w: number; h: number; dx: number; dy: number } {
  const w = WIDTH[kind] * 0.94;
  const h = Math.min(WIDTH[kind], 2 * MONSTERS[kind].radius) * tilt * 0.75;
  return { w, h, dx: w * 0.03, dy: -h * 0.18 };
}

/**
 * §4: what a motion does to the body's sprite, for a monster facing right — the scene mirrors `ox` and `rot` for one facing
 * left. `ox`, `oy`: a shift (+x: the way it faces, +y: down); `sx`, `sy`: a scale about its feet; `rot`: a turn about its
 * feet (radians, +: tipping the way it faces).
 */
export interface Motion {
  ox: number;
  oy: number;
  sx: number;
  sy: number;
  rot: number;
}
export const STILL: Motion = { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };

/** One motion on top of another: shifts and turns add, scales multiply. */
export function compose(a: Motion, b: Motion): Motion {
  return { ox: a.ox + b.ox, oy: a.oy + b.oy, sx: a.sx * b.sx, sy: a.sy * b.sy, rot: a.rot + b.rot };
}

const smooth = (u: number): number => {
  const k = Math.max(0, Math.min(1, u));
  return k * k * (3 - 2 * k);
};

/** Each monster's own phase (its id): no two breathe or step together. */
export const phaseOf = (id: number): number => (id * 2.399963) % (Math.PI * 2);

/** Breathing while it stands: up and down by 3 % every 2 s (a little narrower as it rises). */
export const BREATH = { amp: 0.03, ms: 2000 } as const;
export function breathe(now: number, id: number): Motion {
  const b = Math.sin((now / BREATH.ms) * Math.PI * 2 + phaseOf(id));
  return { ox: 0, oy: 0, sx: 1 - 0.4 * BREATH.amp * b, sy: 1 + BREATH.amp * b, rot: 0 };
}

/** A greathorn winded: heaving, bigger and slower than its breath. */
export const HEAVE = { amp: 0.06, ms: 1300 } as const;
export function heave(now: number, id: number): Motion {
  const b = Math.sin((now / HEAVE.ms) * Math.PI * 2 + phaseOf(id));
  return { ox: 0, oy: 0, sx: 1 - 0.5 * HEAVE.amp * b, sy: 1 + HEAVE.amp * b, rot: 0 };
}

/**
 * Walking, per kind (at its own speed: `steps` a second, `hop` high, `sway` radians, `slide` sideways, `squash` of its
 * height through a step) — the mossling hops, the stumpback trudges, the sporebloom sways from side to side, the greathorn
 * trots. Steps and their size go with its speed now (`speed` ÷ its own: frost slows both).
 */
export const GAIT: Record<MonsterKind, { steps: number; hop: number; sway: number; slide: number; squash: number }> = {
  mossling: { steps: 2.6, hop: 6, sway: 0.04, slide: 0, squash: 0.12 },
  stump: { steps: 1.1, hop: 2, sway: 0.04, slide: 0, squash: 0.03 },
  bloom: { steps: 1.5, hop: 1.5, sway: 0.11, slide: 1.5, squash: 0 },
  stag: { steps: 3, hop: 3, sway: 0.025, slide: 0, squash: 0.02 },
};
export function walk(kind: MonsterKind, speed: number, now: number, id: number): Motion {
  const g = GAIT[kind];
  const k = Math.max(0, Math.min(1.5, speed / MONSTERS[kind].speed));
  const a = (now / 1000) * g.steps * k * Math.PI + phaseOf(id);
  const up = Math.abs(Math.sin(a));
  // one sway per two steps (left foot, right foot)
  const side = Math.sin(a);
  const amp = Math.min(1, k);
  return {
    ox: g.slide * side * amp,
    oy: -g.hop * up * amp,
    sx: 1 + g.squash * (0.5 - up) * 0.7 * amp,
    sy: 1 - g.squash * (0.5 - up) * amp,
    rot: g.sway * side * amp,
  };
}

/** A melee wind-up, `u` 0 → 1 through it: it leans back and draws itself up. */
export const WINDUP = { lean: 0.1, back: 3, rise: 0.06 } as const;
export function windupLean(u: number): Motion {
  const e = smooth(u);
  return { ox: -WINDUP.back * e, oy: 0, sx: 1 - 0.3 * WINDUP.rise * e, sy: 1 + WINDUP.rise * e, rot: -WINDUP.lean * e };
}

/** The lunge as its blow lands, `ms` into it: how far along its reach towards the wizard (0 → 1 → 0 over LUNGE_MS). */
export function lungeK(ms: number): number {
  return ms < 0 || ms >= LUNGE_MS ? 0 : Math.sin((ms / LUNGE_MS) * Math.PI);
}

/** A stumpback summoning, `u` 0 → 1 through it: it crouches a little lower and trembles, more as the summon comes. */
export function crouch(u: number, now: number, id: number): Motion {
  const e = smooth(u);
  return { ox: Math.sin(now / 24 + id) * 1.4 * Math.max(0, Math.min(1, u)), oy: 0, sx: 1 + 0.03 * e, sy: 1 - 0.06 * e, rot: 0 };
}

/** A sporebloom's cast, `ms` after its spore left: it shrinks back, then springs open and settles (over CAST_MS). */
export const CAST_MS = 420;
export function castRecoil(ms: number): Motion {
  if (ms < 0 || ms >= CAST_MS) return STILL;
  const u = ms / CAST_MS;
  let s: number;
  if (u < 0.3) s = -Math.sin((u / 0.3) * (Math.PI / 2));
  else {
    const v = (u - 0.3) / 0.7;
    s = -Math.cos(v * Math.PI * 1.5) * (1 - v);
  }
  return { ox: 0, oy: 0, sx: 1 - 0.1 * s, sy: 1 + 0.16 * s, rot: 0 };
}

/** A hit, `ms` after it: how far it is pushed away from the blow (0 → 1 → 0 over RECOIL_MS; it shrinks a little with it). */
export function recoilK(ms: number): number {
  return ms < 0 || ms >= RECOIL_MS ? 0 : Math.sin((ms / RECOIL_MS) * Math.PI);
}

/** …and its white flash (the alpha of its white silhouette over it): full at the hit, gone by FLASH_MS. */
export function flashK(ms: number): number {
  return ms < 0 || ms >= FLASH_MS ? 0 : 0.9 * (1 - ms / FLASH_MS);
}

/** A felled monster, `ms` after it fell: squashed flat and wide, sinking, fading out — gone at FALL_MS. */
export function fall(ms: number): Motion & { alpha: number } {
  const u = Math.max(0, Math.min(1, ms / FALL_MS));
  const e = 1 - (1 - u) * (1 - u);
  return { ox: 0, oy: 8 * u, sx: 1 + 0.3 * e, sy: 1 - 0.7 * e, rot: 0, alpha: u < 0.3 ? 1 : 1 - (u - 0.3) / 0.7 };
}
