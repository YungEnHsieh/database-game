/**
 * The teleport and shield timelines, shared by the match (scene/PlayerView.ts) and the page previews (scene/fxPreview.ts,
 * docs/SPEC-shop-fx-preview.md §1): what the effects show and how the wizard moves, moment by moment. Plain numbers, no Pixi, so
 * the tests run it under Node. Moved here unchanged from PlayerView.
 */
import { TELEPORT_DELAY_MS } from '@typewizard/shared';
import type { FxFrame } from './teleportFx.js';

/** v2.28.3: the wizard (and its shadow and teleport ghost) stands this many body units below the island's feet point. */
export const FIG_Y = 3;
/** v2.28.5: the shield dome's height above the feet, in wizard heights (its top a little over the hat). */
export const SHIELD_DOME_H = 1.15;
/** v2.30.3: how far the dome's base sits above the feet, in wizard heights (the whole dome a little higher). */
export const SHIELD_DOME_LIFT = 0.09;

/** v2.28.3: a spell (shield) raises the staff: up in the first SPELL_UP of SPELL_MS, held, then down. */
export const SPELL_MS = 480;
const SPELL_UP = 0.25;

/**
 * v2.28.3 teleport (scene/teleportFx.ts, the owner's purple sheet). At the origin, over the channel's progress k
 * (the channel is the game's: 300 ms + 300 ms per frost stack): the ground ring forms and a few dots gather
 * (k < TP_GATHER); the swirls form (k < TP_PEAK) and are full at the channel's end. The wizard crouches
 * (k < TP_OUT_CROUCH), then jumps and rises TP_RISE_H body units while fading out, leaving one lavender ghost
 * where it vanished; it is gone at the channel's end. Then the origin's ring and swirls fade over TP_OUT_TAIL_MS
 * and the ghost a little later (gone TP_GHOST_MS after the channel's end). At the destination (the teleport
 * event): the wizard stays invisible while the ring appears (until TP_IN_WAIT), comes down from TP_RISE_H above
 * while fading in (until TP_IN_TOUCH), cushions the landing with a little crouch (TP_IN_CUSHION) and recovers
 * (TP_IN_RECOVER); the swirls form round it and stay a while (until TP_IN_HOLD, slowly swapping frames), then
 * fade (TP_IN_MS). The moves are squash and stretch of the whole figure about its feet plus a lift — no extra art.
 */
const TP_GATHER = 0.32;
const TP_PEAK = 0.74;
export const TP_OUT_TAIL_MS = 300;
export const TP_GHOST_MS = 400;
export const TP_GHOST_A = 0.3;
/** How far the ghost is washed towards white before the tint (a soft lavender with a little of the painting left). */
export const TP_GHOST_WHITE = 0.6;
/** Origin: the share of the channel spent crouching before the jump; how high the wizard rises (body units). */
const TP_OUT_CROUCH = 0.1;
/** v2.28.3: the jump and rise take only the channel's last TP_RISE_MS (the wizard holds the crouch before it). */
const TP_RISE_MS = 150;
const TP_RISE_H = 35;
/** Arrival (ms after the teleport event): ring forming, invisible wait, touchdown, cushion, recovery, effect held, end. */
const TP_IN_RING = 80;
const TP_IN_SWIRL = 100;
const TP_IN_WAIT = 140;
const TP_IN_TOUCH = 300;
const TP_IN_CUSHION = 460;
const TP_IN_RECOVER = 580;
const TP_IN_HOLD = 400;
export const TP_IN_MS = 500;
/**
 * The held effect swaps between its two fullest frames this often (ms). docs/SPEC-pacing-blend-figures.md §2: smoothly, one swap
 * every TP_HOLD_SWAP_MS there and back (a cosine), not a cut.
 */
const TP_HOLD_SWAP_MS = 140;

export function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

export function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

/** v2.28.3: how far the staff is raised `t` ms into a spell (0–1): up in its first SPELL_UP, then down. */
export function spellRaise(t: number): number {
  if (t <= 0 || t >= SPELL_MS) return 0;
  const sk = t / SPELL_MS;
  return sk < SPELL_UP ? smoothstep(sk / SPELL_UP) : smoothstep((1 - sk) / (1 - SPELL_UP));
}

