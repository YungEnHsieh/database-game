/**
 * v2.23 built-in word lists (spec v2.23 §2.1): the shared pick helpers, loadWordLists /
 * resolveWordList, the invariants of the word files in data/words/, and migration 006.
 * Never touches a database file. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { V7000_LEVELS, WORD_TIERS, WORD_TIER_LENGTHS, isValidWord, parseWordListId, parseWordListPick, tierLengths, wordListId, type WordListPick } from '@typewizard/shared';
import { MIGRATIONS } from '../src/db/migrations.js';
import { migrate } from '../src/db/open.js';
import { NameQueue } from '../src/islands.js';
import { WORDS_DIR, guideWords, loadWordLists, resolveWordList, wordCatalog } from '../src/words.js';

// ------------------------------------------------------------ shared: picks

function testPicks(): void {
  // v2.33: the labels moved to the client dictionary (packages/client/test/i18n.test.ts)
  const good: [unknown, string][] = [
    [{ kind: 'std' }, 'std'],
    [{ kind: 'tier', from: 2, to: 5 }, 'tier:2-5'],
    [{ kind: 'tier', from: 3, to: 3 }, 'tier:3-3'],
    [{ kind: 'tier', from: 1, to: WORD_TIERS }, `tier:1-${WORD_TIERS}`],
    // docs/SPEC-first-match-teaches.md §1.3: Tier 0
    [{ kind: 'tier', from: 0, to: 0 }, 'tier:0-0'],
    [{ kind: 'tier', from: 0, to: 2 }, 'tier:0-2'],
    [{ kind: 'v7000', from: 3, to: 4 }, 'v7000:3-4'],
    [{ kind: 'v7000', from: V7000_LEVELS, to: V7000_LEVELS }, `v7000:${V7000_LEVELS}-${V7000_LEVELS}`],
    [{ kind: 'custom', words: Array.from({ length: 120 }, () => 'ab') }, 'custom'],
  ];
  for (const [raw, id] of good) {
    const p = parseWordListPick(raw);
    assert(p && wordListId(p) === id, `pick ${JSON.stringify(raw).slice(0, 40)} → ${id} (got ${p && wordListId(p)})`);
  }
  const bad: unknown[] = [
    null,
    undefined,
    'std',
    42,
    ['std'],
    {},
    { kind: 'nope' },
    { kind: 'tier', from: -1, to: 2 },
    { kind: 'tier', from: 1, to: WORD_TIERS + 1 },
    { kind: 'tier', from: 5, to: 2 },
    { kind: 'tier', from: 1.5, to: 2 },
    { kind: 'tier', from: '1', to: '2' },
    { kind: 'tier' },
    { kind: 'v7000', from: 1, to: V7000_LEVELS + 1 },
    { kind: 'v7000', from: 0, to: 1 },
    { kind: 'custom' },
    { kind: 'custom', words: 'ab cd' },
    { kind: 'custom', words: ['ab', 3] },
  ];
  for (const raw of bad) assert(parseWordListPick(raw) === null, `bad pick ${JSON.stringify(raw)} → null`);
  // extra fields are dropped, custom words copied
  const words = ['ab', 'cd'];
  const p = parseWordListPick({ kind: 'custom', words, extra: 1 }) as Extract<WordListPick, { kind: 'custom' }>;
  assert(p.words !== words && p.words.join() === 'ab,cd' && !('extra' in p), 'custom: words copied, extra fields dropped');
  assert(JSON.stringify(parseWordListPick({ kind: 'tier', from: 1, to: 2, words: ['x'] })) === '{"kind":"tier","from":1,"to":2}', 'tier: extra fields dropped');
}

// ------------------------------------------------------------ v2.29: parseWordListId (wordListLetters: client test since v2.33)

function testIds(): void {
  const picks: WordListPick[] = [
    { kind: 'std' },
    { kind: 'tier', from: 3, to: 3 },
    { kind: 'tier', from: 2, to: 5 },
    { kind: 'tier', from: 1, to: WORD_TIERS },
    { kind: 'tier', from: 0, to: 0 },
    { kind: 'tier', from: 0, to: 3 },
    { kind: 'v7000', from: 2, to: 4 },
    { kind: 'custom', words: ['apple', 'pear'] },
  ];
  for (const p of picks) {
    const back = parseWordListId(wordListId(p));
    const want = p.kind === 'custom' ? { kind: 'custom', words: [] } : p;
    assert(back && JSON.stringify(back) === JSON.stringify(want), `parseWordListId round trip ${wordListId(p)} (got ${JSON.stringify(back)})`);
  }
  for (const bad of ['', 'nope', 'tier:', 'tier:-1-1', 'v7000:0-1', 'first', 'guide1', 'guide2', 'guide3', 'tier:5-2', `tier:1-${WORD_TIERS + 1}`, 'tier:3', 'v7000:1-9', 'tier:a-b', 'std ', 'TIER:3-3'])
    assert(parseWordListId(bad) === null, `parseWordListId(${JSON.stringify(bad)}) → null`);
}

// ------------------------------------------------------------ server: loading and resolving

function testLoad(): void {
  const lists = loadWordLists();
  assert(lists.tiers.length === WORD_TIERS && lists.std.length >= 2000, `loads std (${lists.std.length}) and ${WORD_TIERS} tiers`);
  const cat = wordCatalog(lists);
  assert(cat.minLen === 1 && cat.maxLen === 14 && cat.tiers.join() === lists.tiers.map((t) => t.length).join() && cat.std === lists.std.length, 'wordCatalog counts');
  // docs/SPEC-first-match-teaches.md §1.3: Tier 0 = the 26 letters (GET /api/words says so); the first match's words are 1–2 letters
  assert(lists.tier0.length === 26 && cat.tier0 === 26 && lists.tier0.join('') === 'abcdefghijklmnopqrstuvwxyz', `Tier 0: a–z (${lists.tier0.join('')})`);
  assert(isValidWord('a') && !isValidWord(''), "isValidWord('a')");
  const t00 = resolveWordList({ kind: 'tier', from: 0, to: 0 }, lists)!;
  assert(t00 === lists.tier0 && t00.length === 26, 'tier 0–0 → the 26 letters');
  const t02 = resolveWordList({ kind: 'tier', from: 0, to: 2 }, lists)!;
  assert(t02.length === new Set([...lists.tier0, ...lists.tiers[0]!, ...lists.tiers[1]!]).size && t02.slice(0, 26).join('') === lists.tier0.join(''), 'tier 0–2: Tier 0 first, then the union');
  const first = guideWords(lists, 1);
  assert(first.length > 26 && first.every((w) => /^[a-z]{1,2}$/.test(w)) && new Set(first).size === first.length && lists.first2.every((w) => w.length === 2), `first match words: 1–2 letters (${first.length})`);
  // docs/SPEC-game-guide.md §1.7: guide1 = 52 words (1–2 letters), guide2 = those + first3.txt's 26 three-letter words (78), guide3 = Tier 1
  assert.equal(first.length, 52, 'guide1: 52 words');
  const second = guideWords(lists, 2);
  assert(lists.first3.length === 26 && lists.first3.every((w) => w.length === 3), `first3.txt: 26 three-letter words (${lists.first3.join(' ')})`);
  assert(second.length === 78 && new Set(second).size === 78 && second.every((w) => /^[a-z]{1,3}$/.test(w)) && first.every((w) => second.includes(w)), `guide2: 78 words of 1–3 letters (${second.length})`);
  assert(guideWords(lists, 3) === lists.tiers[0], 'guide3: Tier 1');
  assert((cat.v7000 === null) === (lists.v7000 === null), 'wordCatalog v7000 follows the files');

  const tmp = mkdtempSync(join(tmpdir(), 'tw-words-'));
  try {
    const base = ['std.txt', 'tier0.txt', 'first2.txt', 'first3.txt', ...Array.from({ length: WORD_TIERS }, (_, i) => `tier${i + 1}.txt`)];
    for (const f of base) copyFileSync(join(WORDS_DIR, f), join(tmp, f));
    const noV = loadWordLists(tmp);
    assert(noV.v7000 === null && wordCatalog(noV).v7000 === null, 'no v7000-*.txt → v7000 null');
    assert(resolveWordList({ kind: 'v7000', from: 1, to: 2 }, noV) === null, 'v7000 without the files → refused');
    // five of the six level files are not enough
    for (let l = 1; l < V7000_LEVELS; l++) copyFileSync(join(WORDS_DIR, 'tier1.txt'), join(tmp, `v7000-L${l}.txt`));
    assert(loadWordLists(tmp).v7000 === null, 'five of six level files → still null');
    copyFileSync(join(WORDS_DIR, 'tier2.txt'), join(tmp, `v7000-L${V7000_LEVELS}.txt`));
    const withV = loadWordLists(tmp);
    assert(withV.v7000?.length === V7000_LEVELS, 'all six level files → loaded');
    const u = resolveWordList({ kind: 'v7000', from: 1, to: V7000_LEVELS }, withV)!;
    assert(u.length === new Set([...withV.tiers[0]!, ...withV.tiers[1]!]).size && new Set(u).size === u.length, 'v7000 range: union without duplicates');
    rmSync(join(tmp, 'tier3.txt'));
    let threw = false;
    try {
      loadWordLists(tmp);
    } catch {
      threw = true;
    }
    assert(threw, 'missing tier3.txt → loadWordLists throws');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // resolve: std as is, one tier as its file, ranges as the ordered union
  assert(resolveWordList({ kind: 'std' }, lists) === lists.std, 'std → the standard list');
  assert(resolveWordList({ kind: 'tier', from: 3, to: 3 }, lists) === lists.tiers[2], 'one tier → its file');
  const r = resolveWordList({ kind: 'tier', from: 2, to: 5 }, lists)!;
  const want = [...new Set(lists.tiers.slice(1, 5).flat())];
  assert(r.length === want.length && r.every((w, i) => w === want[i]), `tier 2–5: union, low to high, no duplicates (${r.length})`);
  assert(r.length < lists.tiers.slice(1, 5).reduce((n, t) => n + t.length, 0), 'overlapping windows: the union is smaller than the sum');
  const c = resolveWordList({ kind: 'custom', words: ['Apple', 'apple', 'x', 'ok', 'a-b', 'abcdefghijklmnop'] }, lists)!;
  assert(c.join() === 'apple,x,ok', `custom is parsed again on the server (${c.join()})`);
  if (lists.v7000) assert(resolveWordList({ kind: 'v7000', from: 2, to: 2 }, lists) === lists.v7000[1], '7000 L2 → its file');
}

// ------------------------------------------------------------ the word files (data/words/*.txt)

/** §1.2 windows (shared WORD_TIER_LENGTHS since v2.29; the rank caps live in scripts/words-build.mjs). */
const WINDOWS = WORD_TIER_LENGTHS;

