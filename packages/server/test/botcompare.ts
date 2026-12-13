/**
 * Bot profiles against the real players (spec v2.32.5 §4): GAMES headless bot-vs-bot duels per profile (every weapon pair and
 * mirror in turn) summarised with the report's behaviour columns, next to the same columns of the real players in the live
 * database. A column is "close" when the bot is within ±10 % of the real value (rates ≤ 1: at least ±0.03), "off" beyond ±25 %.
 *
 * Run with: MATCH_DB_FILE=<snapshot> npm run botcompare -w @typewizard/server   (env: PROFILES=human,human2 GAMES=600 WPM=48)
 */
import { TICK_MS, WEAPON_IDS, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { BOT_PROFILES, parseBotProfile, patchProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';
import { BEHAVIOUR_COLUMNS, behaviourOf, groupRows, openLiveDb, readLiveMatches } from '@typewizard/analytics';

const PROFILES = (process.env.PROFILES ?? 'human,human2').split(',').map((p) => parseBotProfile(p.trim()));
const GAMES = Number(process.env.GAMES ?? 600);
const WPM = Number(process.env.WPM ?? 48);
const words = loadWordLists().std;
// PATCH='{"human2":{"body":{"perceiveMs":[150,450]}}}': overrides of a profile's body / brain fields for this run (to try values
// before writing them into bot/profile.ts). Only the named profile changes, even when it shares its body with another.
if (process.env.PATCH) for (const [id, patch] of Object.entries(JSON.parse(process.env.PATCH))) patchProfile(BOT_PROFILES[id as 'human' | 'human2'], patch as object);

const combos: [WeaponId, WeaponId][] = [];
for (let i = 0; i < WEAPON_IDS.length; i++) for (let j = i; j < WEAPON_IDS.length; j++) combos.push([WEAPON_IDS[i]!, WEAPON_IDS[j]!]);

const db = openLiveDb();
if (!db) throw new Error('no live database (set MATCH_DB_FILE)');
// MIN_VERSION=2.31.0: only real matches from that version on (the rules changed; v2.33.4 fits human2 to them).
// docs/SPEC-game-guide.md §1.8: no game-guide match (its bot is the guide bot or a softened fill bot, its words short).
const verKey = (v: string) => v.split('.').map(Number).reduce((a, x) => a * 1000 + (x || 0), 0);
const MIN_VERSION = process.env.MIN_VERSION ? verKey(process.env.MIN_VERSION) : 0;
const live = groupRows(readLiveMatches(db, 'main', { noGuide: true }).filter((m) => verKey(m.version) >= MIN_VERSION)).get('human') ?? [];
const human = behaviourOf(live);
db.close();

const results = new Map<string, ReturnType<typeof behaviourOf>>();
for (const profile of PROFILES) {
  const records: MatchRecord[] = [];
  const t0 = Date.now();
  for (let g = 0; g < GAMES; g++) {
    const [wa, wb] = combos[g % combos.length]!;
    let now = 7_000_000 + g * 1_000_000;
    let done = false;
    const room = new Room(`cmp${g}`, 'duel', words, now, { botProfile: profile, onRecord: (rec) => ((done = true), records.push(rec)) });
    room.addBot(WPM, wa, now, true);
    room.addBot(WPM, wb, now, true);
    while (!done) {
      now += TICK_MS;
      room.tick(now);
    }
    room.close();
  }
  results.set(profile, behaviourOf(groupRows(records).get(`bot:${profile}`) ?? []));
  console.error(`${profile}: ${GAMES} duels in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

const verdict = (h: number, b: number): 'close' | 'mid' | 'off' => {
  const small = Math.max(Math.abs(h), Math.abs(b)) <= 1;
  const d = Math.abs(b - h);
  if (d <= Math.max(Math.abs(h) * 0.1, small ? 0.03 : 0)) return 'close';
  return d <= Math.max(Math.abs(h) * 0.25, small ? 0.06 : 0) ? 'mid' : 'off';
};
const mark = { close: ' ', mid: '~', off: '✗' };
const tally = new Map<string, { close: number; mid: number; off: number }>(PROFILES.map((p) => [p, { close: 0, mid: 0, off: 0 }]));
const rel = (h: number, b: number) => (h ? `${b >= h ? '+' : ''}${Math.round(((b - h) / Math.abs(h)) * 100)}%` : '');
const lines: string[][] = [['metric', `real (${human.rows})`, ...PROFILES.flatMap((p) => [p, 'diff'])]];
for (const c of BEHAVIOUR_COLUMNS) {
  const h = human[c.key];
  if (!Number.isFinite(h)) continue;
  const row = [c.head, h.toFixed(c.digits)];
  for (const p of PROFILES) {
    const b = results.get(p)![c.key];
    if (!Number.isFinite(b)) {
      row.push('–', '');
      continue;
    }
    const v = verdict(h, b);
    tally.get(p)![v]++;
    row.push(b.toFixed(c.digits), `${rel(h, b)} ${mark[v]}`);
  }
  lines.push(row);
}
const w = lines[0]!.map((_, i) => Math.max(...lines.map((r) => (r[i] ?? '').length)));
for (const r of lines) console.log(r.map((x, i) => (i === 0 ? x.padEnd(w[i]!) : x.padStart(w[i]!))).join('  '));
for (const p of PROFILES) {
  const t = tally.get(p)!;
  console.log(`${p}: close ${t.close} · mid ${t.mid} · off ${t.off}`);
}
