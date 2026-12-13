import {
  INPUT_MAX_LEN,
  NAME_MAX_LEN,
  NAME_MIN_LEN,
  ROOM_WORDS_MAX,
  ROOM_WORDS_MIN,
  ROOM_WORDS_TEXT_MAX,
  V7000_LEVELS,
  WORD_TIER_MIN,
  WORD_TIERS,
  type GameMode,
} from './constants.js';

export function isValidWord(w: string): boolean {
  return /^[a-z]+$/.test(w) && w.length >= NAME_MIN_LEN && w.length <= NAME_MAX_LEN;
}

/**
 * Normalises a typing buffer: letters only, case preserved (CAPS = ultimate),
 * capped. Island matching is case-insensitive.
 */
export function sanitizeInput(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[^A-Za-z]/g, '')
    .slice(0, INPUT_MAX_LEN);
}

/** v2.19: what `parseWordList` made of a custom word list. */
export interface WordList {
  /** Valid words, lower case, first occurrence order, at most ROOM_WORDS_MAX. */
  words: string[];
  /** The first few (≤ 5) pieces that were not 1–14 letters, as typed. */
  ignored: string[];
  /** How many pieces were ignored in all. */
  ignoredCount: number;
  /** More than ROOM_WORDS_MAX valid words: the rest were dropped. */
  tooMany: boolean;
  /** The text was longer than ROOM_WORDS_TEXT_MAX and was cut. */
  cut: boolean;
  /** ROOM_WORDS_MIN(mode). */
  min: number;
  /** Enough words for `mode`. */
  ok: boolean;
  /** Shortest / longest word (0 without words). */
  minLen: number;
  maxLen: number;
}

/** How many ignored pieces a WordList lists by name. */
const IGNORED_SHOWN = 5;

/**
 * v2.19 §1.4 (client and server): a custom word list from free text. Lower-cased, split on
 * white space, commas, semicolons and the CJK comma / enumeration mark; pieces that are not
 * NAME_MIN_LEN–NAME_MAX_LEN letters a–z (v2.23: 2–14; docs/SPEC-first-match-teaches.md: 1–14; `isValidWord`) are ignored (and listed),
 * duplicates dropped (first kept). Shared prefixes are allowed, like the built-in lists. The
 * text is cut to ROOM_WORDS_TEXT_MAX first.
 */
export function parseWordList(text: string, mode: GameMode): WordList {
  const raw = String(text ?? '');
  const cut = raw.length > ROOM_WORDS_TEXT_MAX;
  const pieces = (cut ? raw.slice(0, ROOM_WORDS_TEXT_MAX) : raw).split(/[\s,;、，]+/).filter(Boolean);
  const seen = new Set<string>();
  const words: string[] = [];
  const ignored: string[] = [];
  let ignoredCount = 0;
  let tooMany = false;
  for (const piece of pieces) {
    const w = piece.toLowerCase();
    if (!isValidWord(w)) {
      ignoredCount++;
      if (ignored.length < IGNORED_SHOWN) ignored.push(piece);
      continue;
    }
    if (seen.has(w)) continue;
    seen.add(w);
    if (words.length >= ROOM_WORDS_MAX) {
      tooMany = true;
      continue;
    }
    words.push(w);
  }
  const min = ROOM_WORDS_MIN(mode);
  const lens = words.map((w) => w.length);
  return {
    words,
    ignored,
    ignoredCount,
    tooMany,
    cut,
    min,
    ok: words.length >= min,
    minLen: lens.length ? Math.min(...lens) : 0,
    maxLen: lens.length ? Math.max(...lens) : 0,
  };
}

// ---------- v2.23 built-in word lists ----------

/** Which list a room plays with (v2.23 §1.5). */
export type WordListPick =
  | { kind: 'std' }
  | { kind: 'tier'; from: number; to: number } // WORD_TIER_MIN (0, docs/SPEC-first-match-teaches.md)..WORD_TIERS, from ≤ to
  | { kind: 'v7000'; from: number; to: number } // 1..V7000_LEVELS, from ≤ to
  | { kind: 'custom'; words: string[] }; // what parseWordList made of the text

/** GET /api/words: how many words each built-in list has (v7000 null: not installed). */
export interface WordCatalog {
  std: number;
  /** docs/SPEC-first-match-teaches.md §1.3: Tier 0 (`tiers` stays tier 1..WORD_TIERS; older servers omit it). */
  tier0?: number;
  tiers: number[];
  v7000: number[] | null;
  minLen: number;
  maxLen: number;
}

/** docs/SPEC-word-lists.md: one saved list as /api/me/wordlists returns it. */
export interface SavedWordList {
  id: number;
  name: string;
  words: string[];
  /** Set while sharing is on. */
  shareCode: string | null;
  updatedAt: string;
}

/** Every /api/me/wordlists answer: the account's lists, oldest first (a guest: none). */
export interface WordListsBody {
  lists: SavedWordList[];
}

/**
 * The match log's word_list: 'std' | 'tier:2-5' | 'v7000:3-4' | 'custom' (one value too: 'tier:3-3'). docs/SPEC-first-match-teaches.md
 * §1.3: Tier 0 too ('tier:0-0', 'tier:0-2'); a game-guide match writes guideWordList(n) ('guide1'…; docs/SPEC-game-guide.md), which is no pick.
 */
export function wordListId(pick: WordListPick): string {
  return pick.kind === 'tier' || pick.kind === 'v7000' ? `${pick.kind}:${pick.from}-${pick.to}` : pick.kind;
}

/**
 * A pick from any JSON; null when broken (unknown kind, range outside min..max or from > to, custom not a string array). A tier
 * range starts at WORD_TIER_MIN (Tier 0, docs/SPEC-first-match-teaches.md §1.3), a 7000-words range at 1.
 */
export function parseWordListPick(v: unknown): WordListPick | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const range = (max: number, min = 1) => {
    const { from, to } = p;
    return Number.isInteger(from) && Number.isInteger(to) && (from as number) >= min && (from as number) <= (to as number) && (to as number) <= max
      ? { from: from as number, to: to as number }
      : null;
  };
  switch (p.kind) {
    case 'std':
      return { kind: 'std' };
    case 'tier': {
      const r = range(WORD_TIERS, WORD_TIER_MIN);
      return r && { kind: 'tier', ...r };
    }
    case 'v7000': {
      const r = range(V7000_LEVELS);
      return r && { kind: 'v7000', ...r };
    }
    case 'custom':
      return Array.isArray(p.words) && p.words.every((w) => typeof w === 'string') ? { kind: 'custom', words: [...(p.words as string[])] } : null;
    default:
      return null;
  }
}

/**
 * v2.29: the inverse of `wordListId` ('custom' → `{ kind: 'custom', words: [] }`, the words are
 * not in the id); null when the id is not one `wordListId` makes ('guide1'…'guide3' included: docs/SPEC-game-guide.md §1.7).
 */
export function parseWordListId(id: string): WordListPick | null {
  if (id === 'std') return { kind: 'std' };
  if (id === 'custom') return { kind: 'custom', words: [] };
  const m = /^(tier|v7000):(\d+)-(\d+)$/.exec(String(id ?? ''));
  if (!m) return null;
  return parseWordListPick({ kind: m[1], from: Number(m[2]), to: Number(m[3]) });
}
