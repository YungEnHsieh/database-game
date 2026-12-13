/**
 * docs/SPEC-game-guide.md §3.7 (docs/SPEC-first-match-teaches.md §3.10): a database with the three game-guide matches
 * (`word_list` guide1–guide3; `bot_profile = 'guide'` in 1–2, the real one in 3) — the report keeps them (each a word list of
 * its own), the bot-model readers (`noGuide`: botcompare, likeness, botbody; `expectedVsActual`) leave them out, the report
 * builds, calibrate runs. In-memory / temp-dir databases only. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDE_PROFILE, LIVE_PROFILE, guideWordList, TICK_MS, WEAPON_IDS, type GuideMatch, type MatchRecord } from '@typewizard/shared';
import { buildReportData, expectedVsActual, noGuide, readLiveMatches, renderReportHtml, wordListCounts } from '@typewizard/analytics';
import { openDb } from '../../src/db/open.js';
import { readMatches } from '../../src/db/read.js';
import { SqliteSink } from '../../src/db/store.js';
import { Room, type Client } from '../../src/Room.js';
import { guideWords, loadWordLists } from '../../src/words.js';
import { botDuel } from '../support/duel.js';

const lists = loadWordLists();

/** One human (who types its opponent's island name a letter at a time and sends it) against a fill bot, to the end. */
function humanMatch(sink: SqliteSink, n: number, guide: GuideMatch | 0): MatchRecord {
  let rec: MatchRecord | null = null;
  let now = 6_000_000 + n * 1_000_000;
  const room = guide
    ? new Room(`guide-${n}`, 'duel', guideWords(lists, guide), now, { sink, wordList: guideWordList(guide), guide, onRecord: (r) => (rec = r) })
    : new Room(`std-${n}`, 'duel', lists.std, now, { sink, onRecord: (r) => (rec = r) });
  const client: Client = { send() {}, onRoomClosed() {}, meta: { clientId: `0123456789abcde${n}`, userAgent: 'first-analytics', userId: null } };
  const [pid] = room.seat([{ client, nick: `P${n}`, weapon: 'wand' }], 1, now);
  room.handleReady(pid!, now);
  let sent = 0;
  for (let i = 0; i < 40_000 && !rec; i++) {
    now += TICK_MS;
    room.tick(now);
    const me = room.getPlayer(pid!)!;
    const foe = room.players().find((p) => p.id !== pid);
    if (room.phase !== 'playing' || !foe || !me.alive || me.teleportTo !== null || i % 4 !== 0) continue;
    // a typing sample the report counts (MIN_KEYSTROKES, a WPM): one letter per 4 ticks, Space once the name is whole;
    // two teleports per shot, so a game-guide match of short names lasts enough keys before the bot falls
    const to = sent % 3 === 0 ? room.islandById(foe.islandId)! : room.islands.find((x) => x.ownerId === null)!;
    if (me.input === to.name) {
      room.handleSubmit(pid!, to.name, 0, now);
      sent++;
    } else room.handleInput(pid!, to.name.startsWith(me.input) ? to.name.slice(0, me.input.length + 1) : to.name[0]!, 0, now);
  }
  assert.ok(rec, 'the match ended');
  room.close();
  return rec;
}

