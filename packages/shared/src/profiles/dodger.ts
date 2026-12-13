import type { Body, Brain } from './Profile.js';
import { Human3 } from './human3.js';

/**
 * docs/SPEC-bot-dodger.md: an experiment (in the report as a set-up), not a live bot. `human3` (the same typing: speed, pauses, typos) that dodges every
 * shot: each one is noticed and seen quickly, never ignored, and answered with a teleport (a shield when there is no empty
 * island) once the word being typed is sent: dropping the word to dodge sooner lost more than it saved (§2). A wand or frost
 * shot gets a shield instead (fast shots, no burn to stand in), also after the word.
 */
export class Dodger extends Human3 {
  readonly id: Human3['id'] = 'dodger';
  readonly inReport: boolean = true;
  constructor() {
    super();
    this.body = {
      ...this.body,
      noticeChance: 1,
      perceiveMs: [150, 300],
      dropChance: 0,
      readMs: [0, 0],
    } satisfies Body;
    const always = { ignore: 0, teleport: 1, shield: 0 };
    this.brain = { ...this.brain, react: always, frost1: always, frost2: always, shieldMarks: true, shieldVs: ['wand', 'frost'] } satisfies Brain;
  }
}
