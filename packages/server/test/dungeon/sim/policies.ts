/**
 * docs/SPEC-pve-m3-sim.md §1.3: how the fake player plays — a policy is a function from the state of the field (what a
 * client holds: `DungeonState`, positions by `moveAt`) to the next word to type, or null (nothing to type yet). A policy
 * that remembers what it saw (`timed`) also reads every message the room sends. Policies are added, never changed: a new
 * way of playing is a new entry of POLICIES — but for docs/SPEC-pve-stage2.md §5 (appendix, decision 19): `dodge` (and
 * `timed` with it) took two rules for the sporebloom's spore and the greathorn's charge, which read only those two marks
 * and the blooms' range, so stage 1 plays exactly as before.
 *
 * docs/SPEC-pve-full-view.md §6: a policy knows only what a player sees (`Sight`): it may aim at a monster only while its
 * name plate is on screen — its centre inside the camera's frame (one that just entered, still outside it, is not).
 * Spores and charges are seen whoever winds them up (their flight, their line).
 * docs/SPEC-pve-stump-summon.md took the root spike away, and with it the rules of `dodge` and `timed` that read it: the
 * two now play alike (kept apart for the tables, and for rules of their own to come).
 *
 * `dodge` (and so `timed`) shoots sporeblooms first (owner's rule, 2026-11-27: a player fells the bloom that keeps
 * marking him before the monsters still far off): unless a monster that is no sporebloom is within BLOOM_FIRST_NEAR of
 * my circle, its shot and ultimate go to the nearest sporebloom it can target (`dodgeTarget`); `basic` stays the naive
 * baseline (always the nearest). Stage 1 has no sporebloom: it plays as before.
 *
 * docs/SPEC-pve-spore-flies.md §5: a spore, once cast, lands whatever becomes of its bloom — `dodge` (and `timed`) no
 * longer tries to fell the bloom whose spore marks its circle: a spore on my circle is "teleport, else shield" at once.
 * The charge's rule (fell the greathorn in its telegraph if there is time) and the melee rule are as they were. The spores
 * whose bloom has left (`DungeonState.spores`) are marks like any other.
 */
import {
  DUNGEON,
  MONSTERS,
  RAGE_MAX,
  SHOT_BASE_MS,
  SHOT_SPEED,
  TELEPORT_DELAY_MS,
  WEAPONS,
  inRange,
  moveAt,
  moveEnd,
  scaledDamage,
  type DungeonCircle,
  type DungeonMonster,
  type DungeonS2C,
  type DungeonState,
} from '@typewizard/shared';

/** What a word is for. Shots and ultimates name a monster, teleports and shields a circle. */
export type Intent =
  | { kind: 'shot' | 'ult'; word: string; monsterId: number }
  | { kind: 'teleport' | 'shield'; word: string; circleId: number };

export type Policy = (s: DungeonState, see: Sight) => Intent | null;

/**
 * docs/SPEC-pve-full-view.md §6: what the player sees of the monsters. `plate(m)`: its name plate is on screen (its centre
 * inside the camera's frame now). `canTarget(m)`: a name to type — its plate on screen and the name not put away (empty).
 */
export interface Sight {
  plate(m: DungeonMonster): boolean;
  canTarget(m: DungeonMonster): boolean;
}

/** Everything is in sight (tests that are not about the frame). */
export const ALL_SEEN: Sight = { plate: () => true, canTarget: (m) => !!m.name };

/** The circle I stand on, or land on while a teleport channels (the one monsters will be heading for). */
const myCircle = (s: DungeonState): DungeonCircle => s.circles[s.wizard.teleportTo ?? s.wizard.circleId]!;

const distTo = (m: DungeonMonster, c: { x: number; y: number }, now: number) => {
  const p = moveAt(m.move, now);
  return Math.hypot(p.x - c.x, p.y - c.y);
};

/**
 * The monster nearest my circle that can be targeted (a name not put away, known to the player) — of those `only` lets
 * through, if given; ties: the lower id.
 */
function nearest(s: DungeonState, see: Sight, only?: (m: DungeonMonster) => boolean): DungeonMonster | null {
  const c = myCircle(s);
  let best: DungeonMonster | null = null;
  let bd = Infinity;
  for (const m of s.monsters) {
    if (!see.canTarget(m) || (only && !only(m))) continue;
    const d = distTo(m, c, s.now);
    if (d < bd || (d === bd && best && m.id < best.id)) {
      bd = d;
      best = m;
    }
  }
  return best;
}

