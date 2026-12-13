/**
 * The bot profiles live in shared (shared/src/profiles/, one class per profile, spec v2.33.6); this module re-exports them for
 * the server and keeps the tools' patching.
 */
import type { Body, Brain, Profile } from '@typewizard/shared';

export {
  BOT_PROFILES,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  PAUSE_REF_WPM,
  parseBotProfile,
  type Body,
  type BotProfileId,
  type Brain,
  type LogNormal,
  type Policy,
  type PolicyCoefs,
  type Range,
  type ReactionOdds,
} from '@typewizard/shared';

/** What the bot code reads of a profile. */
export type BotProfile = Profile;

/** A profile with some fields replaced, for trying values in tools: `{ body?: {...}, brain?: {...} }` (shallow per part). */
export interface ProfilePatch {
  body?: Partial<Body>;
  brain?: Partial<Brain>;
}

/** Applies `patch` to the profile in place, giving it its own body / brain so the other profiles do not change. */
export function patchProfile(p: BotProfile, patch: ProfilePatch): void {
  if (patch.body) p.body = { ...p.body, ...patch.body };
  if (patch.brain) p.brain = { ...p.brain, ...patch.brain };
}
