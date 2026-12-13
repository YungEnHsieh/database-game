/** docs/SPEC-trophies.md: the trophy rules (shared/trophies.ts) and their settling after a public duel's rating. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_PROFILE, botRatingShift,
  ARENA_DIVISIONS,
  ARENA_GATES,
  DIVISION_WIDTH,
  RANK_BOT_WPM_MAX,
  RANK_HUMAN_GAP,
  RANK_SPEED,
  RANK_SPEED_STEP,
  TROPHY_BASE,
  TROPHY_MAX,
  TROPHY_MIN,
  arenaOfTrophies,
  botRating,
  divisionOf,
  rankBotWpm,
  rankPoints,
  rankSpeed,
  roman,
  seedTrophies,
  settleTrophies,
  trophiesForSpeed,
  trophyDelta,
  wpmForRating,
  type MatchRecord,
  type PlayerRecord,
} from '@typewizard/shared';
import { DatabaseSync } from 'node:sqlite';
import { migrate, openDb } from '../../src/db/open.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { SqliteSink } from '../../src/db/store.js';
import { ProgressionQueries } from '../../src/db/progression.js';
import { botDuel } from '../support/duel.js';

test('trophies: delta against the opponent, floors and the shield (docs/SPEC-rank-speed-table.md §1.2)', () => {
  // against a bot (or anyone level with me): ±TROPHY_BASE; against a human the gap moves it, always within MIN..MAX
  assert(trophyDelta(1500, 1500, 1) === TROPHY_BASE && trophyDelta(1500, 1500, 0) === -TROPHY_BASE, 'level: ±30');
  assert(trophyDelta(1500, 1700, 1) === 40 && trophyDelta(1500, 1700, 0) === -20, 'beating someone 200 higher: +40; losing to them −20');
  assert(trophyDelta(1700, 1500, 1) === 20 && trophyDelta(1700, 1500, 0) === -40, 'beating someone 200 lower: +20; losing to them −40');
  assert(trophyDelta(1500, 1560, 1) === 33 && trophyDelta(1500, 1560, 0) === -27, '60 higher: +33 / −27');
  for (const t of [0, 400, 1500, 3000]) {
    for (const o of [0, 1300, 2900, 3600]) {
      const w = trophyDelta(t, o, 1);
      const l = trophyDelta(t, o, 0);
      assert(w >= TROPHY_MIN && w <= TROPHY_MAX && -l >= TROPHY_MIN && -l <= TROPHY_MAX, `trophies ${t} vs ${o}: +${w} / ${l}`);
    }
  }
  assert(trophyDelta(1500, 1700, 0.5) === 0, 'a draw: 0');
  assert(trophyDelta(1500, 1500, 1, 1.18) === 35 && trophyDelta(1500, 2500, 1, 1.18) === 47 && trophyDelta(1500, 0, 1, 1.18) === 24, 'a sweep: × 1.18, its range 24–47');

  // never under 0; ranks 1–3 keep you; above them a loss under the rank's gate stops there once (the shield), the next one takes you
  // down; a division inside a rank has no shield
  const st = (trophies: number, arena: number, shields = 0) => ({ trophies, arena, shields });
  const vs = (s: { trophies: number; arena: number; shields: number }, score: number) => settleTrophies(s, s.trophies, score);
  assert(vs(st(10, 1), 0).trophies === 0, 'never negative');
  assert(deep(vs(st(ARENA_GATES[1]! + 10, 2), 0)) === deep(st(ARENA_GATES[1]!, 2)), 'rank 2 keeps you at its gate');
  assert(deep(vs(st(ARENA_GATES[2]!, 3), 0)) === deep(st(ARENA_GATES[2]!, 3)), 'rank 3 keeps you at its gate');
  const gate4 = ARENA_GATES[3]!;
  const up = vs(st(gate4 - 5, 3), 1);
  assert(deep(up) === deep(st(up.trophies, 4, 1)) && up.trophies >= gate4, `a win over the gate: promoted, shield up (${deep(up)})`);
  const shield = vs(st(gate4 + 5, 4, 1), 0);
  assert(deep(shield) === deep(st(gate4, 4, 0)), `a loss under the gate with the shield up: stays at the gate, shield used (${deep(shield)})`);
  const down = vs(shield, 0);
  assert(down.arena === 3 && down.trophies < gate4 && down.shields === 0, `the next loss at the gate: down a rank (${deep(down)})`);
  const back = vs(shield, 1);
  assert(back.arena === 4 && back.trophies > gate4 && back.shields === 1, `a win off the gate: the shield is up again (${deep(back)})`);
  const down5 = vs(st(ARENA_GATES[4]!, 5, 0), 0);
  assert(down5.arena === 4 && down5.shields === 1, `down into rank 4 near its top: the shield is up there (${deep(down5)})`);
  const div = vs(st(ARENA_GATES[4]! + 210, 5, 1), 0);
  assert(div.trophies === ARENA_GATES[4]! + 180 && div.shields === 1, `down a division inside a rank: no shield used (${deep(div)})`);
  assert(rankPoints(gate4 + 123, 4) === 123 && rankPoints(gate4, 4) === 0, 'rank points: trophies − the gate');
  assert(arenaOfTrophies(0) === 1 && arenaOfTrophies(ARENA_GATES.at(-1)! + 999) === ARENA_GATES.length && ARENA_GATES.length === 8, 'arenaOfTrophies spans 1..8');
});

const deep = (o: object) => JSON.stringify(o);

test('divisions: 3, 3, 4, 4, 5, 5, 6 of 100 trophies counting down to I, none in the top rank; Roman numerals (docs/SPEC-rank-division-countdown.md)', () => {
  assert.deepEqual([...ARENA_GATES], [0, 300, 600, 1000, 1400, 1900, 2400, 3000], 'the gates');
  // docs/SPEC-rank-division-countdown.md: the divisions count down to I; the top rank has none (its points: above its gate)
  assert.deepEqual(divisionOf(0), { arena: 1, division: 3, of: 3, points: 0, gate: 0 });
  assert.deepEqual(divisionOf(299), { arena: 1, division: 1, of: 3, points: 99, gate: 200 });
  assert.deepEqual(divisionOf(300), { arena: 2, division: 3, of: 3, points: 0, gate: 300 });
  assert.deepEqual(divisionOf(600), { arena: 3, division: 4, of: 4, points: 0, gate: 600 });
  assert.deepEqual(divisionOf(1365), { arena: 4, division: 1, of: 4, points: 65, gate: 1300 });
  assert.deepEqual(divisionOf(2400), { arena: 7, division: 6, of: 6, points: 0, gate: 2400 });
  assert.deepEqual(divisionOf(2917), { arena: 7, division: 1, of: 6, points: 17, gate: 2900 });
  assert.deepEqual(divisionOf(3000), { arena: 8, division: null, of: null, points: 0, gate: 3000 });
  assert.deepEqual(divisionOf(4250), { arena: 8, division: null, of: null, points: 1250, gate: 3000 });
  for (let a = 1; a < ARENA_GATES.length; a++) {
    assert(ARENA_GATES[a]! - ARENA_GATES[a - 1]! === ARENA_DIVISIONS[a - 1]! * DIVISION_WIDTH, `rank ${a}: ${ARENA_DIVISIONS[a - 1]} divisions`);
    assert(divisionOf(ARENA_GATES[a - 1]!).division === ARENA_DIVISIONS[a - 1]! && divisionOf(ARENA_GATES[a]! - 1).division === 1, `rank ${a}: from ${ARENA_DIVISIONS[a - 1]} down to I`);
  }
  assert.deepEqual([1, 2, 3, 4, 5, 9, 14, 40].map(roman), ['I', 'II', 'III', 'IV', 'V', 'IX', 'XIV', 'XL']);
});


test('trophies: settled with the rating of a ranked duel, on the award and the match row (docs/SPEC-ranked-season.md)', () => {
  const db = openDb(':memory:');
  const sink = new SqliteSink(db, { quiet: true });
  const pq = new ProgressionQueries(db);
  const mkUser = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
  const userOf = (u: number) => db.prepare('SELECT trophies, arena, rank_shields shields FROM users WHERE id = ?').get(u) as { trophies: number; arena: number; shields: number };
  const ratingOf = (u: number) => Number((db.prepare('SELECT rating FROM users WHERE id = ?').get(u) as { rating: number }).rating);
  const rowOf = (id: string) => db.prepare('SELECT trophies_before b, trophies_after a FROM match_players WHERE match_id = ? ORDER BY seat').all(id) as { b: number | null; a: number | null }[];
  const matchOf = (id: string) => db.prepare('SELECT ranked, season_id FROM matches WHERE id = ?').get(id) as { ranked: number; season_id: number | null };
  const tpl = botDuel(5);
  const startMs = Date.parse(tpl.record.at) - tpl.record.durationMs;
  const iso = (ms: number) => new Date(ms).toISOString();
  let n = 0;
  const write = (user: number, result: 'win' | 'loss', o: { ranked?: boolean; private?: boolean } = {}) => {
    n++;
    const players = tpl.record.players.map((p, i) =>
      i === 0
        ? ({ ...p, human: true, botProfile: null, botWpm: null, clientId: null, userAgent: null, wpm: null, wpmRaw: null, result, leftEarly: false } as PlayerRecord)
        : ({ ...p, human: false, botWpm: 30, botProfile: 'human3', result: result === 'win' ? 'loss' : 'win', leftEarly: false } as PlayerRecord),
    );
    const record: MatchRecord = { ...tpl.record, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, roomId: `tr${n}`, players };
    const award = sink.write({ record, events: tpl.events, userIds: { [players[0]!.pid]: user }, private: o.private, ranked: o.ranked });
    return { id: record.id, award: award?.[players[0]!.pid] };
  };

  // the room clock is in 1970: season 1 (migration 029 starts it at the real now) is moved before it
  db.prepare("UPDATE seasons SET starts_at = '1970-01-01T00:00:00.000Z'").run();
  const u = mkUser();
  assert(deep(userOf(u)) === deep({ trophies: 0, arena: 1, shields: 0 }), 'a new account: 0 trophies, rank 1, no shields');

  // a casual duel moves the hidden rating, never the trophies
  const r0 = ratingOf(u);
  const c = write(u, 'win');
  assert(ratingOf(u) > r0 && userOf(u).trophies === 0 && !c.award?.trophies, 'casual win: rating up, no trophies');
  assert(deep(rowOf(c.id)) === deep([{ b: null, a: null }, { b: null, a: null }]) && deep(matchOf(c.id)) === deep({ ranked: 0, season_id: null }), 'casual: no trophy columns, ranked 0');
  // a ranked duel of an account not placed this season: no trophies either (ws places it at its ranked join)
  const np = write(u, 'win', { ranked: true });
  assert(userOf(u).trophies === 0 && !np.award?.trophies && deep(matchOf(np.id)) === deep({ ranked: 1, season_id: 1 }), 'ranked, not placed: no trophies, the row is ranked in season 1');

  // placed at the speed table's seed, once a season
  const placed = pq.placeIfNew(u, iso(startMs - 1000))!;
  assert(placed.trophies === seedTrophies(ratingOf(u)) && placed.arena === arenaOfTrophies(placed.trophies), `placed at the seed (${deep(placed)})`);
  const w = write(u, 'win', { ranked: true });
  const t1 = userOf(u).trophies;
  const gain = t1 - placed.trophies;
  assert(gain === TROPHY_BASE, `a ranked win against a bot: +${gain}`);
  assert(w.award?.trophies && w.award.trophies.before === placed.trophies && w.award.trophies.after === t1, `award carries the trophies (${JSON.stringify(w.award?.trophies)})`);
  assert(deep(rowOf(w.id)) === deep([{ b: placed.trophies, a: t1 }, { b: null, a: null }]), 'the human row records before / after; the bot row none');
  assert(pq.placeIfNew(u, iso(startMs))!.trophies === t1, 'placing again in the same season changes nothing');

  const l = write(u, 'loss', { ranked: true });
  assert(l.award?.trophies && l.award.trophies.gain <= 0 && userOf(u).trophies === l.award.trophies.after, 'a ranked loss takes trophies off');

  // a private room moves no trophies
  const before = userOf(u).trophies;
  const p = write(u, 'win', { private: true });
  assert(userOf(u).trophies === before && deep(rowOf(p.id)) === deep([{ b: null, a: null }, { b: null, a: null }]), 'private room: no trophies');

  // season 2 starts during a ranked match: it moves no trophies; the account is placed again for season 2
  db.prepare('INSERT INTO seasons (number, starts_at) VALUES (2, ?)').run(iso(startMs + tpl.record.durationMs / 2));
  const flip = write(u, 'win', { ranked: true });
  assert(userOf(u).trophies === before && !flip.award?.trophies && matchOf(flip.id).season_id === 1, 'a season flip mid-match: no trophies, the match is season 1');
  const s2 = pq.season(tpl.record.at)!;
  assert(s2.number === 2 && !pq.placedIn(u, s2), 'season 2 is current and the account is not placed in it');
  assert(pq.placeIfNew(u, tpl.record.at)!.trophies === seedTrophies(ratingOf(u)) && pq.placedIn(u, s2), 'placed again from the rating for season 2');
  db.close();
});

test('speed table: the player speed by trophies, the ranked bot even with it, the inverse, the season seed (docs/SPEC-rank-divisions.md §2)', () => {
  // each rank's gate: its table speed; from the third rank on +RANK_SPEED_STEP every division, on above the top rank's gate
  RANK_SPEED.forEach((w, i) => assert(Math.abs(rankSpeed(ARENA_GATES[i]!) - w) < 1e-9, `rank ${i + 1}'s gate: ${w} WPM`));
  for (let t = ARENA_GATES[2]!; t < 4000; t += 100) assert(Math.abs(rankSpeed(t + 100) - rankSpeed(t) - RANK_SPEED_STEP) < 1e-9, `+${RANK_SPEED_STEP} from ${t}`);
  assert(Math.abs(rankSpeed(100) - rankSpeed(0) - 4) < 1e-9 && Math.abs(rankSpeed(400) - rankSpeed(300) - 3) < 1e-9, 'the first two ranks: +4, +3 a division');
  for (let t = 0; t < 5000; t += 37) {
    assert(rankBotWpm(t + 37) >= rankBotWpm(t), `never slower further up (${t})`);
    assert(Math.abs(trophiesForSpeed(rankSpeed(t)) - t) < 1e-6, `trophiesForSpeed inverts rankSpeed (${t})`);
    // the bot is even with a player of that speed: its rating (the curve's less the live bot's shift) is the player's (a bot's
    // rating of that speed − the human gap)
    if (rankBotWpm(t) < RANK_BOT_WPM_MAX) assert(Math.abs(botRating(rankBotWpm(t)) - botRatingShift(LIVE_PROFILE) - (botRating(rankSpeed(t)) - RANK_HUMAN_GAP)) <= 1, `the bot at ${t}`);
  }
  assert(rankBotWpm(20000) === RANK_BOT_WPM_MAX, 'never over the max');
  assert(rankBotWpm(ARENA_GATES[2]!) < rankSpeed(ARENA_GATES[2]!), 'the bot is slower than the player it is even with');
  assert(trophiesForSpeed(10) === 0 && trophiesForSpeed(RANK_SPEED[0]!) === 0, 'at or under the slowest: 0');
  // the seed: where the table's speed is the one the rating stands for
  for (let r = 1500; r <= 3600; r += 100) {
    const t = seedTrophies(r);
    const want = wpmForRating(r + RANK_HUMAN_GAP);
    assert(Math.abs(rankSpeed(t) - want) < 0.05, `seed(${r}) = ${t}: the table says ${rankSpeed(t).toFixed(2)} ≈ ${want.toFixed(2)}`);
  }
  assert(seedTrophies(900) <= seedTrophies(1000) && seedTrophies(1000) < ARENA_GATES[1]!, 'a new account: in the first rank');
});

test('speed table: a series between two placed humans moves each against the other\'s trophies; migration 032 recounts the ranks', () => {
  const db = openDb(':memory:');
  db.prepare("UPDATE seasons SET starts_at = '1970-01-01T00:00:00.000Z'").run();
  const sink = new SqliteSink(db, { quiet: true });
  const user = (trophies: number) => {
    const id = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at, trophies, arena, season_placed_at) VALUES ('guest', 'a', 'a', ?, ?, '1970-01-01T00:00:01.000Z') RETURNING id").get(trophies, arenaOfTrophies(trophies)) as { id: number }).id);
    return id;
  };
  const a = user(1500);
  const b = user(1700);
  const out = sink.settleSeries({
    id: 'srs-1',
    startedAt: '1970-01-01T01:00:00.000Z',
    endedAt: '1970-01-01T01:05:00.000Z',
    endReason: 'won',
    games: 3,
    sweep: false,
    players: [
      { seat: 0, userId: a, nick: 'A', human: true, wins: 2, result: 'win' },
      { seat: 1, userId: b, nick: 'B', human: true, wins: 1, result: 'loss' },
    ],
  })!;
  // A (1500) beat B (1700): +(30 + 200 ÷ 20) = +40; B lost to someone 200 lower: −(30 + 10) = −40
  assert(out[0]!.gain === 40 && out[1]!.gain === -40, `against each other's trophies before the series (${JSON.stringify(out)})`);
  db.close();

  // migration 032 on a database at 031 with a placed account: it keeps its trophies and placement, its rank is recounted
  const old = new DatabaseSync(':memory:');
  old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const x of MIGRATIONS.filter((x) => x.version < 32)) {
    old.exec(x.sql);
    x.run?.(old);
    old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(x.version, 'x');
  }
  old.prepare("INSERT INTO users (kind, created_at, last_seen_at, trophies, arena, season_placed_at) VALUES ('guest', 'a', 'a', 2000, 6, '2026-11-26T08:00:00.000Z')").run();
  migrate(old);
  const row = old.prepare('SELECT trophies, arena, season_placed_at FROM users').get() as { trophies: number; arena: number; season_placed_at: string | null };
  assert(row.season_placed_at !== null && row.trophies === 2000, `032: trophies and placement kept (${JSON.stringify(row)})`);
  assert(row.arena === arenaOfTrophies(2000) && row.arena === 6, `032: the rank recounted on the eight ranks' gates (${JSON.stringify(row)})`);
  old.close();
});

test('the rank is the trophies\' whatever users.arena says (docs/SPEC-rank-division-countdown.md §3)', () => {
  const db = openDb(':memory:');
  const pq = new ProgressionQueries(db);
  const id = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at, trophies, arena, rank_shields) VALUES ('guest', 'a', 'a', 2917, 8, 1) RETURNING id").get() as { id: number }).id);
  assert.deepEqual(pq.trophies(id), { trophies: 2917, arena: arenaOfTrophies(2917), shields: 1 }, 'an old arena 8 at 2917 reads as the archmage rank');
  assert.equal(arenaOfTrophies(2917), 7);
  db.close();
});
