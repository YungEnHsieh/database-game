/**
 * docs/SPEC-pacing-blend-figures.md §1 acceptance 1: ui/frameClock.ts's pacing (ui/framePacer.ts) on a fake rAF clock —
 * fixed refresh rates with ±0.3 ms jitter, refreshes the browser skips, a page too heavy for the screen. The stage
 * (60 fps) and the idle decoration (30 fps) each run on one spacing of refreshes, never a mix; refreshes are counted
 * from the timestamps, so a late browser never halves the frame rate and load never makes the screen look slower.
 * DOM-free. Jitter is random each run; `SEED=N npm test` replays one.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_HZ, FramePacer, METER_MIN, RefreshMeter, divisor } from '../src/ui/framePacer.js';

const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);
const MSG = `replay with SEED=${SEED} npm test`;

/** mulberry32 */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The time of refresh `k` on an `hz` screen, ±`jitter` ms off its beat. */
function beat(hz: number, rnd: () => number, jitter = 0.3): (k: number) => number {
  return (k) => 1000 + (k * 1000) / hz + (rnd() * 2 - 1) * jitter;
}

/** Differences between consecutive values. */
function diffs(xs: number[]): number[] {
  return xs.slice(1).map((x, i) => x - xs[i]!);
}

const uniq = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);