/** A shot at `m`; full resonance: the ultimate at it. */
function shootAt(s: DungeonState, m: DungeonMonster | null): Intent | null {
  if (!m) return null;
  if (s.wizard.rage >= RAGE_MAX) return { kind: 'ult', word: m.name.toUpperCase(), monsterId: m.id };
  return { kind: 'shot', word: m.name, monsterId: m.id };
}

/** `basic`: always the nearest monster that can be targeted; full resonance: the ultimate at it. Never teleports or shields. */
export const basic: Policy = (s, see) => shootAt(s, nearest(s, see));

/**
 * Monsters at the edge of my circle winding up a blow or resting after one. The state has no "resting" flag; a client
 * reads it as: its route has ended exactly at the edge (centre CIRCLE_R + its radius from the circle's centre) and it is
 * not winding up a summon. Outer rings stand further out and never strike.
 */
function atMyEdge(s: DungeonState): number {
  const c = s.circles[s.wizard.circleId]!;
  let n = 0;
  for (const m of s.monsters) {
    if (m.windup) {
      if (m.windup.attack === 'melee' && m.windup.circleId === c.id) n++;
      continue;
    }
    if (s.now < moveEnd(m.move)) continue;
    if (Math.abs(distTo(m, c, s.now) - (DUNGEON.CIRCLE_R + MONSTERS[m.kind].radius)) < 0.5) n++;
  }
  return n;
}

/**
 * Of `circles`, the one farthest from the pack: the one whose nearest monster is farthest away (ties: the larger sum of
 * distances to all monsters, then the first listed).
 */
function farthestOf(s: DungeonState, circles: readonly DungeonCircle[]): DungeonCircle {
  let best: DungeonCircle | null = null;
  let bMin = -1;
  let bSum = -1;
  for (const c of circles) {
    let min = Infinity;
    let sum = 0;
    for (const m of s.monsters) {
      const d = distTo(m, c, s.now);
      min = Math.min(min, d);
      sum += d;
    }
    if (min > bMin || (min === bMin && sum > bSum)) {
      best = c;
      bMin = min;
      bSum = sum;
    }
  }
  return best!;
}

/** A spore or a charge being wound up, as the player sees it. */
interface Mark {
  monsterId: number;
  attack: 'shot' | 'charge';
  circleId: number;
  landsAt: number;
  /** Where it comes from (a spore: the bloom; a charge: its line's start). */
  from: { x: number; y: number };
  /** The monster that wound it up; null: a spore whose bloom has left (docs/SPEC-pve-spore-flies.md). */
  m: DungeonMonster | null;
}

/** docs/SPEC-pve-stage2.md §5: every spore and charge not landed yet (its monster inside the frame or not: the flight and the line show). */
function marks(s: DungeonState): Mark[] {
  const out: Mark[] = [];
  for (const m of s.monsters) {
    const w = m.windup;
    if (!w || (w.attack !== 'shot' && w.attack !== 'charge') || w.landsAt <= s.now) continue;
    const from = w.line ? { x: w.line.from[0], y: w.line.from[1] } : moveAt(m.move, s.now);
    out.push({ monsterId: m.id, attack: w.attack, circleId: w.circleId, landsAt: w.landsAt, from, m });
  }
  // docs/SPEC-pve-spore-flies.md: the spores whose bloom has left still fly (and still mark their circle)
  for (const sp of s.spores ?? []) if (sp.landsAt > s.now) out.push({ monsterId: sp.monsterId, attack: 'shot', circleId: sp.circleId, landsAt: sp.landsAt, from: sp.from, m: null });
  return out;
}

/** docs/SPEC-pve-stage2.md §5: a spore or a charge marks circle `id` and has not landed yet. */
const marked = (s: DungeonState, id: number) => marks(s).some((k) => k.circleId === id);

/** The sporeblooms the player can place: those whose plate shows, and those whose spore is in flight now (drawn from them). */
function located(s: DungeonState, see: Sight): { id: number; p: { x: number; y: number } }[] {
  const out = new Map<number, { x: number; y: number }>();
  for (const m of s.monsters) if (MONSTERS[m.kind].shot && see.plate(m)) out.set(m.id, moveAt(m.move, s.now));
  // (a spore whose bloom has left places no bloom: there is none there any more)
  for (const k of marks(s)) if (k.attack === 'shot' && k.m) out.set(k.monsterId, k.from);
  return [...out].map(([id, p]) => ({ id, p }));
}

