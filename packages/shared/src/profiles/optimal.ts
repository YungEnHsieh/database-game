import { Profile, type Body, type Brain } from './Profile.js';

/** The pre-v2.10 bot: omniscient, fast, always reacts, never hesitates, never moves unprovoked. A test fixture (not in the report). */
export class Optimal extends Profile {
  readonly id: Profile['id'] = 'optimal';
  readonly inReport: boolean = false;
  body: Body = {
    burst: 1,
    pauseMs: { median: 25, p10: 5, p90: 45 },
    idle: { chance: 0, ms: [0, 0] },
    rttMs: 0,
    accuracy: 1,
    fixChance: 0.9,
    perceiveMs: [150, 300],
    noticeChance: 1,
    decideAtLaunch: true,
    dropChance: 1,
    ultDropChance: 1,
    readMs: [0, 0],
    movePauseMul: 1,
    renameRereadMs: [300, 300],
  };
  brain: Brain = {
    policy: null,
    stayMs: null,
    hitStayMul: 1,
    frostStayMul: 1,
    ultDelay: { nowChance: 1, waitMs: [0, 0] },
    react: { ignore: 0, teleport: 0.5, shield: 0.5 },
    frost1: { ignore: 0, teleport: 1, shield: 0 },
    frost2: { ignore: 0, teleport: 1, shield: 0 },
    rethinkIncoming: true,
    frostChain: true, // as before v2.33.4
  };
}