/** Drives a FramePacer through the given refreshes (true refresh indices), recording each subscriber's calls by index. */
function drive(p: FramePacer, at: (k: number) => number, refreshes: number[], focused: (k: number) => boolean = () => true) {
  let k = 0;
  const calls = new Map<string, { k: number; count: number }[]>();
  const sub = (name: string, rate: (f: boolean) => number) => {
    const list: { k: number; count: number }[] = [];
    calls.set(name, list);
    p.add(() => list.push({ k, count: p.count }), rate);
  };
  return {
    calls,
    sub,
    run() {
      for (k of refreshes) p.tick(at(k), focused(k));
    },
  };
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

const SCREENS: { hz: number; stage: number; idle: number[] }[] = [
  { hz: 60, stage: 1, idle: [2] },
  { hz: 75, stage: 1, idle: [2, 3] },
  { hz: 120, stage: 2, idle: [4] },
  { hz: 144, stage: 2, idle: [5] },
  { hz: 165, stage: 3, idle: [5, 6] },
];

for (const { hz, stage, idle } of SCREENS) {
  test(`framePacer: ${hz} Hz ±0.3 ms → the stage every ${stage} refreshes, 30 fps every ${idle.join(' or ')}`, () => {
    const p = new FramePacer();
    const d = drive(p, beat(hz, seeded(SEED + hz)), range(0, hz * 20));
    d.sub('stage', (f) => (f ? 60 : 30));
    d.sub('idle', (f) => (f ? 30 : 0));
    d.sub('every', () => Infinity);
    d.run();
    const warm = METER_MIN * 2;
    assert.ok(Math.abs(p.meter.hz - hz) < hz * 0.01, `measured ${p.meter.hz} Hz for ${hz} Hz; ${MSG}`);
    const after = (name: string) => d.calls.get(name)!.filter((c) => c.k > warm).map((c) => c.k);
    assert.deepEqual(uniq(diffs(after('stage'))), [stage], `stage at ${hz} Hz; ${MSG}`);
    const i = uniq(diffs(after('idle')));
    assert.equal(i.length, 1, `30 fps spacings ${i} at ${hz} Hz must be one value; ${MSG}`);
    assert.ok(idle.includes(i[0]!), `30 fps spacing ${i} at ${hz} Hz; ${MSG}`);
    assert.deepEqual(uniq(diffs(d.calls.get('every')!.map((c) => c.k))), [1]);
    // subscribers with the same N run on the same refreshes
    if (stage === 1) assert.deepEqual(after('stage'), after('every'));
  });
}

test('framePacer: 120 Hz, every frame 3 refreshes late after a few on time → the estimate is 120 and stays, the stage runs on every callback', () => {
  const p = new FramePacer();
  const ks = [...range(0, 6), ...range(1, 400).map((i) => 5 + 3 * i)];
  const hzSeen: number[] = [];
  const d = drive(p, beat(120, seeded(SEED)), ks);
  d.sub('stage', () => 60);
  d.sub('hz', () => (hzSeen.push(p.meter.hz), Infinity));
  d.run();
  const settled = hzSeen.slice(METER_MIN + 1);
  assert.ok(settled.every((h) => Math.abs(h - 120) < 1.2), `estimates ${uniq(settled.map(Math.round))}; ${MSG}`);
  const late = d.calls.get('stage')!.filter((c) => c.k > 30).map((c) => c.k);
  assert.deepEqual(uniq(diffs(late)), [3], `${MSG}`);
  assert.equal(late.length, ks.filter((k) => k > 30).length, 'one call per callback (40 fps), not every other one (20)');
});

test('framePacer: 120 Hz, a heavy page at 40 Hz first → 120 after the first on-time stretch, and load does not bring it back down', () => {
  const p = new FramePacer();
  // 2 s at every 3rd refresh, 2 s on time, 2 s at every 3rd again, 2 s on time
  const ks: number[] = [];
  const stretches: [number, number, number][] = [
    [0, 240, 3],
    [240, 480, 1],
    [480, 720, 3],
    [720, 960, 1],
  ];
  for (const [a, b, step] of stretches) for (let k = a; k < b; k += step) ks.push(k);
  const d = drive(p, beat(120, seeded(SEED)), ks);
  d.sub('stage', () => 60);
  d.run();
  const stage = d.calls.get('stage')!;
  const inStretch = (a: number, b: number) => stage.filter((c) => c.k >= a && c.k < b).map((c) => c.k);
  assert.ok(Math.abs(p.meter.hz - 120) < 1.2, `ends at ${p.meter.hz}; ${MSG}`);
  // the estimate by refresh: the same clock replayed through a second pacer
  const hzByK = new Map<number, number>();
  const q = new FramePacer();
  const at = beat(120, seeded(SEED));
  for (const k of ks) {
    q.tick(at(k), true);
    hzByK.set(k, q.meter.hz);
  }
  // a heavy start looks like 40 Hz: nothing says otherwise yet
  assert.ok(Math.abs(hzByK.get(237)! - 40) < 0.5, `heavy start measured ${hzByK.get(237)}; ${MSG}`);
  const settleK = ks.find((k) => k >= 240 && Math.abs(hzByK.get(k)! - 120) < 1.2)!;
  assert.ok(settleK < 240 + 30, `120 Hz found at refresh ${settleK}, the on-time stretch began at 240; ${MSG}`);
  const later = ks.filter((k) => k >= settleK).map((k) => hzByK.get(k)!);
  assert.ok(later.every((h) => Math.abs(h - 120) < 1.2), `estimate after ${settleK}: ${uniq(later.map(Math.round))}; ${MSG}`);
  assert.deepEqual(uniq(diffs(inStretch(settleK + 4, 480))), [2], MSG);
  assert.deepEqual(uniq(diffs(inStretch(484, 720))), [3], 'under load again: every callback');
  assert.deepEqual(uniq(diffs(inStretch(724, 960))), [2], MSG);
});

for (const { hz, stage } of SCREENS) {
  test(`framePacer: ${hz} Hz ±0.3 ms with 10 % of refreshes skipped → the stage every ${stage} except around a skip, one call per slot, no drift over 60 s`, () => {
    const rnd = seeded(SEED * 7 + hz);
    // a late frame: the browser skips one refresh (never two in a row)
    const ks: number[] = [];
    const skipped = new Set<number>();
    for (let k = 0; k < hz * 60; k++) {
      if (k > 0 && !skipped.has(k - 1) && rnd() < 0.1) skipped.add(k);
      else ks.push(k);
    }
    const p = new FramePacer();
    const d = drive(p, beat(hz, rnd), ks);
    d.sub('stage', () => 60);
    d.run();
    assert.ok(Math.abs(p.meter.hz - hz) < hz * 0.01, `measured ${p.meter.hz}; ${MSG}`);
    const warm = METER_MIN * 3;
    const calls = d.calls.get('stage')!.filter((c) => c.k > warm);
    // no drift: the count stays the true refresh index plus one constant
    assert.deepEqual(uniq(calls.map((c) => c.count - c.k)).length, 1, `count drifted from the screen; ${MSG}`);
    // never twice in a slot
    const slots = calls.map((c) => Math.floor(c.count / stage));
    assert.equal(new Set(slots).size, slots.length, `two calls in one slot; ${MSG}`);
    // spaced N, except next to a skipped refresh
    const near = (k: number) => [...Array(stage + 1).keys()].some((j) => skipped.has(k - j));
    for (let i = 1; i < calls.length; i++) {
      const sp = calls[i]!.k - calls[i - 1]!.k;
      if (sp !== stage) assert.ok(near(calls[i]!.k) || near(calls[i - 1]!.k), `spacing ${sp} at refresh ${calls[i]!.k} with no skip near; ${MSG}`);
    }
    // calls ≈ the slots that held a delivered refresh
    const offset = calls[0]!.count - calls[0]!.k;
    const first = calls[0]!.k;
    const last = calls[calls.length - 1]!.k;
    const expected = new Set(ks.filter((k) => k >= first && k <= last).map((k) => Math.floor((k + offset) / stage))).size;
    assert.ok(Math.abs(calls.length - expected) <= 1, `${calls.length} calls, ${expected} expected; ${MSG}`);
  });
}

test('framePacer: a 5 s gap (the tab was hidden) → one call on return, no burst, the rate unchanged', () => {
  const p = new FramePacer();
  // 120 Hz: 2.5 s, then 5 s away (600 refreshes with no callback), then 2.5 s more
  const ks = [...range(0, 300), ...range(900, 1200)];
  const at = (k: number) => 1000 + (k * 1000) / 120;
  const d = drive(p, at, ks);
  d.sub('stage', () => 60);
  d.run();
  const stage = d.calls.get('stage')!.map((c) => c.k);
  const back = stage.filter((k) => k >= 900);
  assert.equal(back[0], 900, 'called on the first callback back');
  assert.equal(stage.filter((k) => k >= 300 && k < 900).length, 0);
  assert.deepEqual(uniq(diffs(back.slice(1))), [2]);
  assert.ok(back[1]! - back[0]! <= 2, 'no burst, no long wait');
  assert.ok(Math.abs(p.meter.hz - 120) < 0.5, `${p.meter.hz}`);
});

test('framePacer: unfocused, the stage drops to the 30 fps spacing and the idle decoration sleeps', () => {
  const p = new FramePacer();
  const d = drive(p, beat(144, seeded(SEED)), range(0, 1200), (k) => k < 600);
  d.sub('stage', (f) => (f ? 60 : 30));
  d.sub('idle', (f) => (f ? 30 : 0));
  d.run();
  assert.deepEqual(uniq(diffs(d.calls.get('stage')!.filter((c) => c.k > 600).map((c) => c.k))), [5]);
  assert.equal(d.calls.get('idle')!.filter((c) => c.k >= 600).length, 0);
});

test('framePacer: a subscriber gets its first refresh even while asleep, then none', () => {
  const p = new FramePacer();
  let n = 0;
  p.add(() => n++, () => 0);
  for (let k = 0; k < 100; k++) p.tick(k * 16.7, true);
  assert.equal(n, 1);
});

test('framePacer: the unsubscribe stops the calls', () => {
  const p = new FramePacer();
  let n = 0;
  const off = p.add(() => n++, () => Infinity);
  p.tick(0, true);
  p.tick(16.7, true);
  off();
  p.tick(33.3, true);
  assert.equal(n, 2);
  assert.equal(p.size, 0);
});

test('RefreshMeter: 60 until measured; late frames now and then do not move it', () => {
  const m = new RefreshMeter();
  const rnd = seeded(SEED);
  assert.equal(m.hz, DEFAULT_HZ);
  let t = 0;
  for (let k = 0; k < METER_MIN; k++) m.push((t += 1000 / 144));
  assert.equal(m.hz, DEFAULT_HZ); // METER_MIN - 1 intervals so far
  for (let k = 0; k < 400; k++) m.push((t += (1000 / 144) * (rnd() < 0.1 ? 2 : 1)));
  assert.ok(Math.abs(m.hz - 144) < 1, `${m.hz}`);
});

test('RefreshMeter: a pause is not an interval; a reset measures again, slower too', () => {
  const m = new RefreshMeter();
  let t = 0;
  for (let k = 0; k < 100; k++) m.push((t += 1000 / 120));
  assert.ok(Math.abs(m.hz - 120) < 0.5);
  m.pause();
  assert.equal(m.push((t += 5000)), 1);
  for (let k = 0; k < 100; k++) m.push((t += 1000 / 60));
  assert.ok(Math.abs(m.hz - 120) < 0.5, 'within one measurement the estimate never slows down');
  // moved to a 60 Hz screen
  m.reset();
  m.push((t += 1000 / 60));
  for (let k = 0; k < METER_MIN - 1; k++) m.push((t += 1000 / 60));
  assert.ok(Math.abs(m.hz - 120) < 0.5, 'the old rate holds until the new measurement has METER_MIN intervals');
  m.push((t += 1000 / 60));
  assert.ok(Math.abs(m.hz - 60) < 0.5, `${m.hz}`);
});

test('RefreshMeter: jitter around a half (90 Hz at 60 fps) does not flip N', () => {
  const m = new RefreshMeter();
  const rnd = seeded(SEED);
  let t = 0;
  const ns = new Set<number>();
  for (let k = 0; k < 5000; k++) {
    m.push((t += 1000 / 90 + (rnd() * 2 - 1) * 0.3));
    if (k > METER_MIN * 2) ns.add(divisor(m.hz, 60));
  }
  assert.equal(ns.size, 1, `N took ${[...ns]}`);
});

test('divisor: 0 never, Infinity every refresh, otherwise round(hz / fps) at least 1', () => {
  assert.equal(divisor(144, 0), 0);
  assert.equal(divisor(144, -1), 0);
  assert.equal(divisor(144, Infinity), 1);
  assert.equal(divisor(60, 60), 1);
  assert.equal(divisor(30, 60), 1);
  assert.equal(divisor(144, 60), 2);
  assert.equal(divisor(165, 60), 3);
  assert.equal(divisor(139, 60), 2);
});

/**
 * The owner's 120.5 Hz screen (2026-11-18): its rAF intervals wander between 7.3 and 9.5 ms, and after a late frame the
 * browser delivers the next one early. Times for `n` callbacks; `pairs` late-then-early pairs (≈ 11 ms + 5.6 ms) come in
 * the first second.
 */
function wanderingClock(rnd: () => number, n: number, pairs: number): number[] {
  const T = 1000 / 120.5;
  const out: number[] = [];
  let t = 1000;
  const early = new Set<number>();
  while (early.size < pairs) early.add(10 + 2 * Math.floor(rnd() * 50));
  for (let i = 0; i < n; i++) {
    out.push(t);
    if (early.has(i)) t += T + 2.8;
    else if (early.has(i - 1)) t += T - 2.8;
    else t += 7.3 + rnd() * 2.2 + (T - 8.4);
  }
  return out;
}

test('RefreshMeter: a few early callbacks after late ones are not the screen (120 Hz stays 120, 30 fps stays 30)', () => {
  const rnd = seeded(SEED + 41);
  for (const pairs of [3, 5, 8]) {
    const p = new FramePacer();
    const times = wanderingClock(rnd, 120 * 20, pairs);
    let calls = 0;
    p.add(() => calls++, () => 30);
    const seen: number[] = [];
    for (const t of times) {
      p.tick(t, true);
      seen.push(p.meter.hz);
    }
    const after = seen.slice(METER_MIN + 2);
    assert.ok(Math.max(...after) < 127, `${pairs} pairs: read as ${Math.max(...after).toFixed(1)} Hz at some point; ${MSG}`);
    // the rate in use is left alone within METER_SLACK (2 %) of what the intervals say
    assert.ok(Math.abs(seen.at(-1)! - 120.5) < 3.2, `${pairs} pairs: ends at ${seen.at(-1)!.toFixed(1)} Hz; ${MSG}`);
    assert.equal(p.divisor(30), 4, MSG);
    const fps = calls / ((times.at(-1)! - times[0]!) / 1000);
    assert.ok(Math.abs(fps - 30.1) < 1, `${pairs} pairs: the 30 fps subscriber ran at ${fps.toFixed(1)} fps; ${MSG}`);
  }
});

test('RefreshMeter: an estimate that no longer fits the intervals is measured again (not load: that gives whole multiples)', () => {
  const rnd = seeded(SEED + 43);
  const m = new RefreshMeter();
  const at = beat(120, rnd);
  for (let k = 0; k < 80; k++) m.push(at(k));
  assert.ok(Math.abs(m.hz - 120) < 1.5, MSG);
  m.hz = 175; // a wrong, too fast reading (what the first version made of the owner's intervals when replayed)
  for (let k = 80; k < 80 + 130; k++) m.push(at(k));
  assert.ok(Math.abs(m.hz - 120) < 1.5, `stuck at ${m.hz.toFixed(1)} Hz; ${MSG}`);
  // load is not a misfit: every 3rd refresh keeps the 120
  for (let k = 210; k < 210 + 600; k += 3) m.push(at(k));
  assert.ok(Math.abs(m.hz - 120) < 1.5, `load moved it to ${m.hz.toFixed(1)} Hz; ${MSG}`);
});
