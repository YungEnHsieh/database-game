/** docs/SPEC-ranked-bo3.md: a ranked series — picks, games, the score, the end, a sweep, a surrender, a seat taken back. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BO3_GAP_MS, BO3_PICK_MS, BO3_SWEEP, BO3_SWEEP_BONUS, MODES, TICK_MS, settleTrophies, type MatchRecord, type PlayerRecord, type S2C, type SeriesView } from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { SqliteSink } from '../../src/db/store.js';
import { ProgressionQueries } from '../../src/db/progression.js';
import { Matchmaker } from '../../src/Matchmaker.js';
import { coinMismatches, xpMismatches } from '../../src/db/read.js';
import { mergeAwards } from '../../src/Series.js';
import { botDuel, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';

type Row = Record<string, unknown>;

function setup() {
  const db = openDb(':memory:');
  db.prepare("UPDATE seasons SET starts_at = '1970-01-01T00:00:00.000Z'").run();
  const sink = new SqliteSink(db, { quiet: true });
  const pq = new ProgressionQueries(db);
  const clock = { now: 40_000_000 };
  const mm = new Matchmaker(words, { realtime: false, sink, rng: () => 0.5 });
  const user = (rating: number) => {
    const id = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at, rating, rating_dev, rated_games) VALUES ('guest', 'a', 'a', ?, 80, 40) RETURNING id").get(rating) as Row).id);
    pq.placeIfNew(id, '1970-01-01T00:00:01.000Z');
    return id;
  };
  const client = (userId: number, rating: number) => {
    const c = new FakeClient(clock, 10, rating);
    const t = pq.trophies(userId)!;
    Object.assign(c.meta!, { userId, trophies: t.trophies, arena: t.arena, weapons: ['wand', 'fire', 'frost'] });
    return c;
  };
  const step = (ms: number, until: () => boolean = () => false) => {
    const end = clock.now + ms;
    while (clock.now < end && !until()) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
  };
  return { db, pq, clock, mm, user, client, step };
}

const lastSeries = (c: FakeClient): SeriesView | undefined => c.all('series').at(-1)?.state;
const ends = (c: FakeClient) => c.all('end') as Extract<S2C, { t: 'end' }>[];

test('series: a human who never types loses 0 : 2 to the bot — picks, gap, the end, trophies once (× the sweep)', () => {
  const { db, pq, clock, mm, user, client, step } = setup();
  const u = user(2750); // 1750: 150 points into rank 5, so a loss moves it (no shield)
  const h = client(u, 2750);
  const before = pq.trophies(u)!;
  mm.join(h, 'Hana', 'duel', 'fire', clock.now, undefined, false, true);
  step(MODES.duel.botFillAfterMs + 200, () => !!lastSeries(h));
  const p1 = lastSeries(h)!;
  assert(p1 && p1.phase === 'pick' && p1.game === 1 && p1.players.length === 2 && p1.players[0]!.nick === 'Hana', `game 1's pick (${JSON.stringify(p1)})`);
  // docs/SPEC-bot-pick-delay.md: the bot locks a while later, not at once
  assert(!p1.players[1]!.picked && !p1.players[0]!.picked && p1.choices.join() === 'wand,fire,frost', 'nobody has locked yet; the human may pick any of its three');
  assert(!h.room, 'no room before both picked');
  // docs/SPEC-ranked-arena.md §5: the room draws both sides — level and trophies (and the human's outfit) from the start
  assert(p1.players[0]!.level === 10 && p1.players[0]!.trophies === before.trophies && p1.players[0]!.cosmetics, `my side: level, trophies, outfit (${JSON.stringify(p1.players[0])})`);
  assert(typeof p1.players[1]!.level === 'number' && p1.players[1]!.level >= 1 && p1.players[1]!.trophies !== undefined && !!p1.players[1]!.cosmetics, 'the bot: a level, its trophies and its looks (docs/SPEC-bot-looks.md)');

  const pickStart = clock.now;
  assert(mm.pickWeapon(h, 'fire', clock.now) && !h.room, 'the human locks first: no game until the bot has');
  step(BO3_PICK_MS, () => !!h.room);
  const waited = clock.now - pickStart;
  assert(h.room && waited >= 500 - TICK_MS && waited <= BO3_PICK_MS - 1500 + 2 * TICK_MS, `the bot locked ${waited} ms into the pick, then game 1 started`);
  assert(h.all('series').some((m) => m.state.phase === 'pick' && m.state.players[1]!.picked === false), 'the room showed the bot still picking');
  const g1 = h.room!;
  const me1 = g1.players().find((p) => !p.isBot)!;
  const bot1 = g1.players().find((p) => p.isBot)!;
  assert(me1.weapon === 'fire' && g1.ranked, 'game 1: ranked, the picked weapon');
  step(10 * 60_000, () => ends(h).length > 0);
  const e1 = ends(h)[0]!;
  assert(e1.series && e1.series.phase === 'gap' && e1.series.players[1]!.wins === 1 && e1.series.players[0]!.wins === 0, `game 1's end: 0 : 1, a gap (${JSON.stringify(e1.series)})`);
  assert(!e1.award, 'no award before the series is over');
  assert(pq.trophies(u)!.trophies === before.trophies, 'no trophies after game 1');

  step(BO3_GAP_MS + 2 * TICK_MS, () => lastSeries(h)?.game === 2 && lastSeries(h)?.phase === 'pick');
  const p2 = lastSeries(h)!;
  assert(p2.phase === 'pick' && p2.game === 2 && !p2.choices.includes('fire') && p2.players[0]!.used.join() === 'fire', `game 2's pick: fire is used (${JSON.stringify(p2)})`);
  assert(!mm.pickWeapon(h, 'fire', clock.now), 'a used weapon is refused');
  // nobody picks: at BO3_PICK_MS the first one left (wand) is played
  step(BO3_PICK_MS + 2 * TICK_MS, () => h.room !== g1);
  const g2 = h.room!;
  assert(g2 !== g1 && g2.players().find((p) => !p.isBot)!.weapon === 'wand', 'the pick ran out: the first weapon left (wand)');
  const bot2 = g2.players().find((p) => p.isBot)!;
  assert(bot2.nick === bot1.nick && bot2.weapon !== bot1.weapon && JSON.stringify(bot2.cosmetics) === JSON.stringify(bot1.cosmetics) && JSON.stringify(bot1.cosmetics) === JSON.stringify(p1.players[1]!.cosmetics), 'the same bot (name and looks, docs/SPEC-bot-looks.md), another weapon');
  step(10 * 60_000, () => ends(h).length > 1);
  const e2 = ends(h)[1]!;
  assert(e2.series && e2.series.phase === 'over' && e2.series.winner === 1 && e2.series.players[1]!.wins === 2, 'game 2: the bot wins the series 2 : 0');
  const a = e2.award && Object.values(e2.award)[0];
  assert(a && a.xpGain > 0 && a.trophies && a.trophies.gain < 0, `the series award: both games' XP, the trophies lost (${JSON.stringify(a?.trophies)})`);
  const want = settleTrophies(before, before.trophies, 0, BO3_SWEEP); // docs/SPEC-rank-speed-table.md §1.2: a bot counts as my own trophies
  assert(pq.trophies(u)!.trophies === want.trophies, `trophies moved once, × the sweep (${before.trophies} → ${pq.trophies(u)!.trophies}, want ${want.trophies})`);

  const games = db.prepare('SELECT series_id, game_no, ranked FROM matches ORDER BY game_no').all() as Row[];
  assert(games.length === 2 && games.every((g) => g.series_id && g.ranked === 1) && games.map((g) => g.game_no).join() === '1,2', 'two match rows, games 1 and 2 of the series');
  const sr = db.prepare('SELECT end_reason, games FROM series').get() as Row;
  const seats = db.prepare('SELECT seat, human, wins, result, trophies_before b, trophies_after t FROM series_players ORDER BY seat').all() as Row[];
  assert(sr.end_reason === 'won' && sr.games === 2, `the series row (${JSON.stringify(sr)})`);
  assert(seats.length === 2 && seats[0]!.result === 'loss' && seats[0]!.b === before.trophies && seats[1]!.result === 'win' && seats[1]!.wins === 2 && seats[1]!.b === null, `its seats (${JSON.stringify(seats)})`);
  assert((db.prepare('SELECT COUNT(*) n FROM match_players WHERE trophies_before IS NOT NULL').get() as Row).n === 0, 'the games carry no trophies');
  mm.closeAll();
});

test('series: leaving between games gives it up; a dropped seat is taken back by its key', () => {
  const { pq, clock, mm, user, client, step } = setup();
  // two humans: A drops during game 2's pick and comes back on a new connection; then B leaves between games
  const ua = user(2600);
  const ub = user(2650);
  const a = client(ua, 2600);
  const b = client(ub, 2650);
  mm.join(a, 'Ann', 'duel', 'wand', clock.now, undefined, false, true);
  mm.join(b, 'Ben', 'duel', 'wand', clock.now, undefined, false, true);
  assert(lastSeries(a)?.phase === 'pick' && lastSeries(b)?.phase === 'pick' && lastSeries(a)!.players[1]!.nick === 'Ben', 'two ranked humans: a series at once');
  mm.pickWeapon(a, 'wand', clock.now);
  assert(!a.room && lastSeries(b)!.players[1]!.picked, 'one picked: no game yet, the other sees it picked');
  mm.pickWeapon(b, 'fire', clock.now);
  assert(a.room && a.room === b.room, 'both picked: game 1');
  const g1 = a.room!;
  // nobody types: a draw at the time limit → game 1 is played again with the same weapons
  step(MODES.duel.durationMs + 30_000, () => ends(a).length > 0);
  const e1 = ends(a)[0]!;
  assert(e1.record!.players.every((p) => p.result === 'draw') && e1.series!.phase === 'gap' && e1.series!.game === 1, 'a draw: still game 1');
  step(BO3_GAP_MS + 2 * TICK_MS, () => a.room !== g1);
  assert(a.room !== g1 && a.room!.players().find((p) => p.nick === 'Ann')!.weapon === 'wand' && a.room!.players().find((p) => p.nick === 'Ben')!.weapon === 'fire', 'the draw is replayed at once, same weapons');
  // A surrenders the replay (in its countdown: it takes effect at GO): the whole series goes to B
  const ra = a.room!;
  ra.surrender(a.pid!, clock.now);
  step(60_000, () => ends(b).length > 1);
  const eb = ends(b).at(-1)!;
  assert(eb.series && eb.series.phase === 'over' && eb.series.winner === 0 && eb.award, `A surrendered: B wins the series (${JSON.stringify(eb.series)})`);
  assert(pq.trophies(ub)!.trophies > 0 && !mm.inSeries(b), 'B gains trophies; the series is gone');
  mm.closeAll();

  // a dropped seat comes back during a pick on another connection of the same key, then leaves between games
  const s2 = setup();
  const uc = s2.user(2600);
  const c = s2.client(uc, 2600);
  s2.mm.join(c, 'Cid', 'duel', 'wand', s2.clock.now, undefined, false, true);
  s2.step(MODES.duel.botFillAfterMs + 200, () => !!lastSeries(c));
  s2.mm.dropSeries(c);
  const c2 = s2.client(uc, 2600);
  assert(s2.mm.inSeries(c2) && s2.mm.resume(c2, s2.clock.now) && lastSeries(c2)?.phase === 'pick', 'the key takes the seat back: the pick again');
  assert(s2.mm.leaveSeries(c2, s2.clock.now) && !s2.mm.inSeries(c2), 'leaving during the pick gives the series up');
  const over = lastSeries(c2);
  assert(over === undefined || over.phase === 'pick', 'the leaver hears nothing more');
  s2.mm.closeAll();
});

test('series: a 2 : 0 winner gets BO3_SWEEP_BONUS of the series XP and coins on its last game; awards merge', () => {
  const { db, user } = setup();
  const sink = new SqliteSink(db, { quiet: true });
  const u = user(2600);
  const tpl = botDuel(5);
  const human = tpl.record.players[0]!.pid;
  const write = (n: number, sweep?: { priorXp: number; priorCoins: number }) => {
    const players = tpl.record.players.map((p, i) =>
      i === 0
        ? ({ ...p, human: true, botProfile: null, botWpm: null, clientId: null, userAgent: null, result: 'win', leftEarly: false } as PlayerRecord)
        : ({ ...p, human: false, botWpm: 30, botProfile: 'human3', result: 'loss', leftEarly: false } as PlayerRecord),
    );
    const record: MatchRecord = { ...tpl.record, id: `00000000-0000-4000-8000-00000000000${n}`, roomId: `s${n}`, players };
    const series = { id: 'series-1', gameNo: n, startedAt: '1970-01-01T01:00:00.000Z', ...(sweep ? { sweep: { pid: human, ...sweep } } : {}) };
    return sink.write({ record, events: tpl.events, userIds: { [human]: u }, ranked: true, series })![human]!;
  };
  const a1 = write(1);
  const a2 = write(2, { priorXp: a1.xpGain, priorCoins: a1.coinGain });
  const plain = a2.xp.total - a2.xp.sweep!;
  assert(a2.xp.sweep === Math.round(BO3_SWEEP_BONUS * (a1.xpGain + plain)) && a2.xpGain === a2.xp.total, `XP sweep ${a2.xp.sweep} on game 2 (${a1.xpGain} + ${plain})`);
  assert(a2.coins.sweep === Math.round(BO3_SWEEP_BONUS * (a1.coinGain + a2.coins.total - a2.coins.sweep!)) && a2.coinGain === a2.coins.total, `coin sweep ${a2.coins.sweep}`);
  assert(xpMismatches(db).length === 0 && coinMismatches(db).length === 0, 'users.xp and the coin ledger still add up');
  const m = mergeAwards([a1, a2]);
  assert(m.xpBefore === a1.xpBefore && m.xpAfter === a2.xpAfter && m.xpGain === a1.xpGain + a2.xpGain && m.coinGain === a1.coinGain + a2.coinGain && m.xp.sweep === a2.xp.sweep, 'merged: first before, last after, gains added');
  const rows = db.prepare('SELECT series_id, game_no, season_id FROM matches ORDER BY game_no').all() as Row[];
  assert(rows.length === 2 && rows.every((r) => r.series_id === 'series-1' && r.season_id === 1), 'both games in the series, season 1');
  assert((db.prepare('SELECT COUNT(*) n FROM series').get() as Row).n === 1, 'one series row (written with game 1)');
});
