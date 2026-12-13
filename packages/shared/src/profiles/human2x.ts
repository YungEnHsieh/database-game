import type { Brain, Policy } from './Profile.js';
import { Human2 } from './human2.js';

/**
 * v2.33.6 experiment: `human2`'s model fitted on the matches since v2.31 only (today's rules; older matches made it worse at
 * predicting today's players) with one intercept per player (playing style kept out of the weapon and state coefficients; the bot
 * uses the decision-weighted mean of the player intercepts), the features of v2.33.4 §3; calibration offsets `shield.b0` −0.58,
 * `teleport.b0` −0.1. Cross validated over matches: −0.8483 against −0.8561 without the player intercepts (docs/SPEC-v2.33.5.md).
 */
export const HUMAN2X_POLICY: Policy = {
  teleport: { b0: -0.745, rage: 0.03, frozen: -0.211, vine: -0.444, i25: 0.395, i510: 0.168, i10: -0.116, behind: 0.401, ahead: 0.088, w_fire: -0.056, w_frost: -0.242, w_thunder: -0.144, w_vine: 0.159, e1: -0.141, e2: 0.108 },
  shield: { b0: -3.904, rage: 0.382, frozen: -0.057, vine: -0.571, i25: -0.271, i510: -0.16, i10: -0.546, behind: 0.352, ahead: -0.562, w_fire: 0.24, w_frost: -0.428, w_thunder: -0.686, w_vine: 0.23, e1: 0.031, e2: -0.214 },
  ult: { b0: -2.019, rage: 0, frozen: -0.08, vine: 0.01, i25: 0.193, i510: 0.148, i10: 0.337, behind: 0.685, ahead: -0.019, w_fire: 0.128, w_frost: 0.531, w_thunder: 0.696, w_vine: 1.117, e1: 0.161, e2: -0.126 },
};

/** `human2` with the v2.31-only, per-player model. v2.33.4: the live bot (正式版, `LIVE_PROFILE`). */
export class Human2x extends Human2 {
  readonly id: Human2['id'] = 'human2x';
  readonly inReport: boolean = true;
  constructor() {
    super();
    this.brain = { ...this.brain, policy: HUMAN2X_POLICY } satisfies Brain;
  }
}
