import { Profile, type Body, type Brain, type Policy } from './Profile.js';

/**
 * Fitted to 21,382 choices of real players (public and private duels, 2026-10-24 to 11-04; `scripts/human2/fit-d1.mjs`, features
 * chosen by cross validation over matches in docs/SPEC-v2.33.4.md §3), plus two calibration offsets (the fit sees choices only;
 * replies to shots come from the reaction odds as well): `shield.b0` −0.58 (v2.32.5 §1.3: shields 0.84 a game against real 0.51)
 * and `teleport.b0` −0.2 (with the calibrated body a bot makes more choices a minute: 11.3 teleports a minute, real 11.6).
 */
export const HUMAN2_POLICY: Policy = {
  teleport: { b0: -0.006, rage: -0.236, frozen: -1.67, vine: -0.608, i25: 0.199, i510: -0.168, i10: -0.589, behind: 0.298, ahead: -0.111, w_fire: -0.076, w_frost: -0.238, w_thunder: -0.492, w_vine: -0.186, e1: -0.184, e2: -0.551 },
  shield: { b0: -3.322, rage: 0.257, frozen: -0.698, vine: -0.711, i25: -0.168, i510: -0.261, i10: -0.296, behind: 0.689, ahead: -0.253, w_fire: -0.145, w_frost: -0.589, w_thunder: -1.255, w_vine: -0.504, e1: -0.065, e2: -0.372 },
  ult: { b0: -0.487, rage: 0, frozen: 0.424, vine: -0.694, i25: -0.178, i510: -0.115, i10: -0.08, behind: 0.128, ahead: -0.162, w_fire: 0.498, w_frost: 0.668, w_thunder: -0.239, w_vine: 0.433, e1: -0.548, e2: -0.781 },
};

/**
 * v2.32.5: a human-like body with a brain fitted to real players' choices (`policy`): no stay budget (the policy decides about every
 * word whether to move), no ultimate delay. Replies to shots: the reaction odds below. v2.33.4: the body calibrated against real
 * players (the live `human` keeps the v2.21.3 one, v2.33.4); no frost chain.
 */
export class Human2 extends Profile {
  readonly id: Profile['id'] = 'human2';
  // v2.33.7: out of the report (正式版 is its successor; the runs stay in sim.sqlite)
  readonly inReport: boolean = false;
  /**
   * The human-like body calibrated against real players' words (v2.33.4, `scripts/human2/body.mjs`, docs/SPEC-v2.33.4.md;
   * the v2.21.3 values, which the live `human` keeps, in the comments).
   */
  body: Body = {
    burst: 1.6,
    pauseMs: { median: 700, p10: 540, p90: 1050 }, // log-normal (real std-list players: gap p25 630 / p50 727 / p90 1203); uniform 450–750 before
    idle: { chance: 0.01, ms: [2100, 2800] }, // 0.22: real players almost never stop over 2 s between words
    rttMs: 60,
    accuracy: 0.93, // 0.975: real players fix twice as many typos and submit 15% misses
    fixChance: 0.75, // 0.9
    perceiveMs: [150, 450], // 300–600: shot → first key of the reply, real 363 ms
    noticeChance: 0.8,
    decideAtLaunch: false,
    dropChance: 0.12, // the old body: always dropped (half a word typed: 30%); measured like real players: enemy left 10%, renamed 6%, shot 3%
    ultDropChance: 0.6, // real ultimate words: dropped 28% when the target leaves
    readMs: [0, 0], // 100–300
    movePauseMul: 0.7, // 1: real players start a move sooner than a shot (548 vs 715 ms)
    renameRereadMs: [400, 800],
  };
  brain: Brain = {
    policy: HUMAN2_POLICY,
    stayMs: null,
    // unused without a stay budget (the v2.33.4 rule brain's values)
    hitStayMul: 0.8,
    frostStayMul: 0.05,
    ultDelay: { nowChance: 1, waitMs: [0, 0] },
    react: { ignore: 0.65, teleport: 0.3, shield: 0.05 },
    frost1: { ignore: 0.75, teleport: 0.2, shield: 0.05 },
    frost2: { ignore: 0.9, teleport: 0.05, shield: 0.05 },
    rethinkIncoming: false,
  };
}
