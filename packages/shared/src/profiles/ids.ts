/** The profile ids (spec v2.33.6): one per file in this folder. */
export const PROFILE_IDS = ['human', 'humannc', 'human2', 'human2x', 'human3', 'dodger', 'optimal', 'human3r', 'human4'] as const;
export type BotProfileId = (typeof PROFILE_IDS)[number];
