/**
 * docs/SPEC-pve-grimoire.md 怎麼驗收 §3: the book page (the book's and each letter's proficiency, a letter's words each with
 * one bar of proficiency ÷ GRIMOIRE_FULL, no count anywhere, the letter keys, ← →, the empty letter), percents rounded
 * down, the result card's block (only with `award.grimoire`), the chapter map's key. There is no DOM under node:test, so
 * this reads the Preact trees the hook-free pieces return (components/Grimoire.tsx), as signInHint.test.ts does.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ComponentChildren, VNode } from 'preact';
import { GRIMOIRE_FULL, type DungeonAward, type GrimoireBook } from '@typewizard/shared';
import { BookSpread, GrimoireBlock, GrimoireKey } from '../../src/components/Grimoire.js';
import { GRIMOIRE_PATH, GRIMOIRE_PER_PAGE, bookIndex, bookKey, firstLetter, letterPage, percentTenths, type BookView } from '../../src/dungeon/grimoire.js';
import type { DgEnd } from '../../src/dungeon/model.js';
import { runCard } from '../../src/dungeon/runCard.js';
import { dictOf } from '../../src/i18n/index.js';

const zh = dictOf('zh-TW');
const en = dictOf('en');

/** Every VNode and text in the tree, depth first. */
function walk(n: ComponentChildren, out: (VNode | string)[] = []): (VNode | string)[] {
  if (Array.isArray(n)) for (const c of n) walk(c, out);
  else if (typeof n === 'string' || typeof n === 'number') out.push(String(n));
  else if (n && typeof n === 'object' && 'type' in n) {
    out.push(n as VNode);
    walk((n as VNode<{ children?: ComponentChildren }>).props.children, out);
  }
  return out;
}
const texts = (n: ComponentChildren) => walk(n).filter((x): x is string => typeof x === 'string');
type Props = {
  id?: string;
  class?: string;
  style?: { width?: string };
  disabled?: boolean;
  role?: string;
  'aria-pressed'?: boolean;
  'data-word'?: string;
  'data-full'?: boolean;
  'data-proficiency'?: number;
  onClick?: () => void;
  children?: ComponentChildren;
};
const nodes = (n: ComponentChildren) => walk(n).filter((x): x is VNode<Props> => typeof x !== 'string');
const byId = (n: ComponentChildren, id: string) => nodes(n).find((x) => x.props.id === id);
const tagged = (n: ComponentChildren, tag: string) => nodes(n).filter((x) => x.type === tag);
/** A bar's fill width (the first <i> under `n`). */
const width = (n: ComponentChildren) => tagged(n, 'i')[0]!.props.style!.width;

/**
 * 45 words under b (more than a page), two of a's three, both of c's (one full, one not), none of s's, both of z's full
 * (one typed past GRIMOIRE_FULL); q has no words in the book at all.
 */
const B_WORDS = Array.from({ length: 45 }, (_, i) => `b${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}k`);
const BOOK: GrimoireBook = {
  words: { acid: 1, able: 2, ...Object.fromEntries(B_WORDS.map((w, i) => [w, 1 + (i % 3)])), cafe: 10, cake: 3, zone: 10, zero: 12 },
  totals: { a: 3, b: 50, c: 2, s: 60, z: 2 },
};

const spread = (view: BookView, t = zh, on: { pick?: (l: string) => void; flip?: (s: -1 | 1) => void } = {}, book = BOOK) =>
  BookSpread({ book, view, t, onPick: on.pick ?? (() => {}), onFlip: on.flip ?? (() => {}) });

