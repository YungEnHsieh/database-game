import type { Body, Brain, Policy3 } from './Profile.js';
import { Human2x } from './human2x.js';

/**
 * docs/SPEC-bot-human3.md: fitted by scripts/human2/fit3.mjs on 16904 real decisions (614 duels since v2.31.0, snapshot
 * 2026-11-10) with the feature groups 5-fold cross validation kept (§5), and the teleport destination model on 3573 teleports.
 * Feature definitions: server/src/bot/board.ts (the same as scripts/human2/cv3.mjs).
 */
export const HUMAN3_POLICY: Policy3 = {
  features: ["b0", "rage", "frozen", "vine", "i25", "i510", "i10", "w_fire", "w_frost", "w_thunder", "w_vine", "ew_fire", "ew_frost", "ew_thunder", "ew_vine", "hp", "enemyHp", "lastTp", "lastShield", "lastUlt", "rooted", "awake", "inc", "incUlt", "aiming", "marked", "lastHit", "lastMiss", "hurt2s", "burningHere", "enemyBurning"],
  teleport: [-0.088, -0.118, -1.089, 0.399, 0.25, -0.077, -0.517, 0.463, -0.465, 0.047, 0.674, 0.228, 0.207, -0.388, -0.473, -1.257, 0.366, -0.256, 0.006, 0.092, -0.431, -0.874, -0.256, 0.245, -0.247, 0.42, 0.102, 0.065, -0.186, 0.262, -0.558],
  shield: [-2.501, 0.196, -0.558, -0.404, 0.127, 0.156, 0.193, -0.157, -0.379, -0.705, -0.468, 0.275, -0.107, 0.286, 0.083, -1.377, 0.485, 1.183, 1.19, -0.124, 0.788, -0.871, -0.042, 0.711, -0.184, 1.192, -0.806, -0.632, -0.206, 0.499, -0.408],
  ult: [-2.692, 0, 0.09, -0.296, 0.205, 0.375, 0.485, 0.192, -0.184, 0.767, 1.101, 0.003, 0.191, -0.011, 0.094, -0.709, 0.222, 0.201, -0.154, -0.705, 0.438, -0.708, -0.063, 0.601, 0.019, -0.008, 0.874, 0.74, 0.2, -0.219, -0.862],
  dest: {len: -0.262, burning: -0.577, mine: -0.315},
};

/**
 * Calibration (docs/SPEC-bot-human3.md §5; the fit sees choices only, and a bot types more words a minute): intercepts teleport
 * −0.45 (moves 0.339 of the actions → real 0.278) and shield −0.25 (0.021 → 0.017).
 */
export const HUMAN3_CALIBRATED: Policy3 = {
  ...HUMAN3_POLICY,
  teleport: HUMAN3_POLICY.teleport.map((v, k) => (k === 0 ? v - 0.45 : v)),
  shield: HUMAN3_POLICY.shield.map((v, k) => (k === 0 ? v - 0.25 : v)),
};

/**
 * docs/SPEC-bot-human3.md: the live bot since docs/SPEC-human3-live.md. The calibrated body of `human2x` with the tuning of
 * docs/SPEC-bot-likeness.md (the human2z trial, folded in here): most pauses before a word shorter, a few longer (about the
 * same mean, so the same WPM), more backspacing; the replies to a shot of the v2.35.0 trial (human2y: teleport more often);
 * the full-state brain; a fire ultimate always at the enemy (it has a direct hit), a vine one at random.
 */
export class Human3 extends Human2x {
  readonly id: Human2x['id'] = 'human3';
  readonly inReport: boolean = true;
  constructor() {
    super();
    this.body = {
      ...this.body,
      pauseMs: { median: 460, p10: 350, p90: 1450 },
      accuracy: 0.92,
      fixChance: 0.8,
    } satisfies Body;
    this.brain = {
      ...this.brain,
      policy3: HUMAN3_CALIBRATED,
      react: { ignore: 0.35, teleport: 0.6, shield: 0.05 },
      globalUltAtEnemy: { fire: 1, vine: 0.6 },
    } satisfies Brain;
  }
}