/** docs/SPEC-pve-stage2.md §5: the sporeblooms the player can place whose range covers circle `c`. */
function bloomsOver(s: DungeonState, see: Sight, c: DungeonCircle): number {
  const range = MONSTERS.bloom.shot!.range;
  return located(s, see).filter((b) => inRange(b.p, c, range)).length;
}

/**
 * Where a teleport goes: the other circle farthest from the pack — docs/SPEC-pve-stage2.md §5: of those not marked by a
 * spore or a charge first, then the ones covered by the fewest sporeblooms the player can place (with none of these, as
 * stage 1: every other circle).
 */
function farthestCircle(s: DungeonState, see: Sight): DungeonCircle {
  const here = s.wizard.circleId;
  let best: DungeonCircle[] = [];
  let bKey = Infinity;
  for (const c of s.circles) {
    if (c.id === here) continue;
    const key = (marked(s, c.id) ? 1_000_000 : 0) + bloomsOver(s, see, c);
    if (key < bKey) (best = [c]), (bKey = key);
    else if (key === bKey) best.push(c);
  }
  return farthestOf(s, best);
}

/**
 * docs/SPEC-pve-stage2.md §5: bolts at monster `m` typed one after the other from `from` (the typist's word time each) —
 * when the last word is typed and when its bolt lands (the staff's flight), the bolts already flying counted in. Its name
 * put away: nothing to type, it falls when the last bolt flying at it lands.
 */
function fellAt(s: DungeonState, m: DungeonMonster, from: number, info: TypistInfo): { typed: number; lands: number } {
  // (only a monster whose name the player knows: `dodgeMarks` asks only of those)
  const w = s.wizard;
  const wd = WEAPONS[w.weapon];
  const flying = s.bolts.filter((b) => b.monsterId === m.id);
  if (!m.name) return { typed: from, lands: flying.reduce((t, b) => Math.max(t, b.arriveAt), from) };
  const dmg = scaledDamage(wd.power, w.attack);
  const words = Math.max(1, Math.ceil((m.hp - flying.length * dmg) / dmg));
  const here = s.circles[w.circleId]!;
  const flight = wd.castMs ?? Math.round((SHOT_BASE_MS + distTo(m, here, s.now) / SHOT_SPEED) / wd.speedMul);
  const typed = from + words * info.wordMs(m.name.length);
  return { typed, lands: typed + flight };
}

/**
 * docs/SPEC-pve-stage2.md §5, `dodge`'s two new rules (one for the spore, one for the charge; never while a teleport
 * channels): my circle is marked by spores or a charge that my shield will not cover. docs/SPEC-pve-spore-flies.md §5: a
 * spore among them cannot be stopped (felling its bloom no longer does) — straight to the teleport below. Charges only: if
 * I can fell every greathorn that marked it before its blow lands (one after the other, earliest blow
 * first; only monsters whose name I can type): a shot at the first of them. Else a teleport (`farthestCircle`) — unless
 * typed now it would not land before the earliest blow: then the shield when it is off cooldown, else the teleport all the
 * same (appendix, decision 21). As the spike rule was: the room decides whether it was in time.
 */
function dodgeMarks(s: DungeonState, see: Sight, info: TypistInfo): Intent | null {
  const w = s.wizard;
  if (w.teleportTo !== null) return null;
  const here = s.circles[w.circleId]!;
  const threats = marks(s)
    .filter((k) => k.circleId === here.id && !(k.landsAt < w.shieldUntil))
    .sort((a, b) => a.landsAt - b.landsAt || a.monsterId - b.monsterId);
  if (!threats.length) return null;
  let t = s.now;
  let fells = true;
  for (const k of threats) {
    const m = k.m;
    if (k.attack === 'shot' || !m) {
      fells = false;
      break;
    }
    if (m.name && !see.canTarget(m)) {
      fells = false;
      break;
    }
    const f = fellAt(s, m, t, info);
    if (f.lands >= k.landsAt) {
      fells = false;
      break;
    }
    // the next monster's words start once this one's are typed (its bolt flies meanwhile)
    t = f.typed;
  }
  if (fells) {
    const m = threats.map((k) => k.m).find((x) => x?.name);
    return m ? { kind: 'shot', word: m.name, monsterId: m.id } : null;
  }
  const first = threats[0]!.landsAt;
  const to = farthestCircle(s, see);
  const late = s.now + info.wordMs(to.name.length) + TELEPORT_DELAY_MS >= first;
  if (late && s.now >= w.shieldCdUntil) return { kind: 'shield', word: here.name, circleId: here.id };
  return { kind: 'teleport', word: to.name, circleId: to.id };
}

