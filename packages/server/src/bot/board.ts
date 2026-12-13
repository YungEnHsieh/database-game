import { RAGE_MAX, rootAwake, scorchHurts, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';

/**
 * docs/SPEC-bot-human3.md: what the human3 brain sees, computed the way scripts/human2/state3.mjs + cv3.mjs computed it from real
 * players' matches (the same names, the same definitions), so the fitted coefficients mean the same thing here.
 */

/** What a bot remembers between words: its last action, its last shot's result, when it was last hurt (from the room's events). */
export class Memory {
  last: 'shoot' | 'teleport' | 'shield' | 'ult' | null = null;
  lastHit: boolean | null = null;
  hurtAt = -Infinity;
  private seen = 0;
  /** My own shots that count for `lastHit` (not ultimates, not the vine ultimate's seeds). */
  private readonly mine = new Set<number>();

  constructor(
    private readonly room: Room,
    private readonly pid: string,
  ) {}

  /** Reads the events since the last call (none when the room does not record); called every tick, so `now` is when they happened. */
  update(now: number): void {
    const ev = this.room.events;
    for (; this.seen < ev.length; this.seen++) {
      const e = ev[this.seen]!;
      if (e.type === 'submit' && e.pid === this.pid && e.outcome === 'ok' && e.action) this.last = e.action;
      else if (e.type === 'shot' && e.pid === this.pid && !e.ult && !e.seed) this.mine.add(e.shot);
      else if (e.type === 'shotResult') {
        if (this.mine.delete(e.shot)) this.lastHit = e.result === 'hit';
        if (e.victim === this.pid && e.result === 'hit' && e.dmg > 0) this.hurtAt = now;
      } else if (e.type === 'dot' && e.pid === this.pid && e.dmg > 0) this.hurtAt = now;
    }
  }
}

const lg = Math.log1p;
const layersOf = (i: Island | undefined, by: string): number => i?.vines.find((v) => v.by === by)?.layers ?? 0;

/** Every feature the human3 policy may use, by name (scripts/human2/cv3.mjs `F`). */
export function features(room: Room, pid: string, s: PlayerState, now: number, me: Island, landedAt: number, mem: Memory): Record<string, number> {
  const enemy = room.players().find((p) => p.id !== pid && room.isLivingEnemyOf(pid, p.id));
  const en = enemy ? room.islandById(enemy.islandId) : undefined;
  const hp = s.hpMax ? s.hp / s.hpMax : 1;
  const ehp = enemy && enemy.hpMax ? enemy.hp / enemy.hpMax : 1;
  const dwell = now - landedAt;
  const incoming = room.shots.filter((sh) => sh.pid !== pid && !sh.seed && sh.arriveAt > now && (sh.to === s.islandId || sh.markPid === pid));
  // the enemy is half way through typing my island's name (the aim line the client draws)
  const typed = enemy?.input.toLowerCase() ?? '';
  const name = me.name.toLowerCase();
  const aiming = typed.length > 0 && name.startsWith(typed) && typed.length >= name.length / 2;
  const f: Record<string, number> = {
    b0: 1,
    rage: s.rage >= RAGE_MAX ? 1 : 0,
    frozen: enemy && enemy.frozenUntil > now ? 1 : 0,
    vine: enemy && layersOf(me, enemy.id) > 0 ? 1 : 0,
    i25: dwell >= 2000 && dwell < 5000 ? 1 : 0,
    i510: dwell >= 5000 && dwell < 10000 ? 1 : 0,
    i10: dwell >= 10000 ? 1 : 0,
    behind: hp - ehp < -1 / 15 ? 1 : 0,
    ahead: hp - ehp > 1 / 15 ? 1 : 0,
    e1: enemy?.frostStacks === 1 ? 1 : 0,
    e2: (enemy?.frostStacks ?? 0) >= 2 ? 1 : 0,
    ragePct: s.rage >= RAGE_MAX ? 0 : s.rage / RAGE_MAX,
    hp,
    enemyHp: ehp,
    hpLow: hp < 0.3 ? 1 : 0,
    enemyHpLow: ehp < 0.3 ? 1 : 0,
    m1: s.frostStacks === 1 ? 1 : 0,
    m2: s.frostStacks >= 2 ? 1 : 0,
    rooted: s.rooted && now < s.rooted.awakeAt ? 1 : 0,
    awake: rootAwake(s, now) ? 1 : 0,
    myVinesHere: lg(layersOf(me, pid)),
    myVinesOnEnemy: lg(layersOf(en, pid)),
    enemyAwake: enemy && rootAwake(enemy, now) && layersOf(me, enemy.id) > 0 ? 1 : 0,
    burningHere: scorchHurts(me, now, pid) ? 1 : 0,
    enemyBurning: en && en.scorches.some((w) => w.by === pid && now >= w.from && now < w.until) ? 1 : 0,
    inc: incoming.length ? 1 : 0,
    incUlt: incoming.some((sh) => sh.ult) ? 1 : 0,
    incFrost: incoming[0]?.weapon === 'frost' ? 1 : 0,
    incFire: incoming[0]?.weapon === 'fire' ? 1 : 0,
    aiming: aiming ? 1 : 0,
    marked: incoming.some((sh) => sh.markPid === pid) ? 1 : 0,
    shieldReady: now >= s.shieldCdUntil && now >= s.shieldUntil ? 1 : 0,
    enemyShield: enemy && enemy.shieldUntil > now ? 1 : 0,
    enemyRage: enemy ? enemy.rage / RAGE_MAX : 0,
    lastTp: mem.last === 'teleport' ? 1 : 0,
    lastShield: mem.last === 'shield' ? 1 : 0,
    lastUlt: mem.last === 'ult' ? 1 : 0,
    lastHit: mem.lastHit === true ? 1 : 0,
    lastMiss: mem.lastHit === false ? 1 : 0,
    hurt2s: now - mem.hurtAt < 2000 ? 1 : 0,
  };
  for (const w of ['fire', 'frost', 'thunder', 'vine'] as const) {
    f[`w_${w}`] = s.weapon === w ? 1 : 0;
    f[`ew_${w}`] = enemy?.weapon === w ? 1 : 0;
  }
  return f;
}

/** A teleport destination's features (scripts/human2/cv-dest.mjs `DF`; the name's length is relative to the shortest candidate). */
export function destScore(room: Room, pid: string, cands: Island[], now: number, coef: Readonly<Record<string, number>>): number[] {
  const minLen = Math.min(...cands.map((i) => i.name.length));
  return cands.map(
    (i) => (coef.len ?? 0) * (i.name.length - minLen) + (coef.burning ?? 0) * (scorchHurts(i, now, pid) ? 1 : 0) + (coef.mine ?? 0) * lg(layersOf(i, pid)) + (coef.theirs ?? 0) * lg(i.vines.filter((v) => v.by !== pid).reduce((a, v) => a + v.layers, 0)),
  );
}