test('grimoire book: the left page — the book’s percent, points／max, its bar, words met and full, a cell per letter', () => {
  const ix = bookIndex(BOOK);
  // 51 of 117 words met; proficiency 3 + 90 + 13 + 0 + 20 = 126 of 1170; 3 words full (cafe, zone, zero)
  assert.deepEqual([ix.seen, ix.all, ix.points, ix.max, ix.filled], [51, 117, 126, 1170, 3]);
  assert.deepEqual(
    ix.cells.map((c) => [c.letter, c.seen, c.all, c.points, c.max, c.filled, c.full]),
    [
      ['a', 2, 3, 3, 30, 0, false],
      ['b', 45, 50, 90, 500, 0, false],
      ['c', 2, 2, 13, 20, 1, false],
      ['s', 0, 60, 0, 600, 0, false],
      ['z', 2, 2, 20, 20, 2, true],
    ],
  );
  const tree = spread({ letter: 'a', page: 0 });
  const all = texts(tree);
  assert.ok(all.includes('熟練度'));
  assert.deepEqual(texts(byId(tree, 'grimoirePercent')), ['10.7%'], '126／1170 = 10.77%: one decimal, rounded down');
  assert.deepEqual(texts(byId(tree, 'grimoirePoints')), ['126／1,170']);
  assert.equal(width(byId(tree, 'grimoireBar')), `${(126 * 100) / 1170}%`);
  assert.deepEqual(texts(byId(tree, 'grimoireMet')), ['遇過 51／117 個字']);
  assert.deepEqual(texts(byId(tree, 'grimoireFull')), ['練滿 3 個字']);
  for (const [id, letter, percent, w] of [
    ['grimoire-a', 'A', '10%', '10%'],
    ['grimoire-b', 'B', '18%', '18%'],
    ['grimoire-c', 'C', '65%', '65%'],
    ['grimoire-s', 'S', '0%', '0%'],
    ['grimoire-z', 'Z', '100%', '100%'],
  ] as const) {
    const cell = byId(tree, id);
    assert.ok(texts(cell).includes(letter) && texts(cell).includes(percent), `${id}: ${texts(cell).join(' ')}`);
    assert.equal(width(cell), w, `${id}'s bar`);
  }
  assert.equal(byId(tree, 'grimoire-q'), undefined, 'a letter with no words in the book has no cell');
  // ★ only on a letter whose every word is full: c has all its words met but one not full
  assert.equal(all.filter((s) => s === '★').length, 1);
  assert.ok(texts(byId(tree, 'grimoire-z')).includes('★'));
  assert.ok(!texts(byId(tree, 'grimoire-c')).includes('★'));
  assert.equal(byId(tree, 'grimoire-z')!.props['data-full'], true);
  assert.equal(byId(tree, 'grimoire-c')!.props['data-full'], false);
  // the letter shown is the inverted cell
  assert.equal(byId(tree, 'grimoire-a')!.props['aria-pressed'], true);
  assert.equal(byId(tree, 'grimoire-b')!.props['aria-pressed'], false);
  // the hint takes its number from GRIMOIRE_FULL
  assert.ok(all.includes(zh.grimoire.hint(GRIMOIRE_FULL)));
  assert.ok(zh.grimoire.hint(GRIMOIRE_FULL).includes(String(GRIMOIRE_FULL)));
});

test('grimoire book: thousands separators, and percents rounded down (17,889／17,890 → the book 99.9%, a letter 99%)', () => {
  // 697 words full and one at 7: 6,977 of 17,890 = 38.999% → the book 38.9%, the letter 38%
  const big: GrimoireBook = { words: Object.fromEntries(Array.from({ length: 698 }, (_, i) => [`a${i}`, i === 0 ? 7 : 10 + (i % 5)])), totals: { a: 1789 } };
  const tree = spread({ letter: 'a', page: 0 }, zh, {}, big);
  assert.deepEqual(texts(byId(tree, 'grimoirePercent')), ['38.9%']);
  assert.deepEqual(texts(byId(tree, 'grimoirePoints')), ['6,977／17,890']);
  assert.deepEqual(texts(byId(tree, 'grimoireMet')), ['遇過 698／1,789 個字']);
  assert.deepEqual(texts(byId(tree, 'grimoireFull')), ['練滿 697 個字']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterPercent')), ['38%']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterMet')), ['遇過 698／1,789']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterFull')), ['練滿 697']);
  assert.deepEqual(texts(byId(spread({ letter: 'a', page: 0 }, en, {}, big), 'grimoirePoints')), ['6,977 / 17,890']);
  // one short of full: never 100 (the book, the key and the card 99.9%, a letter 99%)
  const nearly: GrimoireBook = { words: Object.fromEntries(Array.from({ length: 1789 }, (_, i) => [`a${i}`, i === 0 ? 9 : 10])), totals: { a: 1789 } };
  const t2 = spread({ letter: 'a', page: 0 }, zh, {}, nearly);
  assert.deepEqual(texts(byId(t2, 'grimoirePoints')), ['17,889／17,890']);
  assert.deepEqual(texts(byId(t2, 'grimoirePercent')), ['99.9%']);
  assert.deepEqual(texts(byId(t2, 'grimoireLetterPercent')), ['99%']);
  assert.ok(!texts(byId(t2, 'grimoire-a')).includes('★'));
  assert.deepEqual(texts(GrimoireKey({ count: { known: 1789, total: 1789, points: 17_889, full: 1788 }, t: zh, onOpen: () => {} })), ['魔導書', '99.9%']);
  assert.equal(percentTenths(17_889, 17_890), '99.9');
  assert.equal(percentTenths(17_890, 17_890), '100.0');
  assert.equal(percentTenths(7_139, 17_890), '39.9');
  assert.equal(percentTenths(0, 17_890), '0.0');
  assert.equal(percentTenths(0, 0), '0.0');
});

