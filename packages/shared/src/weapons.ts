/**
 * Weapon table. Everything a weapon does is data here; server and client
 * read the fields instead of switching on the id.
 */
export type WeaponId = 'wand' | 'fire' | 'frost' | 'thunder' | 'vine' | 'star' | 'wind';

export interface WeaponOnHit {
  /** Scorch the island that was hit for this long (ms). */
  scorchMs?: number;
  /** Adds one frost stack (FROST_STACKS_TO_FREEZE stacks = frozen). */
  frostStack?: boolean;
  /**
   * v2.31: a seed — when it reaches the island without a shield block (hit / dodged / empty)
   * the island grows one vine layer of the shooter (VINE_DPS_PER_LAYER per layer to enemies on it).
   */
  vine?: boolean;
}

export interface WeaponUlt {
  /**
   * 'enemy': the ultimate is a projectile typed as an enemy island in CAPS.
   * (v2.20: the dead 'own' self-cast variant was removed; every weapon fires its ultimate.)
   */
  target: 'enemy';
  /** Projectile power (scale-x10: was `dmg`; damage = scaledDamage(power, attack)). */
  power?: number;
  /**
   * Scorch duration (ms) applied on arrival when it hit or the island was empty;
   * a shield block cancels it (v2.7). With scorchAll it spreads as a ring at
   * SCORCH_WAVE_SPEED and each island burns this long from when the ring reaches it.
   */
  scorchMs?: number;
  /** Scorch every island except the caster's own (the one they are leaving if mid-teleport). */
  scorchAll?: boolean;
  /**
   * Freeze the victim the projectile hits for this long. Any freeze cancels a
   * teleport that is still channeling (v2.13).
   */
  freezeMs?: number;
  /**
   * v2.31: stun the victim the projectile hits for this long (stunnedUntil, never shortened);
   * cancels a channeling teleport like a freeze, but it is no freeze (no shatter, no thaw).
   */
  stunMs?: number;
  /**
   * v2.33.6 (experimental; v2.38: live on the thunder staff, 2000 ms): the ultimate marks the enemy on the typed island and
   * strikes them `markMs` later wherever they are then (a teleport does not escape it; a shield up at that moment blocks it; a
   * death in between makes it miss). On an empty island it falls there after `markMs`.
   */
  markMs?: number;
  /**
   * v2.31: besides the typed target, one ordinary seed (`seed: true`, no rage) flies from the
   * caster's island to every other island, the caster's own included. v2.37: removed; v2.39: back on the vine staff.
   */
  seedAll?: boolean;
  /**
   * docs/SPEC-star-staff.md: each of the ultimate's shots locks on to the enemy like a marking one (`markMs`) — it lands on
   * whatever island they stand on when it arrives (a teleport does not escape it; a shield then blocks it).
   */
  track?: boolean;
  /**
   * docs/SPEC-wind-staff.md (trial): the victim it hits cannot teleport for this long (a channel in progress is cancelled); they
   * can still type, shoot and shield.
   */
  pinMs?: number;
  // v2.33: the description texts (desc / short) moved to the client dictionary (`t.weapon.<id>.ultDesc|ultShort`).
}

/**
 * docs/SPEC-star-staff.md (trial): a word becomes one star per letter; they gather above the caster's island for `gatherMs`,
 * then fly at the typed island one by one, `intervalMs` apart (each a shot of the weapon's power). The ultimate fires
 * `ultCountMul` × as many, `ultIntervalMul` × the interval apart.
 */
export interface WeaponBurst {
  gatherMs: number;
  intervalMs: number;
  /** The ultimate: round(letters × ultCountMul) shots, ultIntervalMul × the interval apart, each `ultFlightMs` in the air. */
  ultCountMul: number;
  ultIntervalMul: number;
  ultFlightMs: number;
  /** Every shot after a word's first deals this share of the power (the first deals it whole). */
  restMul: number;
  /**
   * A locked-on (`ult.track`) shot stops following its enemy this long before it lands: it keeps to the island they stand on
   * then, so a teleport that lands them elsewhere in that time makes it miss.
   */
  ultCommitMs: number;
}

/**
 * docs/SPEC-wind-staff.md (trial): the shot is a fan of wind `deg` wide (the ultimate's `ultDeg`) blowing from the caster's
 * island centre towards the typed island at `speed` world units a second, to the end of the map. Its front hits the first
 * enemy it passes (their island centre inside the fan); the power falls with that distance: whole up to `near`, `minMul` of it
 * from `far` on, linear in between (see gustPower).
 */
