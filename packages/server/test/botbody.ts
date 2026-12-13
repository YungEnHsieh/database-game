/**
 * The bot's body against real players (spec v2.33.4 §1): GAMES headless bot-vs-bot duels of one profile, every word measured
 * with scripts/human2/body.mjs next to the same numbers of the real players (WPM LO–HI) in the live database.
 *
 * Run with: MATCH_DB_FILE=<snapshot> npx tsx test/botbody.ts   (env: PROFILE=human2 GAMES=300 WPM=48 LO=43 HI=55,
 * LIST=std (the real matches' word list, the bots' too; LIST=all: every real match), PATCH='{"human2":{"body":{...}}}' as in botcompare)
 */
import { TICK_MS, eventPid, WEAPON_IDS, type MatchEvent, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { DatabaseSync } from 'node:sqlite';
import { BOT_PROFILES, parseBotProfile, patchProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { readEvents } from '../src/db/read.js';
import { loadWordLists } from '../src/words.js';
import { noGuide, noPhone } from '@typewizard/analytics';
// @ts-expect-error plain JS shared with the CLI scripts
import { analyseBody, newBodyAcc, summariseBody } from '../../../scripts/human2/body.mjs';
// @ts-expect-error plain JS shared with the CLI scripts
import { analyseAttention } from '../../../scripts/human2/attention.mjs';

const PROFILE = parseBotProfile(process.env.PROFILE ?? 'human2');
const GAMES = Number(process.env.GAMES ?? 300);
const WPM = Number(process.env.WPM ?? 48);
const LO = Number(process.env.LO ?? 43);
const HI = Number(process.env.HI ?? 55);
const LIST = process.env.LIST ?? 'std';
if (process.env.PATCH) for (const [id, patch] of Object.entries(JSON.parse(process.env.PATCH))) patchProfile(BOT_PROFILES[id as 'human' | 'human2'], patch as object);
if (!process.env.MATCH_DB_FILE) throw new Error('set MATCH_DB_FILE');

type Acc = { human: unknown[]; bot: unknown[] };
const real: Acc = newBodyAcc();
type Att = { who: string; kind: string; caps: boolean; dropped: boolean };
const attReal: Att[] = [];
const attSim: Att[] = [];
const db = new DatabaseSync(process.env.MATCH_DB_FILE, { readOnly: true });
const players = db.prepare('SELECT pid, human, wpm FROM match_players WHERE match_id = ?');
// docs/SPEC-mobile-playable.md §1.8: no match a phone-mode player was in (noPhone); docs/SPEC-game-guide.md §1.8: no game-guide match (noGuide)
const sql = `SELECT id FROM matches WHERE mode = 'duel' AND humans + bots = 2${noPhone(db, 'main', 'matches')}${noGuide(db, 'main', 'matches')}${LIST === 'all' ? '' : ' AND word_list = ?'}`;
for (const m of (LIST === 'all' ? db.prepare(sql).all() : db.prepare(sql).all(LIST)) as { id: string }[]) {
  // the old row shape: the stored pid column (rename / vine: the doer)
  const ev = readEvents(db, m.id).map((e) => ({ seq: e.seq, t: e.t, type: e.type, pid: eventPid(e), ...e }));
  const pl = players.all(m.id);
  analyseBody({ pl, ev }, real);
  analyseAttention({ pl, ev }, attReal);
}
db.close();

const lists = loadWordLists();
const words = (lists as unknown as Record<string, typeof lists.std>)[LIST] ?? lists.std;
const combos: [WeaponId, WeaponId][] = [];
for (let i = 0; i < WEAPON_IDS.length; i++) for (let j = i; j < WEAPON_IDS.length; j++) combos.push([WEAPON_IDS[i]!, WEAPON_IDS[j]!]);
const sim: Acc = newBodyAcc();
for (let g = 0; g < GAMES; g++) {
  let now = 7_000_000 + g * 1_000_000;
  let rec: MatchRecord | null = null;
  let ev: MatchEvent[] = [];
  const room: Room = new Room(`body${g}`, 'duel', words, now, { botProfile: PROFILE, onRecord: (r) => ((rec = r), (ev = [...room.events])) });
  const [a, b] = combos[g % combos.length]!;
  room.addBot(WPM, a, now, true);
  room.addBot(WPM, b, now, true);
  while (!rec) {
    now += TICK_MS;
    room.tick(now);
  }
  room.close();
  const pl = (rec as MatchRecord).players.map((p) => ({ pid: p.pid, human: 0, wpm: p.wpm }));
  analyseBody({ pl, ev }, sim);
  analyseAttention({ pl, ev }, attSim);
}

const cols: Record<string, Record<string, number>> = {
  [`real ${LO}-${HI}`]: summariseBody((real.human as { wpm: number }[]).filter((r) => r.wpm >= LO && r.wpm <= HI)),
  [PROFILE]: summariseBody(sim.bot),
};
console.log('metric'.padEnd(28), ...Object.keys(cols).map((k) => k.padStart(12)));
for (const k of Object.keys(Object.values(cols)[0]!)) {
  console.log(k.padEnd(28), ...Object.values(cols).map((c) => { const v = c[k]!; return (Math.abs(v) < 5 ? v.toFixed(2) : Math.round(v).toString()).padStart(12); }));
}

const drop = (rows: Att[], kind: string, caps: boolean) => {
  const r = rows.filter((x) => x.kind === kind && x.caps === caps);
  return r.length ? r.filter((x) => x.dropped).length / r.length : NaN;
};
for (const [kind, caps, head] of [['left', false, 'drop: enemy left'], ['left', true, 'drop: enemy left (CAPS)'], ['rename', false, 'drop: renamed'], ['shot', false, 'drop: shot at me']] as const) {
  const a = drop(attReal.filter((x) => x.who === 'human'), kind, caps);
  const b = drop(attSim, kind, caps);
  console.log(head.padEnd(28), a.toFixed(2).padStart(12), b.toFixed(2).padStart(12));
}
