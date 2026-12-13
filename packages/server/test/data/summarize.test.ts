/** summarize() against recorded fixtures; wpmIntra. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import { PLAYER_MAX_HP, r1, summarize, type MatchEvent, type MatchMeta, type MatchRecord, type PlayerRecord } from '@typewizard/shared';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_DIR } from '../support/fixtures.js';

/** Allowed difference per key (spec v2.12 §3: ratios and medians ±1 in the last digit; integers exact). */
const SUMMARY_TOL: Record<string, number> = {
  wpm: 0.1,
  wpmRaw: 0.1,
  accuracy: 0.001,
  dodgeRate: 0.001,
  shieldRate: 0.001,
  ignoreRate: 0.001,
  median: 1,
  p90: 1,
  p25: 1,
  p75: 1,
};

/** Every difference between two summary values (beyond the tolerances). */
function summaryDiff(a: unknown, b: unknown, path: string, key = '', out: string[] = []): string[] {
  if (a === b) return out;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > (SUMMARY_TOL[key] ?? 0) + 1e-9) out.push(`${path}: ${a} vs ${b}`);
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      summaryDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, Array.isArray(a) ? key : k, out);
    }
    return out;
  }
  out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  return out;
}

/**
 * Spec v2.12 §3: six matches recorded while the old PlayerStats counters still ran
 * next to the event stream. summarize must reproduce their records — whoever changes
 * a metric definition hits this wall first (regenerate the fixtures only on purpose).
 */
test('summarize fixtures', () => {
  const files = readdirSync(FIXTURE_DIR).filter((f) => /^summarize-.*\.json$/.test(f));
  // Six recorded before v2.16 (no level / hpMax in meta) + v2.16's Lv30-vs-Lv1 duel.
  assert(files.length === 7, `expected 7 summarize fixtures, found ${files.length}`);
  assert(files.includes('summarize-duel-level.json'), 'missing summarize-duel-level.json');
  let rows = 0;
  let events = 0;
  for (const f of files) {
    const fx = JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')) as {
      meta: MatchMeta;
      events: MatchEvent[];
      expected: PlayerRecord[];
      hpTimeline: MatchRecord['hpTimeline'];
      firstHitAt: number | null;
    };
    const s = summarize(fx.events, fx.meta);
    // v2.13 fields did not exist when these were recorded: on schema-1 events they must be 0.
    // v2.16 level / hpMax: absent from older fixtures, summarize falls back to Lv1 / PLAYER_MAX_HP.
    const expected = fx.expected.map((p) => ({
      shatterDealt: 0,
      shatterTaken: 0,
      teleportsCancelled: 0,
      thawsDealt: 0,
      thawsTaken: 0,
      // v2.31 thunder / vine fields: 0 on every older match.
      stunsDealt: 0,
      stunsTaken: 0,
      stunMsTaken: 0,
      vineDealt: 0,
      vineTaken: 0,
      healed: 0,
      seedsPlanted: 0,
      layersCleared: 0,
      // v2.37 roots: 0 on every older match (and the new `rooted` feedback key).
      roots: 0,
      rootedMs: 0,
      // SPEC-rage-skill: no rageDrop event before schema 9.
      rageDrops: 0,
      level: 1,
      hpMax: PLAYER_MAX_HP / 10, // scale-x10: recorded at the old scale, no eventSchema in meta = not converted
      ...p,
      // docs/SPEC-wind-staff.md (schema 11): the `pinned` feedback key, 0 on every older match
      feedback: { rooted: 0, pinned: 0, ...p.feedback },
    }));
    if (f === 'summarize-duel-level.json') {
      // v2.16 §4.2: one side starts at 179 (Lv30), the other at 150 (Lv1).
      assert(fx.meta.players.map((p) => p.hpMax).join() === '179,150' && fx.hpTimeline[0]!.slice(1).join() === '179,150', `${f}: start HP 179 / 150`);
      assert(s.players[0]!.hpMax === 179 && s.players[0]!.level === 30 && s.players[1]!.hpMax === 150, `${f}: records carry level / hpMax`);
    }
    // v2.21.2: wpmIntra is the only key the recorded records lack, and ≥ wpm for real typing. Not a theorem:
    // the optimal fixture's scripted H0 types each first letter 100 ms after the submit, quicker than its
    // 150–200 ms in-word gaps, so dropping those gaps lowers its rate (79.3 → 73.8).
    for (const p of s.players) {
      if (f === 'summarize-duel-optimal.json' && p.nick === 'H0') assert(p.wpmIntra! < p.wpm!, `${f}: H0 is the known exception`);
      else assert(p.wpmIntra === null || (p.wpm !== null && p.wpmIntra >= p.wpm), `${f}: ${p.nick} wpmIntra ${p.wpmIntra} < wpm ${p.wpm}`);
    }
    // docs/SPEC-coin-highlights-v2.md §1.5: ultKills is newer than every fixture — never more than the kills, and the frost
    // fixture's match ends on an ultimate (checked below); then left out like wpmIntra.
    for (const p of s.players) assert(p.ultKills !== undefined && p.ultKills <= p.kills, `${f}: ${p.nick} ultKills ${p.ultKills} ≤ kills ${p.kills}`);
    if (f === 'summarize-duel-frost-frozen.json') assert(s.players.map((p) => p.ultKills).join() === '0,1', `${f}: the winner's ultimate took the last HP`);
    const d = summaryDiff(expected, s.players.map(({ wpmIntra: _, ultKills: _u, ...p }) => p), 'players');
    summaryDiff(fx.hpTimeline, s.hpTimeline, 'hpTimeline', '', d);
    summaryDiff(fx.firstHitAt, s.firstHitAt, 'firstHitAt', '', d);
    assert(d.length === 0, `${f}: summarize differs from the recorded match:\n  ${d.slice(0, 20).join('\n  ')}`);
    // scale-x10 §5: the same events marked as schema 7 come out ×10 (and only the HP / damage numbers move).
    const x = summarize(fx.events, { ...fx.meta, eventSchema: 7 });
    for (const [i, p] of s.players.entries()) {
      const q = x.players[i]!;
      assert(
        q.dmgDealt === p.dmgDealt * 10 && q.dmgTaken === p.dmgTaken * 10 && q.hpMax === p.hpMax * 10 && q.finalHp === p.finalHp * 10,
        `${f}: eventSchema 7 ×10 (${q.dmgDealt}/${q.hpMax}/${q.finalHp} vs ${p.dmgDealt}/${p.hpMax}/${p.finalHp})`,
      );
      assert(q.kills === p.kills && q.hits === p.hits && q.wpm === p.wpm, `${f}: eventSchema 7 changes only HP / damage`);
    }
    deepStrictEqual(x.hpTimeline, s.hpTimeline.map(([t, ...hp]) => [t, ...hp.map((h) => (h === null ? null : h * 10))]), `${f}: hpTimeline ×10`);
    deepStrictEqual(summarize(fx.events, { ...fx.meta, eventSchema: 8 }), s, `${f}: eventSchema 8 = as is`);
    rows += s.players.length;
    events += fx.events.length;
  }
  console.log(`summarize fixtures ok — ${files.length} matches, ${rows} player rows, ${events} events`);
});

