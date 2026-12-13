/**
 * docs/SPEC-pve-flawless.md §4: the client's pure parts of the flawless clear — the result card's lines (runCard), the
 * queue after the XP bar (runRewards: a level-up first, then the frame), the in-run gem (gemState / shatterLook, the
 * model's dmgTaken and hurtAt), the scroll's gold and stamp inside the purification (scrollRoll / stampAt), the frame's art.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVATAR_FRAMES, type DungeonAward, type DungeonState } from '@typewizard/shared';
import { frameArt } from '../../src/frames.js';
import { GEM_BROKEN_SPAN, GEM_SHATTER_MS, gemState, shatterLook } from '../../src/dungeon/gem.js';
import { DungeonModel, type DgEnd } from '../../src/dungeon/model.js';
import { FLAWLESS_SCROLL, PURIFY, resultsHoldMs, scrollRoll, stampAt } from '../../src/dungeon/purify.js';
import { runCard } from '../../src/dungeon/runCard.js';
import { runRewards } from '../../src/rewards.js';

const award = (over: Partial<DungeonAward> = {}): DungeonAward => ({
  wavesCleared: 5,
  firstClear: true,
  xp: { perWave: 8, waves: 0, clear: 0, firstClear: 300, total: 300 },
  coins: { clear: 0, firstClear: 100, total: 100 },
  xpBefore: 0,
  xpGain: 300,
  xpAfter: 300,
  levelBefore: 1,
  levelAfter: 2,
  coinsBefore: 20,
  coinGain: 150,
  coinsAfter: 170,
  ...over,
});
const end = (result: DgEnd['result'], extra: Partial<DgEnd> = {}): DgEnd => ({ t: 'dgEnd', result, ms: 90_000, wave: 4, submits: 40, misses: 4, chars: 300, wpm: 47.6, dmgTaken: 0, ...extra });

test('result card: a first flawless clear (with the first clear) — the headline, its own coin line, the frame; no hint', () => {
  const c = runCard(end('cleared', { flawless: true, award: award({ firstFlawless: true, flawlessCoins: 50, frame: 'frame_woods' }) }));
  assert.equal(c.flawless, true);
  assert.equal(c.firstClear, true, 'both marks show together');
  assert.equal(c.flawlessCoins, 50);
  assert.equal(c.coins, 150, 'the coin line is award.coinGain (the flawless coins already in it)');
  assert.equal(c.frame, 'frame_woods');
  assert.equal(c.hurt, null);
});

test('result card: a later flawless clear has the headline only; no award (nothing written) still has the headline', () => {
  const again = runCard(end('cleared', { flawless: true, award: award({ firstClear: false }) }), true);
  assert.deepEqual([again.flawless, again.flawlessCoins, again.frame, again.hurt], [true, null, null, null]);
  const none = runCard(end('cleared', { flawless: true }));
  assert.deepEqual([none.flawless, none.flawlessCoins, none.coins], [true, null, null]);
});

test('result card: a clear that lost HP hints "N HP lost" — unless the stage’s flawless is had already; a failure never does', () => {
  const hurt = runCard(end('cleared', { dmgTaken: 120, award: award({ coinGain: 100 }) }));
  assert.deepEqual([hurt.flawless, hurt.hurt, hurt.flawlessCoins], [false, 120, null]);
  assert.equal(runCard(end('cleared', { dmgTaken: 120 }), true).hurt, null, 'had it before: no hint');
  assert.equal(runCard(end('failed', { dmgTaken: 900 })).hurt, null);
  // a server that sent `flawless` on a run that was not cleared is not believed
  assert.equal(runCard(end('failed', { flawless: true })).flawless, false);
});

test('reward queue after the XP bar: the level-up first, then the frame; either alone; neither: nothing', () => {
  assert.deepEqual(runRewards(1, 2, 'frame_woods'), [{ theme: 'level', from: 1, to: 2 }, { theme: 'frame', frame: 'frame_woods' }]);
  assert.deepEqual(runRewards(2, 2, 'frame_woods'), [{ theme: 'frame', frame: 'frame_woods' }]);
  assert.deepEqual(runRewards(2, 3, undefined)[0]!.theme, 'level');
  assert.deepEqual(runRewards(2, 2, null), []);
});

test('gem: whole while no HP is lost, shattering GEM_SHATTER_MS from the first hit, then gone; reduced motion: gone at once', () => {
  assert.deepEqual(gemState(0, 0, 5000, true, false), { kind: 'whole' });
  assert.deepEqual(gemState(null, 0, 5000, true, false), { kind: 'none' }, 'unknown (an older server): no gem');
  assert.deepEqual(gemState(0, 0, 5000, false, false), { kind: 'none' }, 'not on screen');
  const mid = gemState(60, 5000, 5000 + GEM_SHATTER_MS / 2, true, false);
  assert.equal(mid.kind, 'shatter');
  assert.equal(mid.kind === 'shatter' && mid.k, 0.5);
  assert.deepEqual(gemState(60, 5000, 5000 + GEM_SHATTER_MS, true, false), { kind: 'none' });
  assert.deepEqual(gemState(60, 5000, 5100, true, true), { kind: 'none' }, 'reduced motion: no shatter');
  assert.deepEqual(gemState(60, -1, 5100, true, false), { kind: 'none' }, 'lost before this client joined: no shatter');
  const a = shatterLook(0);
  const b = shatterLook(1);
  assert.ok(b.scale > a.scale && a.scale >= GEM_BROKEN_SPAN * 0.75, 'the shards fly out');
  assert.equal(a.alpha, 1);
  assert.equal(b.alpha, 0);
});

test('model: dmgTaken from the welcome, then each hit; the first hit’s time is the shatter’s; a block or a miss changes nothing', () => {
  const m = new DungeonModel();
  const st = { stage: 'woods-1', phase: 'playing', phaseEndsAt: 0, now: 1000, wave: 0, waveEndsAt: 0, playStartedAt: 900, clearedAt: 0, circles: [], monsters: [], bolts: [], scorches: [], vines: [], inscription: null, dmgTaken: 0,
    wizard: { nick: 'me', weapon: 'wand', level: 1, hp: 500, hpMax: 500, attack: 10, rage: 0, input: '', circleId: 0, teleportTo: null, teleportAt: 0, landedAt: 0, shieldUntil: 0, shieldBroken: false, shieldCdUntil: 0, cosmetics: { hat: null, body: null, weaponSkins: {} } } } as unknown as DungeonState;
  m.apply({ t: 'dgWelcome', state: st }, 1000);
  assert.deepEqual([m.dmgTaken, m.hurtAt], [0, 0]);
  m.apply({ t: 'dgStrike', monsterId: 1, attack: 'melee', circleId: 0, result: 'blocked', dmg: 0, hp: 500, rage: 0 }, 1500);
  m.apply({ t: 'dgStrike', monsterId: 1, attack: 'melee', circleId: 1, result: 'missed', dmg: 0, hp: 500, rage: 0 }, 1600);
  assert.deepEqual([m.dmgTaken, m.hurtAt], [0, 0]);
  m.apply({ t: 'dgStrike', monsterId: 1, attack: 'melee', circleId: 0, result: 'hit', dmg: 60, hp: 440, rage: 0 }, 2000);
  m.apply({ t: 'dgStrike', monsterId: 1, attack: 'melee', circleId: 0, result: 'hit', dmg: 60, hp: 380, rage: 0 }, 3000);
  assert.deepEqual([m.dmgTaken, m.hurtAt], [120, 2000]);
  // taken back with HP lost already: no shatter to play
  m.apply({ t: 'dgWelcome', state: { ...st, dmgTaken: 200 } }, 4000);
  assert.deepEqual([m.dmgTaken, m.hurtAt], [200, -1]);
  const old = { ...st } as Partial<DungeonState>;
  delete old.dmgTaken;
  m.apply({ t: 'dgWelcome', state: old as DungeonState }, 5000);
  assert.equal(m.dmgTaken, null, 'a server that sends none: unknown');
});

test('scroll: a flawless clear turns gold and is stamped before it rolls shut, later than usual but inside the purification', () => {
  assert.deepEqual(scrollRoll(false), [PURIFY.glowMs, PURIFY.rollMs]);
  const [at, end] = scrollRoll(true);
  assert.equal(at, PURIFY.glowMs + FLAWLESS_SCROLL.holdMs);
  assert.ok(end < PURIFY.totalMs, 'the roll still ends before the purification does');
  assert.ok(FLAWLESS_SCROLL.stampAt + FLAWLESS_SCROLL.stampMs <= at, 'the stamp is down before the roll starts');
  assert.equal(stampAt(FLAWLESS_SCROLL.stampAt - 1), null);
  const first = stampAt(FLAWLESS_SCROLL.stampAt)!;
  const down = stampAt(FLAWLESS_SCROLL.stampAt + FLAWLESS_SCROLL.stampMs)!;
  assert.ok(first.scale > 1.5 && first.alpha === 0);
  assert.deepEqual(down, { scale: 1, alpha: 1 });
  assert.equal(resultsHoldMs('cleared', true), PURIFY.totalMs, 'the card waits no longer for it');
});

test('frame_woods: in the catalog and with its art (the hole build-frames.py measured)', () => {
  assert.ok(AVATAR_FRAMES.some((f) => f.id === 'frame_woods'));
  const a = frameArt('frame_woods')!;
  assert.equal(a.src, '/assets/frames/frame_woods.webp');
  assert.ok(a.hole.r > 0.3 && a.hole.r < 0.4);
  for (const f of AVATAR_FRAMES) assert.ok(frameArt(f.id), `${f.id} has art`);
});
