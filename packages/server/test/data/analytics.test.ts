/** Analytics: Wilson, weights, sim.sqlite, verdicts, ReportData, the report server (spec v2.12.1). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import { LIVE_PROFILE, type WeaponId, quantile, r1, sortNum, type MatchRecord } from '@typewizard/shared';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BatchAccumulator,
  buildReportData,
  cellsOf,
  colourOf,
  verdictLines,
  finishRun,
  insertResult,
  lanUrls,
  listRuns,
  parseReportArgs,
  serveReport,
  wpmHistogram,
  type ReportVersion,
  migrateSim,
  normalWeights,
  openSimDb,
  readResults,
  getRun,
  renderReportHtml,
  startRun,
  verdict,
  wilson,
  WEIGHTS,
  WPM_LADDER,
  importSimRuns,
  mergeMetrics,
  expectedVsActual,
  readLiveMatches,
  wordListCounts,
  type BatchMetrics,
  type SimResult,
} from '@typewizard/analytics';
import { openDb } from '../../src/db/open.js';
import { SqliteSink } from '../../src/db/store.js';
import { botDuel, near } from '../support/duel.js';

/** A batch row with the given A wins of `games` (no draws) and some damage metrics. */
function fakeBatch(weaponA: WeaponId, weaponB: WeaponId, wpm: number, batch: number, winsA: number, games: number, wpmB = wpm): Omit<SimResult, 'runId'> {
  // v2.21.2: side A measured 2 WPM below its setting (wpmSum / wpmGames → derived wpm).
  const side = (d: number) => ({ shots: 10, hits: 5, dmgDirect: d, dmgUlt: 2, dmgScorch: 1, incoming: 10, dodgedAway: 2, dodgeRate: 0.2, thaws: 1, wpmSum: (wpm - 2) * games, wpmGames: games });
  const metrics: BatchMetrics = { a: side(10), b: side(20), shared: { timeouts: 0, avgPlayMs: 30_000 } };
  return { weaponA, weaponB, wpmA: wpm, wpmB, batch, games, winsA, winsB: games - winsA, draws: 0, playMs: games * 30_000, metrics };
}