/** v2.21.2 §1.1: wpmIntra counts only letter-to-letter gaps inside one word. */
test('wpmIntra', () => {
  const meta = (JSON.parse(readFileSync(join(FIXTURE_DIR, 'summarize-duel-wand-fire.json'), 'utf8')) as { meta: MatchMeta }).meta;
  const pid = meta.players[0]!.pid;
  const key = (cts: number, len: number, delta = 1): MatchEvent => ({ t: cts, type: 'input', pid, cts, len, delta, caps: false });
  const send = (cts: number): MatchEvent => ({ t: cts, type: 'submit', pid, cts, outcome: 'miss' });
  const run = (ev: MatchEvent[]) => summarize(ev, meta).players.find((p) => p.pid === pid)!;
  // "abc" with a backspace, 3 s pause, "def", 0.5 s gap, "gh".
  const r = run([
    key(1000, 1), key(1200, 2), key(1400, 3), key(1500, 2, -1), key(1700, 3), send(1900),
    key(4900, 1), key(5100, 2), key(5300, 3), send(5500),
    key(6000, 1), key(6300, 2), send(6500),
  ]);
  // intra: 1000→1200, 1200→1400, 1500→1700 (after the backspace), 4900→5100, 5100→5300, 6000→6300 = 6 letters / 1300 ms.
  // wpm adds submit→first letter 5500→6000 (the 3 s one is a pause) = 7 letters / 1800 ms.
  assert(r.wpmIntra === r1(6 / 5 / (1300 / 60_000)) && r.wpm === r1(7 / 5 / (1800 / 60_000)), `wpmIntra ${r.wpmIntra} / wpm ${r.wpm}`);
  assert(r.wpmIntra! >= r.wpm!, 'wpmIntra ≥ wpm');
  const one = run([key(1000, 1), send(1100), key(1500, 1), send(1600)]);
  assert(one.wpmIntra === null && one.wpm !== null, `one-letter words: wpmIntra ${one.wpmIntra} should be null (wpm ${one.wpm})`);
  console.log(`wpmIntra ok — ${r.wpmIntra} vs wpm ${r.wpm}`);
});
