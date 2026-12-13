import { cn } from 'cn';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { spriteUrl } from '../assets/load.js';
import { loader } from '../assets/loader.js';
import { SPRITE_DIR } from '../assets/manifest.js';
import { useServices } from '../services.js';
import { DEBRIS_SIZES, LAYER_MARGIN, LOBBY_CIRCLE_DIR, RUNE_LETTERS, RUNE_RADIUS, RUNE_SIZES } from '../assets/lobbyCircleArt.js';
import { SIGIL_GEARS, SIGIL_RUNE_RADIUS, SIGIL_RUNE_SHEET, SIGIL_RUNES } from '../assets/lobbySigilArt.js';
import { IDLE_FPS, onFrame } from '../ui/frameClock.js';
import { fitScaleOf } from '../ui/FitStage.js';

/**
 * v2.35.1 the lobby's magic circle (spec SPEC-v2.35.1 §4): square layers sharing one centre, bottom to top —
 * the aurora star gate (docs/SPEC-lobby-aurora-gate.md: a disc of night sky whose see-through edge lets the lobby's own sky
 * show, aurora bands drifting across it, and its glow), the rune ring (its 15 runes on it — SPELL TYPE WIZARD — one every
 * 24°), the frame over it, the ruins over the frame, then a light layer (glow + the press ripple). START itself (LobbyPage:
 * a breathing gold double-ring seal round glowing text, no solid frame) lies outside the turning layers, so it never turns;
 * LobbyPage hands its anchor in (`gem`) for the parallax and the hover / press cues.
 *
 * One rAF loop drives everything, through `translate` / `rotate` / `scale` / `opacity` only:
 * - idle: the ring turns clockwise (60 s), the gate's glow breathes (3.5 s), the aurora drifts (CSS), the debris bob and
 *   sway; the layers follow the mouse a little (parallax: deeper layers less, the debris twice the circle);
 * - START hovered (or focused by keyboard): the ring ×3, the runes light one after another round the ring, START's seal
 *   lights (CSS), the debris lean in towards the middle;
 * - pressed: a ripple from the middle, the frame shakes (Web Animations, `fx.press()` does the same for typed spells);
 * - `mode` 'queue': the runes light one by one as the wait runs to the bot fill (`fillMs`), the gate brightens, the
 *   debris go round the circle on an ellipse, faster and faster;
 * - 'found' (FOUND_MS) — the circle opens: (1) lock — the rings slow down and stop with a rune at the top, the frame
 *   gives a small knock, every rune lights, the gold inlay flashes; (2) charge — the gate flares, START's seal lights and
 *   swells; (3) open — a disc of light bursts from the middle and floods the screen while the layers are pushed outwards
 *   one after another (START, gate, rune ring, frame, ruins: larger and fading) and the debris
 *   are thrown out with them; the clouds then roll in over the light (LobbyPage). Reduced motion: only the fades.
 *   (Earlier: the debris flew into the two ruins and faded —
 *   then the gold inlay of the ruins and the frame flashes;
 * - typed letters (`fx.flashRune(letter)`): that letter's rune lights and fades (the ring spells SPELL TYPE WIZARD; a
 *   letter that is there twice lights the one after the last lit rune, a letter not on the ring the next rune);
 * - `fx.egg()` (the typed spell TYPEWIZARD; LobbyPage first has the wizard swing its staff and send a bolt into the gem,
 *   `shootBolt`): START's seal flashes, the gate flares, the ring races, the debris fly out into a ring round the circle, go round once and
 *   drop back home; the gold inlay flashes last.
 * - `fx.weapon(color)` (a weapon equipped by its typed name, docs/SPEC-lobby-weapon-spell.md): only the runes change —
 *   every rune lights in the weapon's colour, one after another round the ring, holds, then fades back; the rest of the
 *   circle carries on as it was (idle, or the queue's run, which it never interrupts).
 * Reduced motion: nothing turns, moves or shakes (no parallax, float, orbit or flight); only the fades are kept.
 */

export type CircleMode = 'idle' | 'queue' | 'found';
export interface CircleFx {
  /** light the next rune; it fades by itself */
  flashRune(letter: string): void;
  /** the press cue: ripple + frame shake (as when START is pressed) */
  press(): void;
  /** the TYPEWIZARD easter egg (placeholder) */
  egg(): void;
  /** the gate opens out of the middle (entering the lobby; also on queueing and the egg) */
  awaken(): void;
  /** a weapon was equipped by its typed name: the runes light in `color` (a CSS colour) for a moment, nothing else */
  weapon(color: string): void;
  /** a new lobby mode was picked: a moment later every rune flashes once, one after another round the ring */
  modeSweep(): void;
}

/**
 * Floating debris around the circle (sprites/lobby_circle/debris_NN.webp): outside the circle's layer stack, in a box
 * of their own the circle's size, behind it. x, y: the piece's centre, % of that box from its centre (−50 = its left /
 * top edge); size: its width, % of the box; amp: the bob up and down (px); period: one bob (s); phase: where in it the
 * piece starts (0–1); the sway (±SWAY_DEG) runs on 1.6 × the period.
 */
export const DEBRIS: { img: number; x: number; y: number; size: number; amp: number; period: number; phase: number }[] = [
  { img: 1, x: -44, y: -40, size: 13, amp: 10, period: 6.2, phase: 0 },
  { img: 4, x: -30, y: -55, size: 7, amp: 6, period: 4.3, phase: 0.35 },
  { img: 3, x: 43, y: -44, size: 11, amp: 12, period: 7.0, phase: 0.6 },
  { img: 6, x: -58, y: -6, size: 8, amp: 8, period: 5.1, phase: 0.2 },
];

/** the rune ring's speed at rest (degrees per second): one turn in 60 s clockwise */
const RING_DPS = 6;
/** docs/SPEC-lobby-sigil.md: the large ring's own turn at rest (deg/s): one turn in 36 s anticlockwise; it takes the
 *  sigil's speed-ups and its stop (m.speed) */
const GEAR_DPS = -10;
/** the sigil lights up (its lit copies, by opacity) while START is hovered and once a match is found; eased at this rate */
const SIGIL_LIT_EASE = 6;
/** speed multiplier while START is hovered, and while matching; eased in and out at SPEED_EASE per second */
const HOVER_SPEED = 3;
const QUEUE_SPEED = 3;
const SPEED_EASE = 2.5;
/** the gate's glow: its breath (s per glow) and its glow at rest (min..max opacity) */
const BREATH_S = 3.5;
const BREATH = [0.15, 0.55] as const;
/** the gate's glow while START is hovered */
const HOVER_GLOW = 0.8;
/** parallax: the most a layer moves (px) with the mouse at the screen's edge, × its depth; eased per second */
const PARALLAX_PX = 8;
const DEPTH = { ruins: 0.25, frame: 0.5, ring: 0.65, gate: 0.8, gem: 1, debris: 2 };
const PARALLAX_EASE = 5;
/** debris: lean towards the middle while START is hovered (px); sway (± degrees) */
const HOVER_PULL_PX = 10;
const SWAY_DEG = 5;
/** hover: one rune lights every RUNE_STEP_S round the ring; runes fade in / out at RUNE_EASE per second; a typed
 *  letter's rune fades out over about FLASH_S */
const RUNE_STEP_S = 0.05;
const RUNE_EASE = 12;
const FLASH_S = 0.35;
/** fx.modeSweep: after SWEEP_DELAY_S (the picker gone), one rune flashes every SWEEP_STEP_S round the ring from rune 0
 *  (the whole ring in 0.6 s); each starts at SWEEP_LEVEL (opacity caps at 1), so it stays fully lit about 0.2 s longer
 *  than a typed letter's before fading over FLASH_S */
