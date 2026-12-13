/**
 * v2.33 interface languages (spec v2.33 §4): detectLocale, the two dictionaries' shapes at run
 * time (typecheck already compares them; this catches an `as any`), the ids every table must
 * cover, the word-list labels (moved here from the server's word tests), and the Prefs order
 * ?lang= > tw.lang > browser with detection never written back. DOM-free; no database.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIL_CATEGORY_IDS, SHOP_ITEMS, V7000_LEVELS, WEAPON_IDS, WORD_TIERS, type ErrorCode, type WordListPick } from '@typewizard/shared';
import { LOCALES, detectLocale, dictOf, i18n, itemText, startBlockText, wordListLabel, wordListLetters } from '../src/i18n/index.js';
import { Prefs } from '../src/prefs.js';
import { Net } from '../src/net.js';
import { ClientState } from '../src/state.js';

const zh = dictOf('zh-TW');
const en = dictOf('en');

// ------------------------------------------------------------ §1.1 detectLocale

function testDetect(): void {
  const cases: [string[], string][] = [
    [['zh-TW'], 'zh-TW'],
    [['zh-CN'], 'zh-TW'],
    [['ja', 'zh'], 'zh-TW'],
    [['zh-Hant-HK'], 'zh-TW'],
    [['ZH-tw'], 'zh-TW'],
    [['en-US'], 'en'],
    [['ja'], 'en'],
    [[], 'en'],
    [['fr', 'en', 'zh'], 'en'],
    [['de', 'zh-TW', 'en'], 'zh-TW'],
  ];
  for (const [langs, want] of cases) assert(detectLocale(langs) === want, `detectLocale(${JSON.stringify(langs)}) → ${want} (got ${detectLocale(langs)})`);
}

// ------------------------------------------------------------ §1.2 the dictionaries

/** Walks both dictionaries: same keys, same value kinds, functions with the same arity. */
function sameShape(a: unknown, b: unknown, path: string): void {
  assert(typeof a === typeof b, `${path}: ${typeof a} vs ${typeof b}`);
  if (typeof a === 'function') {
    assert((a as () => string).length === (b as () => string).length, `${path}: ${(a as () => string).length} vs ${(b as () => string).length} parameters`);
    return;
  }
  if (typeof a !== 'object' || a === null) return;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b as object).sort();
  assert(ka.join() === kb.join(), `${path}: keys differ (${ka.filter((k) => !kb.includes(k)).join() || '-'} / ${kb.filter((k) => !ka.includes(k)).join() || '-'})`);
  for (const k of ka) sameShape((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
}

function testDicts(): void {
  assert(LOCALES.join() === 'zh-TW,en', 'LOCALES');
  sameShape(zh, en, '');
  // Every English string is filled in where the Chinese one is, and has no Han characters (a copied-over line).
  const walk = (v: unknown, ref: unknown, path: string): void => {
    if (typeof v === 'string') {
      if (ref !== '') assert(v.length > 0, `en ${path} is empty`);
      assert(!/\p{Script=Han}/u.test(v), `en ${path} has Han characters: ${v}`);
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, (ref as Record<string, unknown>)[k], `${path ? path + '.' : ''}${k}`);
  };
  walk(en, zh, '');
  for (const t of [zh, en]) {
    for (const w of WEAPON_IDS) assert(t.weapon[w].name.length > 0, `weapon ${w} has a name`);
    for (const it of SHOP_ITEMS) assert(Object.hasOwn(t.item, it.id) && itemText(t, it.id).name.length > 0, `item ${it.id} has a name`);
    assert(Object.keys(t.item).length === SHOP_ITEMS.length, 'no dictionary items beyond SHOP_ITEMS');
    for (const c of MAIL_CATEGORY_IDS) assert(t.mail.category[c].length > 0, `mail category ${c}`);
    const codes: ErrorCode[] = ['handle_required', 'weapon_locked', 'room_not_found', 'room_full', 'room_playing_full', 'room_not_host', 'room_words', 'room_cant_start', 'room_rate_limited'];
    for (const c of codes) assert(t.error[c].length > 0, `error ${c}`);
  }
  assert(itemText(en, 'nope_nope').name === 'nope_nope', 'an unknown item id is shown as itself');
  // §1.5 startBlock
  assert(startBlockText(zh, { code: 'need', n: 1 }) === '還差 1 人', 'zh need 1');
  assert(startBlockText(en, { code: 'need', n: 1 }) === 'Need 1 more player', 'en need 1');
  assert(startBlockText(en, { code: 'need', n: 3 }) === 'Need 3 more players', 'en need 3');
  assert(startBlockText(zh, { code: 'words_min', min: 22, have: 10 }) === '單字表至少 22 個字（現在 10 個）', 'zh words_min');
  assert(startBlockText(zh, { code: 'duel_two' }) === '對決只能 2 人', 'zh duel_two');
  assert(startBlockText(zh, { code: 'ffa_max', max: 8 }) === '自由混戰最多 8 人', 'zh ffa_max');
  assert(startBlockText(zh, { code: 'playing' }) === '對局進行中', 'zh playing');
}

// ------------------------------------------------------------ §1.4 word-list labels (were shared, tested by server/test/words.test.ts)

function testWords(): void {
  const picks: [WordListPick, string, string][] = [
    [{ kind: 'std' }, '標準', 'Standard'],
    [{ kind: 'tier', from: 2, to: 5 }, 'Tier 2–5', 'Tier 2–5'],
    [{ kind: 'tier', from: 3, to: 3 }, 'Tier 3', 'Tier 3'],
    [{ kind: 'tier', from: 1, to: WORD_TIERS }, `Tier 1–${WORD_TIERS}`, `Tier 1–${WORD_TIERS}`],
    [{ kind: 'v7000', from: 3, to: 4 }, '7000 單 L3–4', '7000 Words L3–4'],
    [{ kind: 'v7000', from: V7000_LEVELS, to: V7000_LEVELS }, `7000 單 L${V7000_LEVELS}`, `7000 Words L${V7000_LEVELS}`],
    [{ kind: 'custom', words: Array.from({ length: 120 }, () => 'ab') }, '自訂 120 字', 'Custom · 120 words'],
  ];
  for (const [p, z, e] of picks) {
    assert(wordListLabel(zh, p) === z, `zh label ${JSON.stringify(p).slice(0, 40)} → ${z} (got ${wordListLabel(zh, p)})`);
    assert(wordListLabel(en, p) === e, `en label ${JSON.stringify(p).slice(0, 40)} → ${e} (got ${wordListLabel(en, p)})`);
  }
  assert(wordListLetters(zh, { kind: 'tier', from: 4, to: 4 }) === '4–7 字母', 'tier 4 → 4–7 字母');
  assert(wordListLetters(zh, { kind: 'tier', from: 3, to: 5 }) === '4–8 字母', 'tier 3–5 → 4–8 字母');
  assert(wordListLetters(zh, { kind: 'tier', from: 6, to: 8 }) === '6–14 字母', 'tier 6–8 → 6–14 字母');
  assert(wordListLetters(zh, { kind: 'std' }) === '4–9 字母', 'std → 4–9 字母');
  assert(wordListLetters(en, { kind: 'tier', from: 4, to: 4 }) === '4–7 letters', 'en tier 4 → 4–7 letters');
  assert(wordListLetters(zh, { kind: 'v7000', from: 1, to: 2 }) === null, 'v7000 → null');
  assert(wordListLetters(zh, { kind: 'custom', words: ['apple'] }) === null, 'custom → null');
}

// ------------------------------------------------------------ §1.1 Prefs: ?lang= > tw.lang > browser; only a choice is stored

function testPrefs(): void {
  const mem = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k) },
  });
  const browser = (langs: string[]) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: langs, language: langs[0] ?? '' } });

  browser(['zh-TW', 'en']);
  let p = new Prefs();
  assert(p.locale.get() === 'zh-TW' && i18n.locale === 'zh-TW', 'clean storage, zh-TW browser → zh-TW');
  assert(!mem.has('tw.lang'), 'the detected language is not written to tw.lang');

  browser(['en-US']);
  p = new Prefs();
  assert(p.locale.get() === 'en' && i18n.t === en, 'clean storage, en-US browser → en (i18n follows)');
  p.setLocale('zh-TW');
  assert(mem.get('tw.lang') === 'zh-TW' && i18n.t === zh && i18n.intl === 'zh-TW', 'setLocale stores the choice; i18n follows at once');
  assert(new Prefs().locale.get() === 'zh-TW', 'a stored choice beats the browser');
  p = new Prefs('en');
  assert(p.locale.get() === 'en' && mem.get('tw.lang') === 'zh-TW', '?lang=en beats tw.lang and is not stored');
  assert(new Prefs('xx').locale.get() === 'zh-TW', 'a bad ?lang= is ignored');
  mem.set('tw.lang', 'fr');
  assert(new Prefs().locale.get() === 'en', 'a bad tw.lang counts as no choice');
}

