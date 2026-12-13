/**
 * docs/SPEC-share-menu.md: the share menu's DOM-free part (share.ts) — the items in order, the sites' post links, the `ref`
 * suffixes per site, the room's invite items. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REF_CODE } from '@typewizard/shared';
import { en } from '../src/i18n/en.js';
import { zhTW } from '../src/i18n/zh-TW.js';
import { SHARE_SITES, SITE_REF, roomItems, shareItems, shareLink, shareMessage, siteUrl, type ShareCode, type ShareItem } from '../src/share.js';

const CODES: readonly ShareCode[] = ['share-wand', 'share-level', 'share-weapon', 'share-set', 'share-wpm'];
const SENTENCE = 'I typed 42 WPM in a TypeWizard duel. You need a real keyboard:';

const keys = (items: readonly ShareItem[]) => items.map((it) => (it.kind === 'image' ? 'image' : it.kind === 'copy' ? it.what : it.site));
const hrefOf = (items: readonly ShareItem[], site: string) => {
  const it = items.find((i) => i.kind === 'site' && i.site === site);
  assert.ok(it && it.kind === 'site');
  return new URL(it.href);
};

test('§1.1 share menu: copy image, copy link, X, Reddit, Bluesky — in that order', () => {
  assert.deepEqual(keys(shareItems('share-wpm', SENTENCE)), ['image', 'link', 'x', 'reddit', 'bluesky']);
  const image = shareItems('share-set', SENTENCE)[0]!;
  assert.deepEqual(image, { kind: 'image', file: 'typewizard-share-set.png' }, '§1.2 the download name');
});

test('§1.1 copy link: word for word as before the menu (sentence, space, link with the bare share code)', () => {
  const copy = shareItems('share-wpm', SENTENCE)[1]!;
  assert.deepEqual(copy, { kind: 'copy', what: 'link', text: `${SENTENCE} https://typewizard.games/?ref=share-wpm` });
  assert.equal(copy.text, shareMessage(SENTENCE, 'share-wpm'));
});

test('§1.3 the sites add -x / -rd / -bs to the share code; every ref fits REF_CODE', () => {
  assert.deepEqual(SITE_REF, { x: '-x', reddit: '-rd', bluesky: '-bs' });
  assert.equal(shareLink('share-wpm', 'x'), 'https://typewizard.games/?ref=share-wpm-x');
  for (const code of CODES) {
    assert.match(code, REF_CODE);
    for (const site of SHARE_SITES) assert.match(`${code}${SITE_REF[site]}`, REF_CODE, `${code} on ${site}`);
  }
});

test('§1.1 X: intent/post with the sentence and the -x link', () => {
  const u = hrefOf(shareItems('share-level', SENTENCE), 'x');
  assert.equal(`${u.origin}${u.pathname}`, 'https://x.com/intent/post');
  assert.equal(u.searchParams.get('text'), SENTENCE);
  assert.equal(u.searchParams.get('url'), 'https://typewizard.games/?ref=share-level-x');
});

test('§1.1 Reddit: submit with the sentence (closing colon dropped) as title and the -rd link', () => {
  const u = hrefOf(shareItems('share-wand', SENTENCE), 'reddit');
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.reddit.com/submit');
  assert.equal(u.searchParams.get('title'), 'I typed 42 WPM in a TypeWizard duel. You need a real keyboard');
  assert.equal(u.searchParams.get('url'), 'https://typewizard.games/?ref=share-wand-rd');
});

test('§1.1 Bluesky: intent/compose with sentence, space, -bs link in one text', () => {
  const u = hrefOf(shareItems('share-wpm', SENTENCE), 'bluesky');
  assert.equal(`${u.origin}${u.pathname}`, 'https://bsky.app/intent/compose');
  assert.equal(u.searchParams.get('text'), `${SENTENCE} https://typewizard.games/?ref=share-wpm-bs`);
  assert.equal([...u.searchParams.keys()].join(), 'text');
});

test('siteUrl encodes the link (its ? and = stay inside the parameter)', () => {
  const href = siteUrl('x', 'a & b:', 'https://typewizard.games/?ref=share-wpm-x');
  assert.ok(href.includes('url=https%3A%2F%2Ftypewizard.games%2F%3Fref%3Dshare-wpm-x'));
  assert.ok(href.includes('text=a%20%26%20b%3A'));
});

test('§1.4 room invite: copy link (no ref), copy code, X, Reddit, Bluesky with the English invite', () => {
  const sentence = en.room.invite('ABCDE');
  assert.equal(zhTW.room.invite('ABCDE'), sentence, 'the invite is English in both languages');
  const items = roomItems('https://typewizard.games', 'ABCDE', sentence);
  assert.deepEqual(keys(items), ['roomLink', 'roomCode', 'x', 'reddit', 'bluesky']);
  assert.deepEqual(items[0], { kind: 'copy', what: 'roomLink', text: 'https://typewizard.games/room/ABCDE' });
  assert.deepEqual(items[1], { kind: 'copy', what: 'roomCode', text: 'ABCDE' });
  assert.equal(hrefOf(items, 'x').searchParams.get('url'), 'https://typewizard.games/room/ABCDE');
  assert.equal(hrefOf(items, 'x').searchParams.get('text'), sentence);
  assert.equal(hrefOf(items, 'reddit').searchParams.get('title'), sentence);
  assert.equal(hrefOf(items, 'reddit').searchParams.get('url'), 'https://typewizard.games/room/ABCDE');
  assert.equal(hrefOf(items, 'bluesky').searchParams.get('text'), `${sentence} https://typewizard.games/room/ABCDE`);
  for (const it of items) if (it.kind === 'site') assert.ok(!it.href.includes('ref'), 'no ref on room links');
});

test('§1.2 the picture words are the same English in both languages', () => {
  assert.deepEqual(
    Object.entries(en.share.image).map(([k, v]) => [k, typeof v === 'function' ? (v as (x: never) => string)(7 as never) : v]),
    Object.entries(zhTW.share.image).map(([k, v]) => [k, typeof v === 'function' ? (v as (x: never) => string)(7 as never) : v]),
  );
  assert.equal(en.share.image.set('Starweaver'), 'Starweaver set complete');
});