/**
 * A monster that is no sporebloom this close to my circle's centre (or closer) is shot before any bloom. The first
 * wording of the rule — "nothing at my circle's edge" — left the mosslings walking up unshot until they struck and made
 * the fake player worse than `basic`'s target (woods-2, 45 wpm: 63 % → 60 %); 300 (a mossling's five seconds) measured
 * best of 200 / 300 / 450 (the same cell: 83 %).
 */
export const BLOOM_FIRST_NEAR = 300;

/**
 * `dodge`'s target (owner's rule, 2026-11-27): the sporebloom nearest my circle that the player can target (its plate on
 * screen: `see`), ties the lower id — unless a monster that is no sporebloom, that he can
 * target, is within BLOOM_FIRST_NEAR of my circle: then, and with no such bloom, the nearest monster, as `basic`.
 */
export function dodgeTarget(s: DungeonState, see: Sight): DungeonMonster | null {
  const walker = nearest(s, see, (m) => !MONSTERS[m.kind].shot);
  if (!walker || distTo(walker, myCircle(s), s.now) > BLOOM_FIRST_NEAR) {
    const bloom = nearest(s, see, (m) => !!MONSTERS[m.kind].shot);
    if (bloom) return bloom;
  }
  return nearest(s, see);
}

/** The crowd that sends `dodge` away: this many monsters winding up or resting at my circle's edge. */
export const CROWD = 3;

/**
 * `dodge`: these rules, in this order (the first two never while a teleport channels — I am leaving already):
 * - docs/SPEC-pve-stage2.md §5: my circle is marked by a spore or a charge that my shield will not cover (`dodgeMarks`);
 * - CROWD or more monsters winding up or resting at my circle's edge: a teleport to the circle farthest from the pack;
 * - else a shot (full resonance: the ultimate) at `dodgeTarget` — sporeblooms first while nothing else is near.
 * Teleports go to `farthestCircle` (stage 2: circles not marked, then those covered by the fewest sporeblooms first). (Its first rule, for the root spike, went
 * with the spike: docs/SPEC-pve-stump-summon.md.)
 */
export function dodge(info: TypistInfo): Policy {
  return (s, see) => {
    const w = s.wizard;
    if (w.teleportTo === null) {
      const marks = dodgeMarks(s, see, info);
      if (marks) return marks;
      if (atMyEdge(s) >= CROWD) {
        const to = farthestCircle(s, see);
        return { kind: 'teleport', word: to.name, circleId: to.id };
      }
    }
    return shootAt(s, dodgeTarget(s, see));
  };
}

/** What a policy may know of the typist that plays it (a player knows how fast they type). */
export interface TypistInfo {
  /** Expected time from deciding a word of `letters` letters to its submit: the pause before it plus its keys. */
  wordMs: (letters: number) => number;
}

/** One run's player: decides the next word; `see` gets every message the room sends, in order, with the server time it is about. */
export interface Player {
  decide: Policy;
  see?: (msg: DungeonS2C, at: number) => void;
}

/**
 * `timed` (the player who has learned the stage): it used to raise the shield ahead of a root spike from the spike-caster's
 * fixed rhythm; with the spike gone (docs/SPEC-pve-stump-summon.md) it plays as `dodge` — the summon's rhythm asks nothing
 * of the wizard's circle. Kept as its own entry (the tables keep their rows; a rule of its own may come back).
 */
export function timed(info: TypistInfo): Player {
  return { decide: dodge(info) };
}

/** Every policy, as a maker of one run's player. */
export const POLICIES = {
  basic: (): Player => ({ decide: basic }),
  dodge: (info: TypistInfo): Player => ({ decide: dodge(info) }),
  timed,
} as const satisfies Record<string, (info: TypistInfo) => Player>;
export type PolicyId = keyof typeof POLICIES;
export const POLICY_IDS = Object.keys(POLICIES) as PolicyId[];