/** v2.28.3: the origin's teleport effect at channel progress k (see TP_GATHER). */
export function outFrame(k: number): FxFrame {
  const gather = clamp01(k / TP_GATHER);
  const form = clamp01((k - TP_GATHER) / (TP_PEAK - TP_GATHER));
  const peak = clamp01((k - TP_PEAK) / (1 - TP_PEAK));
  return {
    ring: k < TP_GATHER ? gather : 2 + peak,
    ringA: smoothstep(clamp01(gather * 1.6)),
    swirl: k < TP_PEAK ? 2 * form : 2 + peak,
    swirlA: smoothstep(clamp01(form * 1.6)),
    spread: 1 - 0.7 * smoothstep(gather),
    piecesA: k < TP_GATHER ? smoothstep(clamp01(gather * 2)) : 1 - clamp01((k - TP_GATHER) / 0.3),
    // docs/SPEC-teleport-starweaver.md §1: the crescent sweeps up from the feet as the swirl forms; the stars rise, then the lines draw
    sweep: k < TP_PEAK ? 2 * form : 2 + peak,
    sweepA: smoothstep(clamp01(form * 2)),
    sky: { rise: gather, lines: form, shrink: 0, lift: 0, turn: 0, scatter: 0, a: smoothstep(clamp01(gather * 1.6)) },
  };
}

/**
 * The origin's effect fading where the wizard stood, `u` (0–1) of its tail (the art's `tailMs`): the full effect lingers a moment,
 * then shrinks and fades. docs/SPEC-teleport-starweaver.md: the crescent fades over the head; the constellation stays a while, then
 * shrinks to a point and rises away.
 */
export function tailFrame(u: number): FxFrame {
  const f = clamp01((u - 0.35) / 0.65);
  const sky = { rise: 1, lines: 1, shrink: smoothstep(clamp01((u - 0.45) / 0.45)), lift: 0, turn: 0, scatter: 0, a: 1 - clamp01((u - 0.75) / 0.25) };
  return { ring: 3 + f, ringA: 1 - f, swirl: 3 + f, swirlA: 1 - f, spread: 1, piecesA: 0, sweep: 3 + f, sweepA: 1 - f, sky };
}

/** The ghost's opacity while the channel runs (progress k of a `total` ms channel): it appears as the wizard fades. */
export function ghostOut(k: number, total: number): number {
  const riseK = Math.max(TP_OUT_CROUCH, 1 - TP_RISE_MS / Math.max(1, total));
  return TP_GHOST_A * smoothstep(clamp01((k - riseK) / (0.5 * (1 - riseK))));
}

/** The ghost's opacity `ms` after the channel ended: gone by TP_GHOST_MS. */
export function ghostTail(ms: number): number {
  return TP_GHOST_A * (1 - clamp01((ms - (TP_GHOST_MS - 120)) / 120));
}

/**
 * v2.28.3: the arrival's teleport effect t ms after the teleport event (see TP_IN_MS). docs/SPEC-teleport-starweaver.md §1: the
 * constellation unfolds from a point above with half a turn, comes down with the wizard, then its lines fade and its stars drift
 * away; the crescent comes down over the wizard to the feet.
 */
export function inFrame(t: number, inMs = TP_IN_MS): FxFrame {
  // docs/SPEC-teleport-starweaver.md: a longer arrival (its art's `inMs`) holds longer; the fade stretches in proportion
  const fadeMs = ((TP_IN_MS - TP_IN_HOLD) * inMs) / TP_IN_MS;
  const hold = inMs - fadeMs;
  const f = inFramePainted(t, hold, inMs);
  const open = smoothstep(clamp01(t / TP_IN_WAIT));
  const d = clamp01((t - TP_IN_WAIT) / (TP_IN_TOUCH - TP_IN_WAIT));
  const v = clamp01((t - hold) / fadeMs);
  f.sky = { rise: 1, lines: open, shrink: 1 - open, lift: -TP_RISE_H * (1 - d * d), turn: Math.PI * (1 - open), scatter: v, a: clamp01(t / 60) };
  f.sweep = t < TP_IN_WAIT ? 3 : 3 * (1 - d);
  f.sweepA = clamp01(t / TP_IN_WAIT) * (1 - v);
  return f;
}