test('grimoire book: a letter’s page — its percent, met and full, then only the words held, each with one bar of proficiency ÷ 10', () => {
  const tree = spread({ letter: 'c', page: 0 });
  assert.deepEqual(texts(byId(tree, 'grimoireLetter')), ['C']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterPercent')), ['65%']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterMet')), ['遇過 2／2']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterFull')), ['練滿 1']);
  // the rows hold the word and nothing else to read: no count, no ×n
  const rows = tagged(tree, 'li');
  assert.deepEqual(
    rows.map((li) => texts(li)),
    [['cafe'], ['cake']],
  );
  const bars = rows.map((li) => nodes(li).find((n) => n.props.role === 'progressbar')!);
  assert.deepEqual(
    bars.map((b) => b.props['data-proficiency']),
    [10, 3],
  );
  assert.deepEqual(bars.map(width), ['100%', '30%']);
  // a full word is gold — its text and its bar
  assert.equal(rows[0]!.props['data-full'], true);
  assert.ok(rows[0]!.props.class!.includes('text-gold'));
  assert.ok(tagged(bars[0], 'i')[0]!.props.class!.includes('bg-gold'));
  assert.equal(rows[1]!.props['data-full'], false);
  assert.ok(!rows[1]!.props.class!.includes('text-gold'));
  assert.ok(!tagged(bars[1], 'i')[0]!.props.class!.includes('bg-gold'));

  // a count of GRIMOIRE_FULL or more is full and shows as full (zero: 12, zone: 10), never the count
  const z = spread({ letter: 'z', page: 0 });
  const zRows = tagged(z, 'li');
  assert.deepEqual(
    zRows.map((li) => [li.props['data-word'], li.props['data-full'], nodes(li).find((n) => n.props.role === 'progressbar')!.props['data-proficiency']]),
    [
      ['zero', true, GRIMOIRE_FULL],
      ['zone', true, GRIMOIRE_FULL],
    ],
  );
  assert.deepEqual(
    zRows.map((li) => width(li)),
    ['100%', '100%'],
  );
  assert.ok(!texts(z).some((s) => /×|(^|\D)12(\D|$)/.test(s)), 'no count text on the page');

  // a's third word was never typed: no row, no blank slot
  const a = spread({ letter: 'a', page: 0 });
  assert.deepEqual(
    tagged(a, 'li').map((li) => texts(li)),
    [['able'], ['acid']],
  );
  assert.deepEqual(
    tagged(a, 'li').map((li) => width(li)),
    ['20%', '10%'],
  );
  assert.ok(!texts(a).some((s) => s.includes('×')), 'no count text on the page');
  assert.deepEqual(texts(byId(a, 'grimoirePageNo')), ['1／1']);
  assert.equal(byId(a, 'grimoirePrev')!.props.disabled, true);
  assert.equal(byId(a, 'grimoireNext')!.props.disabled, true);
  // letterPage gives proficiency, never the count
  assert.deepEqual(letterPage(BOOK, { letter: 'z', page: 0 }).words, [
    ['zero', 10],
    ['zone', 10],
  ]);
  // the page opens on the first letter (a → z) with a word held, else the first the book has
  assert.equal(firstLetter(BOOK), 'a');
  assert.equal(firstLetter({ words: { zone: 1 }, totals: { a: 3, z: 2 } }), 'z');
  assert.equal(firstLetter({ words: {}, totals: { c: 3, z: 2 } }), 'c');
  assert.equal(firstLetter({ words: {}, totals: {} }), null);
});

