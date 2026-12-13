import { WEAPONS, canUlt, rootAwake, vineLayersBiting, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';
import type { Choice } from './mind.js';
import type { Brain, PolicyCoefs } from './profile.js';
import type { Policy3 } from '@typewizard/shared';
import { destScore, features, type Memory } from './board.js';
import { pick } from './random.js';
import { canShield, intentFree, moveDestinations } from './world.js';

/** What `chooseLearned` needs to know. */
export interface LearnedEnv {
  room: Room;
  pid: string;
  brain: Brain;
  s: PlayerState;
  now: number;
  me: Island;
  nearest: Island | undefined;
  /** When I landed on (or spawned at) this island. */
  landedAt: number;
  /** A proactive move was drawn. */
  onMove: () => void;
}

/**
 * v2.32.5: draws the next action — shoot / teleport / shield / ultimate — from the profile's policy: a softmax over the
 * actions that are possible now, with logits from the state (full rage, a frozen enemy, enemy vines under me, time on
 * this island, HP lead, weapon, the enemy's frost stacks). `shoot` is the reference (logit 0).
 */
export function chooseLearned(e: LearnedEnv): Choice | null {
  const { s, now, me, nearest } = e;
  const pol = e.brain.policy!;
  const enemy = nearest && nearest.ownerId !== null ? e.room.getPlayer(nearest.ownerId) : undefined;
  const rage = canUlt(s);
  const dest = moveDestinations(e.room, e.pid, now);
  const lead = enemy ? s.hp - enemy.hp : 0;
  const dwell = now - e.landedAt;
  const logit = (c: PolicyCoefs): number =>
    c.b0 +
    (rage ? c.rage : 0) +
    (enemy && enemy.frozenUntil > now ? c.frozen : 0) +
    (vineLayersBiting(me, e.pid, (by) => rootAwake(e.room.getPlayer(by), now)) > 0 ? c.vine : 0) +
    (dwell >= 10_000 ? c.i10 : dwell >= 5000 ? c.i510 : dwell >= 2000 ? c.i25 : 0) +
    (lead < -100 ? c.behind : lead > 100 ? c.ahead : 0) +
    // docs/SPEC-star-staff.md: a staff the model was not fitted on (the star staff) counts as the wand
    (s.weapon === 'wand' ? 0 : ((c[`w_${s.weapon}` as keyof PolicyCoefs] as number | undefined) ?? 0)) +
    (enemy ? (enemy.frostStacks >= 2 ? c.e2 : enemy.frostStacks === 1 ? c.e1 : 0) : 0);
  const opts: { act: 'shoot' | 'teleport' | 'shield' | 'ult'; z: number }[] = [];
  if (nearest) opts.push({ act: 'shoot', z: 0 });
  if (dest.length) opts.push({ act: 'teleport', z: logit(pol.teleport) });
  if (canShield(s, now)) opts.push({ act: 'shield', z: logit(pol.shield) });
  if (nearest && rage) opts.push({ act: 'ult', z: logit(pol.ult) });
  if (!opts.length) return null;
  const top = Math.max(...opts.map((o) => o.z));
  const w = opts.map((o) => Math.exp(o.z - top));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  let pickAct = opts[opts.length - 1]!.act;
  for (let i = 0; i < opts.length; i++) {
    r -= w[i]!;
    if (r <= 0) {
      pickAct = opts[i]!.act;
      break;
    }
  }
  switch (pickAct) {
    case 'ult': {
      // v2.35.0: an ultimate that reaches every island needs no aim (brain.globalUltAtEnemy)
      const u = WEAPONS[s.weapon].ult;
      const at = ultAtEnemy(e.brain, s.weapon);
      if ((u.scorchAll || u.seedAll) && Math.random() >= at) {
        const other = pick(e.room.islands.filter((i) => i.id !== me.id));
        if (other) return { island: other, upper: true, why: 'ult' };
      }
      return { island: nearest!, upper: true, why: 'ult' };
    }
    case 'teleport': {
      e.onMove();
      return { island: pick(dest)!, upper: false, why: 'move' };
    }
    case 'shield':
      return { island: me, upper: false, why: 'reply' };
    default:
      return { island: nearest!, upper: false, why: 'shoot' };
  }
}

/** v2.35.0 / docs/SPEC-bot-human3.md: the chance a fire / vine ultimate (it reaches every island) is typed at the enemy's island. */
function ultAtEnemy(b: Brain, w: string): number {
  const g = b.globalUltAtEnemy;
  if (g === undefined) return 1;
  return typeof g === 'number' ? g : (g[w as 'fire' | 'vine'] ?? 1);
}

/** Draws one item by softmax over `z`. */
function softmaxPick<T>(items: readonly T[], z: readonly number[]): T {
  const top = Math.max(...z);
  const w = z.map((v) => Math.exp(v - top));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    r -= w[i]!;
    if (r <= 0) return items[i]!;
  }
  return items[items.length - 1]!;
}

