/**
 * v2.23.6 frost staff effects (`sprites/frost.webp`, assets/frostArt.ts, cut from the owner's 冰霜水晶魔法特效圖集): every
 * size, frame time and particle count in one place. Lengths are world units (a loop's median frame width); particle
 * sizes are texture-box sizes. Few, clear crystals: no frost texture, no glow, no snow.
 */
export const FROST_FX = {
  /**
   * Normal shot: `bolt` frames 1–6 looping (~11 a second); a couple of ice chips falling back from it; on landing the
   * `impact` crystals burst up once at the target's feet (`impactDrop` below the hit point), small.
   */
  normal: {
    len: 64,
    frameMs: 90,
    trail: 2,
    trailLife: 380,
    chipSize: 10,
    burst: 4,
    burstSpeed: 80,
    impactLen: 52,
    impactMs: 70,
  },
  /** Ultimate: `bolt_ult` frames 1–5, bigger, more chips scattering back, a bigger crystal burst (no flash, no snow). */
  ult: {
    len: 112,
    frameMs: 90,
    trail: 4,
    trailLife: 480,
    chipSize: 14,
    burst: 8,
    burstSpeed: 120,
    /** v2.39.1: 96 → 124 — the normal attack's crystal burst, clearly bigger (the old pixel sparks on the freeze are gone). */
    impactLen: 124,
    impactMs: 80,
  },
  /**
   * The wizard's ice block (PlayerView; the owner's ice block sheet, `block` frames 1–7 on one canvas, anchored on the
   * ground line). It is a separate layer over the wizard's own art, half see-through, sized to the wizard: the block
   * stands `height` × the wizard's height (`body` = the block's own height in the frames' canvas px). Frames 1–2 while it
   * forms (`formMs`), then 3–4 in turn (`holdMs` each, the faint change of light), 5 (cracked) in the last `crackMs`
   * before the thaw, then 6–7 as it breaks (`breakMs`), fading out.
   */
  block: {
    height: 1.8,
    body: 308,
    formMs: 220,
    holdMs: 900,
    crackMs: 350,
    breakMs: 260,
  },
  /** The impact crystals stand on the ground: from the hit point (SHOT_Y above the island) down to the feet. */
  impactDrop: 22,
  /**
   * A frozen owner's island (IslandView): the recoloured island (burntIslands.frozenIsland) fades in over `formMs` while
   * the `ground` frost spreads out from under the wizard (`start` → 1 of `width` × the surface ellipse's width,
   * frames 1–3); it then holds frame 4, breathing its opacity by `shimmer`; on thaw frame 5 shows and everything fades
   * over `thawMs`, and `chips` ice chips scatter from the wizard (GameScene).
   */
  freeze: {
    formMs: 450,
    thawMs: 350,
    width: 0.78,
    start: 0.3,
    shimmer: 0.06,
    chips: 7,
    /**
     * Ice crystals standing on the frozen island round the wizard: [x, y] on the surface ellipse (fractions; + y =
     * towards the viewer) and their height (world units). Each grows up from the ground as the frost reaches it.
     */
    crystals: [
      [-0.62, -0.14, 26],
      [0.58, -0.22, 30],
      [0.06, -0.6, 22],
      [-0.3, 0.48, 24],
      [0.46, 0.44, 28],
      [-0.82, 0.18, 18],
    ] as const,
  },
} as const;
