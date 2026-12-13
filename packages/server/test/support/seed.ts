

/** mulberry32: a small seeded PRNG in [0, 1). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * v2.23.1 §1.4: this run's seed, a new one every run unless SEED is set. Math.random (the bots'
 * draws) restarts from it for each test (each full match from SEED + i), so `SEED=N npm test`
 * replays a failing run. (Rooms without RoomOptions.rng draw crypto island names; a bot in such a
 * room can shift the stream for the rest of its test.)
 */
export const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);

/**
 * v2.23.1 §1.3: a scripted scenario's map — island layout, names and spawns (RoomOptions.rng).
 * The geometry a scenario relies on is asserted where it is used ("fixture: …").
 */
export const fixedMap = (n = 1) => seeded(n);

/** Runs `fn` with a seeded Math.random (botDuel's reproducible fixture matches only). */
export function withSeededRandom(seed: number, fn: () => void): void {
  const orig = Math.random;
  Math.random = seeded(seed);
  try {
    fn();
  } finally {
    Math.random = orig;
  }
}