/**
 * docs/SPEC-wind-staff.md §3: a wind staff bot leans towards islands near its enemy (the gust hurts more up close): each
 * destination's score loses this much per 100 world units from the nearest living enemy (0.5: an island 300 nearer is
 * e^1.5 ≈ 4.5 × as likely).
 */
export const WIND_NEAR_PULL = 0.5;
/** docs/SPEC-wind-staff.md §3: and a bot facing a wind staff leans away from it, as much: + this per 100 units from that enemy. */
export const WIND_FAR_PUSH = 0.5;

/** docs/SPEC-bot-human3.md §2: where a teleport goes — one score per empty island (name length, burning, my vines). */
export function pickDestination(room: Room, pid: string, now: number, pol: Policy3): Island | null {
  const cands = intentFree(room, pid, now);
  if (!cands.length) return null;
  const z = destScore(room, pid, cands, now, pol.dest);
  const me = room.getPlayer(pid);
  const foes = room.islands.filter((i) => i.ownerId !== null && i.ownerId !== pid && room.isLivingEnemyOf(pid, i.ownerId));
  const dist = (a: Island, b: Island) => Math.hypot(a.x - b.x, a.y - b.y);
  // docs/SPEC-wind-staff.md §3: with the wind staff, towards the nearest enemy
  if (me && WEAPONS[me.weapon]?.gust && foes.length) {
    cands.forEach((c, k) => {
      z[k] = z[k]! - (WIND_NEAR_PULL * Math.min(...foes.map((f) => dist(f, c)))) / 100;
    });
  }
  // … and against an enemy with the wind staff, away from them (each such enemy pushes)
  const winds = foes.filter((f) => {
    const p = f.ownerId ? room.getPlayer(f.ownerId) : undefined;
    return !!p && !!WEAPONS[p.weapon]?.gust;
  });
  for (const w of winds) {
    cands.forEach((c, k) => {
      z[k] = z[k]! + (WIND_FAR_PUSH * dist(w, c)) / 100;
    });
  }
  return softmaxPick(cands, z);
}

/**
 * docs/SPEC-bot-human3.md §1: the human3 next action — a softmax over the possible actions with logits from the full-state
 * features (board.ts), the ones and coefficients of the fit; the destination of a move from `pickDestination`.
 */
export function chooseLearned3(e: LearnedEnv, pol: Policy3, mem: Memory): Choice | null {
  const { s, now, me, nearest } = e;
  const f = features(e.room, e.pid, s, now, me, e.landedAt, mem);
  const x = pol.features.map((n) => f[n] ?? 0);
  const z = (c: readonly number[]) => c.reduce((a, v, k) => a + v * x[k]!, 0);
  // docs/SPEC-wind-staff.md: no move while pinned by the wind staff's ultimate
  const canMove = intentFree(e.room, e.pid, now).length > 0 && now >= (s.pinnedUntil ?? 0);
  const opts: { act: 'shoot' | 'teleport' | 'shield' | 'ult'; z: number }[] = [];
  if (nearest) opts.push({ act: 'shoot', z: 0 });
  if (canMove) opts.push({ act: 'teleport', z: z(pol.teleport) });
  if (canShield(s, now)) opts.push({ act: 'shield', z: z(pol.shield) });
  if (nearest && canUlt(s)) opts.push({ act: 'ult', z: z(pol.ult) });
  if (!opts.length) return null;
  const act = softmaxPick(opts, opts.map((o) => o.z)).act;
  switch (act) {
    case 'ult': {
      const u = WEAPONS[s.weapon].ult;
      const at = ultAtEnemy(e.brain, s.weapon);
      if ((u.scorchAll || u.seedAll) && Math.random() >= at) {
        const other = pick(e.room.islands.filter((i) => i.id !== me.id));
        if (other) return { island: other, upper: true, why: 'ult' };
      }
      return { island: nearest!, upper: true, why: 'ult' };
    }
    case 'teleport': {
      const dest = pickDestination(e.room, e.pid, now, pol);
      if (!dest) return nearest ? { island: nearest, upper: false, why: 'shoot' } : null;
      e.onMove();
      return { island: dest, upper: false, why: 'move' };
    }
    case 'shield':
      return { island: me, upper: false, why: 'reply' };
    default:
      return { island: nearest!, upper: false, why: 'shoot' };
  }
}