// v2.34.5 /tutorial: its fake match ends with an `end` without a record; the lock's hint names the island untranslated.
function testTutorialEnd(): void {
  const st = new ClientState();
  st.apply({ t: 'end', ranking: [{ pid: 'demo1', nick: 'You', weapon: 'wand', score: 0, kills: 1, hp: 150 }, { pid: 'demo2', nick: 'Ember', weapon: 'wand', score: 0, kills: 0, hp: 0 }] });
  assert(st.lastRecord === null && st.lastRanking[0]?.pid === 'demo1', 'an end without a record: ranking kept, no record');
  for (const d of [zh, en]) assert(d.tutorial.followTarget('dune').includes('dune') && d.tutorial.followTarget().length > 0, 'tutorial.followTarget');
  // Step 4's clock: pause(at) stands at `at` (also when it has passed), pings do not move it, resume goes on from it.
  const net = new Net('ws://unused');
  const t0 = net.serverNow();
  net.pause(t0 - 50);
  net.offset = 30;
  assert(net.serverNow() === t0 - 50, 'paused: serverNow stands at the requested instant, whatever the offset does');
  net.resume();
  const d = net.serverNow() - (t0 - 50);
  assert(d >= 0 && d < 20, `resume continues from the paused instant (+${d} ms)`);
  net.resetClock();
  assert(Math.abs(net.serverNow() - (Date.now() + 30)) < 5, 'resetClock: back on the server clock');
}
test('i18n: detectLocale', testDetect);
test('i18n: the dictionaries', testDicts);
test('i18n: word-list labels', testWords);
test('i18n: Prefs', testPrefs);
test('i18n: tutorial end', testTutorialEnd);
