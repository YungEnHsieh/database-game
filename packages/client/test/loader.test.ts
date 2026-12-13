/**
 * docs/SPEC-asset-tiers.md §4: the tier scheduler (assets/loader.ts) — tier order, `need` jumping the queue, one retry,
 * one load per file, progress that only grows — and the table (assets/tiers.ts). Fake loads, no browser.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssetLoader, mayPreloadIdle, type Progress } from '../src/assets/loader.js';
import { globRegExp, tierOf, type Tier } from '../src/assets/tiers.js';

/** A load we settle by hand. */
function gate() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((ok, no) => ((resolve = ok), (reject = no)));
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

const TIERS: Record<string, Tier> = { a2: 2, b2: 2, c3: 3, d4: 4, e5: 5, f6: 6 };

function make(expected: Partial<Record<Tier, string[]>> = { 2: ['a2', 'b2'], 3: ['c3'] }) {
  const started: string[] = [];
  const failed: string[] = [];
  const pending = new Map<string, ReturnType<typeof gate>>();
  const run = (name: string) => (attempt: number) => {
    started.push(`${name}#${attempt}`);
    const g = gate();
    pending.set(`${name}#${attempt}`, g);
    return g.promise;
  };
  const loader = new AssetLoader({
    expected,
    preload: (p, attempt) => run(p)(attempt),
    onFailed: (p) => failed.push(p),
    tierOf: (p) => TIERS[p],
  });
  return { loader, started, failed, pending, run };
}

test('loader: a tier starts only when the tier before it is complete', async () => {
  const { loader, started, pending, run } = make();
  void loader.get('c3', run('c3'));
  void loader.get('a2', run('a2'));
  loader.preloadRest(2);
  await tick();
  assert.deepEqual(started.sort(), ['a2#0', 'b2#0']);
  pending.get('a2#0')!.resolve();
  await tick();
  assert.ok(!started.includes('c3#0'), 'tier 3 waits for all of tier 2');
  pending.get('b2#0')!.resolve();
  await loader.tier(2);
  await tick();
  assert.ok(started.includes('c3#0'));
  assert.equal(loader.isComplete(3), false);
  pending.get('c3#0')!.resolve();
  await loader.tier(3);
  await loader.tier(6); // tiers 4 and up have no list: they resolve with tier 3
});

test('loader: tier 4 and 5 start at once, need() jumps a waiting tier 3 file ahead', async () => {
  const { loader, started } = make();
  void loader.get('d4', () => Promise.resolve(started.push('d4')));
  void loader.get('e5', () => Promise.resolve(started.push('e5')));
  void loader.get('c3', () => Promise.resolve(started.push('c3')));
  await tick();
  assert.deepEqual(started, ['d4', 'e5']);
  await loader.need(['c3']);
  assert.ok(started.includes('c3'), 'tier 2 is not complete, yet the needed file loaded');
});

test('loader: one load per file; a failure is retried once, then reported and counted as done', async () => {
  const { loader, started, failed, pending, run } = make({ 2: ['a2', 'b2'] });
  const first = loader.get('a2', run('a2'));
  const again = loader.get('a2', run('a2'));
  assert.equal(first, again);
  loader.preloadRest(2);
  await tick();
  assert.deepEqual(started.sort(), ['a2#0', 'b2#0']);
  pending.get('a2#0')!.reject(new Error('net'));
  await tick();
  assert.ok(started.includes('a2#1'), 'retried');
  pending.get('a2#1')!.reject(new Error('net'));
  await assert.rejects(first);
  assert.deepEqual(failed, ['a2']);
  assert.deepEqual(loader.progress(2).get(), { done: 1, total: 2 });
  pending.get('b2#0')!.resolve();
  await loader.tier(2); // the failed file does not hold the tier back
  assert.equal(started.filter((s) => s.startsWith('a2')).length, 2);
});

test('loader: progress counts the listed files and only grows', async () => {
  const { loader, pending, run } = make({ 2: ['a2', 'b2'] });
  const seen: Progress[] = [loader.progress(2).get()];
  loader.progress(2).subscribe((p) => seen.push(p));
  void loader.get('a2', run('a2'));
  void loader.get('d4', () => Promise.resolve()); // not listed: not counted
  loader.preloadRest(2);
  await tick();
  pending.get('b2#0')!.resolve();
  await tick();
  pending.get('a2#0')!.resolve();
  await loader.tier(2);
  assert.deepEqual(seen, [
    { done: 0, total: 2 },
    { done: 1, total: 2 },
    { done: 2, total: 2 },
  ]);
});

