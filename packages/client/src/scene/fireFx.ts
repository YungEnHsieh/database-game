/**
 * v2.23.4 fire staff effects (TypeWizard_Fire_V2, `sprites/fire.webp`, assets/fireArt.ts): every size, frame time and
 * particle count in one place. Lengths are world units; particle `size` is the size of the particle's texture box
 * (Particles.spawn). The art is the painted frames as drawn: no glow, no outline, no pixel filter.
 */
export const FIRE_FX = {
  /**
   * Normal shot: the shared bolt (scene/bolt.ts) playing fireball_normal_01–07, `len` long (the loop's median
   * frame width), `frameMs` a frame. The trail is a few flame fragments and sparks (helpers, not the main show).
   */
  normal: {
    len: 64,
    frameMs: 65,
    trail: 3,
    trailLife: 420,
    trailSize: 12,
    sparkSize: 7,
    flareMs: 200,
    flareScale: 1.25,
    burst: 5,
    burstSpeed: 85,
  },
  /** Ultimate: fireball_ultimate_01–06, bigger, a few more helper particles, a stronger landing. */
  ult: {
    len: 112,
    frameMs: 75,
    trail: 6,
    trailLife: 480,
    trailSize: 18,
    sparkSize: 9,
    flareMs: 300,
    flareScale: 1.4,
    burst: 10,
    burstSpeed: 130,
  },
  /**
   * Ground fire on a burning island: patches of burn_ground_01–07 standing on the surface. Each patch: [x, y] on the
   * surface ellipse (fractions; + y = towards the viewer) and its width (world units, the loop's median frame width).
   * Frames: 01 while it catches (`igniteMs`, each patch up to `stagger` ms late), 02–05 looping (`frameMs` a frame,
   * every patch from its own frame) while it burns, 06 then 07 as the scene's scorch value fades over its last 400 ms.
   */
  burn: {
    patches: [
      [-0.5, -0.22, 72],
      [0.5, -0.18, 68],
      [0.04, 0.42, 78],
    ] as const,
    igniteMs: 220,
    stagger: 120,
    frameMs: 120,
    /** Rising sparks per second at full burn (fewer as it dies down): big, slow, few. */
    embers: 2.5,
  },
} as const;

/** Particle density multiplier (v2.34.1: always 1; the coarse-pointer 0.6 went with the phone layouts). */
export const FIRE_DENSITY = 1;
