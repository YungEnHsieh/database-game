/**
 * docs/SPEC-outfit-sway.md: where a hat's tip and a cape's tail bend (scene/wizardRig.ts `bend`), per outfit set — each set's pieces
 * have their own shape, so the bending regions follow its art. Figure px (wizardRigData.ts: origin at the middle of the robe's hem,
 * y down). A set not listed bends like the default (the recoloured sets have the default's shapes).
 */
import { RIG_X0 } from '../wizardRigData.js';
import type { Outfit } from './index.js';
import type { StarFlow } from '../starFlow.js';

export interface Sway {
  /** The hat's crown above this row bends. */
  hatBendY: number;
  /** The drooping tip: left of hatTipX and above hatTipY (fading in over hatTipFade px) it sways... */
  hatTipX: number;
  hatTipY: number;
  hatTipFade: number;
  /** ...the most at this x (the tip's far end). */
  hatTipEnd: number;
  /** How far the tip sways (figure px at its far end). */
  hatSway: number;
  /** docs/SPEC-hat-charm.md: a hat charm's swing (a set whose art has one): its own swing (radians), period (ms), and how much it
   *  lags the tip (radians per figure px the tip moves: it swings the other way as the tip goes). */
  hatCharm?: { swing: number; period: number; follow: number };
  /** docs/SPEC-star-flow.md: the flowing starry sky inside the hat (a set whose art has the mask). */
  hatStars?: StarFlow;
  /** The cape left of this x waves (its tail)... */
  capeX: number;
  /** ...the most at this x (the tail's far end). */
  capeEnd: number;
  /** How far the tail waves (figure px at its far end). */
  capeWave: number;
  /** docs/SPEC-cape-flow.md: a set whose cape flows (a travelling wave with a ripple, gusts and a fluttering hem) instead of the
   *  plain wave; none = the plain wave. */
  capeFlow?: CapeFlow;
  /** docs/SPEC-star-flow.md: the flowing starry sky on the cape and its curls (a set whose art has the masks). */
  capeStars?: StarFlow;
}

/**
 * docs/SPEC-cape-flow.md: the flowing cape. Weight: the plain wave's (left of `capeX`, the most at `capeEnd`) times how far down the
 * cape the point is (`top` → `bottom`: the shoulders move least, the hem most). The waves travel out from the clasp (the cape's joint):
 * their phase falls with the distance from it, so the tail follows a moment late.
 */
export interface CapeFlow {
  /** The cape's top and hem rows (figure px): the downward weight runs from DOWN_MIN at `top` to 1 at `bottom`. */
  top: number;
  bottom: number;
  /** The main wave: size (figure px at full weight), period (ms), and phase per figure px away from the clasp (radians). */
  wave: number;
  period: number;
  travel: number;
  /** A faster, smaller wave on top: its size as a share of the main wave's, its period and travel. */
  ripple: number;
  ripplePeriod: number;
  rippleTravel: number;
  /** The hem's flutter: size (figure px, on the outermost points: weight³) and period (ms). */
  flutter: number;
  flutterPeriod: number;
  /** Gusts: how much the wind swells and fades (share of the size, over a few seconds). */
  gust: number;
  /** The mesh's vertex grid for this cape (finer than the plain one, for the ripple and the flutter). */
  mesh: number;
  /** docs/SPEC-cape-flow-starweaver.md: the shoulders' share of the hem's motion (default DOWN_MIN 0.45; a tail that flows whole
   *  wants more) and the sideways share of the main wave (default 0.4). */
  downMin?: number;
  lift?: number;
  /** docs/SPEC-cape-curl.md: the curls' own sway (a set whose art has a curl layer): size (figure px at their farthest), period
   *  (ms), phase per figure px away from their root (radians), and the up-and-down share of the side-to-side. */
  curl?: { wave: number; period: number; travel: number; lift: number };
}