test('grimoire book: a letter key turns to that letter (none without words in the book); ← → turn its pages', () => {
  const at: BookView = { letter: 'a', page: 0 };
  assert.deepEqual(bookKey(BOOK, at, 'b'), { letter: 'b', page: 0 });
  assert.deepEqual(bookKey(BOOK, at, 'Z'), { letter: 'z', page: 0 }, 'Shift or Caps Lock: the same letter');
  assert.deepEqual(bookKey(BOOK, at, 's'), { letter: 's', page: 0 }, 'a letter the book has, none held yet');
  assert.equal(bookKey(BOOK, at, 'q'), null, 'no words under q in the book');
  assert.equal(bookKey(BOOK, at, 'b', { ctrl: true }), null);
  assert.equal(bookKey(BOOK, at, 'b', { meta: true }), null);
  assert.equal(bookKey(BOOK, at, 'Enter'), null);
  assert.equal(bookKey(BOOK, at, 'Escape'), null, 'Esc is the page’s (back to the map)');
  // b has 45 words held: two pages of GRIMOIRE_PER_PAGE (42)
  assert.equal(GRIMOIRE_PER_PAGE, 42);
  const b0: BookView = { letter: 'b', page: 0 };
  assert.equal(letterPage(BOOK, b0).pages, 2);
  const b1 = bookKey(BOOK, b0, 'ArrowRight')!;
  assert.deepEqual(b1, { letter: 'b', page: 1 });
  assert.deepEqual(bookKey(BOOK, b1, 'ArrowRight'), b1, 'the last page stays');
  assert.deepEqual(bookKey(BOOK, b1, 'ArrowLeft'), b0);
  assert.deepEqual(bookKey(BOOK, b0, 'ArrowLeft'), b0, 'the first page stays');
  assert.deepEqual(bookKey(BOOK, b1, 'a'), at, 'a new letter opens on its first page');
  // the two pages as drawn: 42 words, then the other 3, in order
  const first = tagged(spread(b0), 'li').map((li) => texts(li)[0]);
  const second = tagged(spread(b1), 'li').map((li) => texts(li)[0]);
  assert.equal(first.length, 42);
  assert.equal(second.length, 3);
  assert.deepEqual([...first, ...second], [...B_WORDS].sort());
  const p2 = spread(b1);
  assert.deepEqual(texts(byId(p2, 'grimoirePageNo')), ['2／2']);
  assert.equal(byId(p2, 'grimoirePrev')!.props.disabled, false);
  assert.equal(byId(p2, 'grimoireNext')!.props.disabled, true);
  // the letter's numbers are the whole letter's, on either page
  assert.deepEqual(texts(byId(p2, 'grimoireLetterMet')), ['遇過 45／50']);
  assert.deepEqual(texts(byId(p2, 'grimoireLetterPercent')), ['18%']);
  // the cells and arrows say the same as the keys
  const picked: string[] = [];
  const flips: number[] = [];
  const tree = spread(b0, zh, { pick: (l) => picked.push(l), flip: (s) => flips.push(s) });
  byId(tree, 'grimoire-z')!.props.onClick!();
  byId(tree, 'grimoireNext')!.props.onClick!();
  assert.deepEqual(picked, ['z']);
  assert.deepEqual(flips, [1]);
});

test('grimoire book: a letter with no word held says so; the texts come in English too', () => {
  const tree = spread({ letter: 's', page: 0 });
  assert.equal(tagged(tree, 'li').length, 0);
  assert.equal(tagged(tree, 'ul').length, 0);
  assert.deepEqual(texts(byId(tree, 'grimoireEmpty')), ['這個字母開頭的字還沒遇過。']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterPercent')), ['0%']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterMet')), ['遇過 0／60']);
  assert.deepEqual(texts(byId(tree, 'grimoireLetterFull')), ['練滿 0']);
  const english = spread({ letter: 's', page: 0 }, en);
  assert.deepEqual(texts(byId(english, 'grimoireEmpty')), ['No words starting with this letter yet.']);
  assert.ok(texts(english).includes('Proficiency'));
  assert.deepEqual(texts(byId(english, 'grimoirePoints')), ['126 / 1,170']);
  assert.deepEqual(texts(byId(english, 'grimoireMet')), ['Met 51 / 117 words']);
  assert.deepEqual(texts(byId(english, 'grimoireFull')), ['Mastered 3']);
  assert.deepEqual(texts(byId(english, 'grimoireLetterMet')), ['Met 0 / 60']);
  assert.deepEqual(texts(byId(english, 'grimoire-a')).slice(-1), ['10%']);
  assert.ok(en.grimoire.hint(GRIMOIRE_FULL).includes(String(GRIMOIRE_FULL)));
});

// ---------------------------------------------------------------------------------------------------- the result card

const award = (over: Partial<DungeonAward> = {}): DungeonAward => ({
  wavesCleared: 5,
  firstClear: false,
  xp: { perWave: 8, waves: 40, clear: 20, firstClear: 0, total: 60 },
  coins: { clear: 8, firstClear: 0, total: 8 },
  xpBefore: 300,
  xpGain: 60,
  xpAfter: 360,
  levelBefore: 2,
  levelAfter: 2,
  coinsBefore: 20,
  coinGain: 8,
  coinsAfter: 28,
  ...over,
});
const end = (result: DgEnd['result'], extra: Partial<DgEnd> = {}): DgEnd => ({ t: 'dgEnd', result, ms: 90_000, wave: 4, submits: 40, misses: 4, chars: 300, wpm: 47.6, dmgTaken: 120, ...extra });