const SWEEP_DELAY_S = 0.15;
const SWEEP_STEP_S = 0.04;
const SWEEP_LEVEL = 1.8;
/** queue orbit: an ellipse round the centre (radii as shares of the box), the angular speed ramps from ORBIT_W0 by
 *  ORBIT_ACCEL each second up to ORBIT_WMAX (rad/s); the debris move onto it / back home at ORBIT_EASE per second */
const ORBIT_RX = 0.6;
const ORBIT_RY = 0.56;
const ORBIT_W0 = 0.3;
const ORBIT_ACCEL = 0.15;
const ORBIT_WMAX = 1.5;
const ORBIT_EASE = 2;
/** found — the circle opens (s from the match): the rings stop over ALIGN_S on a multiple of ALIGN_DEG (a rune at the
 *  top) and lock at OPEN_LOCK; the charge runs OPEN_CHARGE, the opening OPEN_BURST, each layer OPEN_STAGGER after the
 *  one inside it, pushed out to OPEN_SCALE; LobbyPage holds the match screen FOUND_MS, then the clouds roll in */
const OPEN_LOCK = 0.7;
const ALIGN_S = OPEN_LOCK;
const OPEN_CHARGE = 0.35;
const OPEN_BURST = 1.2; // v2.35.1: the opening drawn out; the clouds start by 2.25 s (lock + charge + burst)
const OPEN_STAGGER = 0.1;
/** the light floods the page over OPEN_LIGHT, ending with the opening */
const OPEN_LIGHT = 0.9;
/** the debris are thrown out from the start of the charge to the end of the opening */
const OPEN_DEBRIS = OPEN_CHARGE + OPEN_BURST;
const OPEN_SCALE = { gem: 1.7, gate: 1.45, ring: 1.35, frame: 1.28, ruins: 1.22 };
export const FOUND_MS = Math.round((OPEN_LOCK + OPEN_CHARGE + OPEN_BURST) * 1000);
const RUNES = RUNE_SIZES.length;
/** the runes' spacing round the ring (15 runes: 24°) */
const RUNE_DEG = 360 / RUNES;
const ALIGN_DEG = RUNE_DEG;
/** the TYPEWIZARD easter egg, from the bolt's hit (s): the rings at EGG_SPEED until EGG_END_S; the debris fly out over
 *  EGG_DEBRIS[0..1], go once round a ring of EGG_RING (share of the box, ×EGG_DEBRIS_SCALE) until [2], drop back home by
 *  [3]; the gold flash at EGG_FLASH (start, peak, end) */
const EGG_SPEED = 8;
const EGG_END_S = 3.6;
const EGG_DEBRIS = [0.2, 0.8, 2.4, 3.2] as const;
const EGG_RING = 0.62;
const EGG_DEBRIS_SCALE = 1.15;
const EGG_FLASH = [2.85, 3.0, 3.45] as const;
/** a typed weapon name (s from the cast): one rune takes the weapon's colour every WEAPON_STEP_S round the ring from the
 *  top, all hold until WEAPON_HOLD_S and then fade at RUNE_EASE (idle and while queued; not once matched) */
const WEAPON_STEP_S = 0.03;
const WEAPON_HOLD_S = 1.1;
const smooth = (e: number) => e * e * (3 - 2 * e);
/** placeholder rune sound: each rune's pitch (pentatonic, two octaves round the ring) */
const RUNE_PITCH = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2, 9 / 4, 5 / 2, 3, 10 / 3];
/** fx.weapon: a rune's coloured copy — its lit image (glow included) as the mask, over the weapon colour, whiter at the top */
const tintStyle = (k: number) => {
  const c = runeCell(k, 'sigil_runes_lit.webp');
  const mask = `${c.backgroundImage} ${c.backgroundPosition ?? 'center'} / ${c.backgroundSize ?? 'contain'} no-repeat`;
  return {
    background: 'linear-gradient(180deg, color-mix(in srgb, var(--rune-tint) 45%, white), var(--rune-tint) 70%)',
    mask,
    WebkitMask: mask,
  };
};

/** v2.35.1 the egg's bolt: a ball of light from the wizard's staff tip (`from`, viewport px) into `to`'s centre, then
 *  `done`. Fixed-position, moved by translate / scale / opacity only, removed when it lands. */
export function shootBolt(from: { x: number; y: number }, to: HTMLElement, done: () => void) {
  const r = to.getBoundingClientRect();
  const dx = r.left + r.width / 2 - from.x;
  const dy = r.top + r.height / 2 - from.y;
  // docs/SPEC-small-window-fit.md §1.2: the bolt lives on <body> (screen px, unscaled): drawn and lifted as much smaller as the
  // lobby's stage is (from / to are already screen px)
  const k = fitScaleOf(to);
  const b = document.createElement('i');
  b.className = 'lobby-egg-bolt';
  b.style.left = `${from.x}px`;
  b.style.top = `${from.y}px`;
  document.body.append(b);
  const a = b.animate(
    [
      { translate: '0 0', scale: String(0.4 * k), opacity: 0 },
      { translate: `${dx * 0.15}px ${dy * 0.15 - 30 * k}px`, scale: String(k), opacity: 1, offset: 0.25 },
      { translate: `${dx}px ${dy}px`, scale: String(0.7 * k), opacity: 1 },
    ],
    { duration: 380, easing: 'cubic-bezier(.5,0,.9,.6)' },
  );
  a.onfinish = () => {
    b.remove();
    done();
  };
}
/** found: the gold flash on the lock (start, peak, end; s) */
const FLASH_AT_S = OPEN_LOCK;
const FLASH_PEAK_S = OPEN_LOCK + 0.1;
const FLASH_END_S = OPEN_LOCK + 0.4;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const circleUrl = (file: string) => spriteUrl(`${LOBBY_CIRCLE_DIR}/${file}`);
const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * docs/SPEC-asset-tiers.md (2026-11-22), docs/SPEC-page-chrome-preload.md §1: what the circle shows only lit (START hovered,
 * a typed letter, the queue, a match found) comes once every match's files are in (tier 3) — asked for here, at module load.
 * Until it is in, those layers have no picture at all (no URL in the DOM, so the browser does not fetch them early):
 * a letter typed meanwhile simply does not light. The gold inlay (the match-found flash, the TYPEWIZARD egg) is tier 3:
 * a match is never found before tier 3 (client.ts stageOk).
 */
const LIT_FILES = ['sigil_lit.webp', 'gear_l_lit.webp', 'gear_m_lit.webp', 'gear_s_lit.webp', 'sigil_runes_lit.webp'];
const LIT_IN: Promise<void> = typeof window === 'undefined' ? Promise.resolve() : loader.tier(3).then(() => loader.need(LIT_FILES.map((f) => `${SPRITE_DIR}${LOBBY_CIRCLE_DIR}/${f}`)));
const GOLD_IN: Promise<void> = loader.tier(3);

const settled = new WeakSet<Promise<void>>();
for (const p of [LIT_IN, GOLD_IN]) void p.then(() => settled.add(p));

/** true once `p` has resolved (at once on a later mount: no frame without the picture) */
function useIn(p: Promise<void>): boolean {
  const [on, setOn] = useState(() => settled.has(p));
  useEffect(() => void p.then(() => setOn(true)), [p]);
  return on;
}

