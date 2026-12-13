/**
 * Every bot profile (spec v2.33.6): one class per file in this folder. Add a profile: a new file with a class extending the
 * one it builds on, its id in ids.ts, and an instance below.
 */
import { Human } from './human.js';
import { HumanNoChain } from './humannc.js';
import { Human2 } from './human2.js';
import { Human2x } from './human2x.js';
import { Human3 } from './human3.js';
import { Dodger } from './dodger.js';
import { Human3r } from './human3r.js';
import { Human4 } from './human4.js';
import { PROFILE_IDS, type BotProfileId } from './ids.js';
import { Optimal } from './optimal.js';
import type { Profile } from './Profile.js';

export * from './Profile.js';
export { PROFILE_IDS, type BotProfileId } from './ids.js';
export { Human } from './human.js';
export { HumanNoChain } from './humannc.js';
export { Human2, HUMAN2_POLICY } from './human2.js';
export { Human2x, HUMAN2X_POLICY } from './human2x.js';
export { Human3, HUMAN3_POLICY } from './human3.js';
export { Dodger } from './dodger.js';
export { Optimal } from './optimal.js';

/** One instance per profile (mutable: tools and tests patch them in place). */
export const BOT_PROFILES: Record<BotProfileId, Profile> = {
  human: /* @__PURE__ */ new Human(),
  humannc: /* @__PURE__ */ new HumanNoChain(),
  human2: /* @__PURE__ */ new Human2(),
  human2x: /* @__PURE__ */ new Human2x(),
  human3: /* @__PURE__ */ new Human3(),
  dodger: /* @__PURE__ */ new Dodger(),
  optimal: /* @__PURE__ */ new Optimal(),
  human3r: /* @__PURE__ */ new Human3r(),
  human4: /* @__PURE__ */ new Human4(),
};

/**
 * The live bot (the fill bot of public duels and the bot of every room unless BOT_PROFILE says otherwise), called 正式版 in the
 * report: `human4` since docs/SPEC-bot-human4.md; `human3` from docs/SPEC-human3-live.md, `human2x` from v2.33.4, `human` up to v2.33.3.
 */
export const LIVE_PROFILE: BotProfileId = 'human4';

/** docs/SPEC-bot-dodger.md §3: the chance a public fill bot of the live profile is the `dodger` instead. */
export const LIVE_DODGER_CHANCE = 0.1;

/** `BOT_PROFILE` env value → profile id (unknown: `human`). */
export function parseBotProfile(v: string | undefined): BotProfileId {
  return (PROFILE_IDS as readonly string[]).includes(v ?? '') ? (v as BotProfileId) : 'human';
}

/** The profiles the report's 機器人 tab lists, in the order above. */
export function reportProfiles(): Profile[] {
  return PROFILE_IDS.map((id) => BOT_PROFILES[id]).filter((p) => p.inReport);
}
