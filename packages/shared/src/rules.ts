import {
  ATTACK_BASE,
  INTENT_LOCK_MS,
  VINE_BURN_CLEAR_MS,
  RAGE_MAX,
  SHOT_BASE_MS,
  SHOT_SPEED,
  WORLD_H,
  WORLD_W,
} from './constants.js';
import type { Island, PlayerState, VineStack } from './protocol.js';
import type { WeaponDef } from './weapons.js';

/** scale-x10: every HP removal goes through this: power × attack ÷ ATTACK_BASE, rounded. */
export function scaledDamage(power: number, attack: number): number {
  return Math.round((power * attack) / ATTACK_BASE);
}

export function shotFlightMs(from: Island, to: Island, speedMul = 1): number {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round((SHOT_BASE_MS + dist / SHOT_SPEED) / speedMul);
}

/** v2.31: submit → arrival of `w`'s projectile: its fixed `castMs` (thunder), else the flight time. */
export function shotArriveMs(from: Island, to: Island, w: Pick<WeaponDef, 'castMs' | 'speedMul'>): number {
  return w.castMs ?? shotFlightMs(from, to, w.speedMul);
}

/** v2.31: vine layers on this island that hurt `pid` (everyone's but their own). */
export function vineLayersAgainst(island: Pick<Island, 'vines'>, pid: string): number {
  let n = 0;
  for (const v of island.vines) if (v.by !== pid) n += v.layers;
  return n;
}

/**
 * v2.37: vine layers on this island that bite `pid` now — only those of owners whose vines are awake (rooted and past
 * `awakeAt`, see `rootAwake`; v2.39: rooted = standing on one island). Damage and the bots use this; `vineLayersAgainst` is every layer (drawing).
 */
export function vineLayersBiting(island: Pick<Island, 'vines'>, pid: string, isAwake: (by: string) => boolean): number {
  let n = 0;
  for (const v of island.vines) if (v.by !== pid && isAwake(v.by)) n += v.layers;
  return n;
}

/** v2.37: `p` is rooted and their vines have woken up (v2.39: stood VINE_WAKE_MS on one island). */
export function rootAwake(p: Pick<PlayerState, 'rooted'> | undefined, now: number): boolean {
  return !!p?.rooted && now >= p.rooted.awakeAt;
}

/** v2.31: one more vine layer of `by` on the island; returns `by`'s layers after it. */
export function addVineLayer(island: Pick<Island, 'vines'>, by: string): number {
  let v: VineStack | undefined = island.vines.find((x) => x.by === by);
  if (!v) island.vines.push((v = { by, layers: 0 }));
  return ++v.layers;
}

/** A buffer written entirely in capitals (the ultimate's trigger form). */
export function isAllCaps(text: string): boolean {
  return /^[A-Z]+$/.test(text);
}

export function canUlt(p: Pick<PlayerState, 'rage'>): boolean {
  return p.rage >= RAGE_MAX;
}

/** Old names still accepted at `now` (v2.11: any number, in push order). */
export function liveGraceNames(island: Pick<Island, 'graceNames'>, now: number): string[] {
  const out: string[] = [];
  for (const g of island.graceNames) if (now < g.until) out.push(g.name);
  return out;
}

/** Every name a submit may use for this island right now: the current one, then the old ones in grace. */
export function islandNames(island: Island, now: number): string[] {
  return [island.name, ...liveGraceNames(island, now)];
}

/**
 * v2.14 case rule: an all-lowercase text is compared with the (lowercase) island
 * names as is, an all-uppercase text with the names in capitals; mixed case
 * matches nothing. Returns the lowercase form to compare, or null for mixed case.
 */
export function caseKey(text: string): string | null {
  const lower = text.toLowerCase();
  if (text === lower) return lower;
  if (text === text.toUpperCase()) return lower;
  return null;
}

/**
 * Exact match against every acceptable name (case rule: `caseKey`). The current
 * names win over grace names (they never collide: renames pick unused words).
 */
export function findIsland(islands: readonly Island[], text: string, now = 0): Island | undefined {
  const lower = caseKey(text);
  if (lower === null) return undefined;
  return (
    islands.find((i) => i.name === lower) ??
    islands.find((i) => i.graceNames.some((g) => now < g.until && g.name === lower))
  );
}

/**
 * How `prefix` (all lowercase or all capitals, see `caseKey`; mixed case never matches) matches this island: against the current name first,
 * then the old names in grace (push order). `old` = it only matches an old name;
 * `total` is the length of the name it matched. null = no match (or empty prefix).
 */
export interface NameMatch {
  len: number;
  old: boolean;
  total: number;
}