/** v2.28.3: the painted parts of the arrival (the ring, the swirls, the pieces). */
function inFramePainted(t: number, hold: number, end: number): FxFrame {
  if (t < TP_IN_RING) {
    const u = t / TP_IN_RING;
    return { ring: u, ringA: u, swirl: 0, swirlA: 0, spread: 0.5, piecesA: u };
  }
  if (t < TP_IN_SWIRL) {
    const u = (t - TP_IN_RING) / (TP_IN_SWIRL - TP_IN_RING);
    return { ring: 1 + u, ringA: 1, swirl: 2 * u, swirlA: smoothstep(clamp01(u * 2)), spread: 0.5 + 0.5 * u, piecesA: 1 };
  }
  if (t < hold) {
    // Held: full ring, the swirls slowly swapping their two fullest frames.
    return { ring: 2, ringA: 1, swirl: heldSwirl(t), swirlA: 1, spread: 1, piecesA: 1 };
  }
  const v = clamp01((t - hold) / (end - hold));
  // docs/SPEC-pacing-blend-figures.md §2: the swirls fade on from where the hold left them (no jump to frame 3).
  const h = heldSwirl(hold);
  return { ring: 3 + v, ringA: 1 - v, swirl: h + (4 - h) * v, swirlA: 1 - v, spread: 1 + 0.3 * v, piecesA: 1 - v };
}

/** The held swirls' position t ms after the teleport event: from 2 to 3 and back, one way every TP_HOLD_SWAP_MS. */
function heldSwirl(t: number): number {
  return 2.5 - 0.5 * Math.cos((Math.PI * Math.max(0, t - TP_IN_SWIRL)) / TP_HOLD_SWAP_MS);
}

/** The wizard's move about its feet: [x scale, y scale, lift (body units, negative = up), opacity]. */
export type Move = [number, number, number, number];
export const STILL: Readonly<Move> = [1, 1, 0, 1];

/**
 * v2.28.3: the wizard leaving, at channel progress k — [x scale, y scale, lift, opacity] of the figure (about its feet):
 * crouch, then jump (stretched at takeoff) and rise TP_RISE_H while fading out; gone just before the channel ends.
 */
export function depart(k: number, total: number): Move {
  const rise = Math.max(TP_OUT_CROUCH, 1 - TP_RISE_MS / Math.max(1, total));
  if (k < rise) {
    const c = smoothstep(clamp01(k / TP_OUT_CROUCH));
    return [1 + 0.08 * c, 1 - 0.14 * c, 0, 1];
  }
  const r = (k - rise) / (1 - rise);
  const st = 0.12 * (1 - r) ** 1.5;
  return [1 - 0.5 * st, 1 + st, -TP_RISE_H * (1 - (1 - r) ** 2), 1 - smoothstep(clamp01((r - 0.15) / 0.75))];
}

/**
 * v2.28.3: the wizard arriving, t ms after the teleport event — [x scale, y scale, lift, opacity]: invisible until
 * TP_IN_WAIT, then down from TP_RISE_H (speeding up, a little stretched) while fading in, a cushioning crouch on
 * touchdown, and a small spring back to idle.
 */
export function arrive(t: number): Move {
  if (t < TP_IN_WAIT) return [1, 1, -TP_RISE_H, 0];
  if (t < TP_IN_TOUCH) {
    const d = (t - TP_IN_WAIT) / (TP_IN_TOUCH - TP_IN_WAIT);
    return [1 - 0.03 * d, 1 + 0.06 * d, -TP_RISE_H * (1 - d * d), smoothstep(clamp01(d / 0.8))];
  }
  if (t < TP_IN_CUSHION) {
    const l = (t - TP_IN_TOUCH) / (TP_IN_CUSHION - TP_IN_TOUCH);
    const sq = 0.15 * (l < 0.35 ? smoothstep(l / 0.35) : 1 - smoothstep((l - 0.35) / 0.65));
    return [1 + 0.55 * sq, 1 - sq, 0, 1];
  }
  if (t < TP_IN_RECOVER) {
    const o = (t - TP_IN_CUSHION) / (TP_IN_RECOVER - TP_IN_CUSHION);
    const b = 0.03 * Math.sin(o * Math.PI);
    return [1 - 0.5 * b, 1 + b, 0, 1];
  }
  return [1, 1, 0, 1];
}

// ---------------------------------------------------------------- the page previews (docs/SPEC-shop-fx-preview.md §1)

/** One round of a preview (ms), at least: the effect, then the wizard standing until the next. */
export const PREVIEW_ROUND_MS = 2500;
/** The least standing between two rounds (ms). */
const PREVIEW_REST_MS = 400;
/** How long after it opens the first round starts (ms). */
export const PREVIEW_FIRST_MS = 400;
/** The shield's preview: up this long (its last END_FADE_MS fading, as a shield that times out), then none until the next round. */
export const PREVIEW_SHIELD_UP_MS = 1600;