function readList(file: string): string[] {
  return readFileSync(join(WORDS_DIR, file), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'));
}

function testTables(): void {
  assert(WINDOWS.length === WORD_TIERS, 'a window per tier');
  const files = readdirSync(WORDS_DIR).filter((f) => f.endsWith('.txt') && !['block-extra.txt', 'block-names.txt', 'block-names-strong.txt', 'soft-delete.txt'].includes(f));
  for (const f of files) {
    const ws = readList(f);
    // docs/SPEC-first-match-teaches.md §1.3: Tier 0 is the one list of single letters
    if (f === 'tier0.txt') assert(ws.length === 26 && ws.every((w) => /^[a-z]$/.test(w)) && tierLengths(0)!.join() === '1,1', 'tier0.txt: exactly 26 words, one letter each');
    else assert(ws.every((w) => /^[a-z]{2,14}$/.test(w)), `${f}: every word ^[a-z]{2,14}$`);
    assert(new Set(ws).size === ws.length, `${f}: no duplicates`);
  }
  const std = readList('std.txt');
  assert(std.length >= 2000 && std.every((w) => w.length >= 4 && w.length <= 9), `std.txt: ≥ 2000 words (${std.length}), all 4–9 letters`);
  let prevMean = 0;
  WINDOWS.forEach(([min, max], i) => {
    const t = i + 1;
    const ws = readList(`tier${t}.txt`);
    const hist = new Map<number, number>();
    for (const w of ws) hist.set(w.length, (hist.get(w.length) ?? 0) + 1);
    const mean = ws.reduce((n, w) => n + w.length, 0) / ws.length;
    assert(ws.length >= 500, `tier ${t}: ≥ 500 words (${ws.length})`);
    assert(ws.every((w) => w.length >= min && w.length <= max), `tier ${t}: every word ${min}–${max} letters`);
    // Tiers 1–2 cannot meet the 40% rule with any rank cap (SPEC-v2.23 §7); the script checks the same.
    const top = Math.max(...hist.values()) / ws.length;
    if (t >= 3) assert(top <= 0.4, `tier ${t}: no length over 40% (${(100 * top).toFixed(1)}%)`);
    assert(mean > prevMean, `tier ${t}: mean length ${mean.toFixed(2)} above tier ${t - 1} (${prevMean.toFixed(2)})`);
    prevMean = mean;
  });
}

// ------------------------------------------------------------ migration 006

function testMigration(): void {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  // A database at 005 with two old matches (one custom), then 006.
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 5)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const ins = db.prepare(`INSERT INTO matches (id, schema, version, room_id, mode, started_at, ended_at, duration_ms, end_reason, islands, island_names,
      humans, bots, hp_timeline, source, private, custom_words) VALUES (?, 2, 'old', ?, 'duel', 'a', 'b', 1, 'time', 6, '[]', 1, 1, '[]', 'live', ?, ?)`);
  ins.run('m-default', 'r1', 1, 0);
  ins.run('m-custom', 'r2', 1, 1);
  ins.run('m-public', 'r3', 0, 0);
  assert(migrate(db) === MIGRATIONS.length - 5, 'migrate applies 006 onward (v2.28: and 007)');
  const rows = db.prepare('SELECT id, word_list FROM matches ORDER BY id').all().map((r) => `${r.id}=${r.word_list}`).join();
  assert(rows === 'm-custom=custom,m-default=std,m-public=std', `006 backfills word_list (${rows})`);
  db.close();
}

