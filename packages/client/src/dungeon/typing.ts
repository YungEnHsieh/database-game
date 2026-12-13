/**
 * docs/SPEC-pve-m1-slice.md §4.1, §4.2: what the player's buffer names on the dungeon map — the same matching as a match
 * (`caseKey`: all lower case or all capitals; the current name or an old one still in grace), monsters before circles.
 * Pure (no DOM, no Pixi): the page predicts a teleport with it, the scene lights the plates with it.
 */
import { caseKey, isAllCaps, type GraceName } from '@typewizard/shared';

/** Something with a name the player can type: a circle or a monster. */
export interface Target {
  on: 'circle' | 'monster';
  id: number;
  /** '' : cannot be targeted (a monster already doomed by the bolts in flight, §4.3). */
  name: string;
  graceNames: readonly GraceName[];
}

export const targetKey = (t: Pick<Target, 'on' | 'id'>): string => `${t.on}:${t.id}`;

export interface Prefix {
  len: number;
  /** It fits only an old name in grace (the old name is never shown). */
  old: boolean;
  /** Length of the name it fits. */
  total: number;
}

/** How `prefix` fits this target's names (null: not at all, or an empty / mixed-case prefix). Same rule as shared `matchPrefix`. */
export function prefixOf(t: Target, prefix: string, now: number): Prefix | null {
  if (!prefix) return null;
  const p = caseKey(prefix);
  if (p === null) return null;
  if (t.name && t.name.startsWith(p)) return { len: p.length, old: false, total: t.name.length };
  for (const g of t.graceNames) if (now < g.until && g.name.startsWith(p)) return { len: p.length, old: true, total: g.name.length };
  return null;
}

/** The target a submit of `text` names (monsters first, then circles; current names before grace names), as the server judges. */
export function findTarget(targets: readonly Target[], text: string, now: number): Target | undefined {
  const k = caseKey(text);
  if (k === null || !k) return undefined;
  const order = [...targets.filter((t) => t.on === 'monster'), ...targets.filter((t) => t.on === 'circle')];
  return order.find((t) => t.name !== '' && t.name === k) ?? order.find((t) => t.graceNames.some((g) => now < g.until && g.name === k));
}

/** The one target `text` is a prefix of (current or grace name); null when none or several. */
export function uniquePrefix(targets: readonly Target[], text: string, now: number): { t: Target; m: Prefix } | null {
  let hit: { t: Target; m: Prefix } | null = null;
  for (const t of targets) {
    const m = prefixOf(t, text, now);
    if (!m) continue;
    if (hit) return null;
    hit = { t, m };
  }
  return hit;
}

export type Mark = 0 | 1 | 2;

/**
 * The plates' Monkeytype-style letters (GameScene's island rule, v2.17): my buffer is compared with every current name letter by
 * letter; the plate(s) with the most right letters (a tie: all of them) get one mark per typed letter (1 right, 2 wrong, 0 not
 * typed yet), plus one wrong cell for a letter typed past the name. A buffer whose first letter fits no name marks nothing; one that
 * fits an old name in grace marks nothing either (only that plate's edge lights). Keyed by `targetKey`.
 */
export function marksFor(targets: readonly Target[], buffer: string, now: number): Map<string, Mark[]> {
  const out = new Map<string, Mark[]>();
  if (!buffer) return out;
  for (const t of targets) if (prefixOf(t, buffer, now)?.old) return out;
  const key = caseKey(buffer);
  const typed = key ?? buffer.toLowerCase();
  const rows: { k: string; marks: Mark[]; right: number }[] = [];
  for (const t of targets) {
    if (!t.name) continue;
    const marks: Mark[] = [];
    let right = 0;
    for (let i = 0; i < t.name.length; i++) {
      if (i >= typed.length) marks.push(0);
      else if (key !== null && typed[i] === t.name[i]) {
        marks.push(1);
        right++;
      } else marks.push(2);
    }
    if (typed.length > t.name.length) marks.push(2);
    rows.push({ k: targetKey(t), marks, right });
  }
  const cands = rows.filter((r) => r.marks[0] === 1);
  const best = Math.max(0, ...cands.map((r) => r.right));
  for (const r of cands) if (r.right === best) out.set(r.k, r.marks);
  return out;
}

/** How many of my letters are right (a prefix of some name, current or grace); the rest show red in my bubble. */
export function goodLetters(targets: readonly Target[], buffer: string, now: number): number {
  for (let n = buffer.length; n > 0; n--) {
    if (n < buffer.length && caseKey(buffer) === null) return 0;
    const part = buffer.slice(0, n);
    for (const t of targets) if (prefixOf(t, part, now)) return n;
  }
  return 0;
}

/** Whether a submit of `text` starts a teleport (a lower-case name of a circle other than mine): the input queues words meanwhile. */
export function willTeleport(targets: readonly Target[], text: string, myCircle: number, now: number): boolean {
  if (!text || isAllCaps(text)) return false;
  const t = findTarget(targets, text, now);
  return !!t && t.on === 'circle' && t.id !== myCircle;
}

/**
 * docs/SPEC-pve-m2-stage1.md §4.6, §5: my buffer on the inscription's current word — any case (the server compares lower
 * case), one mark per letter of the word (1 right, 2 wrong, 0 not typed yet) plus one wrong cell for a letter typed past it
 * (`over`: that letter). An empty buffer marks nothing (null).
 */
export function inscriptionMarks(word: string, buffer: string): { marks: Mark[]; over: string } | null {
  if (!buffer) return null;
  const typed = buffer.toLowerCase();
  const marks: Mark[] = [];
  for (let i = 0; i < word.length; i++) marks.push(i >= typed.length ? 0 : typed[i] === word[i] ? 1 : 2);
  const over = typed.length > word.length ? buffer.charAt(word.length) : '';
  if (over) marks.push(2);
  return { marks, over };
}