/** a rune's cell of the rune sheet `file`, as an element's background (the element has the cell's shape) */
function runeCell(k: number, file: string): Record<string, string> {
  const [x, y, w, h] = SIGIL_RUNE_SHEET.cells[k]!;
  const { w: W, h: H } = SIGIL_RUNE_SHEET;
  return {
    backgroundImage: `url('${circleUrl(file)}')`,
    backgroundSize: `${((W / w) * 100).toFixed(3)}% ${((H / h) * 100).toFixed(3)}%`,
    backgroundPosition: `${((x / (W - w)) * 100).toFixed(3)}% ${((y / (H - h)) * 100).toFixed(3)}%`,
    backgroundRepeat: 'no-repeat',
  };
}

/** the gate's opening on entering (`fx.awaken`), ms */
const AWAKEN_MS = 900;

/**
 * docs/SPEC-lobby-epicycles.md: three sets of Fourier epicycles going round START, each at its own pace. Each set is a
 * chain of circles, each turning at its own whole-number speed `k`; the pen at the chain's end draws a simple closed
 * curve. The main orbit (k 1, from the centre) is not drawn: its arm would cross START's text. Lengths are shares of the
 * circle's box, from its centre.
 * - the large set (2 circles): styled like the clock — one dial (k −2) with one thick hand, its pivot dotted;
 * - the small set (4 circles): a clearly smaller second circle (k −4: five gentle lobes) and two tiny ones;
 *   these two stay between 0.214 and 0.31 out (clear of the hexagon's corners at 0.212 and of the rune ring);
 * - the two clocks (one circle each, no ticks), opposite each other (same pace, half a turn apart), both passing over
 *   START: the clock a dial 0.07 on a 0.23 orbit (0.16 to 0.30 out) whose hand is a hollow equilateral triangle centred
 *   on the pivot, turning with its arm (k −3), a corner on the rim (the pen there) (`triangle`);
 *   the big clock a bigger dial on a tighter orbit, its lines a little thicker, with two hands from its pivot like a real
 *   clock's, drawn as hollow rhombi centred on the pivot (their long diagonal along the hand) — a big one with a corner
 *   on the rim (its arm, the minute hand) and a small one turning slower (`hour`), its corner on a thin concentric ring
 *   just inside the dial (`hour.len` of its radius).
 * Only the small set and the large one ever leave a tail, now and then, each at its own rhythm (`tail`); otherwise only
 * the circles, their arms and the pens show.
 */
const CYCLE_MAIN = 0.262;
/** the big clock's rhombus hands: the short diagonal as a share of the long one */
const CLOCK_RHOMBUS = 0.32;
/** the pace all sets are measured in: one turn in CYCLE_S at rest; it follows the ring's speed (hover, queue, egg, the
 *  stop when found). Each set's own turn takes its `period` (s at rest). */
const CYCLE_S = 16;
type Term = { k: number; re: number; im: number; r: number };
const term = (k: number, r: number, deg = 0): Term => ({ k, r, re: r * Math.cos((deg * Math.PI) / 180), im: r * Math.sin((deg * Math.PI) / 180) });
const LARGE_SET: Term[] = [term(1, CYCLE_MAIN), term(-2, 0.042)];
const SMALL_SET: Term[] = [term(1, CYCLE_MAIN), term(-4, 0.014), term(6, 0.006, 45), term(-9, 0.003, 90)];
const CLOCK_SET: Term[] = [term(1, 0.23), term(-3, 0.07)];
/** the big clock: one big dial on a tighter orbit, reaching 0.075 to 0.295 out (deep over START) */
const BIG_CLOCK_SET: Term[] = [term(1, 0.185), term(-3, 0.11)];
/** the pen's point at phase u (0..1), and every joint of the chain on the way (box shares from the centre) */
function cycleChain(set: readonly Term[], u: number, joints?: [number, number][]): [number, number] {
  let x = 0;
  let y = 0;
  for (const c of set) {
    joints?.push([x, y]);
    const a = 2 * Math.PI * c.k * u;
    x += c.re * Math.cos(a) - c.im * Math.sin(a);
    y += c.re * Math.sin(a) + c.im * Math.cos(a);
  }
  return [x, y];
}
/** the sets; `phase`: where each pen starts; `dir`: clockwise (1) or anticlockwise (−1) — the large set and the small one
 *  turn against each other like gears instead of chasing one another round; `period`: one turn at rest (s); `clock`: 0
 *  a plain set, else drawn as a clock with its lines this much thicker (the two clocks share their pace, half a turn
 *  apart: always opposite each other); `hour`: the big clock's two rhombus hands, turning on their own (anticlockwise,
 *  at the ring's pace) instead of with the chain's last term — `minuteS` / `hourS` one turn of the big / small one at rest
 *  (s), `len` the small one's reach (share of the dial's radius), which is also the radius of the thin concentric ring it
 *  runs on */
type CycleSet = { set: readonly Term[]; phase: number; dir: number; period: number; clock: number; hour?: { minuteS: number; hourS: number; len: number }; tail?: { everyS: number; showS: number; atS: number }; triangle?: boolean };
/** the occasional tails (a set's `tail`: every `everyS` (s) it shows for `showS`, fading in and out, first at `atS`);
 *  TAIL_LEN of the curve behind the pen, in TAIL_STEPS pieces fading backwards; the curve sampled at TAIL_POINTS */
const TAIL_LEN = 0.1;
const TAIL_STEPS = 6;
const TAIL_POINTS = 600;
/** the clock hands' clock (s at rest) wraps here: a whole number of turns of every hand (CLOCK_HANDS_WRAP / minuteS and / hourS) */
const CLOCK_HANDS_WRAP = 72;
const CYCLE_SETS: readonly CycleSet[] = [
  { set: LARGE_SET, phase: 0, dir: 1, period: 16, clock: 1, tail: { everyS: 19, showS: 3, atS: 7 } },
  { set: SMALL_SET, phase: 0.5, dir: -1, period: 11, clock: 0, tail: { everyS: 13, showS: 3.5, atS: 0 } },
  { set: CLOCK_SET, phase: 0.25, dir: 1, period: 26, clock: 1, triangle: true },
  { set: BIG_CLOCK_SET, phase: 0.75, dir: 1, period: 26, clock: 1.15, hour: { minuteS: 24, hourS: 72, len: 0.86 } },
];
/** the curves of the sets that leave a tail (precomputed once) */
const TAIL_CURVES = new Map(CYCLE_SETS.filter((c) => c.tail).map((c) => [c, Array.from({ length: TAIL_POINTS }, (_, j) => cycleChain(c.set, j / TAIL_POINTS))]));
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const ease = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * Math.min(1, dt * rate);

/** Plan a stop: from angle a0 at speed v0 (deg/s) to the next multiple of ALIGN_DEG ahead that can be reached without
 *  turning back (a cubic with the start speed and zero end speed over ALIGN_S). Returns the angle at e = 0..1. */
function planStop(a0: number, v0: number) {
  const dir = v0 < 0 ? -1 : 1;
  const sp = Math.abs(v0);
  const min = (sp * ALIGN_S) / 3; // below this the cubic would swing back
  const ahead = dir > 0 ? Math.ceil((a0 + min) / ALIGN_DEG) * ALIGN_DEG : Math.floor((a0 - min) / ALIGN_DEG) * ALIGN_DEG;
  const d = ahead - a0;
  const vd = v0 * ALIGN_S;
  return (e: number) => a0 + vd * (e - 2 * e * e + e * e * e) + d * (3 * e * e - 2 * e * e * e);
}

