/**
 * docs/SPEC-pve-grimoire.md §3–§4: what the book page (`/grimoire`) shows, worked out from `GET /api/me/grimoire` alone —
 * the book's proficiency (whole, and per first letter) and a letter's words a page at a time. Only words the account has
 * typed right are listed (never a blank for one not seen), each with its proficiency (§3: the count, at most
 * GRIMOIRE_FULL — the count itself is never shown).
 */
import { GRIMOIRE_FULL, grimoireMax, proficiency, type GrimoireBook } from '@typewizard/shared';

/**
 * The book's address. docs/SPEC-pve-run-polish.md §4: the book lies over the chapter map (pages/ChapterPage.tsx
 * ChapterMapPage shows both at this address), so the map opening it only pushes this address, and closing it goes back.
 */
export const GRIMOIRE_PATH = '/grimoire';

/** The history state the map's 魔導書 key pushes with GRIMOIRE_PATH: the entry before this one is the map the book lies over. */
export const BOOK_FROM_MAP = { bookFromMap: true } as const;

/**
 * §4: how the book closes, from the history entry's state (`history.state`) — 'back' when the map opened it (the entry
 * before is that map: going back leaves no second copy of it, and the browser's Forward opens the book again), 'replace'
 * when the address was opened by itself (a reload keeps the state; a link, a bookmark or a typed address has none): the
 * entry becomes the map's, and Back still leaves as it would have.
 */
export function bookCloseWay(state: unknown): 'back' | 'replace' {
  return typeof state === 'object' && state !== null && (state as { bookFromMap?: unknown }).bookFromMap === true ? 'back' : 'replace';
}

/** §4: words on one page of a letter — 3 columns × 14 rows (phone: 2 × 21), filled column by column. */
export const GRIMOIRE_PER_PAGE = 42;

/**
 * §3: how far some words are filled — `seen` of `all` words met, `points` of `max` proficiency, `filled` words at
 * GRIMOIRE_FULL.
 */
export interface Fill {
  seen: number;
  all: number;
  points: number;
  max: number;
  filled: number;
}

/** One cell of the index: a first letter the book has words under. `full`: every one of them at GRIMOIRE_FULL (the cell's ★). */
export interface IndexCell extends Fill {
  letter: string;
  full: boolean;
}

/** The index: the whole book's fill, and a cell per letter of `totals`, a → z (`words` holds only the book's words). */
export function bookIndex(book: GrimoireBook): Fill & { cells: IndexCell[] } {
  const by = fillByLetter(book);
  const cells = Object.keys(book.totals)
    .filter((l) => (book.totals[l] ?? 0) > 0)
    .sort()
    .map((letter) => {
      const all = book.totals[letter]!;
      const f = by.get(letter) ?? { seen: 0, points: 0, filled: 0 };
      return { letter, ...f, all, max: grimoireMax(all), full: f.filled >= all };
    });
  const sum = (k: 'seen' | 'all' | 'points' | 'filled') => cells.reduce((a, c) => a + c[k], 0);
  const all = sum('all');
  return { seen: sum('seen'), all, points: sum('points'), max: grimoireMax(all), filled: sum('filled'), cells };
}

function fillByLetter(book: GrimoireBook): Map<string, { seen: number; points: number; filled: number }> {
  const out = new Map<string, { seen: number; points: number; filled: number }>();
  for (const [w, n] of Object.entries(book.words)) {
    const f = out.get(w[0]!) ?? { seen: 0, points: 0, filled: 0 };
    const p = proficiency(n);
    out.set(w[0]!, { seen: f.seen + 1, points: f.points + p, filled: f.filled + (p >= GRIMOIRE_FULL ? 1 : 0) });
  }
  return out;
}

/** The letter the page opens on: the first (a → z) with a word held, else the first the book has; null: an empty book. */
export function firstLetter(book: GrimoireBook): string | null {
  const cells = bookIndex(book).cells;
  return (cells.find((c) => c.seen > 0) ?? cells[0])?.letter ?? null;
}

/** Which letter and which of its pages (0-based) the right-hand page shows. */
export interface BookView {
  letter: string;
  page: number;
}

/**
 * Letter `letter`'s page `page` (clamped into range): its words held, alphabetical, each with its proficiency (never the
 * count); `pages` ≥ 1; the letter's fill.
 */
export function letterPage(book: GrimoireBook, view: BookView): Fill & { words: [string, number][]; page: number; pages: number } {
  const words = Object.entries(book.words)
    .filter(([w]) => w[0] === view.letter)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([w, n]): [string, number] => [w, proficiency(n)]);
  const pages = Math.max(1, Math.ceil(words.length / GRIMOIRE_PER_PAGE));
  const page = Math.min(Math.max(0, view.page), pages - 1);
  const all = book.totals[view.letter] ?? 0;
  return {
    words: words.slice(page * GRIMOIRE_PER_PAGE, (page + 1) * GRIMOIRE_PER_PAGE),
    page,
    pages,
    seen: words.length,
    all,
    points: words.reduce((a, [, p]) => a + p, 0),
    max: grimoireMax(all),
    filled: words.filter(([, p]) => p >= GRIMOIRE_FULL).length,
  };
}

