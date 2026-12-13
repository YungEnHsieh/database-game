/**
 * docs/SPEC-pve-card-wpm.md §3 1: the result card's WPM (`dgEnd.wpm`) is the PvP results' `wpm` — `summarize()` handed
 * the same keys and submits as a match's events — over play only (the inscription's keys never count); a 3 s silence does
 * not lower it; nothing typed is null. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAUSE_MS, summarize, type DungeonSubmitOutcome, type MatchEvent } from '@typewizard/shared';
import type { SubmitOutcome } from '../../src/dungeon/DungeonRoom.js';
import { SEED } from '../support/seed.js';
import { nearestTarget, run, stageWith, wave, type Run } from './support.js';

/** A client's Date.now() is nowhere near the room's clock: only the gaps between `cts` matter. */
const OFFSET = 1_700_000_000_000;
/** Not a multiple of TICK_MS: the presses (`cts`) and the ticks the messages arrive on part. */
const KEY_MS = 130;
const PAUSE = 450;

const PID = 'p';
const metaOf = (durationMs: number) => ({
  mode: 'duel' as const,
  islands: 0,
  islandNames: [],
  durationMs,
  players: [{ pid: PID, nick: 'P', human: true, clientId: null, userAgent: null, botProfile: null, botWpm: null, weapon: 'wand' as const, joinedAtMs: 0, level: 1 }],
});
/** The PvP results' wpm of these events. */
const pvpWpm = (events: MatchEvent[]) => (events.length ? summarize(events, metaOf(events.at(-1)!.t)).players[0]!.wpm : null);
/** The match's submit outcome for a dungeon one (what a match would have written). */
const asMatch = (o: DungeonSubmitOutcome) => (o === 'miss' || o === 'rageNotFull' || o === 'shieldCd' ? o : 'ok');

/**
 * A client typing into `r`'s room: each key a whole-buffer `input`, then the submit, each with its press as `cts` and
 * arriving on the first tick at or after the press. `played` / `all`: the same keys and submits as a match's events
 * (delta against the buffer as the server holds it, as a match's Room writes it) — during phase 'playing' / always.
 */
function client(r: Run, outcomes: SubmitOutcome[]) {
  const played: MatchEvent[] = [];
  const all: MatchEvent[] = [];
  let press = r.clock.now;
  let buf = '';
  const arrive = () => {
    while (r.clock.now < press && !r.room.ended) r.tick();
  };
  const log = (body: { type: 'input'; len: number; delta: number } | { type: 'submit'; outcome: ReturnType<typeof asMatch> }) => {
    const playing = r.room.phase === 'playing';
    for (const list of playing ? [played, all] : [all]) {
      const e = body.type === 'input' ? { ...body, caps: false } : body;
      list.push({ ...e, pid: PID, cts: press + OFFSET, seq: list.length, t: press - r.room.playStartedAt } as MatchEvent);
    }
  };
  return {
    played,
    all,
    /** Waits `pause` ms (from the last press), types `text` key by key `keyMs` apart, submits it; the room must judge it `expect`. */
    word(text: string | (() => string), expect: DungeonSubmitOutcome | 'inscribe', pause = PAUSE, keyMs = KEY_MS) {
      if (r.room.ended) return;
      r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
      press += pause - keyMs;
      const word = typeof text === 'string' ? text : text();
      for (let i = 1; i <= word.length; i++) {
        press += keyMs;
        arrive();
        const t = word.slice(0, i);
        if (t !== buf) log({ type: 'input', len: t.length, delta: t.length - buf.length });
        buf = t;
        r.room.handleInput(t, r.clock.now, press + OFFSET);
      }
      press += keyMs;
      arrive();
      const n = outcomes.length;
      if (expect !== 'inscribe') log({ type: 'submit', outcome: asMatch(expect) });
      r.room.handleSubmit(word, r.clock.now, press + OFFSET);
      assert.equal(outcomes.length, n + 1, `"${word}" was judged`);
      assert.equal(outcomes.at(-1), expect, `"${word}"`);
      // the buffer as the server keeps it: a shield on cooldown leaves it as typed
      buf = expect === 'shieldCd' ? word : '';
    },
  };
}

/** A run in play with a monster out, and a client typing into it (the room's own record says how it judged each submit). */
function rig(stage = stageWith([wave(8)]), seed = SEED) {
  const outcomes: SubmitOutcome[] = [];
  const r = run({ seed, stage, onEvent: (e) => void (e.kind === 'submit' && outcomes.push(e.outcome)) });
  r.play();
  r.spawned(1);
  return { r, c: client(r, outcomes) };
}