/**
 * docs/SPEC-lobby-mode-panel.md `hue`: the lobby mode's colour (LobbyPage MODE_HUE) — the sigil, its rings, runes and their
 * lit copies are turned this many degrees round the colour wheel from their painted gold (CSS hue-rotate, eased by
 * .lobby-sigil's transition); the weapon-colour rune copies turn back by as much, so a weapon still lights in its own colour.
 */
export function LobbyCircle({ mode, fillMs, gem, fx, hue = 0 }: { mode: CircleMode; fillMs: number; gem: RefObject<HTMLElement>; fx: { current: CircleFx | null }; hue?: number }) {
  const el = useRef({
    ruins: null as HTMLElement | null,
    frame: null as HTMLElement | null,
    ring: null as HTMLElement | null,
    /** the sigil's large ring (turned per frame, at the sigil's pace) */
    gear: null as HTMLElement | null,
    /** the sigil's lit copies (the main ring and the three rings), shown by opacity */
    sigilLit: [] as (HTMLElement | null)[],
    /** the aurora gate, and its glow (shown by opacity) */
    gate: null as HTMLElement | null,
    glow: null as HTMLElement | null,
    /** the epicycles' canvas (docs/SPEC-lobby-epicycles.md) */
    cycles: null as HTMLCanvasElement | null,
    light: null as HTMLElement | null,
    ripple: null as HTMLElement | null,
    ruinsGold: null as HTMLElement | null,
    frameGold: null as HTMLElement | null,
    field: null as HTMLElement | null,
    runes: [] as (HTMLElement | null)[],
    /** the runes' copies in the weapon's colour (fx.weapon) */
    tints: [] as (HTMLElement | null)[],
    root: null as HTMLElement | null,
    debris: [] as (HTMLElement | null)[],
  });
  const s = useRef({
    mode: mode as CircleMode,
    t: 0,
    ring: 0,
    gear: 0,
    /** the sigil's light (0..1) */
    sigilLit: 0,
    /** the epicycles' pen (0..1 round the star) */
    pen: 0,
    /** the big clock's hands (s at rest, at the ring's pace) */
    hands: 0,
    speed: 1,
    hover: false,
    hoverT: 0,
    queueT: 0,
    foundT: 0,
    stopRing: null as ((e: number) => number) | null,
    mouse: [0, 0],
    par: [0, 0],
    glow: BREATH[0] as number,
    runeLevel: RUNE_SIZES.map(() => 0),
    flash: RUNE_SIZES.map(() => 0),
    lastFlash: -1,
    /** fx.modeSweep: when it starts, and the next rune it flashes (RUNES = done) */
    sweepT: -99,
    sweepK: RUNES,
    eggT: -99,
    tint: RUNE_SIZES.map(() => 0),
    weaponT: -99,
    pull: 0,
    orbitQ: 0,
    orbitW: ORBIT_W0,
    theta: DEBRIS.map(() => 0),
    off: DEBRIS.map(() => [0, 0]),
    flyFrom: DEBRIS.map(() => [0, 0]),
    /** runes lit by the queue when the match was found (they stay lit until the lock lights them all) */
    litFound: 0,
    /** the last value written per element and property (a remounted element starts empty) */
    written: new WeakMap<HTMLElement, Record<string, string>>(),
  });
  const rm = useRef(reducedMotion());
  const awaken = useRef<() => void>(() => {});
  const openCircle = useRef<(on: boolean) => void>(() => {});
  /** found: placeholder sounds — the rings grinding to a stop (stone on stone), then the lock + opening at OPEN_LOCK */
  const { sfx } = useServices();
  const foundSound = useRef(0);

  // mode changes: note the time, plan the stop, start the orbit from where each piece is
  useEffect(() => {
    const m = s.current;
    const prev = m.mode;
    m.mode = mode;
    if (mode === 'queue' && prev !== 'queue') {
      awaken.current();
      m.queueT = m.t;
      m.orbitW = ORBIT_W0;
      const w = el.current.field?.offsetWidth ?? 1;
      DEBRIS.forEach((d, i) => {
        const hx = (d.x / 100) * w + (m.off[i]?.[0] ?? 0);
        const hy = (d.y / 100) * w + (m.off[i]?.[1] ?? 0);
        m.theta[i] = Math.atan2(hy / ORBIT_RY, hx / ORBIT_RX);
      });
    }
    if (mode === 'found' && prev !== 'found') {
      m.foundT = m.t;
      m.stopRing = planStop(m.ring, RING_DPS * m.speed);
      m.flyFrom = m.off.map((o) => [o[0] ?? 0, o[1] ?? 0]);
      m.litFound = prev === 'queue' ? Math.floor(clamp01(((m.t - m.queueT) * 1000) / fillMs) * RUNES + 1e-6) : 0;
      openCircle.current(true);
    } else if (prev === 'found' && mode !== 'found') openCircle.current(false);
  }, [mode]);

  useEffect(() => {
    const m = s.current;
    const E = el.current;
    const reduce = rm.current;
    const write = (node: HTMLElement | null | undefined, _key: string, prop: 'translate' | 'rotate' | 'opacity' | 'scale', value: string) => {
      if (!node) return;
      let w = m.written.get(node);
      if (!w) m.written.set(node, (w = {}));
      if (w[prop] === value) return;
      w[prop] = value;
      node.style[prop] = value;
    };
    const px = (x: number, y: number) => `${x.toFixed(2)}px ${y.toFixed(2)}px`;

    const onMove = (e: PointerEvent) => {
      m.mouse = [(e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1];
    };
    const onLeave = () => {
      m.mouse = [0, 0];
      m.hover = false;
    };
    const inGem = (t: EventTarget | null) => !!(t instanceof Node && gem.current?.contains(t));
    const setHover = (on: boolean) => {
      if (on && !m.hover) {
        m.hoverT = m.t;
      }
      m.hover = on;
    };
    const onOver = (e: PointerEvent) => setHover(inGem(e.target));
    const onFocusIn = (e: FocusEvent) => {
      if (inGem(e.target) && (e.target as HTMLElement).matches(':focus-visible')) setHover(true);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (inGem(e.target)) setHover(false);
    };
    const press = () => {
      const r = E.ripple;
      if (r) {
        r.getAnimations().forEach((a) => a.cancel());
        r.animate(
          reduce
            ? [{ opacity: 0.7 }, { opacity: 0 }]
            : [
                { scale: '0.2', opacity: 0.9 },
                { scale: '1.15', opacity: 0 },
              ],
          { duration: 650, easing: 'cubic-bezier(.2,.7,.3,1)' },
        );
      }
      if (!reduce && E.frame) {
        E.frame.animate([{ transform: 'none' }, { transform: 'translate(2px,-1px)' }, { transform: 'translate(-2px,1px)' }, { transform: 'translate(1px,1px)' }, { transform: 'none' }], { duration: 240, easing: 'linear' });
      }
    };
    const onDown = (e: PointerEvent) => {
      if (inGem(e.target) && e.button === 0) press();
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && inGem(e.target) && !e.repeat) press();
    };
    // the gate opens out of the middle (grows and fades in); reduced motion: it only fades in
    awaken.current = () => {
      const g = E.gate;
      if (!g) return;
      g.getAnimations().forEach((a) => a.cancel());
      g.animate(
        reduce
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { scale: '0.35', opacity: 0 },
              { scale: '1.04', opacity: 1, offset: 0.7 },
              { scale: '1', opacity: 1 },
            ],
        { duration: AWAKEN_MS, easing: 'cubic-bezier(.2,.7,.3,1)' },
      );
      // the epicycles fade in as the gate settles
      E.cycles?.getAnimations().forEach((a) => a.cancel());
      E.cycles?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: AWAKEN_MS, delay: AWAKEN_MS * 0.5, easing: 'ease-out', fill: 'backwards' });
    };
    // the epicycles: drawn on a canvas the circle's box in size (device pixels, at most 2×), every frame the loop runs
    const ctx = E.cycles?.getContext('2d') ?? null;
    const fitCycles = () => {
      const c = E.cycles;
      if (!c) return;
      const k = Math.min(2, devicePixelRatio || 1);
      const w = Math.max(1, Math.round(c.clientWidth * k));
      if (c.width !== w) c.width = c.height = w;
    };
    fitCycles();
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(fitCycles) : null;
    if (E.cycles) resize?.observe(E.cycles);
    const joints: [number, number][] = [];
    /** `glow` 0..1 (the gate's): brighter as it brightens */
    const drawCycles = (glow: number) => {
      const c = E.cycles;
      if (!ctx || !c) return;
      const w = c.width;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, w);
      ctx.setTransform(w, 0, 0, w, w / 2, w / 2); // box shares from the centre
      ctx.lineCap = ctx.lineJoin = 'round';
      const a = 0.55 + 0.45 * glow;
      const px1 = 1 / w;
      // reduced motion: no epicycles at all (the canvas stays clear)
      if (reduce) return;
      const dpr = w / (c.clientWidth || w);
      for (const c of CYCLE_SETS) {
        const u = c.phase + (c.dir * m.pen * CYCLE_S) / c.period;
        const pen = ((u % 1) + 1) % 1;
        const curve = TAIL_CURVES.get(c);
        if (curve && c.tail) {
          // the occasional tail's strength now (0 most of the time; a smooth bump for `showS` every `everyS`)
          const ts = (((m.t - c.tail.atS) % c.tail.everyS) + c.tail.everyS) % c.tail.everyS;
          const on = ts < c.tail.showS ? Math.sin((Math.PI * ts) / c.tail.showS) : 0;
          if (on > 0.01) drawTail(curve, pen, c.dir, on * a, px1, dpr);
        }
        drawSet(c.set, pen, c.clock, c.hour, a, px1, dpr, c.triangle);
      }
    };
    /** a hollow rhombus centred on (x, y): its long diagonal from (tx, ty) through the centre to the far corner, its short
     *  one across it, CLOCK_RHOMBUS of the long (opposite angles equal, neighbouring ones not: about 35° and 145°) */
    const diamond = (x: number, y: number, tx: number, ty: number) => {
      if (!ctx) return;
      const dx = tx - x;
      const dy = ty - y;
      const k = CLOCK_RHOMBUS;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x - dy * k, y + dx * k);
      ctx.lineTo(x - dx, y - dy);
      ctx.lineTo(x + dy * k, y - dx * k);
      ctx.closePath();
      ctx.stroke();
    };
    /** a tail behind the pen: a wide soft stroke (the glow, no filter) under a fine one, fading out backwards */
    const drawTail = (curve: readonly [number, number][], pen: number, dir: number, a: number, px1: number, dpr: number) => {
      if (!ctx) return;
      const head = Math.round(pen * TAIL_POINTS);
      const step = (TAIL_LEN * TAIL_POINTS) / TAIL_STEPS;
      for (let i = 0; i < TAIL_STEPS; i++) {
        const f = 1 - i / TAIL_STEPS;
        // behind the pen: lower indices going clockwise, higher ones going anticlockwise
        const [from, to] = (dir > 0 ? [head - (i + 1) * step, head - i * step] : [head + i * step, head + (i + 1) * step]).map(Math.round) as [number, number];
        ctx.beginPath();
        for (let j = from; j <= to; j++) {
          const [x, y] = curve[((j % TAIL_POINTS) + TAIL_POINTS) % TAIL_POINTS]!;
          if (j === from) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgb(160 240 255 / ${(0.28 * f * a).toFixed(3)})`;
        ctx.lineWidth = 7 * px1 * dpr;
        ctx.stroke();
        ctx.strokeStyle = `rgb(255 240 200 / ${(0.95 * f * a).toFixed(3)})`;
        ctx.lineWidth = 2.2 * px1 * dpr;
        ctx.stroke();
      }
    };
    const drawSet = (
      set: readonly Term[],
      pen: number,
      clock: number,
      hour: CycleSet['hour'],
      a: number,
      px1: number,
      dpr: number,
      triangle?: boolean,
    ) => {
      if (!ctx) return;
      // the chain: each circle and its arm — not the first (the main orbit from the centre: its arm would cross START's text)
      joints.length = 0;
      let [penX, penY] = cycleChain(set, pen, joints);
      set.forEach((t, i) => {
        if (i === 0) return;
        const [x, y] = joints[i]!;
        const [nx, ny] = joints[i + 1] ?? [penX, penY];
        // the circle's rim (thicker on the clock's dials)
        ctx.beginPath();
        ctx.arc(x, y, t.r, 0, 2 * Math.PI);
        ctx.strokeStyle = `rgb(200 245 255 / ${(0.6 * a).toFixed(3)})`;
        ctx.lineWidth = (clock ? 2.4 * clock : 1.6) * px1 * dpr;
        ctx.stroke();
        if (clock) {
          // the pivot
          ctx.beginPath();
          ctx.arc(x, y, (i === 1 ? 2.6 : 1.6) * clock * px1 * dpr, 0, 2 * Math.PI);
          ctx.fillStyle = `rgb(240 252 255 / ${(0.9 * a).toFixed(3)})`;
          ctx.fill();
        }
        ctx.strokeStyle = `rgb(235 252 255 / ${(0.8 * a).toFixed(3)})`;
        if (hour && i === set.length - 1) {
          // the big clock's hands: two hollow rhombi centred on the pivot, each turning at its own slow pace — a big one
          // with a corner on the rim (the minute hand, the pen at that corner) and a small one (the hour hand, its corner
          // `hour.len` of the radius out)
          // a concentric ring just inside the dial (thinner than its rim); the small rhombus's corner runs on it
          ctx.beginPath();
          ctx.arc(x, y, hour.len * t.r, 0, 2 * Math.PI);
          ctx.strokeStyle = `rgb(200 245 255 / ${(0.5 * a).toFixed(3)})`;
          ctx.lineWidth = 1.1 * px1 * dpr;
          ctx.stroke();
          ctx.strokeStyle = `rgb(235 252 255 / ${(0.8 * a).toFixed(3)})`;
          ctx.lineWidth = 0.9 * clock * px1 * dpr;
          const big = (-2 * Math.PI * m.hands) / hour.minuteS - Math.PI / 2;
          const small = (-2 * Math.PI * m.hands) / hour.hourS - Math.PI / 2;
          penX = x + t.r * Math.cos(big);
          penY = y + t.r * Math.sin(big);
          diamond(x, y, penX, penY);
          diamond(x, y, x + hour.len * t.r * Math.cos(small), y + hour.len * t.r * Math.sin(small));
          return;
        }
        if (triangle && i === set.length - 1) {
          // the hand as a hollow equilateral triangle centred on the pivot, a corner on the rim (the pen there)
          const dx = nx - x;
          const dy = ny - y;
          const c120 = -0.5;
          const s120 = Math.sqrt(3) / 2;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(x + dx * c120 - dy * s120, y + dx * s120 + dy * c120);
          ctx.lineTo(x + dx * c120 + dy * s120, y - dx * s120 + dy * c120);
          ctx.closePath();
          ctx.lineWidth = 0.9 * clock * px1 * dpr;
          ctx.stroke();
          return;
        }
        // the arm (on the clock, its hand: thick)
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(nx, ny);
        ctx.lineWidth = (clock ? (i === 1 ? 2.6 : 1.4) * clock : 1) * px1 * dpr;
        ctx.stroke();
      });
      // the pen: a small four-pointed spark (no round halo)
      const o = 4.5 * px1 * dpr;
      const n = 1.1 * px1 * dpr;
      ctx.beginPath();
      ctx.moveTo(penX, penY - o);
      ctx.lineTo(penX + n, penY - n);
      ctx.lineTo(penX + o, penY);
      ctx.lineTo(penX + n, penY + n);
      ctx.lineTo(penX, penY + o);
      ctx.lineTo(penX - n, penY + n);
      ctx.lineTo(penX - o, penY);
      ctx.lineTo(penX - n, penY - n);
      ctx.closePath();
      ctx.fillStyle = `rgb(255 255 255 / ${a.toFixed(3)})`;
      ctx.fill();
    };
    // the opening (found): lock knock, charge, the layers pushed outwards and a flood of light over the whole page;
    // `false` undoes it (all animations cancelled, the light removed)
    openCircle.current = (on) => {
      const btn = gem.current?.querySelector('button');
      // START's text: lit by a text-shadow animation (its own CSS breathing is left running underneath)
      const lit = btn?.querySelector<HTMLElement>(':scope > span');
      const nodes = [E.frame, E.ring, E.gate, E.cycles, E.ruins, E.glow, gem.current];
      for (const n of nodes) n?.getAnimations().forEach((a) => a.cancel());
      lit?.getAnimations().forEach((a) => a instanceof CSSAnimation || a.cancel());
      document.querySelectorAll('.lobby-open-light').forEach((n) => n.remove());
      window.clearTimeout(foundSound.current);
      if (!on) return;
      const ms = (s: number) => s * 1000;
      if (!reduce) sfx.play('stoneGrind');
      foundSound.current = window.setTimeout(() => sfx.play('matchFound'), ms(OPEN_LOCK));
      const keep = { fill: 'forwards' as const };
      const burst = OPEN_LOCK + OPEN_CHARGE;
      // (1) lock: the frame knocks
      if (!reduce)
        E.frame?.animate([{ transform: 'none' }, { transform: 'translate(2px,-2px)' }, { transform: 'translate(-2px,1px)' }, { transform: 'none' }], { duration: 220, delay: ms(OPEN_LOCK) });
      // (2) charge: the gate flares (its glow goes full in the frame loop); START's seal lights (and swells)
      lit?.animate([{ textShadow: 'var(--seal-text-lit)' }], { duration: ms(OPEN_CHARGE), delay: ms(OPEN_LOCK), ...keep });
      const k = OPEN_CHARGE / (OPEN_CHARGE + OPEN_BURST);
      gem.current?.animate(
        reduce
          ? [{ opacity: 1 }, { opacity: 1, offset: k }, { opacity: 0 }]
          : [
              { scale: '1', opacity: 1 },
              { scale: '1.08', opacity: 1, offset: k },
              { scale: String(OPEN_SCALE.gem), opacity: 0 },
            ],
        { duration: ms(OPEN_CHARGE + OPEN_BURST), delay: ms(OPEN_LOCK), easing: 'ease-in', ...keep },
      );
      // (3) open: the layers pushed outwards, inside first
      (
        [
          [E.gate, OPEN_SCALE.gate],
          [E.cycles, OPEN_SCALE.gate],
          [E.ring, OPEN_SCALE.ring],
          [E.frame, OPEN_SCALE.frame],
          [E.ruins, OPEN_SCALE.ruins],
        ] as const
      ).forEach(([n, sc], i) =>
        n?.animate(reduce ? [{ opacity: 1 }, { opacity: 0 }] : [{ scale: '1', opacity: 1 }, { scale: String(sc), opacity: 0 }], {
          duration: ms(OPEN_BURST - OPEN_STAGGER * (i + 1)), // each ends with the opening, however late it starts
          delay: ms(burst + OPEN_STAGGER * (i + 1)),
          easing: 'cubic-bezier(.2,.6,.4,1)',
          ...keep,
        }),
      );
      // the light: a disc on the circle's centre that bursts out over the whole page (fixed, over everything)
      const box = E.field?.getBoundingClientRect();
      if (box) {
        const l = document.createElement('i');
        l.className = 'lobby-open-light';
        l.style.left = `${box.left + box.width / 2}px`;
        l.style.top = `${box.top + box.height / 2}px`;
        l.style.width = l.style.height = `${box.width}px`;
        document.body.append(l);
        const cover = (2.4 * Math.hypot(innerWidth, innerHeight)) / box.width;
        l.animate(
          reduce
            ? [
                { scale: String(cover), opacity: 0 },
                { scale: String(cover), opacity: 1 },
              ]
            : [
                { scale: '0.05', opacity: 0 },
                { scale: '0.6', opacity: 1, offset: 0.3 },
                { scale: String(cover), opacity: 1 },
              ],
          { duration: ms(OPEN_LIGHT), delay: ms(burst + OPEN_BURST - OPEN_LIGHT), easing: 'cubic-bezier(.5,0,.8,.6)', fill: 'both' },
        );
      }
    };
    fx.current = {
      flashRune(letter) {
        // the letter's rune (the next one after the last lit, if it is on the ring twice), else simply the next rune
        let best = (m.lastFlash + 1) % RUNES;
        let bestGap = Infinity;
        for (let k = 0; k < RUNES; k++) {
          if (RUNE_LETTERS[k] !== letter) continue;
          const g = (k - m.lastFlash - 1 + 2 * RUNES) % RUNES;
          if (g < bestGap) [best, bestGap] = [k, g];
        }
        m.flash[best] = 1;
        m.lastFlash = best;
        sfx.play('rune', { pitch: RUNE_PITCH[best % RUNE_PITCH.length] });
      },
      press,
      awaken: () => awaken.current(),
      modeSweep() {
        m.sweepT = m.t + SWEEP_DELAY_S;
        m.sweepK = 0;
      },
      weapon(color) {
        m.weaponT = m.t;
        E.root?.style.setProperty('--rune-tint', color);
      },
      egg() {
        m.eggT = m.t;
        press();
        awaken.current();
        // START flashes: its text lights up and fades back, and it swells a little (not under reduced motion)
        const btn = gem.current?.querySelector('button');
        btn?.querySelector(':scope > span')?.animate([{ textShadow: 'var(--seal-text-lit)', offset: 0.25 }], { duration: 900, easing: 'ease-out' });
        if (btn && !reduce) btn.animate([{ scale: '1' }, { scale: '1.1', offset: 0.3 }, { scale: '1' }], { duration: 450, easing: 'ease-out' });
      },
    };
    addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    addEventListener('blur', onLeave);
    document.addEventListener('pointerover', onOver);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);

    let last = performance.now();
    // ui/frameClock.ts: idle the circle only turns and bobs, so it runs at IDLE_FPS and sleeps while the window is in the
    // background; queueing, the opening and the egg (fast orbit, the burst) run every frame, focused or not.
    const busy = () => m.mode !== 'idle' || m.t - m.eggT < EGG_END_S;
    const rate = (focused: boolean) => (busy() ? Infinity : focused ? IDLE_FPS : 0);
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      m.t += dt;
      const t = m.t;
      const mode = m.mode;
      const queueP = mode === 'queue' ? clamp01(((t - m.queueT) * 1000) / fillMs) : 0;
      const foundS = mode === 'found' ? t - m.foundT : -1;
      const hover = m.hover && mode === 'idle';
      const eggS = mode === 'idle' ? t - m.eggT : -1;
      const egg = eggS >= 0 && eggS < EGG_END_S;
      const weaponS = mode !== 'found' ? t - m.weaponT : -1;
      const weaponOn = weaponS >= 0 && weaponS < WEAPON_HOLD_S;

      // rings
      if (mode === 'found' && m.stopRing) {
        const e = clamp01(foundS / ALIGN_S);
        m.ring = m.stopRing(e);
        m.speed = 1 - e;
      } else {
        m.speed = ease(m.speed, mode === 'queue' ? QUEUE_SPEED : egg ? EGG_SPEED : hover ? HOVER_SPEED : 1, SPEED_EASE, dt);
        m.ring = (m.ring + RING_DPS * m.speed * dt) % 3600;
      }
      m.gear = (m.gear + GEAR_DPS * m.speed * dt) % 3600;
      m.sigilLit = ease(m.sigilLit, hover || mode === 'found' ? 1 : 0, SIGIL_LIT_EASE, dt);
      const sigilLit = m.sigilLit < 0.004 ? '0' : m.sigilLit.toFixed(3);
      E.sigilLit.forEach((n, i) => write(n, `sigilLit${i}`, 'opacity', sigilLit));

      // parallax (eased towards the mouse)
      const [mx, my] = reduce ? [0, 0] : m.mouse;
      m.par = [ease(m.par[0]!, -(mx ?? 0) * PARALLAX_PX, PARALLAX_EASE, dt), ease(m.par[1]!, -(my ?? 0) * PARALLAX_PX, PARALLAX_EASE, dt)];
      const [qx, qy] = m.par as [number, number];
      const at = (depth: number) => px(qx * depth, qy * depth);
      if (!reduce) {
        write(E.ruins, 'ruins', 'translate', at(DEPTH.ruins));
        write(E.frame, 'frame', 'translate', at(DEPTH.frame));
        write(E.ring, 'ring', 'translate', at(DEPTH.ring));
        write(E.ring, 'ring', 'rotate', `${m.ring.toFixed(2)}deg`);
        write(E.gear, 'gear', 'rotate', `${m.gear.toFixed(2)}deg`);
        write(E.gate, 'gate', 'translate', at(DEPTH.gate));
        write(E.cycles, 'cycles', 'translate', at(DEPTH.gate));
        write(E.light, 'light', 'translate', at(DEPTH.gate));
        write(gem.current, 'gem', 'translate', at(DEPTH.gem));
      }

      // the gate's glow
      const breath = BREATH[0] + (BREATH[1] - BREATH[0]) * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / BREATH_S));
      const glowTarget = mode === 'found' || egg ? 1 : mode === 'queue' ? Math.min(1, 0.3 + 0.7 * queueP + 0.15 * breath) : hover ? HOVER_GLOW : breath;
      m.glow = ease(m.glow, glowTarget, 6, dt);
      write(E.glow, 'glow', 'opacity', m.glow.toFixed(3));

      // the epicycles: the pen goes round at the ring's pace
      if (!reduce) m.hands = (m.hands + m.speed * dt) % CLOCK_HANDS_WRAP;
      if (!reduce) m.pen = (m.pen + (m.speed * dt) / CYCLE_S) % 143; // after 143 base turns every set (16, 11, 26 s) has made whole turns: wrap without a jump
      drawCycles(m.glow);

      // runes: hover chase, queue progress, all on when found; typed flashes on top; a typed weapon name colours them
      // all (its colour takes the place of the gold while it shows)
      const lit = mode === 'queue' ? Math.floor(queueP * RUNES + 1e-6) : 0;
      while (m.sweepK < RUNES && t - m.sweepT >= m.sweepK * SWEEP_STEP_S) m.flash[m.sweepK++] = SWEEP_LEVEL;
      for (let k = 0; k < RUNES; k++) {
        const target =
          mode === 'found' ? (foundS >= OPEN_LOCK || k < m.litFound ? 1 : 0) : mode === 'queue' ? (k < lit ? 1 : 0) : hover && t - m.hoverT >= k * RUNE_STEP_S ? 1 : 0;
        m.runeLevel[k] = ease(m.runeLevel[k]!, target, RUNE_EASE, dt);
        m.flash[k] = m.flash[k]! * Math.exp(-dt / FLASH_S);
        m.tint[k] = ease(m.tint[k]!, weaponOn && weaponS >= k * WEAPON_STEP_S ? 1 : 0, RUNE_EASE, dt);
        const tint = m.tint[k]!;
        const v = Math.min(1, Math.max(m.runeLevel[k]!, m.flash[k]!)) * (1 - tint);
        write(E.runes[k], `rune${k}`, 'opacity', v < 0.004 ? '0' : v.toFixed(3));
        write(E.tints[k], `tint${k}`, 'opacity', tint < 0.004 ? '0' : tint.toFixed(3));
      }

      // gold flash
      const flash = foundS < FLASH_AT_S ? 0 : foundS < FLASH_PEAK_S ? (foundS - FLASH_AT_S) / (FLASH_PEAK_S - FLASH_AT_S) : clamp01(1 - (foundS - FLASH_PEAK_S) / (FLASH_END_S - FLASH_PEAK_S));
      const [ea, ep, ee] = EGG_FLASH;
      const eggFlash = eggS < ea || eggS > ee ? 0 : eggS < ep ? (eggS - ea) / (ep - ea) : 1 - (eggS - ep) / (ee - ep);
      const gold = Math.max(flash, eggFlash);
      write(E.ruinsGold, 'ruinsGold', 'opacity', gold.toFixed(3));
      write(E.frameGold, 'frameGold', 'opacity', gold.toFixed(3));

      // debris
      const w = E.field?.offsetWidth ?? 0;
      m.pull = ease(m.pull, hover ? 1 : 0, 6, dt);
      m.orbitQ = ease(m.orbitQ, mode === 'queue' ? 1 : 0, ORBIT_EASE, dt);
      if (mode === 'queue') m.orbitW = Math.min(ORBIT_WMAX, m.orbitW + ORBIT_ACCEL * dt);
      DEBRIS.forEach((d, i) => {
        const node = E.debris[i];
        const hx = (d.x / 100) * w;
        const hy = (d.y / 100) * w;
        if (mode === 'found') {
          // held where they were, then thrown outwards with the opening
          const e = clamp01((foundS - OPEN_LOCK) / OPEN_DEBRIS);
          write(node, `d${i}`, 'opacity', (1 - e).toFixed(3));
          if (reduce) return;
          const [fx0, fy0] = m.flyFrom[i] as [number, number];
          const len = Math.hypot(hx + fx0, hy + fy0) || 1;
          const out = 0.4 * w * e * e;
          write(node, `d${i}`, 'translate', px(fx0 + ((hx + fx0) / len) * out, fy0 + ((hy + fy0) / len) * out));
          write(node, `d${i}`, 'scale', (1 + 0.4 * e).toFixed(3));
          return;
        }
        write(node, `d${i}`, 'opacity', '1');
        if (reduce) return;
        if (m.orbitQ > 0.001) m.theta[i] = m.theta[i]! + m.orbitW * dt;
        const th = m.theta[i]!;
        const len = Math.hypot(hx, hy) || 1;
        const bob = d.amp * Math.sin((2 * Math.PI * t) / d.period + 2 * Math.PI * d.phase);
        const homeX = hx - (hx / len) * HOVER_PULL_PX * m.pull;
        const homeY = hy - (hy / len) * HOVER_PULL_PX * m.pull + bob;
        let x = homeX + (ORBIT_RX * w * Math.cos(th) - homeX) * m.orbitQ;
        let y = homeY + (ORBIT_RY * w * Math.sin(th) - homeY) * m.orbitQ;
        let sc = 1;
        if (egg && eggS >= EGG_DEBRIS[0] && eggS < EGG_DEBRIS[3]) {
          // the egg: out to an even ring round the circle, once round it, back home
          const [d0, d1, d2, d3] = EGG_DEBRIS;
          const spin = 2 * Math.PI * smooth(clamp01((eggS - d1) / (d2 - d1)));
          const ang = -Math.PI / 2 + (2 * Math.PI * i) / DEBRIS.length + spin;
          const rx = EGG_RING * w * Math.cos(ang);
          const ry = EGG_RING * w * Math.sin(ang);
          const q = eggS < d1 ? smooth((eggS - d0) / (d1 - d0)) : eggS < d2 ? 1 : 1 - smooth((eggS - d2) / (d3 - d2));
          x += (rx - x) * q;
          y += (ry - y) * q;
          sc = 1 + (EGG_DEBRIS_SCALE - 1) * q;
        }
        write(node, `d${i}`, 'scale', sc.toFixed(3));
        m.off[i] = [x - hx, y - hy];
        write(node, `d${i}`, 'translate', px(x - hx + qx * DEPTH.debris, y - hy + qy * DEPTH.debris));
        write(node, `d${i}`, 'rotate', `${(SWAY_DEG * Math.sin((2 * Math.PI * t) / (d.period * 1.6) + d.phase * 4)).toFixed(2)}deg`);
      });
    };
    const stop = onFrame(tick, rate);
    return () => {
      stop();
      resize?.disconnect();
      fx.current = null;
      document.querySelectorAll('.lobby-open-light').forEach((n) => n.remove());
      removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      removeEventListener('blur', onLeave);
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [fillMs]);

  const E = el.current;
  const litIn = useIn(LIT_IN);
  const goldIn = useIn(GOLD_IN);
  /** a deferred layer's picture: none until it is in (see LIT_FILES) */
  const bgIf = (on: boolean, file: string) => (on ? `url('${circleUrl(file)}')` : 'none');
  const layer = (file: string, ref?: (n: HTMLElement | null) => void, cls?: string, on = true) => (
    <i ref={ref} data-layer={file.replace('.webp', '')} class={cn('lobby-circle-layer', cls)} style={{ backgroundImage: bgIf(on, file), inset: `${-LAYER_MARGIN * 100}%` }} />
  );
  return (
    <>
      <div ref={(n) => void (E.field = n)} data-layer="debris" class="lobby-circle lobby-debris-field" aria-hidden="true">
        {DEBRIS.map((d, i) => {
          const [w, h] = DEBRIS_SIZES[d.img - 1] ?? [1, 1];
          return (
            <i
              key={d.img}
              ref={(n) => void (E.debris[i] = n)}
              class="lobby-debris"
              style={{ left: `${50 + d.x}%`, top: `${50 + d.y}%`, width: `${d.size}%`, aspectRatio: `${w} / ${h}`, backgroundImage: `url('${circleUrl(`debris_${pad2(d.img)}.webp`)}')` }}
            />
          );
        })}
      </div>
      <div ref={(n) => void (E.root = n)} class="lobby-circle" aria-hidden="true">
        {/* docs/SPEC-lobby-sigil.md: the new painted sigil (sprites/lobby_circle/sigil.webp) inside the frame, turning as the
            rune ring did (E.ring: the same speed, hover / queue / egg speed-ups, the stop and the push-out when a match is
            found). For now it stands in for everything that was inside the frame: the aurora gate, the epicycles, the rune
            band and its runes are not drawn (their code is idle: it skips elements that are not there). */}
        <div ref={(n) => void (E.ring = n)} data-layer="sigil" class="lobby-circle-part lobby-circle-spin">
          {/* the deep indigo disc under the sigil (a radial gradient fading out at its rim, under the frame's stone) */}
          <i class="lobby-sigil-disc" />
          <i class="lobby-sigil" style={{ backgroundImage: `url('${circleUrl('sigil.webp')}')`, filter: hue ? `hue-rotate(${hue}deg)` : 'none' }}>
            {/* its lit copy (hover on START, a match found) */}
            <i ref={(n) => void (E.sigilLit[0] = n)} class="lobby-sigil-lit" style={{ backgroundImage: bgIf(litIn, 'sigil_lit.webp') }} />
            {/* the three smaller rings set into the main ring's gaps: the large one turns on its own centre at the sigil's
                pace (per frame), the middle one by CSS, the small one not at all */}
            {(['l', 'm', 's'] as const).map((g, i) => {
              const [x, y, w] = SIGIL_GEARS[g];
              return (
                <i
                  key={g}
                  ref={g === 'l' ? (n) => void (E.gear = n) : undefined}
                  class={`lobby-gear lobby-gear-${g}`}
                  style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, backgroundImage: `url('${circleUrl(`gear_${g}.webp`)}')` }}
                >
                  <i ref={(n) => void (E.sigilLit[i + 1] = n)} class="lobby-sigil-lit" style={{ backgroundImage: bgIf(litIn, `gear_${g}_lit.webp`) }} />
                </i>
              );
            })}
            {/* the runes (SPELLTYPEWIZARD, clockwise) round the clear band outside the thick ring, clear of the large ring:
                from the sigil's centre, turned to its angle, then out along it (sigil.webp has their mask knocked out) */}
            {SIGIL_RUNES.map(([w, h, deg], k) => (
              <i
                key={`r${k}`}
                class="lobby-sigil-rune"
                style={{
                  width: `${w * 100}%`,
                  height: `${h * 100}%`,
                  ...runeCell(k, 'sigil_runes.webp'),
                  transform: `translate(-50%, -50%) rotate(${deg}deg) translateY(${(-SIGIL_RUNE_RADIUS * 100) / h}%)`,
                }}
              >
                {/* its lit copy (typed letters, hover chase, queue, found) and its weapon-colour copy, both shown by opacity */}
                <i ref={(n) => void (E.runes[k] = n)} class="lobby-circle-rune-lit" style={litIn ? runeCell(k, 'sigil_runes_lit.webp') : undefined} />
                <i ref={(n) => void (E.tints[k] = n)} class="absolute inset-0 opacity-0 transition-[filter] duration-[600ms]" style={litIn ? { ...tintStyle(k), filter: hue ? `hue-rotate(${-hue}deg)` : 'none' } : undefined} />
              </i>
            ))}
          </i>
        </div>
        {/* the frame lies over the sigil (its stone covers the sigil's very rim) */}
        <div ref={(n) => void (E.frame = n)} class="lobby-circle-part">
          {layer('frame.webp')}
          {layer('frame_gold.webp', (n) => void (E.frameGold = n), 'lobby-circle-gold', goldIn)}
        </div>
        {/* the ruins lie over the frame (v2.35.1: the two broken stones rest on its rim) */}
        <div ref={(n) => void (E.ruins = n)} class="lobby-circle-part">
          {layer('ruins.webp')}
          {layer('ruins_gold.webp', (n) => void (E.ruinsGold = n), 'lobby-circle-gold', goldIn)}
        </div>
        <div ref={(n) => void (E.light = n)} class="lobby-circle-part">
          {/* the light layer: a soft warm glow in the middle, and the press ripple (scale + opacity) */}
          <i class="lobby-circle-light" />
          <i ref={(n) => void (E.ripple = n)} class="lobby-circle-ripple" />
        </div>
      </div>
    </>
  );
}
