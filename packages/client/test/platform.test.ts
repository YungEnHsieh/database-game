/**
 * docs/SPEC-embed-crazygames.md §3.3: the platform decision (platform.ts decidePlatform / initPlatform) — `?embed=crazygames`
 * and a frame, `tw.embed` for the rest of the tab, the address bar cleaned when not framed, storage that throws. DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decidePlatform, initPlatform, platformHeaders, type PlatformEnv } from '../src/platform.js';

const mem = (v: string | null = null) => {
  const store = { v };
  return { store, storage: { get: () => store.v, set: (x: string) => void (store.v = x) } satisfies PlatformEnv['storage'] };
};
const throwing: PlatformEnv['storage'] = {
  get: () => {
    throw new Error('SecurityError');
  },
  set: () => {
    throw new Error('QuotaExceededError');
  },
};

test('platform: ?embed=crazygames inside a frame → crazygames, remembered in tw.embed', () => {
  const m = mem();
  const d = decidePlatform({ search: '?embed=crazygames&ref=crazygames', framed: true, storage: m.storage });
  assert.deepEqual(d.platform, { id: 'crazygames', externalLogin: false, siteLinks: false, creditsLinks: false });
  assert.equal(d.search, null, 'the embedded page keeps its URL');
  assert.equal(m.store.v, 'crazygames');
});

test('platform: ?embed=crazygames not framed → web, embed leaves the address bar, ref stays', () => {
  const m = mem();
  const d = decidePlatform({ search: '?embed=crazygames&ref=crazygames&lang=en', framed: false, storage: m.storage });
  assert.deepEqual(d.platform, { id: 'web', externalLogin: true, siteLinks: true, creditsLinks: true });
  assert.equal(d.search, '?ref=crazygames&lang=en');
  assert.equal(m.store.v, null, 'nothing remembered');
  assert.equal(decidePlatform({ search: '?embed=crazygames', framed: false, storage: m.storage }).search, '');
});

test('platform: tw.embed already set — crazygames only inside a frame', () => {
  const framed = decidePlatform({ search: '', framed: true, storage: mem('crazygames').storage });
  assert.equal(framed.platform.id, 'crazygames');
  assert.equal(framed.search, null);
  const top = decidePlatform({ search: '', framed: false, storage: mem('crazygames').storage });
  assert.equal(top.platform.id, 'web');
  assert.equal(top.search, null);
});

test('platform: other values and plain visits → web', () => {
  for (const [search, framed] of [['?embed=other', true], ['?embed=other', false], ['?embed=CrazyGames', true], ['', true], ['', false], ['?ref=itch', false]] as const) {
    const m = mem();
    const d = decidePlatform({ search, framed, storage: m.storage });
    assert.equal(d.platform.id, 'web', `${search} framed=${framed}`);
    assert.equal(d.search, null, `${search}: the address bar is left alone`);
    assert.equal(m.store.v, null);
  }
});

test('platform: storage that throws does not break the decision', () => {
  assert.equal(decidePlatform({ search: '?embed=crazygames', framed: true, storage: throwing }).platform.id, 'crazygames');
  assert.equal(decidePlatform({ search: '', framed: true, storage: throwing }).platform.id, 'web');
  assert.equal(decidePlatform({ search: '?embed=crazygames', framed: false, storage: throwing }).platform.id, 'web');
});

test('platform: initPlatform sets the platform, cleans the address bar and the /api header follows', () => {
  const urls: string[] = [];
  const web = initPlatform({ search: '?embed=crazygames&ref=x', framed: false, storage: mem().storage, replaceSearch: (s) => void urls.push(s) });
  assert.equal(web.id, 'web');
  assert.deepEqual(urls, ['?ref=x']);
  assert.deepEqual(platformHeaders(), {});
  const cg = initPlatform({ search: '?embed=crazygames', framed: true, storage: mem().storage, replaceSearch: (s) => void urls.push(s) });
  assert.equal(cg.id, 'crazygames');
  assert.deepEqual(urls, ['?ref=x'], 'nothing replaced when embedded');
  assert.deepEqual(platformHeaders(), { 'x-tw-embed': 'crazygames' });
  assert.ok(Object.isFrozen(cg));
});
