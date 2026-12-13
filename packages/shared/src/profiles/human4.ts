import type { Body, Brain, Policy3 } from './Profile.js';
import { Human3 } from './human3.js';
import { HUMAN3R_POLICY } from './human3r.js';

/**
 * docs/SPEC-bot-human4.md §2.1: the human3r models (refitted on the real duels since v2.39.2), recalibrated so the replays' action
 * shares come near the real players' (teleport, shield intercept offsets; human3's were −0.45 / −0.25). −0.9 / +0.3 met the shares
 * exactly but scored worse on decision timing and in total (likeness K=3: 79 vs 84), so the middle.
 */
export const HUMAN4_CALIBRATED: Policy3 = {
  ...HUMAN3R_POLICY,
  teleport: HUMAN3R_POLICY.teleport.map((v, k) => (k === 0 ? v - 0.55 : v)),
  shield: HUMAN3R_POLICY.shield.map((v, k) => (k === 0 ? v + 0.1 : v)),
};

/**
 * docs/SPEC-bot-human4.md: the human3r brain (recalibrated) and human3's body with the real players' rhythm: a shield or teleport
 * typed ahead and held until an enemy shot comes (or the enemy lands), a pause before a proactive move or shield like a shot's, a
 * look at the board after landing, and now and then the next shot typed during the channel.
 */
export class Human4 extends Human3 {
  readonly id: Human3['id'] = 'human4';
  readonly inReport: boolean = true;
  constructor() {
    super();
    this.body = {
      ...this.body,
      // the gap before a word: real players' is tighter than human3's (shoot → shoot p25 / p50 / p90 347 / 565 / 1064 ms)
      pauseMs: { median: 520, p10: 300, p90: 1150 },
      movePauseMul: 1.3,
      shieldPauseMul: 1.5,
      afterLandMs: { median: 150, p10: 60, p90: 450 },
      preTypeChance: 0.15,
      hold: { shield: 0.2, teleport: 0.1, reactMs: { median: 450, p10: 250, p90: 800 }, maxMs: [1000, 3000] },
    } satisfies Body;
    this.brain = { ...this.brain, policy3: HUMAN4_CALIBRATED } satisfies Brain;
  }
}
