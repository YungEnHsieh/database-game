/**
 * docs/SPEC-newcomer-path.md §1.3: the reward page's queue. Anything that earns the player a reward pushes one; the
 * overlay (components/RewardOverlay.tsx) shows the first and shifts it when closed. Client only: nothing is stored.
 */
import { COIN_TAG_COINS, SHOP_BY_ID, SHOP_ITEMS, WEAPON_UNLOCK, type CoinTag, type OutfitData, type WeaponId } from '@typewizard/shared';
import { Store } from './ui/store.js';

export type Reward =
  /** A level-up; `weapon` when it crossed a weapon's level gate (WEAPON_UNLOCK `{ level }`; the Fire Staff at Lv 3). */
  | { theme: 'level'; from: number; to: number; weapon?: WeaponId }
  /** A shop purchase completed an outfit set (hat + body of the same `set`). */
  | { theme: 'set'; set: string }
  /** docs/SPEC-quest-reward.md: this match finished all three daily quests (its coin tags hold `questAll`). */
  | { theme: 'quests' }
  /** docs/SPEC-pve-flawless.md §4: a dungeon run granted an avatar frame (`dgEnd.award.frame`). */
  | { theme: 'frame'; frame: string };

export const rewards = new Store<Reward[]>([]);

export function pushReward(r: Reward): void {
  rewards.set([...rewards.get(), r]);
}

/** Drop the reward on screen (the next one, if any, shows). */
export function shiftReward(): void {
  rewards.set(rewards.get().slice(1));
}

/** §1.3: the weapon gates by level (`WEAPON_UNLOCK` `{ level }`; today only the Fire Staff at Lv 3), lowest first. */
const LEVEL_GATES: readonly { weapon: WeaponId; level: number }[] = (Object.entries(WEAPON_UNLOCK) as [WeaponId, (typeof WEAPON_UNLOCK)[WeaponId]][])
  .flatMap(([weapon, g]) => (g && 'level' in g ? [{ weapon, level: g.level }] : []))
  .sort((a, b) => a.level - b.level);

/**
 * §1.3: the one reward a match's level-up earns (`from` → `to`, the levels before and after it), with `weapon` when it
 * crossed a weapon's level gate (`from < gate ≤ to`); null when no level was gained.
 */
export function levelReward(from: number, to: number): Reward | null {
  if (!(to > from)) return null;
  const gate = LEVEL_GATES.find((g) => from < g.level && g.level <= to);
  return gate ? { theme: 'level', from, to, weapon: gate.weapon } : { theme: 'level', from, to };
}

/**
 * docs/SPEC-quest-reward.md §1.1: the rewards a public match's results queue once the XP bar has run, in order — the
 * level-up (levelReward) first, then `quests` when the coin tags hold `questAll` (the server pays it once a day).
 */
export function matchRewards(levelBefore: number, levelAfter: number, tags: readonly { tag: CoinTag }[] | undefined): Reward[] {
  const out: Reward[] = [];
  const level = levelReward(levelBefore, levelAfter);
  if (level) out.push(level);
  if (tags?.some((g) => g.tag === 'questAll')) out.push({ theme: 'quests' });
  return out;
}

/**
 * docs/SPEC-pve-flawless.md §4: the rewards a dungeon run's result card queues once its XP bar has run, in order — the
 * level-up (levelReward) first, then the frame the run granted (`award.frame`).
 */
export function runRewards(levelBefore: number, levelAfter: number, frame: string | null | undefined): Reward[] {
  const out: Reward[] = [];
  const level = levelReward(levelBefore, levelAfter);
  if (level) out.push(level);
  if (frame) out.push({ theme: 'frame', frame });
  return out;
}

/** The daily quests' icons (sprites/event_*.webp): crossed swords, the banner, the target, the ticked scroll — the lobby's 活動 list and the `quests` page. */
export const QUEST_ICON = { daily: 'event_win.webp', matches: 'event_matches.webp', hits: 'event_hits.webp', all: 'event_all.webp' } as const;

/** docs/SPEC-quest-reward.md §1.2: the three daily quests in the lobby's order, each with its coin tag. */
export const QUEST_ROWS = [
  { quest: 'daily', tag: 'daily' },
  { quest: 'matches', tag: 'questMatches' },
  { quest: 'hits', tag: 'questHits' },
] as const satisfies readonly { quest: string; tag: CoinTag }[];

/** §1.2: the day's quest coins in all (the three quests + the completion bonus), from COIN_TAG_COINS. */
export const QUEST_DAY_COINS: number = QUEST_ROWS.reduce((s, r) => s + COIN_TAG_COINS[r.tag], 0) + COIN_TAG_COINS.questAll;

/** §1.3 the `level` page's next goal: a weapon that comes at `level` (`gate`), or one the shop sells from `level` (`shop`). */
export interface NextGoal {
  kind: 'gate' | 'shop';
  weapon: WeaponId;
  level: number;
}

/**
 * §1.3: at `level`, owning `owned`, the next goal — a level-gated weapon not reached yet; else the lowest-level shop weapon
 * (WEAPON_UNLOCK `{ item }`, on sale) whose item's level is above `level` and that is not owned; else null.
 */
export function nextGoal(level: number, owned: readonly string[]): NextGoal | null {
  const gate = LEVEL_GATES.find((g) => g.level > level);
  if (gate) return { kind: 'gate', weapon: gate.weapon, level: gate.level };
  let best: NextGoal | null = null;
  for (const [weapon, g] of Object.entries(WEAPON_UNLOCK) as [WeaponId, (typeof WEAPON_UNLOCK)[WeaponId]][]) {
    if (!g || !('item' in g) || owned.includes(g.item)) continue;
    const item = SHOP_BY_ID[g.item];
    if (!item || item.unlisted || item.price === null || item.level <= level) continue;
    if (!best || item.level < best.level) best = { kind: 'shop', weapon, level: item.level };
  }
  return best;
}

/** An outfit set's two pieces (hat and body), from the catalog; null when the set lacks one of them. */
export function setPieces(set: string): { hat: string; body: string } | null {
  const of = (part: OutfitData['part']) => SHOP_ITEMS.find((i) => i.kind === 'outfit' && (i.data as OutfitData).set === set && (i.data as OutfitData).part === part)?.id;
  const hat = of('hat');
  const body = of('body');
  return hat && body ? { hat, body } : null;
}

/**
 * §1.3: the set a purchase completed — `item` is an outfit piece and, with the purchase, the hat and body of its set are owned
 * together for the first time (`before`: the owned ids before buying, `after`: after). null otherwise.
 */
export function completedSet(itemId: string, before: readonly string[], after: readonly string[]): string | null {
  const item = SHOP_BY_ID[itemId];
  if (item?.kind !== 'outfit') return null;
  const set = (item.data as OutfitData).set;
  const p = setPieces(set);
  if (!p) return null;
  const both = (owned: readonly string[]) => owned.includes(p.hat) && owned.includes(p.body);
  return both(after) && !both(before) ? set : null;
}
