/**
 * Pure rule functions used by Room: submit judgement and per-tick frost /
 * damage-over-time settlement. Nothing here broadcasts or touches the network;
 * Room executes the returned decisions and turns them into events.
 */
import {
  ATTACK_BASE,
  FROST_STACKS_TO_FREEZE,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  SCORCH_DPS,
  VINE_DPS_PER_LAYER,
  type FeedbackKind,
  type Island,
  type PlayerState,
  canUlt,
  classifyTarget,
  findIsland,
  isAllCaps,
  scorchCreditor,
  scaledDamage,
  scorchHurts,
} from '@typewizard/shared';

export type SubmitDecision =
  /** Not allowed to act at all (dead, stunned, channeling…) — silently dropped. */
  | { kind: 'ignore' }
  /** Not allowed right now; tell the player, keep their buffer, no stun. */
  | { kind: 'feedback'; fb: Exclude<FeedbackKind, 'tutorialTarget'> }
  | { kind: 'miss' }
  /** CAPS without full rage (v2.8): handled like a miss (buffer cleared, no stun, no rage cost) plus `rageNotFull` feedback. */
  | { kind: 'ultNotReady' }
  | { kind: 'shield'; island: Island }
  | { kind: 'shot'; island: Island; ult: boolean }
  /** v2.37: CAPS on my own island with full rage — the ultimate cast on myself (no projectile, only its area effect). */
  | { kind: 'selfUlt'; island: Island }
  | { kind: 'teleport'; island: Island }
  /** v2.27: an old name of an island that was empty when the name was retired, and an enemy stands there now: the teleport race was lost. */
  | { kind: 'taken'; island: Island };

/**
 * The single place a submitted word is judged (spec §5). `text` must already
 * be sanitised (letters only, case preserved).
 *
 * v2.8: an all-caps submit is always judged as an ultimate — it never shields
 * or teleports. Without full rage it is `ultNotReady`; with full rage an
 * enemy-target ultimate fires at any island but your own (an empty island
 * included). v2.37: on your own island it is a self-cast (`selfUlt`). (v2.37's vine root ultimate is gone in v2.39.)
 */
export function decideSubmit(
  s: PlayerState,
  text: string,
  islands: readonly Island[],
  isLivingEnemy: (pid: string) => boolean,
  now: number,
): SubmitDecision {
  if (!s.alive || now < s.stunnedUntil || s.teleportTo !== null) return { kind: 'ignore' };
  if (now < s.frozenUntil) return { kind: 'feedback', fb: 'frozen' };
  if (!text) return { kind: 'ignore' };

  const island = findIsland(islands, text, now); // current name or the old one in grace (v2.7)
  if (!island) return { kind: 'miss' };

  const target = classifyTarget(island, s, isLivingEnemy, now);

  if (isAllCaps(text)) {
    if (!canUlt(s)) return { kind: 'ultNotReady' };
    if (target === 'own') return { kind: 'selfUlt', island };
    // Enemy island, intent-locked island or a plain empty island (the shot lands `dodged`).
    return { kind: 'shot', island, ult: true };
  }

  if (target === 'own') {
    if (now < s.shieldCdUntil) return { kind: 'feedback', fb: 'shieldCd' };
    return { kind: 'shield', island };
  }
  // v2.6: shooting is allowed while shielded and does not drop the shield.
  if (target === 'enemy') {
    // v2.27: I typed the island's old name while it was empty (the name was retired by a teleport);
    // whoever stands there now landed first — the teleport fails, it does not turn into a shot.
    const word = text.toLowerCase();
    if (word !== island.name && island.graceNames.some((g) => g.vacant && g.name === word && now < g.until)) return { kind: 'taken', island };
    return { kind: 'shot', island, ult: false };
  }
  // docs/SPEC-wind-staff.md: pinned by the wind staff's ultimate — no teleport (the word stays typed)
  if (now < (s.pinnedUntil ?? 0)) return { kind: 'feedback', fb: 'pinned' };
  return { kind: 'teleport', island };
}

/** Fractional damage carried between ticks so HP stays an integer. */
export interface DotAccumulator {
  scorch: number;
  /** v2.31: per vine owner (cleared on landing / respawn, an owner's entry dropped when they stop hurting). */
  vine: Map<string, number>;
}

export interface DotDamage {
  scorch: number;
  /** Who gets credit for the scorch damage. */
  scorchBy: string | null;
  /** v2.31: every owner whose vines hurt this player now, with this tick's whole HP points (may be 0). */
  vine: { by: string; dmg: number }[];
  /** One frost stack faded this tick (the caller broadcasts `frost`). */
  frostDecayed: boolean;
}