test('loader: an empty list completes at once; tier 6 is skipped when saving data or on 2G', async () => {
  const { loader } = make({});
  await loader.tier(3);
  assert.equal(mayPreloadIdle({}), true);
  assert.equal(mayPreloadIdle({ connection: { effectiveType: '4g' } }), true);
  assert.equal(mayPreloadIdle({ connection: { saveData: true, effectiveType: '4g' } }), false);
  assert.equal(mayPreloadIdle({ connection: { effectiveType: 'slow-2g' } }), false);
  assert.equal(mayPreloadIdle({ connection: { effectiveType: '2g' } }), false);
});

test('loader: expect() moves a file into tier 2 (it gates nothing then) and counts it; hold() keeps the tier open', async () => {
  const { loader, started, pending, run } = make({ 2: ['a2'], 3: ['c3'] });
  let release!: () => void;
  loader.hold(2, new Promise<void>((r) => (release = r)));
  loader.expect(2, ['c3']); // the table says 3; for this page it is the lobby's
  void loader.get('c3', run('c3'), { kind: 'rig' });
  loader.preloadRest(2);
  await tick();
  assert.ok(started.includes('c3#0'), 'an expected tier 2 file does not wait for tier 2 itself');
  assert.deepEqual(loader.progress(2).get(), { done: 0, total: 2 });
  pending.get('a2#0')!.resolve();
  pending.get('c3#0')!.resolve();
  await tick();
  assert.equal(loader.isComplete(2), false, 'held');
  release();
  await loader.tier(2);
  assert.deepEqual(loader.progress(2).get(), { done: 2, total: 2 });
});

test('loader: a second kind of the same file waits for the first (one fetch); kinds are separate jobs', async () => {
  const { loader, started, pending, run } = make({ 2: ['a2'] });
  loader.preloadRest(2);
  const typed = loader.get('a2', run('a2-tex'), { kind: 'texture' });
  await tick();
  assert.deepEqual(started, ['a2#0'], 'the texture load waits for the image preload');
  pending.get('a2#0')!.resolve();
  await tick();
  assert.deepEqual(started, ['a2#0', 'a2-tex#0']);
  pending.get('a2-tex#0')!.resolve();
  await typed;
});

test('loader: a tier 2 attempt that never answers times out, is retried once, then counts as done', async () => {
  const failed: string[] = [];
  const loader = new AssetLoader({
    expected: { 2: ['a2'] },
    preload: () => new Promise(() => {}), // never answers
    onFailed: (p) => failed.push(p),
    tierOf: (p) => TIERS[p],
    tier2TimeoutMs: 20,
  });
  loader.preloadRest(2);
  await loader.tier(2);
  assert.deepEqual(failed, ['a2']);
  assert.deepEqual(loader.progress(2).get(), { done: 1, total: 1 });
});

// docs/SPEC-load-deadlock.md §2.1: the lobby's figure asks for a tier 3 staff, then main.tsx expects it in tier 2
test('loader: expect() starts a load of that file that was already waiting for the tier', async () => {
  const { loader, started, pending, run } = make();
  loader.preloadRest(2);
  const staff = loader.get('c3', run('c3'));
  await tick();
  assert.ok(!started.includes('c3#0'), 'a tier 3 file waits for tier 2');
  loader.expect(2, ['c3']);
  await tick();
  assert.ok(started.includes('c3#0'), 'expected in tier 2: it starts');
  for (const k of ['a2#0', 'b2#0', 'c3#0']) pending.get(k)!.resolve();
  await Promise.all([staff, loader.tier(2)]);
  assert.deepEqual(loader.progress(2).get(), { done: 3, total: 3 });
});

test('tiers: globs, the entry set, and a file no rule covers', () => {
  assert.ok(globRegExp('assets/{a,b}-*.js').test('assets/b-X1.js'));
  assert.ok(!globRegExp('assets/*.js').test('assets/sub/x.js'));
  assert.ok(globRegExp('**/*.map').test('assets/x.js.map'));
  assert.ok(globRegExp('x/debris_0{1,3}.webp').test('x/debris_03.webp'));
  assert.equal(tierOf('assets/index-abc.js', new Set(['assets/index-abc.js'])), 1);
  assert.equal(tierOf('assets/sprites/wizard_rig.png'), 2);
  assert.equal(tierOf('assets/sprites/outfit_red.png'), 4);
  assert.equal(tierOf('assets/sprites/wizard_staff_fire.png'), 3);
  assert.equal(tierOf('assets/sprites/teleport.webp'), 3);
  assert.equal(tierOf('assets/sprites/fire.webp'), 4);
  assert.equal(tierOf('assets/music/lobby.ogg'), 6);
  assert.equal(tierOf('assets/index-abc.js.map'), null);
  assert.equal(tierOf('assets/brand-new.bin'), undefined);
});