test('analytics', async () => {
  // Wilson against a hand computation: 530 / 1000 → 49.9–56.1 %.
  const w = wilson(530, 1000);
  assert(near(w.p, 53) && near(w.lo, 49.9) && near(w.hi, 56.08), `wilson(530, 1000) = ${JSON.stringify(w)}`);
  const w2 = wilson(100, 200);
  assert(near(w2.lo, 43.1) && near(w2.hi, 56.9), `wilson(100, 200) = ${JSON.stringify(w2)}`);
  // v2.14 colouring by the point estimate: 27–73 green, 13–27 / 73–87 yellow, else red (edges 13, 27, 73, 87).
  const col = (ps: number[]) => ps.map(colourOf).join();
  assert(col([12.99, 13, 26.99, 27, 50, 73, 73.01, 87, 87.01]) === 'red,yellow,yellow,green,green,green,yellow,yellow,red', `colourOf edges ${col([12.99, 13, 26.99, 27, 50, 73, 73.01, 87, 87.01])}`);
  assert(colourOf(0) === 'red' && colourOf(100) === 'red' && colourOf(NaN) === 'yellow', 'colourOf extremes');

  // Weights: the constant table is normal(52, 8) at the ladder, normalised (v2.33.5; normal(35, 12) before).
  const nw = normalWeights(WPM_LADDER, 52, 8);
  const wsum = WPM_LADDER.reduce((s, x) => s + WEIGHTS[x]!, 0);
  assert(Math.abs(wsum - 1) < 1e-5, `weights sum ${wsum}`);
  assert(WPM_LADDER.every((x, i) => Math.abs(WEIGHTS[x]! - nw[i]!) < 1e-5), 'WEIGHTS table differs from normal(52,8)');

  // simdb round trip in memory.
  const sdb = openSimDb(':memory:');
  const run = startRun(sdb, { kind: 'grid', profile: 'human', gamesPerBatch: 500, batches: 2, note: 'test', commitHash: 'abc1234', dirty: false, version: '9.9.9' });
  const rows = [
    fakeBatch('wand', 'fire', 35, 0, 260, 500), // 520 / 1000: green
    fakeBatch('wand', 'fire', 35, 1, 260, 500),
    fakeBatch('wand', 'fire', 45, 0, 250, 500), // 500 / 1000: green
    fakeBatch('wand', 'fire', 45, 1, 250, 500),
    fakeBatch('wand', 'fire', 20, 0, 100, 500), // 20 %: yellow
    fakeBatch('fire', 'frost', 35, 0, 450, 500), // 900 / 1000: red
    fakeBatch('fire', 'frost', 35, 1, 450, 500),
  ];
  for (const r of rows) insertResult(sdb, { ...r, runId: run.id });
  assert(listRuns(sdb).length === 0, 'an unfinished run must not be listed');
  finishRun(sdb, run.id);
  const runs = listRuns(sdb, { kind: 'grid' });
  assert(runs.length === 1 && runs[0]!.id === run.id && runs[0]!.commitHash === 'abc1234' && runs[0]!.note === 'test', `listRuns ${JSON.stringify(runs)}`);
  const back = readResults(sdb, run.id);
  assert(back.length === rows.length, `readResults ${back.length}`);
  deepStrictEqual(back.find((r) => r.wpmA === 45 && r.batch === 1)!.metrics, rows[3]!.metrics, 'metrics JSON round trip');
  const cells = cellsOf(back);
  const c35 = cells.find((c) => c.weaponA === 'wand' && c.wpmA === 35)!;
  assert(c35.games === 1000 && c35.winsA === 520 && c35.batches === 2 && c35.metrics.a.dmgDirect === 20, `cellsOf ${JSON.stringify(c35)}`);
  // v2.18.4: thaws round-trips and sums over batches; a pre-v2.18.4 row without the key reads as 0.
  assert(c35.metrics.a.thaws === 2, `cellsOf thaws ${c35.metrics.a.thaws}`);
  {
    const old = fakeBatch('wand', 'frost', 35, 0, 250, 500);
    delete old.metrics.a.thaws;
    const oc = cellsOf([{ ...old, runId: 'old' }])[0]!;
    assert((oc.metrics.a.thaws ?? 0) === 0, 'an old run without thaws reads as 0');
  }
  let dup = false;
  try {
    insertResult(sdb, { ...rows[0]!, runId: run.id });
  } catch {
    dup = true;
  }
  assert(dup, 'a duplicate (run, cell, batch) row must fail the primary key');
  const v = verdict(cells);
  const wf = v.pairs.find((p) => p.weaponA === 'wand')!;
  const ff = v.pairs.find((p) => p.weaponA === 'fire')!;
  // v2.14: every tier coloured by its point estimate; the verdict is the colour counts (no pass / fail).
  assert(wf.tiers.yellow.join() === '20' && wf.tiers.green.join() === '35,45' && wf.red === 0 && wf.yellow === 1 && wf.green === 2, `wand/fire colours ${JSON.stringify(wf.tiers)}`);
  assert(ff.tiers.red.join() === '35' && ff.red === 1 && v.red === 1 && v.yellow === 1 && v.green === 2, `fire/frost colours ${JSON.stringify(ff.tiers)}`);
  assert(!('pass' in v) && !('gates' in v), 'the three-gate verdict is gone');
  assert(verdictLines(v)[0]!.includes('紅 1 · 黃 1 · 綠 2') && !verdictLines(v).some((l) => /PASS|FAIL/.test(l)), `verdict lines ${verdictLines(v).join(' | ')}`);
  // A full ladder (all 50 %) with four cells moved to the edges' far sides: 2 red, 2 yellow, 26 green.
  {
    // A's win % per tier for each pair.
    const patch: Record<string, number> = { 'wand/frost 70': 10, 'wand/frost 80': 90, 'fire/frost 30': 20, 'wand/fire 20': 80 };
    const grid = cellsOf(
      (['wand/fire', 'fire/frost', 'wand/frost'] as const).flatMap((k) => {
        const [a, b] = k.split('/') as [WeaponId, WeaponId];
        return WPM_LADDER.map((w) => ({ ...fakeBatch(a, b, w, 0, 10 * (patch[`${k} ${w}`] ?? 50), 1000), runId: 'x' }));
      }),
    );
    const gv = verdict(grid);
    assert(gv.red === 2 && gv.yellow === 2 && gv.green === 26, `grid counts ${verdictLines(gv).join(' | ')}`);
    const wfr = gv.pairs.find((p) => p.weaponA === 'wand' && p.weaponB === 'frost')!;
    assert(wfr.tiers.red.join() === '70,80' && wfr.green === 8, `wand/frost ${JSON.stringify(wfr.tiers)}`);
    assert(gv.pairs.find((p) => p.weaponA === 'fire')!.tiers.yellow.join() === '30' && gv.pairs.find((p) => p.weaponB === 'fire')!.tiers.yellow.join() === '20', 'yellow tiers');
  }
  // weighted mean over 20/35/45 with the table weights
  const exp = (20 * WEIGHTS[20]! + 52 * WEIGHTS[35]! + 50 * WEIGHTS[45]!) / (WEIGHTS[20]! + WEIGHTS[35]! + WEIGHTS[45]!);
  assert(near(wf.weightedMean!, exp, 1e-9), `weighted mean ${wf.weightedMean} vs ${exp}`);
  sdb.close();

  // v2.19.4 sim:import: copy the runs a file has and the destination lacks (by id), once.
  {
    const dir = mkdtempSync(join(tmpdir(), 'tw-simimport-'));
    try {
      const src = openSimDb(join(dir, 'src.sqlite'));
      const r1 = startRun(src, { kind: 'grid', profile: 'human', gamesPerBatch: 500, batches: 2, note: 'a', commitHash: 'abc1234', dirty: false, version: '9.9.9' });
      for (const r of rows) insertResult(src, { ...r, runId: r1.id });
      finishRun(src, r1.id);
      const r2 = startRun(src, { kind: 'cross', profile: 'human', gamesPerBatch: 500, batches: 1, note: 'b', commitHash: 'abc1234', dirty: false, version: '9.9.9' });
      insertResult(src, { ...rows[0]!, runId: r2.id });
      finishRun(src, r2.id);
      src.close();
      const dst = openSimDb(join(dir, 'dst.sqlite'));
      const first = importSimRuns(dst, join(dir, 'src.sqlite'));
      assert(first.runs === 2 && first.results === rows.length + 1 && first.skipped === 0, `sim:import first ${JSON.stringify(first)}`);
      const again = importSimRuns(dst, join(dir, 'src.sqlite'));
      assert(again.runs === 0 && again.results === 0 && again.skipped === 2, `sim:import again ${JSON.stringify(again)}`);
      assert(readResults(dst, r1.id).length === rows.length && getRun(dst, r1.id)?.note === 'a' && getRun(dst, r1.id)?.finishedAt !== null, 'sim:import copies the run and its rows');
      dst.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // BatchAccumulator over real bot duels.
  const acc = new BatchAccumulator();
  for (let i = 0; i < 3; i++) {
    const { record } = botDuel(40 + i);
    acc.add(record, record.players[0]!.pid);
  }
  const m = acc.metrics();
  assert(acc.games === 3 && acc.winsA + acc.winsB + acc.draws === 3, 'accumulator games');
  assert(m.a.shots! > 0 && m.a.dmgDirect! >= 0 && m.shared.avgPlayMs > 0 && m.b.dmgScorch === 0, `accumulator metrics ${JSON.stringify(m)}`);
  assert(typeof m.a.thaws === 'number' && typeof m.b.thaws === 'number', `v2.18.4: accumulator metrics carry thaws ${JSON.stringify(m.a)}`);
  // v2.21.2 §2: measured wpm = mean over the games that have one, re-pooled by mergeMetrics; old cells read 0.
  {
    const { record } = botDuel(40);
    const withWpm = (w: number | null) => ({ ...record, players: record.players.map((p) => ({ ...p, wpm: w })) });
    const a1 = new BatchAccumulator();
    a1.add(withWpm(48), record.players[0]!.pid);
    a1.add(withWpm(null), record.players[0]!.pid);
    const a2 = new BatchAccumulator();
    a2.add(withWpm(52), record.players[0]!.pid);
    const m1 = a1.metrics();
    assert(m1.a.wpm === 48 && m1.a.wpmGames === 1, `a game without wpm is not counted ${JSON.stringify(m1.a)}`);
    const mm = mergeMetrics([{ games: 2, metrics: m1 }, { games: 1, metrics: a2.metrics() }]);
    assert(mm.a.wpm === 50 && mm.a.wpmGames === 2 && mm.b.wpm === 50, `merged wpm ${mm.a.wpm}`);
    const old = fakeBatch('wand', 'fire', 35, 0, 250, 500);
    delete old.metrics.a.wpmSum;
    delete old.metrics.a.wpmGames;
    assert(mergeMetrics([old, old]).a.wpm === 0, 'an old cell without wpmSum merges to wpm 0');
  }

  // Dependency direction (spec §1): analytics never imports the server; server src never imports analytics.
  const scan = (dir: string, re: RegExp) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => re.test(readFileSync(join(dir, f), 'utf8')));
  const pkgs = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const bad1 = scan(join(pkgs, 'analytics/src'), /(from|import\()\s*['"][^'"]*server[^'"]*['"]/);
  assert(bad1.length === 0, `analytics imports the server: ${bad1.join(', ')}`);
  const bad2 = scan(join(pkgs, 'server/src'), /(from|import\()\s*['"][^'"]*analytics[^'"]*['"]/);
  assert(bad2.length === 0, `server/src imports analytics: ${bad2.join(', ')}`);

  // ReportData from an in-memory live database (bot duels, one seat turned human) with an in-memory sim attached.
  const live = openDb(':memory:');
  const sink = new SqliteSink(live, { quiet: true });
  for (let i = 0; i < 6; i++) botDuel(60 + i, { sink });
  live.exec(`UPDATE match_players SET human = 1, bot_profile = NULL, bot_wpm = NULL, client_hash = 'feedc0ffee123456', nick = 'Tester',
    summary = json_set(summary, '$.human', json('true'), '$.botProfile', NULL, '$.botWpm', NULL, '$.nick', 'Tester') WHERE seat = 0`);
  live.exec('UPDATE matches SET humans = 1, bots = 1');
  // v2.21.2: 4 duels of feedc0ffee… (x = their median), 2 of another client (x = the match's wpm).
  live.exec(`UPDATE match_players SET client_hash = 'beefbeefbeef0002' WHERE seat = 0 AND match_id IN (SELECT id FROM matches ORDER BY ended_at, id LIMIT 2)`);
  live.exec("ATTACH DATABASE ':memory:' AS sim");
  migrateSim(live, 'sim');
  const g = startRun(live, { kind: 'grid', profile: 'human', gamesPerBatch: 500, batches: 2, commitHash: 'abc', dirty: true, version: '9.9.9', startedAt: '2026-01-01T00:00:00.000Z' }, 'sim');
  for (const r of rows) insertResult(live, { ...r, runId: g.id }, 'sim');
  insertResult(live, { ...fakeBatch('fire', 'frost', 45, 0, 240, 500), runId: g.id }, 'sim');
  insertResult(live, { ...fakeBatch('wand', 'frost', 55, 0, 30, 500), runId: g.id }, 'sim'); // 6 %: red
  finishRun(live, g.id, '2026-01-01T00:10:00.000Z', 'sim');
  const older = startRun(live, { kind: 'grid', profile: 'human', gamesPerBatch: 500, batches: 1, commitHash: 'old', dirty: false, version: '9.9.8', startedAt: '2025-12-01T00:00:00.000Z' }, 'sim');
  {
    const ob = fakeBatch('wand', 'fire', 35, 0, 280, 500); // a pre-v2.21.2 run: no measured wpm
    delete ob.metrics.a.wpmSum;
    delete ob.metrics.a.wpmGames;
    insertResult(live, { ...ob, runId: older.id }, 'sim');
  }
  finishRun(live, older.id, '2025-12-01T00:01:00.000Z', 'sim');
  startRun(live, { kind: 'grid', profile: 'human', gamesPerBatch: 1, batches: 1, commitHash: 'x', dirty: false, version: '9.9.9', startedAt: '2026-02-01T00:00:00.000Z' }, 'sim'); // unfinished
  const cr = startRun(live, { kind: 'cross', profile: 'human', gamesPerBatch: 500, batches: 1, commitHash: 'abc', dirty: false, version: '9.9.9' }, 'sim');
  insertResult(live, { ...fakeBatch('wand', 'fire', 25, 0, 150, 500, 35), runId: cr.id }, 'sim');
  insertResult(live, { ...fakeBatch('wand', 'fire', 35, 0, 350, 500, 25), runId: cr.id }, 'sim');
  finishRun(live, cr.id, undefined, 'sim');

  const data = buildReportData({ db: live, sim: true, livePath: ':memory:', simPath: ':memory:' });
  assert(data.main?.id === g.id && data.main.games === 4500 && data.main.durationMs === 600_000, `main run ${JSON.stringify(data.main)}`);
  assert(data.sim.runs === 3 && data.sim.unfinished === 1, `sim counts ${JSON.stringify(data.sim)}`);
  assert(data.runs.length === 2 && data.runs[0]!.info.id === g.id, 'comparison runs newest first');
  assert(data.cross?.id === cr.id && data.crossPairs.length === 1 && data.crossPairs[0]!.cells.some((c) => c.diagonal && c.wpmA === 35), 'cross pairs with the grid diagonal');
  const dv = data.verdict!;
  assert(dv.red === 2 && dv.yellow === 1 && dv.green === 3, `report colours ${JSON.stringify({ red: dv.red, yellow: dv.yellow, green: dv.green })}`);
  const bw = data.balance.find((p) => p.key === 'wand/fire')!;
  assert(bw.cells.find((c) => c.wpmA === 20)!.colour === 'yellow' && bw.cells.find((c) => c.wpmA === 45)!.colour === 'green', 'balance cells');
  assert(data.crossPairs[0]!.cells.filter((c) => !c.diagonal).every((c) => c.colour === 'green'), 'cross cells coloured by the point estimate');
  assert(data.targets.green.join() === '27,73' && data.targets.yellow.join() === '13,87', 'report colour thresholds');
  assert(Math.abs(data.targets.weights.reduce((s, x) => s + x.weight, 0) - 1) < 1e-5, 'report weights sum to 1');
  assert(data.live.matches === 6 && data.live.humanMatches === 6, `live counts ${JSON.stringify(data.live)}`);
  // v2.29: the 真人 tab is one bundle per word list; these bot duels all played std.
  assert(data.defaultWordList === 'std' && data.wordLists.length === 1 && data.wordLists[0]!.matches === 6 && data.wordLists[0]!.humanMatches === 6, `word lists ${JSON.stringify(data.wordLists)}`);
  const hb6 = data.humansByList.std!;
  assert(hb6.matchCount === 6 && hb6.humanMatches === 6, `std bundle counts ${hb6.matchCount}/${hb6.humanMatches}`);
  const hp = hb6.humans.pairs.find((p) => p.key === 'fire/frost')!;
  assert(hp.points.length === 6 && hp.aggregate !== null && hp.points.every((p) => p.humanWeapon === 'fire' && p.humanSide === 'a'), `human pair points ${JSON.stringify(hp)}`);
  // v2.21.2 §3.2: x = the player's median over ≥ 3 duels, else the match's wpm; the aggregate x = median of the xs.
  {
    const feed = hp.points.filter((p) => p.median);
    const own = hp.points.filter((p) => !p.median);
    const feedMed = r1(quantile(sortNum(feed.map((p) => p.matchWpm)), 0.5));
    assert(feed.length === 4 && own.length === 2 && feed.every((p) => p.x === feedMed) && own.every((p) => p.x === p.matchWpm), `human x ${JSON.stringify(hp.points.map((p) => [p.x, p.matchWpm, p.median]))}`);
    assert(hp.aggregate!.wpm === sortNum(hp.points.map((p) => p.x))[3], `aggregate x ${hp.aggregate!.wpm}`);
    console.log(`human x: ${hp.points.map((p) => `${p.x}${p.median ? ` (match ${p.matchWpm})` : ''}`).join(', ')}`);
  }
  // v2.21.2 §3.1: wpmMeasured from wpmSum / wpmGames (fakeBatch: 2 below the setting); a run without them → null.
  assert(bw.cells.every((c) => c.wpmMeasured === c.wpmA - 2), `wpmMeasured ${JSON.stringify(bw.cells.map((c) => [c.wpmA, c.wpmMeasured]))}`);
  assert(data.runs[1]!.pairs[0]!.cells.every((c) => c.wpmMeasured === null), 'an old run has no wpmMeasured');
  // The tier is the nearest fire/frost grid tier to x (35: 1000 decided, 45: 500; a tie picks the lower).
  const tierOf = (wpm: number) => (Math.abs(wpm - 35) <= Math.abs(wpm - 45) ? 35 : 45);
  assert(
    hb6.humans.expected.length === 6 &&
      hb6.humans.expected.every((r) => r.tier === tierOf(r.x) && r.simDecided === (r.tier === 35 ? 1000 : 500)) &&
      hb6.humans.expected.filter((r) => r.x !== r.wpm).every((r) => hp.points.some((p) => p.median && p.x === r.x)),
    `expected rows ${JSON.stringify(hb6.humans.expected.map((r) => [r.wpm, r.x, r.tier, r.simDecided]))}`,
  );
  for (const [med, tier] of [[44, 45], [36, 35]] as const) {
    const ex = expectedVsActual(live, g.id, new Map([['cfeedc0ffee123456', med]]));
    assert(ex.filter((r) => r.x === med).length === 4 && ex.filter((r) => r.x === med).every((r) => r.tier === tier), `median ${med} → tier ${tier}: ${JSON.stringify(ex.map((r) => [r.x, r.tier]))}`);
  }
  // v2.20: each group is followed by its per-weapon rows (here the humans played fire, the bots frost).
  const bgroups = hb6.humans.behaviour.rows.map((r) => r.group).join();
  assert(bgroups === `human,human fire,bot:${LIVE_PROFILE},bot:${LIVE_PROFILE} frost`, `behaviour rows ${bgroups}`);
  assert(hb6.humans.behaviour.columns.some((c) => c.key === 'ultEmpty') && hb6.humans.behaviour.columns.some((c) => c.key === 'shieldsPerGame'), 'v2.20 behaviour columns');
  assert(hb6.humans.mixed.matches === 6 && hb6.humans.mixed.human.fire.games === 6, 'mixed table');
  assert(data.damage.keys.join() === 'dmgDirect,dmgUlt,dmgScorch,dmgShatter,dmgVine' && data.damage.sim.find((s) => s.weapon === 'wand')!.tiers.length === 4, `damage ${JSON.stringify(data.damage.keys)}`);
  {
    // A broken row (tens of thousands of WPM) must not stretch the axis: everything from the cap up is one bin.
    const fake = (wpm: number) => ({ players: [{ human: true, wpm }] }) as unknown as MatchRecord;
    const hb = wpmHistogram([fake(40), fake(44), fake(210), fake(30_000)], 5);
    assert(hb[0]!.from === 40 && hb.length === 1 + (150 - 40) / 5 && hb.at(-1)!.over === true && hb.at(-1)!.from === 150 && hb.at(-1)!.count === 2 && hb[0]!.count === 2, `capped histogram ${JSON.stringify(hb.slice(-2))} ${hb.length}`);
  }
  assert(hb6.wpm.histogram.reduce((s, b) => s + b.count, 0) === 6 && hb6.wpm.players.length === 2 && hb6.wpm.players[0]!.games === 4, 'wpm section');
  assert(hb6.matches.length === 6 && hb6.matches[0]!.hpTimeline.length > 1, 'match list');
  const html = renderReportHtml(data, '/* chart.js */');
  assert(html.includes('id="report-data"') && !/<script[^>]+src=/.test(html) && !/<link[^>]+href="(?!data:)/.test(html), 'single-file html without external requests (the favicon is a data: URI)');
  assert(!html.includes('id="report-poll"') && html.includes('data-serve="0"'), 'a static report must not embed the poller');
  assert(html.includes('id="tabs"') && ['hvh', 'hvb', 'bvb', 'game', 'surface', 'defs'].every((t) => html.includes(`data-panel="${t}"`)), 'the report is grouped into tabs');

  // v2.12.2: /version and the serve-mode poller, on 127.0.0.1 with a random port.
  const maxEnded = (live.prepare('SELECT MAX(ended_at) AS v FROM matches').get() as { v: string }).v;
  const maxFinished = (live.prepare('SELECT MAX(finished_at) AS v FROM sim.sim_runs').get() as { v: string }).v;
  assert(data.version.live === maxEnded && data.version.sim === maxFinished && maxFinished !== null, `report version ${JSON.stringify(data.version)}`);
  const paths = { live: ':memory:', sim: ':memory:', out: join(tmpdir(), 'tw-report-test-unused', 'index.html') };
  const listen = async (pollMs: number) => {
    const srv = serveReport(paths, { db: live, sim: true, host: '127.0.0.1', port: 0, pollMs, chartJs: '/* chart.js */', quiet: true });
    await new Promise<void>((ok, bad) => srv.once('listening', ok).once('error', bad));
    const a = srv.address();
    assert(typeof a === 'object' && a !== null && a.address === '127.0.0.1' && a.port > 0, `server address ${JSON.stringify(a)}`);
    return { srv, base: `http://127.0.0.1:${(a as AddressInfo).port}` };
  };
  const close = (srv: Server) => new Promise<void>((ok) => srv.close(() => ok()));
  const getVersion = async (base: string) => {
    const r = await fetch(`${base}/version`);
    assert(r.status === 200 && r.headers.get('cache-control') === 'no-store', `/version status ${r.status}`);
    return (await r.json()) as ReportVersion;
  };
  let pollHtml = '';
  let tokenChanged = false;
  {
    const { srv, base } = await listen(15_000);
    try {
      const t0 = performance.now();
      const v1 = await getVersion(base);
      const versionMs = performance.now() - t0;
      assert(v1.live === maxEnded && v1.sim === maxFinished && v1.token === data.version.token, `/version ${JSON.stringify(v1)} vs ${JSON.stringify(data.version)}`);
      assert(versionMs < 200, `/version took ${versionMs.toFixed(1)} ms`);
      pollHtml = await (await fetch(`${base}/`)).text();
      const tok = /data-token="([^"]*)"/.exec(pollHtml)?.[1];
      assert(tok === v1.token, `page data-token ${tok} vs /version ${v1.token}`);
      assert(pollHtml.includes('id="report-poll"') && pollHtml.includes('data-poll="15000"') && pollHtml.includes("fetch('/version'"), 'serve-mode page embeds the poller');
      // A new match → a new token.
      await new Promise((ok) => setTimeout(ok, 5));
      botDuel(100_000, { sink }); // starts after every earlier duel ended (simulated clock = 9e6 + seed)
      const v2 = await getVersion(base);
      tokenChanged = v2.token !== v1.token && v2.live !== null && v2.live > v1.live!;
      assert(tokenChanged, `token after a new match ${JSON.stringify(v2)} vs ${JSON.stringify(v1)}`);
    } finally {
      await close(srv);
    }
  }
  {
    const { srv, base } = await listen(0);
    try {
      const h0 = await (await fetch(`${base}/`)).text();
      assert(!h0.includes('id="report-poll"') && h0.includes('data-poll="0"') && h0.includes('data-serve="1"'), '--poll 0 must not embed the poller');
    } finally {
      await close(srv);
    }
  }
  // The run buttons (POST /run): off by default for the in-memory test server, 403 without our header, one run at a time.
  {
    const off = await listen(0);
    try {
      const r0 = await fetch(`${off.base}/run?kind=grid`, { method: 'POST', headers: { 'x-tw-report': '1' } });
      assert(r0.status === 403, `/run on a server without run buttons: ${r0.status}`);
      const h = await (await fetch(`${off.base}/`)).text();
      assert(h.includes('data-run="0"') && !h.includes('id="report-run"'), 'no run block when the buttons are off');
      assert(((await (await fetch(`${off.base}/run`)).json()) as { enabled: boolean }).enabled === false, 'GET /run says disabled');
    } finally {
      await close(off.srv);
    }
    const srv = serveReport(paths, {
      db: live, sim: true, host: '127.0.0.1', port: 0, pollMs: 0, chartJs: '/* chart.js */', quiet: true, run: true,
      runCommand: (kind) => ({ cmd: process.execPath, args: ['-e', `console.log('fake ${kind}'); setTimeout(() => process.exit(${kind === 'cross' ? 3 : 0}), 400)`] }),
    });
    await new Promise<void>((ok, bad) => srv.once('listening', ok).once('error', bad));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const page = await (await fetch(`${base}/`)).text();
      assert(page.includes('data-run="1"') && page.includes('id="report-run"'), 'run block when the buttons are on');
      for (const m of page.matchAll(/<script id="report-(?:run|poll|tabs)">([\s\S]*?)<\/script>/g)) new Function(m[1]!); // the embedded scripts must at least parse
      const post = (kind: string, headers: Record<string, string> = { 'x-tw-report': '1' }) => fetch(`${base}/run?kind=${kind}`, { method: 'POST', headers });
      assert((await post('grid', {})).status === 403, 'POST /run without the custom header');
      assert((await post('nope')).status === 400, 'unknown kind');
      assert((await post('grid')).status === 202, 'POST /run starts a run');
      assert((await post('cross')).status === 409, 'a second run while one is running');
      const st = async () => (await (await fetch(`${base}/run`)).json()) as { enabled: boolean; running: boolean; kind: string; exitCode: number | null; tail: string[] };
      assert((await st()).running, 'running after POST');
      for (let i = 0; i < 50 && (await st()).running; i++) await new Promise((ok) => setTimeout(ok, 100));
      const done = await st();
      assert(!done.running && done.exitCode === 0 && done.kind === 'grid' && done.tail.includes('fake grid'), `finished run ${JSON.stringify(done)}`);
      assert((await post('cross')).status === 202, 'a new run after the last one ended');
      for (let i = 0; i < 50 && (await st()).running; i++) await new Promise((ok) => setTimeout(ok, 100));
      assert((await st()).exitCode === 3, 'a failing run reports its exit code');
      assert((await fetch(`${base}/run`, { method: 'DELETE' })).status === 405, 'other methods');
    } finally {
      await close(srv);
    }
  }
  assert(parseReportArgs(['--serve'], {}).run === undefined && parseReportArgs(['--allow-run'], {}).run === true && parseReportArgs(['--no-run'], {}).run === false, 'run flags');
  const lu = lanUrls('127.0.0.1', 8092);
  assert(lu.length === 1 && lu[0] === 'http://localhost:8092/', `lanUrls(127.0.0.1) ${JSON.stringify(lu)}`);
  assert(lanUrls('100.121.14.0', 8092).join() === 'http://100.121.14.0:8092/', 'lanUrls(specific address)');
  assert(lanUrls('0.0.0.0', 8092)[0] === 'http://localhost:8092/', 'lanUrls(0.0.0.0)');
  const pa = parseReportArgs(['--serve', '--poll', '0'], {});
  assert(pa.serve && pa.pollMs === 0 && pa.host === '127.0.0.1', `parseReportArgs ${JSON.stringify(pa)}`);
  const pb = parseReportArgs([], { REPORT_HOST: '0.0.0.0', REPORT_POLL_MS: '5000' });
  assert(pb.host === '0.0.0.0' && pb.pollMs === 5000 && parseReportArgs(['--host', '10.0.0.1'], {}).host === '10.0.0.1', `parseReportArgs env ${JSON.stringify(pb)}`);
  live.close();

  // No data at all: every section still builds.
  const empty = new DatabaseSync(':memory:');
  const none = buildReportData({ db: empty, sim: false });
  assert(none.main === null && none.verdict === null && none.balance.length === 0 && Object.keys(none.humansByList).length === 0 && none.defaultWordList === null && !none.live.exists, 'empty report data');
  renderReportHtml(none, '');
  empty.close();

  // v2.29 §1.4: public matches grouped by word list; private matches never counted.
  {
    const db = openDb(':memory:');
    const sk = new SqliteSink(db, { quiet: true });
    const a = botDuel(201, { sink: sk }).record;
    const b = botDuel(202, { sink: sk, wordList: 'tier:4-4' }).record;
    const c = botDuel(203, { sink: sk, wordList: 'tier:4-4' }).record;
    db.prepare('UPDATE matches SET private = 1 WHERE id = ?').run(c.id);
    const all = readLiveMatches(db);
    assert(all.length === 2 && all.map((m) => m.wordList).sort().join() === 'std,tier:4-4', `readLiveMatches() → both public lists ${JSON.stringify(all.map((m) => m.wordList))}`);
    const std = readLiveMatches(db, 'main', { wordList: 'std' });
    assert(std.length === 1 && std[0]!.id === a.id, 'readLiveMatches({ wordList: std }) → the std match');
    const t4 = readLiveMatches(db, 'main', { wordList: 'tier:4-4' });
    assert(t4.length === 1 && t4[0]!.id === b.id, 'readLiveMatches({ wordList: tier:4-4 }) → the public tier match only');
    assert(readLiveMatches(db, 'main', { wordList: 'tier:9-9' }).length === 0, 'unknown list → none');
    const wc = wordListCounts(db);
    assert(wc.length === 2 && wc.every((r) => r.matches === 1 && r.humanMatches === 0) && wc.map((r) => r.wordList).sort().join() === 'std,tier:4-4', `wordListCounts ${JSON.stringify(wc)}`);
    // The report: one bundle per list plus every list together ('*', v2.33.7), which is the default when there are several lists.
    const rd = buildReportData({ db, sim: false });
    assert(Object.keys(rd.humansByList).sort().join() === '*,std,tier:4-4' && rd.defaultWordList === '*' && rd.humansByList['tier:4-4']!.matchCount === 1 && rd.humansByList['*']!.matchCount === 2, `report by list ${JSON.stringify(rd.wordLists)}`);
    db.close();
  }
  console.log(`analytics ok — wilson 530/1000 ${w.lo.toFixed(1)}–${w.hi.toFixed(1)}, simdb, verdict, ReportData (${(html.length / 1024).toFixed(0)} KB without Chart.js), dependency scan, /version token + change, poller in serve mode only (${(pollHtml.length / 1024).toFixed(0)} KB), --poll 0, 127.0.0.1 binding`);
});