export function matchPrefix(island: Island, prefix: string, now: number): NameMatch | null {
  if (!prefix) return null;
  const p = caseKey(prefix);
  if (p === null) return null;
  if (island.name.startsWith(p)) return { len: p.length, old: false, total: island.name.length };
  for (const g of island.graceNames) {
    if (now < g.until && g.name.startsWith(p)) return { len: p.length, old: true, total: g.name.length };
  }
  return null;
}

/**
 * Add a scorch window to an island (server and client share this, v2.11). Windows
 * are never merged; ended ones are dropped.
 */
export function applyScorch(island: Island, from: number, until: number, by: string, now: number): void {
  island.scorches = island.scorches.filter((w) => w.until > now);
  island.scorches.push({ from, until, by });
}

/** Some scorch window is burning at `now` (flames / visuals). */
export function isScorched(island: Pick<Island, 'scorches'>, now: number): boolean {
  return island.scorches.some((w) => now >= w.from && now < w.until);
}

/** Scorch hurts `pid` standing here: some burning window was lit by someone else. */
export function scorchHurts(island: Pick<Island, 'scorches'>, now: number, pid: string): boolean {
  return island.scorches.some((w) => now >= w.from && now < w.until && w.by !== pid);
}

/** Who is credited for scorching `pid` here: the earliest-started burning window not lit by `pid`. */
export function scorchCreditor(island: Pick<Island, 'scorches'>, now: number, pid: string): string | null {
  let best: { from: number; by: string } | null = null;
  for (const w of island.scorches) {
    if (now < w.from || now >= w.until || w.by === pid) continue;
    if (!best || w.from < best.from) best = w;
  }
  return best ? best.by : null;
}

/** v2.31: some window on this island has burnt at least VINE_BURN_CLEAR_MS and still burns — its vines are cleared. */
export function burnClearsVines(island: Pick<Island, 'scorches'>, now: number): boolean {
  return island.scorches.some((w) => now >= w.from + VINE_BURN_CLEAR_MS && now < w.until);
}

/** Latest end among burning-or-pending windows (visual fade), 0 if none. */
export function scorchEnd(island: Pick<Island, 'scorches'>, now: number): number {
  let end = 0;
  for (const w of island.scorches) if (w.until > now && w.until > end) end = w.until;
  return end;
}

export type TargetKind = 'own' | 'enemy' | 'empty';

/**
 * What a submit on `island` means for `self`. An island an enemy left within
 * INTENT_LOCK_MS still counts as an enemy island so the shot fires (and
 * misses) instead of turning into a teleport that chases them — but only if
 * `self` started typing before the enemy landed elsewhere (v2.11: typing that
 * started after the island emptied means a teleport).
 */
export function classifyTarget(
  island: Island,
  self: Pick<PlayerState, 'id' | 'islandId' | 'inputStartedAt'>,
  isLivingEnemy: (pid: string) => boolean,
  now: number,
): TargetKind {
  if (island.id === self.islandId) return 'own';
  if (island.ownerId !== null && island.ownerId !== self.id && isLivingEnemy(island.ownerId)) return 'enemy';
  if (
    island.ownerId === null &&
    island.vacatedBy !== null &&
    island.vacatedBy !== self.id &&
    now - island.vacatedAt < INTENT_LOCK_MS &&
    self.inputStartedAt <= island.vacatedAt
  ) {
    return 'enemy';
  }
  return island.ownerId === null ? 'empty' : 'enemy';
}

/** Clamp to 0..RAGE_MAX. SPEC-rage-keep: full rage stays until spent or death (a miss at full is ignored by the caller). */
export function addRage(p: PlayerState, amount: number): void {
  p.rage = Math.max(0, Math.min(RAGE_MAX, p.rage + amount));
}

/** Ultimate fired, death, respawn. */
export function clearRage(p: PlayerState): void {
  p.rage = 0;
}

/**
 * docs/SPEC-wind-staff.md: a gust blowing from `from` towards `to`, `deg` wide: whether a point `p` is inside its fan, and
 * how far it is from `from` (its front reaches it `d / speed` seconds after launch).
 */
export function gustCovers(from: { x: number; y: number }, to: { x: number; y: number }, deg: number, p: { x: number; y: number }): { inside: boolean; d: number } {
  const d = Math.hypot(p.x - from.x, p.y - from.y);
  if (d === 0) return { inside: false, d };
  let da = Math.atan2(p.y - from.y, p.x - from.x) - Math.atan2(to.y - from.y, to.x - from.x);
  da = Math.atan2(Math.sin(da), Math.cos(da));
  return { inside: Math.abs(da) <= (deg * Math.PI) / 360 + 1e-9, d };
}

/** docs/SPEC-wind-staff.md: how far from `from` the map's farthest corner is (a gust blows this far, then it is over). */
export function gustReach(from: { x: number; y: number }): number {
  return Math.hypot(Math.max(from.x, WORLD_W - from.x), Math.max(from.y, WORLD_H - from.y));
}