/** HP to 0 (the cheat): the run fails at once, dgEnd follows. */
function fail(r: Run) {
  r.room.set(0, undefined, r.clock.now);
  const end = r.last('dgEnd');
  assert(end, 'the run ended');
  return end;
}

test('card wpm §3 1: dgEnd.wpm is summarize()’s wpm of the same keys and submits — shots, typos, a shield and one on cooldown, CAPS without rage, client times', () => {
  for (let i = 0; i < 3; i++) {
    const { r, c } = rig(undefined, SEED + i);
    const monster = () => nearestTarget(r)!.name;
    c.word('qzxv', 'miss');
    c.word(monster, 'shot');
    c.word(monster, 'shot');
    c.word('zzqj', 'miss');
    c.word(() => r.circle().name, 'shield');
    c.word(() => r.circle().name, 'shieldCd', 300);
    // the buffer kept after the cooldown: the next word's first key replaces it (a deletion, as in a match)
    c.word(monster, 'shot', 600);
    r.room.set(undefined, 0, r.clock.now);
    c.word(() => monster().toUpperCase(), 'rageNotFull');
    c.word(monster, 'shot', 1500);
    c.word('xqvz', 'miss', 120, 90);
    const end = fail(r);
    const want = pvpWpm(c.played);
    assert(want !== null && want > 20, `a measured speed (${want})`);
    assert.equal(end.wpm, want, `SEED=${SEED + i}: the PvP formula on the same keys`);
    assert.equal(c.played.length, c.all.length, 'every key was during play');
    // the old card figure (letters of successful submits over the whole run) is another number
    assert.notEqual(end.wpm, Math.round((end.chars / 5 / (end.ms / 60_000)) * 10) / 10);
  }
});

test('card wpm §3 1: a 3 s silence in the middle does not lower it (the gap is not typing time)', () => {
  const play = (silence: boolean) => {
    const { r, c } = rig();
    const words = ['qzxv', 'zzqj', 'xqvz', 'jqzz', 'vzqx', 'qqzx', 'zxqv', 'jzqq'];
    for (const [k, w] of words.entries()) c.word(w, 'miss', silence && k === 4 ? PAUSE_MS + 1000 : PAUSE);
    const end = fail(r);
    assert.equal(end.wpm, pvpWpm(c.played));
    return end.wpm!;
  };
  const steady = play(false);
  const paused = play(true);
  assert(steady > 0);
  // the silent gap and its first letter drop out; the rest types at the same rhythm (a word pause is slower than a key)
  assert(paused >= steady, `with the silence ${paused}, without ${steady}`);
  assert(paused - steady < 3, `nearly the same (${paused} vs ${steady})`);
});

test('card wpm §3 1: the inscription’s keys never count — the card reads play only, to the boss wave cleared', () => {
  const { r, c } = rig(stageWith([wave(1)]));
  c.word('qzxv', 'miss');
  c.word('zzqj', 'miss');
  c.word(() => nearestTarget(r)!.name, 'shot');
  r.until(() => r.room.phase === 'inscription', 5000, 'the last monster falls');
  // typed slowly: counted, they would pull the number down
  for (const w of r.room.stage.inscription) c.word(w, 'inscribe', 1500, 1100);
  const end = r.last('dgEnd')!;
  assert.equal(end.result, 'cleared');
  assert(c.all.length > c.played.length, 'keys were typed in the inscription');
  assert.equal(end.wpm, pvpWpm(c.played));
  assert.notEqual(end.wpm, pvpWpm(c.all), 'the inscription’s keys would have changed it');
});

test('card wpm §3 1: nothing to measure is null — no keys, submits with no keys, keys only in the countdown, a single key', () => {
  // no keys at all
  {
    const r = run({ seed: SEED, stage: stageWith([wave(4)]) });
    r.play();
    r.step(3000);
    assert.equal(fail(r).wpm, null);
  }
  // submits without inputs (no key in between: no typing time)
  {
    const r = run({ seed: SEED, stage: stageWith([wave(4)]) });
    r.play();
    r.spawned(1);
    r.submit('qzxv');
    r.step(200);
    r.submit(nearestTarget(r)!.name);
    assert.equal(fail(r).wpm, null);
  }
  // keys in the countdown are not taken
  {
    const r = run({ seed: SEED, stage: stageWith([wave(4)]) });
    for (let i = 1; i <= 4; i++) {
      r.room.handleInput('qzxv'.slice(0, i), r.clock.now, OFFSET + i * KEY_MS);
      r.tick();
    }
    r.play();
    assert.equal(fail(r).wpm, null);
  }
  // one key, then nothing
  {
    const r = run({ seed: SEED, stage: stageWith([wave(4)]) });
    r.play();
    r.room.handleInput('q', r.clock.now, OFFSET);
    assert.equal(fail(r).wpm, null);
  }
});
