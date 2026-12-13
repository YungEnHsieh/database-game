import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  NAME_MAX_LEN,
  NAME_MIN_LEN,
  V7000_LEVELS,
  WORD_TIERS,
  isValidWord,
  type GuideMatch,
  parseWordList,
  type WordCatalog,
  type WordListPick,
} from '@typewizard/shared';

const here = dirname(fileURLToPath(import.meta.url));
/** data/words at the repo root (scripts/words-build.mjs writes it). */
export const WORDS_DIR = resolve(here, '../../../data/words');

/**
 * v2.23 §1.6: the built-in lists. `tiers[t - 1]` is tier t; `v7000[l - 1]` level l (null: not installed).
 * docs/SPEC-first-match-teaches.md §1.3: `tier0` is Tier 0 (a–z); docs/SPEC-game-guide.md §1.7: `first2` / `first3` the
 * hand-written two- / three-letter words of the game guide (data/words/first2.txt, first3.txt; no pick: `guideWords` joins them
 * to Tier 0).
 */
export interface WordLists {
  std: string[];
  tier0: string[];
  tiers: string[][];
  v7000: string[][] | null;
  first2: string[];
  first3: string[];
}

/** One list file: lowercase a–z words (isValidWord), `#` comments, duplicates dropped. */
function loadFile(file: string, min: number): string[] {
  const seen = new Set<string>();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const w = line.trim().toLowerCase();
    if (w && !w.startsWith('#') && isValidWord(w)) seen.add(w);
  }
  if (seen.size < min) throw new Error(`word list ${file} too small: ${seen.size}`);
  return [...seen];
}

/**
 * std.txt, tier0..8.txt, first2.txt and first3.txt must all be there (a missing one throws); v7000-L1..6.txt are loaded
 * only when all six are (the 7000 words are not in the repo), else `v7000: null`.
 */
export function loadWordLists(dir = WORDS_DIR): WordLists {
  const std = loadFile(join(dir, 'std.txt'), 30);
  // docs/SPEC-first-match-teaches.md §1.3: Tier 0 is exactly the 26 letters
  const tier0 = loadFile(join(dir, 'tier0.txt'), 26);
  const tiers = Array.from({ length: WORD_TIERS }, (_, i) => loadFile(join(dir, `tier${i + 1}.txt`), 30));
  const first2 = loadFile(join(dir, 'first2.txt'), 10);
  const first3 = loadFile(join(dir, 'first3.txt'), 10);
  const v7000Files = Array.from({ length: V7000_LEVELS }, (_, i) => join(dir, `v7000-L${i + 1}.txt`));
  // index.ts prints whether they were found.
  const v7000 = v7000Files.every((f) => existsSync(f)) ? v7000Files.map((f) => loadFile(f, 0)) : null;
  return { std, tier0, tiers, v7000, first2, first3 };
}

/**
 * docs/SPEC-game-guide.md §1.7: the words of game-guide match `n` (no duplicates) — 1 ('guide1'): Tier 0 and first2.txt
 * (1–2 letters; docs/SPEC-first-match-teaches.md §1.3); 2 ('guide2'): those and first3.txt (1–3 letters); 3 ('guide3'): Tier 1.
 */
export function guideWords(lists: WordLists, n: GuideMatch): readonly string[] {
  if (n === 3) return lists.tiers[0]!;
  return [...new Set([...lists.tier0, ...lists.first2, ...(n === 2 ? lists.first3 : [])])];
}

/** GET /api/words. */
export function wordCatalog(lists: WordLists): WordCatalog {
  return {
    std: lists.std.length,
    tier0: lists.tier0.length,
    tiers: lists.tiers.map((t) => t.length),
    v7000: lists.v7000?.map((l) => l.length) ?? null,
    minLen: NAME_MIN_LEN,
    maxLen: NAME_MAX_LEN,
  };
}

/**
 * The words a pick plays with: a tier / level range is the union of its files (low to high,
 * duplicates dropped); custom is parsed again (the server never trusts the client). null =
 * refused (7000 words picked but not installed).
 */
export function resolveWordList(pick: WordListPick, lists: WordLists): readonly string[] | null {
  switch (pick.kind) {
    case 'std':
      return lists.std;
    case 'custom':
      return parseWordList(pick.words.join('\n'), 'duel').words;
    case 'tier':
    case 'v7000': {
      // docs/SPEC-first-match-teaches.md §1.3: a tier range may start at Tier 0
      const files = pick.kind === 'tier' ? [lists.tier0, ...lists.tiers] : lists.v7000;
      if (!files) return null;
      const range = pick.kind === 'tier' ? files.slice(pick.from, pick.to + 1) : files.slice(pick.from - 1, pick.to);
      return range.length === 1 ? range[0]! : [...new Set(range.flat())];
    }
  }
}
