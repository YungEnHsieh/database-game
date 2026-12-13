/**
 * docs/SPEC-pve-open-entry-art.md §3: the grimoire's art — the pages' rectangles on the book's picture, the bar frame's
 * hole, when a bar's end sparkles (barMoved), which words flash their seal (newlyFull), and what the hook-free pieces
 * (components/Grimoire.tsx) draw with them: the framed bar, the seals, the result card's two-part bar.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { ComponentChildren, VNode } from 'preact';
import { GRIMOIRE_FULL, type GrimoireBook } from '@typewizard/shared';
import { BookSpread, GrimoireBlock, GrimoireKey } from '../../src/components/Grimoire.js';
import { BAR_FRAME, BAR_SPARK_MS, BOOK_ART, BOOK_WIDTH, artBox, barMoved, newlyFull, type ArtRect } from '../../src/dungeon/grimoire.js';
import { dictOf } from '../../src/i18n/index.js';
import { UI_BASE } from '../../src/ui/fit.js';

const zh = dictOf('zh-TW');

type Props = { id?: string; class?: string; style?: Record<string, string>; children?: ComponentChildren };
/** Every VNode in the tree, depth first; a function component (Seal, BookGlyph) is called for what it draws. */
function walk(n: ComponentChildren, out: VNode<Props>[] = []): VNode<Props>[] {
  if (Array.isArray(n)) for (const c of n) walk(c, out);
  else if (n && typeof n === 'object' && 'type' in n) {
    const v = n as VNode<Props>;
    if (typeof v.type === 'function') walk((v.type as (p: Props) => ComponentChildren)(v.props), out);
    else {
      out.push(v);
      walk(v.props.children, out);
    }
  }
  return out;
}
const byId = (n: ComponentChildren, id: string) => walk(n).find((x) => x.props.id === id)!;
const withClass = (n: ComponentChildren, c: string) => walk(n).filter((x) => (x.props.class ?? '').split(/\s+/).includes(c));
const inside = (a: ArtRect, b: ArtRect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

test('grimoire art: each page’s content rectangle lies on its paper, the pages do not meet, the left one is narrower', () => {
  const { left, right } = BOOK_ART;
  for (const p of [left, right]) {
    assert.ok(inside(p.safe, p.paper), 'the content inside the paper');
    assert.ok(inside(p.paper, { x: 0, y: 0, w: BOOK_ART.w, h: BOOK_ART.h }), 'the paper inside the picture');
    // clear of the paper's edge on every side (the gutter's shade, the corner pieces, the rounded corners)
    assert.ok(p.safe.x - p.paper.x >= 12 && p.paper.x + p.paper.w - (p.safe.x + p.safe.w) >= 8);
    assert.ok(p.safe.y - p.paper.y >= 12 && p.paper.y + p.paper.h - (p.safe.y + p.safe.h) >= 12);
  }
  assert.ok(left.paper.x + left.paper.w < right.paper.x, 'the gutter between them');
  assert.ok(left.safe.w < right.safe.w, 'the gutter is left of centre');
  assert.equal(left.safe.y, right.safe.y);
  assert.equal(left.safe.h, right.safe.h);
  // the picture's proportions are the ones the stylesheet draws the book at
  const css = readFileSync(new URL('../../src/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`aspect-ratio: ${BOOK_ART.w} / ${BOOK_ART.h};`));
  // at its drawn width the book fits the smallest stage with the layer's margins (24 px a side, 16 px above and below)
  assert.ok(BOOK_WIDTH + 48 <= UI_BASE.w);
  assert.ok((BOOK_WIDTH * BOOK_ART.h) / BOOK_ART.w + 32 <= UI_BASE.h);
  // …and a page of 14 rows of 26 px with their 3 px gaps under the letter's heading (about 70 px) fits the right page
  const pageH = (BOOK_WIDTH * right.safe.h) / BOOK_ART.w;
  assert.ok(pageH >= 70 + 14 * 26 + 13 * 3, `the right page is ${pageH} px tall`);
});

test('grimoire art: artBox gives a rectangle in % of the picture', () => {
  assert.deepEqual(artBox({ x: 140, y: 78.7, w: 700, h: 393.5 }), { '--gx': '10%', '--gy': '10%', '--gw': '50%', '--gh': '50%' });
  assert.deepEqual(artBox({ x: 0, y: 0, w: 512, h: 63 }, BAR_FRAME), { '--gx': '0%', '--gy': '0%', '--gw': '100%', '--gh': '100%' });
  const b = artBox(BOOK_ART.right.safe);
  assert.equal(b['--gx'], '43.286%');
  assert.equal(b['--gw'], '46.571%');
  // the frame's hole is inside the frame, with the frame's rim all round
  const h = BAR_FRAME.hole;
  assert.ok(h.x > 0 && h.y > 0 && h.x + h.w < BAR_FRAME.w && h.y + h.h < BAR_FRAME.h);
});

test('grimoire art: a bar’s end sparkles only after its value changed, for BAR_SPARK_MS', () => {
  assert.equal(barMoved('t1', 100, 1_000), false, 'the first value drawn is no change');
  assert.equal(barMoved('t1', 100, 1_000_000), false, 'the same value again, whenever');
  assert.equal(barMoved('t1', 130, 2_000_000), true, 'another value');
  assert.equal(barMoved('t1', 130, 2_000_000 + BAR_SPARK_MS - 1), true, 'a re-render while the sparkles play keeps them');
  assert.equal(barMoved('t1', 130, 2_000_000 + BAR_SPARK_MS), false, 'over');
  assert.equal(barMoved('t2', 130, 2_000_000), false, 'each bar by its own name');
});

test('grimoire art: newlyFull — the words full now that were not full in the book read before', () => {
  const prev: GrimoireBook = { words: { able: 9, acid: 10, cafe: 3, zero: 12 }, totals: { a: 3, c: 2, z: 2 } };
  const next: GrimoireBook = { words: { able: 10, acid: 11, cafe: 4, zero: 13, zone: 10, also: 2 }, totals: { a: 3, c: 2, z: 2 } };
  assert.deepEqual([...newlyFull(prev, next)].sort(), ['able', 'zone'], 'filled since, or met and filled since; never one already full');
  assert.equal(newlyFull(null, next).size, 0, 'no book read before: nothing to compare with');
  assert.equal(newlyFull(next, next).size, 0);
});

const BOOK: GrimoireBook = { words: { able: 2, cafe: GRIMOIRE_FULL, cake: 3, zone: GRIMOIRE_FULL, zero: 12 }, totals: { a: 3, c: 2, z: 2 } };
const spread = (letter: string, fresh?: ReadonlySet<string>) => BookSpread({ book: BOOK, view: { letter, page: 0 }, t: zh, onPick: () => {}, onFlip: () => {}, fresh });

test('grimoire art: the spread — the book and its pages by class, the framed bar, a seal before each full word', () => {
  const tree = spread('c');
  const book = byId(tree, 'grimoireBook');
  assert.ok(book.props.class!.includes('nophone:grim-book'), 'the book’s picture on the desktop only');
  assert.ok(book.props.class!.includes('panel theme-paper'), 'the paper column a phone keeps');
  assert.deepEqual(byId(tree, 'grimoireIndex').props.style, artBox(BOOK_ART.left.safe));
  assert.deepEqual(byId(tree, 'grimoirePage').props.style, artBox(BOOK_ART.right.safe));
  for (const id of ['grimoireIndex', 'grimoirePage']) assert.ok(byId(tree, id).props.class!.includes('nophone:grim-box'), `${id} placed on its page on the desktop only`);
  // the book's bar: the frame over a track in its hole, the fill clipped by its width (never scaled)
  const big = byId(tree, 'grimoireBar');
  assert.equal(withClass(big, 'grim-frame').length, 1);
  const track = withClass(big, 'grim-track')[0]!;
  assert.deepEqual(track.props.style, artBox(BAR_FRAME.hole, BAR_FRAME));
  const fill = withClass(big, 'grim-fill')[0]!;
  assert.equal(fill.type, 'i');
  assert.ok(fill.props.class!.includes('grim-sheen'));
  // the small bars: the fill only
  const cell = byId(tree, 'grimoire-c');
  assert.equal(withClass(cell, 'grim-frame').length, 0);
  assert.equal(withClass(cell, 'grim-fill').length, 1);
  // full words wear the seal, the others nothing; no seal flashes unless the word is fresh
  const rows = walk(tree).filter((x) => x.type === 'li');
  assert.deepEqual(
    rows.map((li) => withClass(li, 'grim-seal').length),
    [1, 0],
  );
  assert.ok(!withClass(rows[0], 'grim-seal')[0]!.props.class!.includes('grim-shine'));
  const flashed = walk(spread('z', new Set(['zone']))).filter((x) => x.type === 'li');
  assert.deepEqual(
    flashed.map((li) => withClass(li, 'grim-seal')[0]!.props.class!.includes('motion-safe:animate-[grim-shine')),
    [false, true],
    'zero was full already, zone is fresh',
  );
  // a full letter's seal lies over its ★; one not full has none
  assert.equal(withClass(byId(tree, 'grimoire-z'), 'grim-seal').length, 1);
  assert.equal(withClass(byId(tree, 'grimoire-c'), 'grim-seal').length, 0);
  // every animation is under motion-safe (reduced motion: none)
  for (const n of walk(tree)) for (const c of (n.props.class ?? '').split(/\s+/)) if (c.includes('animate-[')) assert.ok(c.startsWith('motion-safe:'), c);
});

test('grimoire art: the result card’s bar grows from the value before the run; the seal only when words were filled; the key’s icon', () => {
  const g = { known: 10, total: 100, points: 300, full: 4, fresh: 2, gained: 50, filled: 3 };
  const block = GrimoireBlock({ g, t: zh });
  const bar = byId(block, 'runGrimoireBar');
  assert.equal(withClass(bar, 'grim-frame').length, 1);
  const track = withClass(bar, 'grim-track')[0]!;
  assert.equal(track.props.style!['--grim-from'], '25%', '250 of 1,000 before the run');
  assert.ok(byId(block, 'runGrimoireNew').props.class!.includes('motion-safe:animate-[grim-grow'));
  assert.ok(!byId(block, 'runGrimoireOld').props.class!.includes('animate-'));
  assert.equal(withClass(block, 'grim-spark').length, 3, 'sparkles ride the growing end');
  assert.equal(withClass(block, 'grim-seal').length, 1);
  assert.ok(withClass(block, 'grim-seal')[0]!.props.class!.includes('motion-safe:animate-[grim-stamp'));
  assert.equal(withClass(block, 'grim-icon').length, 1);
  const none = GrimoireBlock({ g: { ...g, gained: 0, fresh: 0, filled: 0 }, t: zh });
  assert.equal(withClass(none, 'grim-seal').length, 0);
  assert.equal(withClass(none, 'grim-spark').length, 0);
  for (const n of walk(block)) for (const c of (n.props.class ?? '').split(/\s+/)) if (c.includes('animate-[')) assert.ok(c.startsWith('motion-safe:'), c);
  // the map's key: the closed book, and sparkles only once its value has changed
  const key = (points: number) => GrimoireKey({ count: { known: 10, total: 100, points, full: 0 }, t: zh, onOpen: () => {} });
  key(300); // whatever an earlier test drew it at, this is now the key's value
  const still = key(300);
  assert.equal(withClass(still, 'grim-icon').length, 1);
  assert.equal(withClass(still, 'grim-spark').length, 0);
  assert.equal(withClass(key(310), 'grim-spark').length, 3);
});