// ------------------------------------------------------------ §1.12 name queue

/** mulberry32: a seeded rng for reproducible orders. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function testNameQueue(): void {
  const std = loadWordLists().std;
  assert(std.length === 5278, `std has 5,278 words (${std.length})`);
  const q = new NameQueue(std);
  const seen = new Set<string>();
  for (let i = 0; i < std.length; i++) seen.add(q.next([]));
  assert(seen.size === std.length && std.every((w) => seen.has(w)), 'one round of std = every word once');

  // 20 words, 6 islands, old names in grace: a rename never hands out a live name.
  const small = std.slice(0, 20);
  const sq = new NameQueue(small);
  const islands: string[] = [];
  for (let i = 0; i < 6; i++) islands.push(sq.next(islands));
  assert(new Set(islands).size === 6, 'six distinct starting names');
  let grace: string[] = [];
  for (let i = 0; i < 100; i++) {
    const live = [...islands, ...grace];
    const k = i % 6;
    const name = sq.next(live);
    assert(!live.includes(name), `rename ${i} avoids live names (${name})`);
    grace = [...grace, islands[k]!].slice(-5);
    islands[k] = name;
  }

  const order = (seed: number) => {
    const r = new NameQueue(small, seeded(seed));
    return Array.from({ length: 40 }, () => r.next([])).join();
  };
  assert(order(7) === order(7), 'seeded rng: same order');
  assert(order(7) !== order(8), 'seeded rng: other seed, other order');
}
test('words: shared pick helpers', testPicks);
test('words: parseWordListId', testIds);
test('words: loading and resolving', testLoad);
test('words: the word files', testTables);
test('words: migration 006', testMigration);
test('words: name queue', testNameQueue);