/** A sound a preview's moment calls for (audio/sfx.ts names; only the item page's first round plays them, §3). */
export type FxCue = 'teleportOut' | 'teleportIn' | 'shield';

/** The teleport preview's round: the channel, the origin's tail, the arrival (starting when the tail is done), the whole round. */
export function teleportRound(tailMs = TP_OUT_TAIL_MS, inMs = TP_IN_MS): { channel: number; tail: number; arrive: number; inMs: number; round: number } {
  const channel = TELEPORT_DELAY_MS;
  const arriveAt = channel + tailMs;
  return { channel, tail: tailMs, arrive: arriveAt, inMs, round: Math.max(PREVIEW_ROUND_MS, arriveAt + inMs + PREVIEW_REST_MS) };
}

/** One moment of the teleport preview, `u` ms into its round. */
export interface TeleportMoment {
  /** The origin's effect (null: hidden). */
  out: FxFrame | null;
  /** The arrival's effect (null: hidden). */
  inn: FxFrame | null;
  /** The wizard. */
  move: Move;
  /** The ghost's opacity (0: none) and whether it still follows the wizard (during the channel) or stays where it vanished. */
  ghostA: number;
  ghostFollows: boolean;
  /** An effect is on screen (the page draws every frame then; 30 fps while the wizard just stands). */
  busy: boolean;
}

/**
 * The teleport preview at `u` ms into a round (docs/SPEC-shop-fx-preview.md §1): the match's own frames, in place — the channel, the
 * origin's tail, then the arrival once the tail is done (in the match the arrival is on another island, at the same time).
 */
export function teleportMoment(u: number, tailMs = TP_OUT_TAIL_MS, inMs = TP_IN_MS): TeleportMoment {
  const r = teleportRound(tailMs, inMs);
  const m: TeleportMoment = { out: null, inn: null, move: [...STILL], ghostA: 0, ghostFollows: false, busy: false };
  if (u < 0 || u >= r.arrive + inMs) return m;
  m.busy = true;
  if (u < r.channel) {
    const k = clamp01(u / r.channel);
    m.out = outFrame(k);
    m.move = depart(k, r.channel);
    m.ghostA = ghostOut(k, r.channel);
    m.ghostFollows = true;
    return m;
  }
  const tail = u - r.channel;
  if (tail < tailMs) m.out = tailFrame(tail / tailMs);
  m.ghostA = tail < TP_GHOST_MS ? ghostTail(tail) : 0;
  if (u < r.arrive) {
    m.move = [1, 1, 0, 0];
    return m;
  }
  const t = u - r.arrive;
  m.inn = inFrame(t, inMs);
  m.move = arrive(t);
  return m;
}

/** One moment of the shield preview, `u` ms into its round: the shield up (and ms left of it), the staff raised for the spell. */
export function shieldMoment(u: number): { up: boolean; left: number; cast: number } {
  const up = u >= 0 && u < PREVIEW_SHIELD_UP_MS;
  return { up, left: up ? PREVIEW_SHIELD_UP_MS - u : 0, cast: spellRaise(u) };
}

/**
 * A preview's clock: which round `ms` since it started is in (−1 before the first), and how far into it (u, ms). The first round
 * starts `first` ms in.
 */
export function roundAt(ms: number, round: number, first = PREVIEW_FIRST_MS): { n: number; u: number } {
  const t = ms - first;
  if (t < 0) return { n: -1, u: t };
  const n = Math.floor(t / round);
  return { n, u: t - n * round };
}

/**
 * The sounds due between two moments (`from` exclusive, `to` inclusive, ms since the preview started; the first round starts `first`
 * ms in): the first round's only (§3).
 */
export function cuesBetween(kind: 'teleport' | 'shield', from: number, to: number, tailMs = TP_OUT_TAIL_MS, inMs = TP_IN_MS, first = PREVIEW_FIRST_MS): FxCue[] {
  const at: [number, FxCue][] = kind === 'shield' ? [[0, 'shield']] : [[0, 'teleportOut'], [teleportRound(tailMs, inMs).arrive, 'teleportIn']];
  return at.filter(([ms]) => from < first + ms && first + ms <= to).map(([, c]) => c);
}