// ---------------------------------------------------------------- frost stacks

/** Any change of the stack count restarts the single decay timer. */
function setFrostStacks(s: PlayerState, stacks: number, now: number): void {
  s.frostStacks = Math.max(0, stacks);
  s.frostDecayAt = s.frostStacks > 0 ? now + FROST_STACK_DECAY_MS : 0;
}

/**
 * A normal frost hit landed on `v` (not blocked). Adds one stack unless the
 * victim is already frozen (v2.13: also while channeling a teleport); the third
 * stack freezes for FROST_STACK_FREEZE_MS and clears the stacks (Room then adds
 * the shatter damage and cancels a channeling teleport).
 * Returns the new frozenUntil when it froze.
 */
export function addFrostStack(v: PlayerState, now: number, by: string | null = null): { frozenUntil?: number } {
  if (now < v.frozenUntil) return {};
  if (v.frostStacks + 1 >= FROST_STACKS_TO_FREEZE) {
    freezePlayer(v, now + FROST_STACK_FREEZE_MS, by);
    return { frozenUntil: v.frozenUntil };
  }
  setFrostStacks(v, v.frostStacks + 1, now);
  return {};
}

/**
 * Freeze (no typing, no submitting, no teleport) until `until`; every freeze clears the stacks.
 * v2.20: `by` (whoever froze them) is credited with the thaw shatter if a projectile breaks the ice.
 */
export function freezePlayer(v: PlayerState, until: number, by: string | null = null): void {
  v.frozenUntil = Math.max(v.frozenUntil, until);
  v.frozenBy = by;
  v.frostStacks = 0;
  v.frostDecayAt = 0;
}

export function clearFrostStacks(s: PlayerState): boolean {
  const had = s.frostStacks > 0;
  s.frostStacks = 0;
  s.frostDecayAt = 0;
  return had;
}

/**
 * Decays frost stacks and returns whole HP points of scorch damage
 * for this tick. A scorch window never hurts the player who lit it, and only
 * burns from its `from` (the fire-ultimate ring has reached it). v2.11: damage
 * goes to the earliest-started burning window lit by someone else.
 */
export function settleTick(
  s: PlayerState,
  island: Island | undefined,
  acc: DotAccumulator,
  dtMs: number,
  now: number,
  /** v2.37: the vines of `by` are awake (their owner rooted and past awakeAt); sleeping vines do nothing. */
  isAwake: (by: string) => boolean,
  /** scale-x10: the attack of whoever a damage-over-time is credited to (ATTACK_BASE for someone gone). */
  attackOf: (pid: string) => number,
): DotDamage {
  const out: DotDamage = { scorch: 0, scorchBy: null, vine: [], frostDecayed: false };
  if (!s.alive) return out;
  // v2.20: the freeze ran out — nobody is credited for this ice any more.
  if (s.frozenBy && now >= s.frozenUntil) s.frozenBy = null;

  if (s.frostStacks > 0 && now >= s.frostDecayAt) {
    setFrostStacks(s, s.frostStacks - 1, now);
    out.frostDecayed = true;
  }

  if (island && scorchHurts(island, now, s.id)) {
    out.scorchBy = scorchCreditor(island, now, s.id);
    acc.scorch += (scaledDamage(SCORCH_DPS, out.scorchBy ? attackOf(out.scorchBy) : ATTACK_BASE) * dtMs) / 1000;
    out.scorch = Math.floor(acc.scorch);
    acc.scorch -= out.scorch;
  } else {
    acc.scorch = 0;
  }

  // v2.31: vines hurt everyone but their owner, VINE_DPS_PER_LAYER per layer (through shields, ice and stuns);
  // v2.37: only while their owner is rooted and awake.
  const hurting = new Set<string>();
  for (const v of island?.vines ?? []) {
    if (v.by === s.id || v.layers <= 0 || !isAwake(v.by)) continue;
    hurting.add(v.by);
    // Accumulated in HP·ms (integers) so 20 ticks of 0.1 HP add up to exactly 2, not 1.9999.
    const a = (acc.vine.get(v.by) ?? 0) + scaledDamage(VINE_DPS_PER_LAYER, attackOf(v.by)) * v.layers * dtMs;
    const dmg = Math.floor(a / 1000);
    acc.vine.set(v.by, a - dmg * 1000);
    out.vine.push({ by: v.by, dmg });
  }
  for (const by of acc.vine.keys()) if (!hurting.has(by)) acc.vine.delete(by);
  return out;
}