export interface WeaponGust {
  deg: number;
  ultDeg: number;
  speed: number;
  near: number;
  far: number;
  minMul: number;
}

export interface WeaponDef {
  id: WeaponId;
  // v2.33: name, onHitDesc, onHitShort and tagline moved to the client dictionary (`t.weapon.<id>.*`).
  /** Shot power (scale-x10: was `dmg`; damage = scaledDamage(power, attack)). */
  power: number;
  /** Projectile speed multiplier (flight time is divided by it). */
  speedMul: number;
  /**
   * v2.31: a fixed time from submit to arrival (hitscan with a wind-up): `arriveAt = now + castMs`
   * whatever the distance or `speedMul` (see `shotArriveMs`).
   */
  castMs?: number;
  /**
   * Reserved for the upcoming fire-rate attribute: minimum ms between two
   * normal shots. 0 = no limit (all v2 weapons).
   */
  fireIntervalMs: number;
  onHit: WeaponOnHit;
  ult: WeaponUlt;
  /** docs/SPEC-star-staff.md: one shot per letter (see WeaponBurst). */
  burst?: WeaponBurst;
  /** docs/SPEC-wind-staff.md: a fan of wind instead of a bolt (see WeaponGust). */
  gust?: WeaponGust;
  /** UI accent colour (0xRRGGBB). */
  color: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  wand: {
    id: 'wand',
    power: 140,
    speedMul: 1.25,
    fireIntervalMs: 0,
    onHit: {},
    ult: { target: 'enemy', power: 350 },
    color: 0xb27cff,
  },
  fire: {
    id: 'fire',
    power: 110,
    speedMul: 0.7,
    fireIntervalMs: 0,
    onHit: { scorchMs: 1500 },
    ult: {
      target: 'enemy',
      power: 220,
      scorchMs: 1500,
      scorchAll: true,
    },
    color: 0xff7a3d,
  },
  frost: {
    id: 'frost',
    power: 100,
    speedMul: 1,
    fireIntervalMs: 0,
    onHit: { frostStack: true },
    ult: {
      target: 'enemy',
      power: 200,
      freezeMs: 2000,
    },
    color: 0x6fd8ff,
  },
  thunder: {
    id: 'thunder',
    // docs/SPEC-thunder-buff.md: 100 → 106 (the weakest staff at every speed but 80 WPM)
    power: 106,
    speedMul: 1,
    castMs: 100,
    fireIntervalMs: 0,
    onHit: {},
    ult: {
      target: 'enemy',
      // docs/SPEC-thunder-buff.md: 280 → 310
      power: 310,
      stunMs: 800,
      // v2.38: the strike lands 2 s after the cast, on the marked enemy wherever they are (docs/SPEC-v2.38.md)
      markMs: 2000,
    },
    color: 0xffe066,
  },
  vine: {
    id: 'vine',
    // docs/SPEC-vine-buff.md: the seeds carry the damage (60 → 100, ×0.6 → ×0.8) so the staff grows with typing speed
    power: 100,
    speedMul: 0.8,
    fireIntervalMs: 0,
    onHit: { vine: true },
    // v2.39: the seed-all ultimate is back (v2.31 §2.3); v2.37's rooting ultimate and noRage are gone. docs/SPEC-vine-buff.md: its
    // seed as strong as any other (60 → 100)
    ult: { target: 'enemy', power: 100, seedAll: true },
    color: 0x7ed957,
  },
  star: {
    id: 'star',
    // docs/SPEC-star-staff.md (trial): a word's first star 50, every next one 20 (burst.restMul 0.4): 50 + 20 (n − 1) a word
    // (std words average 6.4 letters ≈ 158; the wand's shot is 140)
    power: 50,
    // docs/SPEC-star-staff.md §3: faster than the wand's 1.25 (grid: 1.25 too weak, 1.8 / 2.4 too strong)
    speedMul: 1.5,
    fireIntervalMs: 0,
    onHit: {},
    // docs/SPEC-star-staff.md: the ultimate is a starfall — 1.5 × the stars, each falling on the enemy wherever they are
    ult: { target: 'enemy', power: 50, track: true },
    burst: { gatherMs: 250, intervalMs: 100, ultCountMul: 1.5, ultIntervalMul: 0.5, ultFlightMs: 900, restMul: 0.4, ultCommitMs: 250 },
    color: 0xffd23f,
  },
  wind: {
    id: 'wind',
    // docs/SPEC-wind-staff.md (trial): 175 up to 300 away, falling to 0.35 × (61) from 1100 on; the median island gap (~530) ≈ 142
    // (grid §3: speed 700, wind bots teleporting towards the enemy, their enemies away from them)
    power: 175,
    speedMul: 1,
    fireIntervalMs: 0,
    onHit: {},
    // docs/SPEC-wind-staff.md: the ultimate (風縛) is the same wind, 60° wide, 300 up close; whoever it hits cannot teleport for 2 s
    ult: { target: 'enemy', power: 300, pinMs: 2000 },
    gust: { deg: 20, ultDeg: 60, speed: 700, near: 300, far: 1100, minMul: 0.35 },
    color: 0xd8f3ee,
  },
};

