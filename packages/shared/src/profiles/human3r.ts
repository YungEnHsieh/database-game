import type { Policy3 } from './Profile.js';
import { Human3 } from './human3.js';

/**
 * An experiment (in the report as a set-up), not a live bot: `human3`'s body and features, the next-action and destination models
 * refitted (scripts/human2/fit3.mjs) on the real duels since v2.39.2 (vines wake after standing 1.5 s): 2101 duels, 48940
 * decisions, 46 players, VPS snapshot 2026-11-28 (human3: 614 duels, 8 players, 2026-11-10). Calibrated with human3's offsets.
 */
export const HUMAN3R_POLICY: Policy3 = {
  features: ["b0", "rage", "frozen", "vine", "i25", "i510", "i10", "w_fire", "w_frost", "w_thunder", "w_vine", "ew_fire", "ew_frost", "ew_thunder", "ew_vine", "hp", "enemyHp", "lastTp", "lastShield", "lastUlt", "rooted", "awake", "inc", "incUlt", "aiming", "marked", "lastHit", "lastMiss", "hurt2s", "burningHere", "enemyBurning"],
  teleport: [0.593, 0.059, -1.028, 0.487, -0.033, -0.506, -1.065, -0.264, -0.967, -0.727, 0.044, 0.058, 0.007, -0.423, -0.752, -0.872, 0.307, -0.337, -0.417, -0.034, 0.104, -0.64, 0.014, 0.228, -0.023, 0.069, 0.141, 0.052, -0.057, 0.108, -0.661],
  shield: [-2.194, 0.011, -0.761, -0.242, -0.084, 0.003, 0.126, 0.605, -0.761, -0.483, -0.07, 0.171, -0.376, -0.419, -0.402, -0.877, 0.405, 0.952, 0.395, -0.613, 0.316, -0.695, -0.333, 0.817, -0.263, 1.891, -0.675, -0.734, 0.086, 0.222, -0.422],
  ult: [-2.054, 0, 0.225, -0.224, 0.133, 0.578, 0.477, 0.479, 0.154, 0.641, 0.114, 0.039, 0.14, -0.061, 0.046, 0.135, -0.968, 0.161, -0.418, -0.023, 0.903, 0.299, -0.137, -0.086, -0.079, 0.207, 0.166, -0.404, 0.085, -0.054, -0.542],
  dest: {len: -0.165, burning: -1.232, mine: -0.275},
};

/** human3's calibration (docs/SPEC-bot-human3.md §5): intercepts teleport −0.45, shield −0.25. */
export const HUMAN3R_CALIBRATED: Policy3 = {
  ...HUMAN3R_POLICY,
  teleport: HUMAN3R_POLICY.teleport.map((v, k) => (k === 0 ? v - 0.45 : v)),
  shield: HUMAN3R_POLICY.shield.map((v, k) => (k === 0 ? v - 0.25 : v)),
};

export class Human3r extends Human3 {
  readonly id: Human3['id'] = 'human3r';
  // out of the report since human4 (which took its models) went live
  readonly inReport: boolean = false;
  constructor() {
    super();
    this.brain = { ...this.brain, policy3: HUMAN3R_CALIBRATED };
  }
}
