import { Profile, type Body, type Brain } from './Profile.js';

/**
 * The live bot up to v2.33.3 (舊正式版; v2.33.4 made `human2x` the live one): the v2.21.3 body and the v2.20 rule brain, frost
 * chain on. A fixed-seed replay matches v2.32.13 event for event. The likeness tool still replays real players' bot matches against it.
 */
export class Human extends Profile {
  readonly id: Profile['id'] = 'human';
  body: Body = {
    burst: 1.6, // v2.11.1–v2.21.2: 2.5
    pauseMs: [450, 750], // uniform; spec start 500–900; v2.11.1–v2.21.2: 450–850 shifted by 1150 × (50 / wpm − 1)
    idle: { chance: 0.22, ms: [2100, 2800] },
    rttMs: 60,
    accuracy: 0.975,
    fixChance: 0.9,
    perceiveMs: [300, 600],
    noticeChance: 0.8,
    decideAtLaunch: false,
    dropChance: 1, // the word is always dropped when its target leaves / it is renamed (replies: `finishWordChance`)
    ultDropChance: 1,
    readMs: [100, 300], // 200–500
    movePauseMul: 1,
    renameRereadMs: [400, 800],
  };
  /** The rule brain (v2.11.1, v2.20). */
  brain: Brain = {
    policy: null,
    stayMs: { median: 3400, p10: 1400, p90: 11000 }, // v2.20: 2026-10 humans (wand 3213 / fire 3412 ms); v2.11.1 4000 / 1600 / 13000
    hitStayMul: 0.8, // 0.6
    frostStayMul: 0.05, // 0.5
    ultDelay: { nowChance: 0.3, waitMs: [2000, 8000] },
    react: { ignore: 0.65, teleport: 0.3, shield: 0.05 },
    frost1: { ignore: 0.75, teleport: 0.2, shield: 0.05 }, // 0.50 / 0.45 / 0.05
    frost2: { ignore: 0.9, teleport: 0.05, shield: 0.05 }, // 0.55 / 0.40 / 0.05
    finishWordChance: 0.7,
    rethinkIncoming: false,
    frostChain: true,
  };
}