export const DEFAULT_SWAY: Readonly<Sway> = {
  hatBendY: -225,
  hatTipX: -80,
  hatTipY: -190,
  hatTipFade: 20,
  hatTipEnd: RIG_X0,
  hatSway: 5,
  capeX: -42,
  // the default cape's far left (it was RIG_X0 — the staff side's extent — so the tail never waved fully)
  capeEnd: -101,
  // docs/SPEC-outfit-sway.md: larger than the 5 it was
  capeWave: 6,
};

type HatSway = Pick<Sway, 'hatBendY' | 'hatTipX' | 'hatTipY' | 'hatTipFade' | 'hatTipEnd' | 'hatSway' | 'hatCharm' | 'hatStars'>;
type CapeSway = Pick<Sway, 'capeX' | 'capeEnd' | 'capeWave' | 'capeFlow' | 'capeStars'>;

/** Per set (its hat's and its cape's own numbers; the rest from DEFAULT_SWAY). Measured on each set's atlas: the hat's leftmost x,
 *  the cape's leftmost x. */
export const OUTFIT_SWAY: Readonly<Record<string, Partial<HatSway & CapeSway>>> = {
  // docs/SPEC-cape-flow.md: a short leafy cape — quick, short waves and a lively hem
  wanderer: {
    hatTipEnd: -114,
    // docs/SPEC-wanderer-cape.md: the larger, more upright cape reaches further
    capeEnd: -91,
    capeFlow: { top: -136, bottom: -4, wave: 5, period: 1500, travel: 0.05, ripple: 0.35, ripplePeriod: 640, rippleTravel: 0.09, flutter: 0.9, flutterPeriod: 260, gust: 0.3, mesh: 16 },
  },
  // a long nebula tail — slow, long waves; it starts left of the cape's open front (the robe's front is drawn over that, unbent)
  starweaver: {
    hatTipEnd: -121,
    // docs/SPEC-hat-charm.md: the crystal on the hat's tip
    hatCharm: { swing: 0.18, period: 1400, follow: 0.035 },
    // docs/SPEC-star-flow.md: the sky drifts back along the cape (towards the tail) and slowly across inside the hat
    capeStars: { opacity: 0.55, vx: -6, vy: 1.5 },
    hatStars: { opacity: 0.6, vx: 4, vy: 1 },
    capeX: -60,
    capeEnd: -119,
    // docs/SPEC-cape-flow-starweaver.md: flowing more — bigger, an S-shaped travelling wave along the tail, the whole tail moving
    capeFlow: {
      top: -137, bottom: -23, wave: 11, period: 2400, travel: 0.05, ripple: 0.35, ripplePeriod: 900, rippleTravel: 0.09,
      flutter: 1, flutterPeriod: 380, gust: 0.4, mesh: 20, downMin: 0.75, lift: 0.6,
      // docs/SPEC-cape-curl.md: the two curls rock slower than the tail, out of step with it
      curl: { wave: 7, period: 2900, travel: 0.06, lift: 0.5 },
    },
  },
};

const pick = <K extends keyof Sway>(set: string | undefined, keys: readonly K[]): Pick<Sway, K> => {
  const own = set && Object.hasOwn(OUTFIT_SWAY, set) ? OUTFIT_SWAY[set]! : {};
  return Object.fromEntries(keys.map((k) => [k, own[k] ?? DEFAULT_SWAY[k]])) as Pick<Sway, K>;
};

/** The bending regions for what is worn: the hat's from the hat's set, the cape's from the body's set. */
export function swayOf(outfit: Outfit): Sway {
  return {
    ...pick(outfit.hat, ['hatBendY', 'hatTipX', 'hatTipY', 'hatTipFade', 'hatTipEnd', 'hatSway', 'hatCharm', 'hatStars'] as const),
    ...pick(outfit.body, ['capeX', 'capeEnd', 'capeWave', 'capeFlow', 'capeStars'] as const),
  };
}