test('analytics: the report keeps the game-guide matches (each list a row of its own), the bot-model readers leave them out; the report and calibrate run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-guide-'));
  const file = join(dir, 'live.sqlite');
  try {
    const db = openDb(file);
    const sink = new SqliteSink(db, { quiet: true });
    const guides = ([1, 2, 3] as const).map((g) => humanMatch(sink, g, g));
    const ids = guides.map((m) => m.id);
    const normal = humanMatch(sink, 4, 0);
    const bots = botDuel(301, { sink }).record;
    // stored as the spec says: the guide bot in 1–2, the real profile in 3
    for (const [k, m] of guides.entries()) {
      const rows = db.prepare('SELECT m.word_list, p.bot_profile FROM matches m JOIN match_players p ON p.match_id = m.id WHERE m.id = ? AND p.human = 0').all(m.id) as { word_list: string; bot_profile: string }[];
      const profile = k < 2 ? GUIDE_PROFILE : LIVE_PROFILE;
      assert.deepEqual(rows.map((r) => ({ ...r })), [{ word_list: guideWordList((k + 1) as GuideMatch), bot_profile: profile }], `guide ${k + 1}: word_list guide${k + 1}, bot_profile ${profile}`);
    }
    assert.ok(readMatches(db).some((m) => m.id === ids[0] && m.players.some((p) => p.botProfile === GUIDE_PROFILE)), 'readMatches reads the guide bot');
    // the readers
    const all = readLiveMatches(db);
    assert.deepEqual(all.map((m) => m.id).sort(), [...ids, normal.id, bots.id].sort(), 'readLiveMatches: the game-guide matches too');
    for (const [k, id] of ids.entries()) assert.equal(all.find((m) => m.id === id)?.wordList, guideWordList((k + 1) as GuideMatch));
    assert.deepEqual(readLiveMatches(db, 'main', { noGuide: true }).map((m) => m.id).sort(), [normal.id, bots.id].sort(), 'noGuide leaves all three out');
    const counts = wordListCounts(db);
    for (const g of [1, 2, 3] as const)
      assert.deepEqual(counts.find((c) => c.wordList === guideWordList(g)), { wordList: guideWordList(g), matches: 1, humanMatches: 1 }, `wordListCounts: guide${g} a row of its own (${JSON.stringify(counts)})`);
    assert.equal((db.prepare(`SELECT COUNT(*) n FROM matches m WHERE 1 = 1${noGuide(db)}`).get() as { n: number }).n, 2, 'noGuide (SQL; botbody, likeness)');
    assert.equal((db.prepare(`SELECT COUNT(*) n FROM matches WHERE 1 = 1${noGuide(db, 'main', 'matches')}`).get() as { n: number }).n, 2, "noGuide with the table's own name");
    // expectedVsActual: no game-guide match (a minimal sim schema with one equal-speed cell for every weapon pair)
    db.exec(`ATTACH ':memory:' AS sim;
      CREATE TABLE sim.sim_results (run_id TEXT, weapon_a TEXT, weapon_b TEXT, wpm_a INTEGER, wpm_b INTEGER, wins_a INTEGER, wins_b INTEGER);`);
    const cell = db.prepare(`INSERT INTO sim.sim_results VALUES ('r', ?, ?, 50, 50, 5, 5)`);
    for (const a of WEAPON_IDS) for (const b of WEAPON_IDS) cell.run(a, b);
    const expected = expectedVsActual(db, 'r');
    assert.ok(expected.some((r) => r.matchId === normal.id), 'expectedVsActual reads the normal human duel');
    assert.ok(!expected.some((r) => ids.includes(r.matchId)), 'expectedVsActual: no game-guide match');
    db.exec('DETACH sim');
    // the report: the match list, the counts and the per-list stats have them, each under its own list
    const rd = buildReportData({ db, sim: false });
    assert.equal(rd.live.matches, 5, 'report: the game-guide matches count');
    for (const g of [1, 2, 3] as const) {
      assert.equal(rd.humansByList[guideWordList(g)]?.matchCount, 1, `report: a guide${g} bundle (${Object.keys(rd.humansByList).join()})`);
      assert.ok(rd.wordLists.some((c) => c.wordList === guideWordList(g)), `report: the word-list picker offers guide${g}`);
    }
    assert.equal(rd.humansByList['*']?.matchCount, 5, 'report: every list together has them');
    for (const id of ids) assert.ok(id in rd.players.matches, "report: the 玩家 tab's match rows have them");
    renderReportHtml(rd, '');
    db.close();
    // calibrate against this database (read only)
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'test/calibrate.ts', '--words', 'tier:4-4'], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: { ...process.env, MATCH_DB_FILE: file, GAMES: '2' },
      encoding: 'utf8',
    });
    // calibrate fits its own bot duels (not the live rows); it reads the live database only for this count line
    assert.equal(r.status, 0, `calibrate exited ${r.status}: ${r.stderr}`);
    const line = r.stdout.split('\n').find((l) => l.startsWith('live public matches')) ?? '';
    assert.ok(line.includes('std 2'), `calibrate counts the live matches (${line})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