/** docs/SPEC-wind-staff.md: the power a gust of `w` deals `dist` away from where it blew (the power itself for other weapons). */
export function gustPower(w: Pick<WeaponDef, 'gust' | 'power' | 'ult'>, dist: number, ult: boolean): number {
  const p = ult ? (w.ult.power ?? w.power) : w.power;
  const g = w.gust;
  if (!g) return p;
  const f = Math.min(1, Math.max(0, (dist - g.near) / (g.far - g.near)));
  return p * (1 - (1 - g.minMul) * f);
}

/** docs/SPEC-star-staff.md: a star's share of what a whole word's hit gives (rage): 1 / n of its cluster; 1 for any other shot. */
export function burstShare(shot: { burst?: { n: number } }): number {
  return shot.burst ? 1 / shot.burst.n : 1;
}

/** docs/SPEC-star-staff.md: how many shots a word fires and how far apart (1 / 0 for every other weapon). */
export function burstOf(w: Pick<WeaponDef, 'burst'>, word: string, ult: boolean): { n: number; gatherMs: number; intervalMs: number } {
  const b = w.burst;
  if (!b) return { n: 1, gatherMs: 0, intervalMs: 0 };
  const letters = Math.max(1, word.length);
  return {
    n: ult ? Math.max(1, Math.round(letters * b.ultCountMul)) : letters,
    gatherMs: b.gatherMs,
    intervalMs: ult ? b.intervalMs * b.ultIntervalMul : b.intervalMs,
  };
}

/**
 * docs/SPEC-star-staff.md: weapons on trial — in WEAPONS (and WeaponId) but not in WEAPON_IDS, so nobody can pick them, until
 * enableTrialWeapons(): docs/SPEC-wind-staff.md: each its own switch — the server started with STAR_STAFF=1 / WIND_STAFF=1, the
 * client built / served with it (vite `__STAR_STAFF__` / `__WIND_STAFF__`); the tests and the balance runs enable them all. Even
 * then no fill bot takes one.
 */
export const TRIAL_WEAPONS: readonly WeaponId[] = ['star', 'wind'];
export const isTrialWeapon = (w: WeaponId): boolean => TRIAL_WEAPONS.includes(w);

/** The weapons that can be picked (the trial ones only once enabled; the array is extended in place). */
export const WEAPON_IDS: WeaponId[] = (Object.keys(WEAPONS) as WeaponId[]).filter((w) => !isTrialWeapon(w));

/**
 * docs/SPEC-star-staff.md: let the trial weapons be picked (docs/SPEC-wind-staff.md: only `ids`, default all of them). Call
 * before anything reads WEAPON_IDS (an import side effect).
 */
export function enableTrialWeapons(ids: readonly WeaponId[] = TRIAL_WEAPONS): void {
  for (const w of TRIAL_WEAPONS) if (ids.includes(w) && !WEAPON_IDS.includes(w)) WEAPON_IDS.push(w);
}

const pickable = (raw: unknown): raw is WeaponId => typeof raw === 'string' && (WEAPON_IDS as readonly string[]).includes(raw);

/** Unknown / missing ids (and a trial weapon not enabled) fall back to the wand. */
export function parseWeapon(raw: unknown): WeaponId {
  return pickable(raw) ? raw : 'wand';
}

/** v2.19: a room's bot weapon setting — a weapon id or 'random'; anything else (a trial weapon too) → null (ignored). */
export function parseBotWeapon(raw: unknown): WeaponId | 'random' | null {
  if (raw === 'random') return 'random';
  return pickable(raw) && !isTrialWeapon(raw) ? raw : null;
}
