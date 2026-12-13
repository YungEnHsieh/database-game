/**
 * docs/SPEC-avatar-frames.md: the frames' art (public/assets/frames/<id>.webp, built by scripts/build-frames.py). `hole` is where the
 * avatar goes, as shares of the image width: its centre (x, y) and the radius the avatar's circle must reach (the hole is not at
 * the image's centre and differs per frame). The catalog itself (ids, how each is obtained) is shared's AVATAR_FRAMES.
 */
export interface FrameArt {
  src: string;
  hole: { x: number; y: number; r: number };
  /**
   * docs/SPEC-pve-flawless.md §5: how far the frame's art reaches past the hole's centre (its furthest side, measured on the
   * opaque pixels), in hole radii. PlayerAvatar draws a frame reaching further than FRAME_REACH_MAX smaller (§5).
   */
  reach: number;
}

/**
 * docs/SPEC-pve-flawless.md §5: the furthest a frame may reach, in avatar radii, around an avatar drawn at its box's size — the
 * room the pages leave around one (the lobby's card, /me's header); further, it is cut straight by the box it sits in.
 */
export const FRAME_REACH_MAX = 1.35;

/** scripts/build-frames.py's output. */
const HOLES: Readonly<Record<string, Omit<FrameArt, 'src'>>> = {
  frame_bronze: { hole: { x: 0.4933, y: 0.5029, r: 0.382 }, reach: 1.29 },
  frame_diamond: { hole: { x: 0.4983, y: 0.5261, r: 0.3589 }, reach: 1.47 },
  frame_gold: { hole: { x: 0.4954, y: 0.5129, r: 0.3842 }, reach: 1.33 },
  frame_silver: { hole: { x: 0.4967, y: 0.508, r: 0.3832 }, reach: 1.28 },
  frame_silvergold: { hole: { x: 0.4984, y: 0.5053, r: 0.378 }, reach: 1.33 },
  frame_special: { hole: { x: 0.4931, y: 0.5043, r: 0.3333 }, reach: 1.5 },
  frame_starter: { hole: { x: 0.4923, y: 0.5145, r: 0.3935 }, reach: 1.25 },
  // docs/SPEC-pve-flawless.md §5
  frame_woods: { hole: { x: 0.4955, y: 0.4958, r: 0.3317 }, reach: 1.49 },
};

/** The art of frame `id`, or null (none, or an id without art). */
export function frameArt(id: string | null | undefined): FrameArt | null {
  const art = id && Object.hasOwn(HOLES, id) ? HOLES[id]! : null;
  return art ? { src: `/assets/frames/${id}.webp`, ...art } : null;
}
