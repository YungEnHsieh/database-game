import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TELEPORT_DELAY_MS } from '@typewizard/shared';
import {
  PREVIEW_FIRST_MS,
  PREVIEW_ROUND_MS,
  PREVIEW_SHIELD_UP_MS,
  SPELL_MS,
  TP_GHOST_MS,
  TP_IN_MS,
  TP_OUT_TAIL_MS,
  arrive,
  cuesBetween,
  depart,
  inFrame,
  outFrame,
  roundAt,
  shieldMoment,
  spellRaise,
  tailFrame,
  teleportMoment,
  teleportRound,
} from '../src/scene/fxTimeline.js';

/** docs/SPEC-teleport-starweaver.md: the starweaver teleport's tail and arrival (scene/fxSkins.ts). */
const STAR = { tail: 800, inMs: 1000 };
const close = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} ≠ ${b}`);

test('fxTimeline: the match timelines moved unchanged (sampled against the formulas before the move)', () => {
  // values of PlayerView's own functions before docs/SPEC-shop-fx-preview.md moved them
  assert.deepEqual(depart(0, 300), [1, 1, 0, 1]);
  const d = depart(0.75, 300);
  close(d[2], -35 * (1 - (1 - 0.5) ** 2), 'depart lift');
  assert.deepEqual(arrive(0), [1, 1, -35, 0]);
  assert.deepEqual(arrive(600), [1, 1, 0, 1]);
  const o = outFrame(0.5);
  close(o.ring, 2);
  close(o.swirl, 2 * ((0.5 - 0.32) / (0.74 - 0.32)));
  const i = inFrame(250);
  close(i.ring, 2);
  close(i.swirlA, 1);
  const t = tailFrame(0.5);
  close(t.ring, 3 + 0.15 / 0.65);
  close(t.ringA, 1 - 0.15 / 0.65);
  close(spellRaise(SPELL_MS * 0.25), 1);
  assert.equal(spellRaise(0), 0);
  assert.equal(spellRaise(SPELL_MS), 0);
});

test('fxTimeline: a teleport preview round — channel, tail, then the arrival, 2.5 s for the default and the starweaver', () => {
  const def = teleportRound();
  assert.deepEqual([def.channel, def.arrive, def.round], [TELEPORT_DELAY_MS, TELEPORT_DELAY_MS + TP_OUT_TAIL_MS, PREVIEW_ROUND_MS]);
  const star = teleportRound(STAR.tail, STAR.inMs);
  assert.deepEqual([star.arrive, star.round], [TELEPORT_DELAY_MS + STAR.tail, PREVIEW_ROUND_MS]);
  for (const [tail, inMs] of [
    [TP_OUT_TAIL_MS, TP_IN_MS],
    [STAR.tail, STAR.inMs],
  ] as const) {
    const r = teleportRound(tail, inMs);
    // standing before and after
    assert.equal(teleportMoment(-1, tail, inMs).busy, false);
    assert.deepEqual(teleportMoment(r.arrive + inMs, tail, inMs).move, [1, 1, 0, 1]);
    assert.equal(teleportMoment(r.arrive + inMs, tail, inMs).busy, false);
    // the channel: the origin's effect, the wizard still there at its start, the ghost following
    const c = teleportMoment(10, tail, inMs);
    assert.ok(c.out && !c.inn && c.busy && c.ghostFollows);
    assert.equal(c.move[3], 1);
    // between the channel's end and the arrival the wizard is gone; the origin fades over its tail; the ghost is gone by TP_GHOST_MS
    for (let u = r.channel; u < r.arrive; u += 25) {
      const m = teleportMoment(u, tail, inMs);
      assert.equal(m.move[3], 0, `gone at ${u}`);
      assert.equal(!!m.out, u - r.channel < tail);
      assert.equal(m.inn, null);
      if (u - r.channel >= TP_GHOST_MS) assert.equal(m.ghostA, 0);
    }
    // the arrival: the effect, the wizard coming down
    const a = teleportMoment(r.arrive + 200, tail, inMs);
    assert.ok(a.inn && !a.out && a.busy);
    assert.ok(a.move[2] < 0, 'still above the ground 60 ms after it starts coming down');
  }
});

test('fxTimeline: a shield preview round — up for its first 1.6 s with the staff raised at the start, then none', () => {
  assert.equal(shieldMoment(-1).up, false);
  assert.deepEqual(shieldMoment(0), { up: true, left: PREVIEW_SHIELD_UP_MS, cast: 0 });
  assert.ok(shieldMoment(SPELL_MS / 4).cast > 0.99);
  assert.equal(shieldMoment(SPELL_MS).cast, 0);
  assert.equal(shieldMoment(PREVIEW_SHIELD_UP_MS - 1).up, true);
  assert.equal(shieldMoment(PREVIEW_SHIELD_UP_MS).up, false);
  assert.equal(shieldMoment(PREVIEW_ROUND_MS - 1).up, false);
});

test('fxTimeline: rounds and the first round’s sounds only', () => {
  assert.deepEqual(roundAt(0, 2500), { n: -1, u: -PREVIEW_FIRST_MS });
  assert.deepEqual(roundAt(PREVIEW_FIRST_MS + 2600, 2500), { n: 1, u: 100 });
  assert.deepEqual(roundAt(100, 2500, 0), { n: 0, u: 100 });
  // frame by frame over five rounds (uneven steps): each sound once, in the first round
  for (const [kind, tail, inMs, want] of [
    ['teleport', TP_OUT_TAIL_MS, TP_IN_MS, ['teleportOut', 'teleportIn']],
    ['teleport', STAR.tail, STAR.inMs, ['teleportOut', 'teleportIn']],
    ['shield', undefined, undefined, ['shield']],
  ] as const) {
    const heard: { c: string; at: number }[] = [];
    let last = 0;
    for (let now = 0; now < PREVIEW_FIRST_MS + 5 * PREVIEW_ROUND_MS; now += 7 + (now % 13)) {
      for (const c of cuesBetween(kind, last, now, tail, inMs)) heard.push({ c, at: now });
      last = now;
    }
    assert.deepEqual(
      heard.map((h) => h.c),
      want,
    );
    assert.ok(heard.every((h) => h.at < PREVIEW_FIRST_MS + PREVIEW_ROUND_MS));
    // the arrival's sound comes when the arrival starts
    if (kind === 'teleport') assert.ok(heard[1]!.at >= PREVIEW_FIRST_MS + teleportRound(tail, inMs).arrive);
  }
  // a long jump (the window was in the background) still sounds each only once
  assert.deepEqual(cuesBetween('teleport', 0, 10_000), ['teleportOut', 'teleportIn']);
  assert.deepEqual(cuesBetween('teleport', 10_000, 20_000), []);
});