test('result card: the grimoire block only with award.grimoire — +gained and the book’s percent, a two-part bar, new and filled words', () => {
  const g = { known: 1391, total: 1789, points: 7139, full: 208, fresh: 7, gained: 59, filled: 16 };
  const card = runCard(end('cleared', { award: award({ grimoire: g }) }));
  assert.deepEqual(card.grimoire, g);
  const block = GrimoireBlock({ g: card.grimoire!, t: zh });
  assert.equal(block.props.id, 'runGrimoire');
  assert.deepEqual(texts(block), ['魔導書熟練度', '+59', '39.9%', '新字 7 個', '練滿 16 個']);
  assert.deepEqual(texts(byId(block, 'runGrimoireGained')), ['+59']);
  assert.deepEqual(texts(byId(block, 'runGrimoirePercent')), ['39.9%'], '7,139／17,890 = 39.905%: one decimal, rounded down');
  // the bar: the part before the run dark gold, this run's part bright (before = points − gained)
  assert.equal(byId(block, 'runGrimoireOld')!.props.style!.width, `${(7080 * 100) / 17_890}%`);
  assert.equal(byId(block, 'runGrimoireNew')!.props.style!.width, `${(7139 * 100) / 17_890}%`);
  assert.ok(byId(block, 'runGrimoireOld')!.props.class!.includes('bg-gold-deep'));
  assert.ok(byId(block, 'runGrimoireNew')!.props.class!.includes('bg-amber'));
  assert.deepEqual(texts(GrimoireBlock({ g, t: en })), ['Grimoire proficiency', '+59', '39.9%', 'New words: 7', 'Mastered: 16']);
  // one short of full: 99.9%, never 100.0
  assert.deepEqual(texts(byId(GrimoireBlock({ g: { ...g, points: 17_889 }, t: zh }), 'runGrimoirePercent')), ['99.9%']);
  // nothing new and nothing filled: the second line still says 0
  const none = { known: 1391, total: 1789, points: 7139, full: 208, fresh: 0, gained: 0, filled: 0 };
  const zero = GrimoireBlock({ g: none, t: zh });
  assert.deepEqual(texts(byId(zero, 'runGrimoireFresh')), ['新字 0 個']);
  assert.deepEqual(texts(byId(zero, 'runGrimoireFilled')), ['練滿 0 個']);
  assert.deepEqual(texts(byId(zero, 'runGrimoireGained')), ['+0']);
  assert.equal(byId(zero, 'runGrimoireOld')!.props.style!.width, byId(zero, 'runGrimoireNew')!.props.style!.width);
  // a failed run's words count too (§1)
  assert.deepEqual(runCard(end('failed', { award: award({ grimoire: none }) })).grimoire, none);
  // an award with no grimoire, and no award at all (nothing written): no block
  assert.equal(runCard(end('cleared', { award: award() })).grimoire, null);
  assert.equal(runCard(end('failed')).grimoire, null);
  assert.equal(runCard(end('aborted')).grimoire, null);
  // an aborted run that was written (§1: 中斷 counts): its block, and still none of the rest
  const aborted = runCard(end('aborted', { award: award({ grimoire: g }) }));
  assert.deepEqual(aborted.grimoire, g);
  assert.equal(aborted.xp, null);
});

// ---------------------------------------------------------------------------------------------------- the map's key

test('chapter map: the 魔導書 key shows the book’s percent over a thin bar and opens /grimoire', () => {
  const went: string[] = [];
  const key = GrimoireKey({ count: { known: 1391, total: 1789, points: 6977, full: 208 }, t: zh, onOpen: () => went.push(GRIMOIRE_PATH) });
  assert.equal(key.type, 'button');
  assert.equal((key.props as Props).id, 'grimoireKey');
  assert.deepEqual(texts(key), ['魔導書', '38.9%']);
  assert.deepEqual(texts(byId(key, 'grimoireKeyPercent')), ['38.9%']);
  assert.equal(width(byId(key, 'grimoireKeyBar')), `${(6977 * 100) / 17_890}%`);
  (key.props as Props).onClick!();
  assert.deepEqual(went, ['/grimoire']);
  assert.deepEqual(texts(GrimoireKey({ count: { known: 0, total: 1789, points: 0, full: 0 }, t: en, onOpen: () => {} })), ['Grimoire', '0.0%']);
});
