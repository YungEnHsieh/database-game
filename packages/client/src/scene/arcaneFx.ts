/**
 * v2.23.5 wand (arcane) effects (`sprites/arcane.webp`, assets/arcaneArt.ts, cut from the owner's 紫羅蘭虛空魔法特效素材表):
 * every size, frame time and particle count in one place. Lengths are world units (a loop's median frame width);
 * particle sizes are texture-box sizes. The starting staff, so the plainest of the three: few, short-lived helpers.
 */
export const ARCANE_FX = {
  /** Normal shot: `bolt` frames 1–6 looping; on landing the `impact` loop plays once, small. */
  normal: {
    len: 64,
    /** docs/SPEC-wand-bolt-shape.md: the round bolt drawn as an oval — longer along the flight, narrower across it. */
    stretch: 1.4,
    squash: 0.8,
    frameMs: 70,
    trail: 2,
    trailLife: 320,
    shardSize: 9,
    moteSize: 6,
    burst: 4,
    burstSpeed: 70,
    impactLen: 56,
    impactMs: 60,
  },
  /** Ultimate: `bolt_ult` frames 1–5, bigger, a longer trail, a wider landing (still no full-screen flash). */
  ult: {
    len: 112,
    stretch: 1.4,
    squash: 0.8,
    frameMs: 75,
    trail: 5,
    trailLife: 420,
    shardSize: 12,
    moteSize: 8,
    burst: 8,
    burstSpeed: 105,
    /** The same impact loop as the normal shot, bigger and slower so it reads past the damage number. */
    impactLen: 150,
    impactMs: 85,
    /** The island it hits: pieces pushed out along the ground (world units per second at the start). */
    ring: 10,
    ringSpeed: 150,
  },
} as const;
