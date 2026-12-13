import type { Brain } from './Profile.js';
import { Human } from './human.js';

/** v2.33.4: the live bot without the frost chain (what removing it alone would do). For comparing, never live. */
export class HumanNoChain extends Human {
  readonly id: Human['id'] = 'humannc';
  // v2.33.7: out of the report (the frost chain question is settled)
  readonly inReport: boolean = false;
  constructor() {
    super();
    this.brain = { ...this.brain, frostChain: false } satisfies Brain;
  }
}