/**
 * §3: the whole book's percent (the map's key, the book's big number, the result card) — `points` of `max` to one decimal, rounded DOWN ("39.9"; "100.0" only when full; "0.0" for an
 * empty `max`). Whole numbers only, so no float error rounds 99.95 up.
 */
export function percentTenths(points: number, max: number): string {
  const x = max > 0 ? Math.floor((points * 1000) / max) : 0;
  return `${Math.floor(x / 10)}.${x % 10}`;
}

/**
 * §4: the book's keys — a letter (no modifier) turns to that letter (none when the book has no words under it), ← → turn
 * its pages (they stop at the ends). The view after the key; null: not one of the book's keys (left to the page).
 */
export function bookKey(book: GrimoireBook, view: BookView, key: string, mods: { ctrl?: boolean; meta?: boolean; alt?: boolean } = {}): BookView | null {
  if (mods.ctrl || mods.meta || mods.alt) return null;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const { page, pages } = letterPage(book, view);
    return { letter: view.letter, page: Math.min(Math.max(0, page + (key === 'ArrowLeft' ? -1 : 1)), pages - 1) };
  }
  if (!/^[a-z]$/i.test(key)) return null;
  const letter = key.toLowerCase();
  return (book.totals[letter] ?? 0) > 0 ? { letter, page: 0 } : null;
}

// ------------------------------------------------------------------------------------------- the book's art (docs/SPEC-pve-open-entry-art.md §3)

/** A rectangle in a picture's own px. */
export interface ArtRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * `sprites/grimoire_book.webp` (the open book from above): its size, each page's cream paper as measured in the picture
 * (`paper`: the plain paper between the page edges, the gutter's shade and the rounded corners' start), and the
 * rectangle the page's content is laid out in (`safe`: the paper inset clear of the gutter's shade, the corner pieces
 * and the rounded corners). The gutter is left of centre: the left page is the narrower one.
 */
export const BOOK_ART = {
  w: 1400,
  h: 787,
  left: { paper: { x: 90, y: 30, w: 448, h: 607 }, safe: { x: 112, y: 56, w: 418, h: 562 } },
  right: { paper: { x: 591, y: 30, w: 691, h: 607 }, safe: { x: 606, y: 56, w: 652, h: 562 } },
} as const;

/** How wide the book is drawn on the desktop's stage (px; the stage is never smaller than UI_BASE, 1380 × 780). */
export const BOOK_WIDTH = 1240;

const pct = (n: number, of: number) => `${Math.round((n * 100_000) / of) / 1000}%`;

/**
 * A rectangle of a `w` × `h` picture as the CSS variables an absolutely placed box reads (`--gx`, `--gy`, `--gw`, `--gh`:
 * left, top, width, height in % of the picture's box), so the content stays on the paper at any size the book is drawn.
 */
export function artBox(r: ArtRect, art: { w: number; h: number } = BOOK_ART): Record<'--gx' | '--gy' | '--gw' | '--gh', string> {
  return { '--gx': pct(r.x, art.w), '--gy': pct(r.y, art.h), '--gw': pct(r.w, art.w), '--gh': pct(r.h, art.h) };
}

/**
 * `sprites/grimoire_bar_frame.webp` (512 × 63): the hole the fill shows through, a little larger than measured (x 24–487,
 * y 7–55) so the frame's inner edge overlaps the track.
 */
export const BAR_FRAME = { w: 512, h: 63, hole: { x: 22, y: 6, w: 468, h: 50 } } as const;

/** §3 效果: how long after a bar's value changed its end still sparkles (ms; the longest sparkle's delay and length). */
export const BAR_SPARK_MS = 1600;

const barShown = new Map<string, { value: number; at: number }>();

/**
 * §3 效果「數值變動時條的尾端冒幾顆星光」without a hook: whether bar `key`, now drawn at `value`, changed within the last
 * BAR_SPARK_MS. The first value a bar is drawn at is no change (opening the map or the book does not sparkle); the same
 * value drawn again (a re-render) keeps the answer of the change that set it, until the sparkles are over.
 */
export function barMoved(key: string, value: number, now: number = Date.now()): boolean {
  const was = barShown.get(key);
  if (!was) {
    barShown.set(key, { value, at: -Infinity });
    return false;
  }
  if (was.value !== value) {
    barShown.set(key, { value, at: now });
    return true;
  }
  return now - was.at < BAR_SPARK_MS;
}

/**
 * §3 效果「剛練滿的字星會閃一下」: the words full in `next` that were not full in `prev` (the book as it was last read) —
 * no award or protocol says which words a run filled, so the book read before is compared with the one read now.
 */
export function newlyFull(prev: GrimoireBook | null, next: GrimoireBook): Set<string> {
  const out = new Set<string>();
  if (!prev) return out;
  for (const [w, n] of Object.entries(next.words)) {
    if (proficiency(n) >= GRIMOIRE_FULL && proficiency(prev.words[w] ?? 0) < GRIMOIRE_FULL) out.add(w);
  }
  return out;
}
