/**
 * docs/SPEC-avatar-frames.md: avatar frames — owned by the account (user_items, price 0) and worn in `Cosmetics.frame`; never
 * sold: an achievement or a ranked season grants one. The catalog is code, like the shop's. docs/SPEC-pve-flawless.md: the first
 * achievement frame granted by the game, `frame_woods` (every stage of chapter 1 cleared flawless).
 */

/** How a frame is obtained (the picker's hint on a locked one). */
export type FrameSource = 'achievement' | 'ranked';

export interface AvatarFrame {
  /** /^[a-z]+_[a-z]+$/, `frame_<name>` (never a shop item id). */
  id: string;
  source: FrameSource;
}

/** The picker's order. */
export const AVATAR_FRAMES: readonly AvatarFrame[] = [
  { id: 'frame_starter', source: 'achievement' },
  { id: 'frame_bronze', source: 'ranked' },
  { id: 'frame_silver', source: 'ranked' },
  { id: 'frame_gold', source: 'ranked' },
  { id: 'frame_silvergold', source: 'ranked' },
  { id: 'frame_diamond', source: 'ranked' },
  { id: 'frame_special', source: 'achievement' },
  // docs/SPEC-pve-flawless.md §2: every stage of chapter 1 (低語森林) cleared flawless (DUNGEON_FLAWLESS.frames)
  { id: 'frame_woods', source: 'achievement' },
];

const FRAME_IDS: ReadonlySet<string> = new Set(AVATAR_FRAMES.map((f) => f.id));

export function isFrameId(v: unknown): v is string {
  return typeof v === 'string' && FRAME_IDS.has(v);
}
