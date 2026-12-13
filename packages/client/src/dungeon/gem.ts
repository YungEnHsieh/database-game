/**
 * docs/SPEC-pve-flawless.md §4: the run's "flawless so far" gem beside my HP bar — whole while the run has lost no HP, then
 * shattering for GEM_SHATTER_MS from the first HP lost (with reduced motion: gone at once), then gone for the rest of the
 * run. Pure (no Pixi): the scene reads it every frame and only moves, scales and fades two pictures.
 */

/** How long the shatter plays. */
export const GEM_SHATTER_MS = 500;

export type GemState = { kind: 'whole' } | { kind: 'shatter'; k: number } | { kind: 'none' };

/**
 * The gem at server time `now`: `dmgTaken` the HP lost so far (null: unknown — no gem), `hurtAt` when this client saw the
 * first HP lost (0: not yet, −1: before it joined the run). `live`: the run is on screen (a countdown, the fight, the
 * inscription, or its end while the purification plays).
 */
export function gemState(dmgTaken: number | null, hurtAt: number, now: number, live: boolean, calm: boolean): GemState {
  if (!live || dmgTaken === null) return { kind: 'none' };
  if (dmgTaken === 0) return { kind: 'whole' };
  if (calm || hurtAt <= 0) return { kind: 'none' };
  const k = (now - hurtAt) / GEM_SHATTER_MS;
  return k >= 0 && k < 1 ? { kind: 'shatter', k } : { kind: 'none' };
}

/**
 * The two pictures (sprites/flawless_gem*.webp, both 128 px) are each cut to their own artwork around the same centre: the
 * shattered one's spans this many times the whole one's (its shards fly wider), so drawn at the same scale it is this much
 * too small.
 */
export const GEM_BROKEN_SPAN = 1.175;

/**
 * The shattered picture's look `k` (0..1) into the shatter, as a multiple of the whole gem's scale: the shards start
 * gathered (about the gem's size) and fly out, fading after the first quarter.
 */
export function shatterLook(k: number): { scale: number; alpha: number } {
  const e = 1 - (1 - Math.max(0, Math.min(1, k))) ** 2;
  return { scale: GEM_BROKEN_SPAN * (0.8 + 0.35 * e), alpha: k < 0.25 ? 1 : Math.max(0, 1 - (k - 0.25) / 0.75) };
}
