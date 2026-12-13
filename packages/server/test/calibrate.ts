/**
 * Bot calibration (spec v2.11.1 §3): GAMES (default 200) headless bot-vs-bot duels
 * at WPM (default 50) with BOT_PROFILE (default human), cycling the weapon pairs
 * wand/fire, fire/frost, wand/frost. The match records are collected in memory
 * (Room `onRecord`; nothing is written to data/logs/matches.jsonl) and summarised
 * with the same functions as `npm run stats`; every column is printed next to the
 * human target range (from the real-player duels, ≈ 50 WPM) and marked ✗ when outside.
 * Data source: the targets come from public matches (`private = 0`; analytics/live.ts). v2.29: ranked
 * duels draw a word tier, so the live data is grouped by word list — `--words <id>` (default `std`;
 * `npm run calibrate -- --words tier:4-4`, or WORDS=tier:4-4) picks the list the bots play
 * (resolveWordList(parseWordListId(id))) and the human rows are meant to come from; the public
 * match counts per list are printed first so you can see where the data is.
 *
 * Run with: npm run calibrate [-- --words <id>]   (env: WPM=50 GAMES=200 BOT_PROFILE=human WORDS=std)
 * PROFILE_JSON='{"body":{"pauseMs":[400,1000]}}' overrides body / brain fields for this run only
 * (for trying values in parallel before writing them into bot/profile.ts).
 */
import { TICK_MS, WEAPON_IDS, parseWordListId, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { BOT_PROFILES, parseBotProfile, patchProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { loadWordLists, resolveWordList } from '../src/words.js';
import { BEHAVIOUR_COLUMNS, behaviourOf, behaviourTargets, groupRows, num, openLiveDb, printTable, wordListCounts } from '@typewizard/analytics';

const WPM = Number(process.env.WPM ?? 50);
const GAMES = Number(process.env.GAMES ?? 200);
const PROFILE = parseBotProfile(process.env.BOT_PROFILE);
if (process.env.PROFILE_JSON) patchProfile(BOT_PROFILES[PROFILE], JSON.parse(process.env.PROFILE_JSON));

const PAIRS: [WeaponId, WeaponId][] = [
  ['wand', 'fire'],
  ['fire', 'frost'],
  ['wand', 'frost'],
];

/** Human target ranges (spec v2.11.1 §3; analytics/targets.ts); `wordMs` scales with 50 / WPM. */
const TARGETS = behaviourTargets(WPM);

/** v2.29: `--words <id>` (or WORDS; `npm run calibrate --words x` arrives as npm_config_words), default std. */
function wordsArg(argv: readonly string[]): string {
  const i = argv.indexOf('--words');
  if (i >= 0 && argv[i + 1]) return argv[i + 1]!;
  const eq = argv.find((a) => a.startsWith('--words='));
  if (eq) return eq.slice('--words='.length);
  return process.env.WORDS || process.env.npm_config_words || 'std';
}
const WORDS = wordsArg(process.argv.slice(2));
const pick = parseWordListId(WORDS);
const words = pick && pick.kind !== 'custom' ? resolveWordList(pick, loadWordLists()) : null;
if (!words || !words.length) {
  console.error(`calibrate: --words ${WORDS} is not a built-in list (std, tier:a-b, v7000:a-b if installed)`);
  process.exit(2);
}

// v2.29: where the live data is (public matches per word list), read only.
{
  const db = openLiveDb();
  const counts = db ? wordListCounts(db) : [];
  db?.close();
  console.log(
    db
      ? `live public matches by word list: ${counts.map((c) => `${c.wordList} ${c.matches} (humans ${c.humanMatches})`).join(', ') || 'none'}`
      : 'live public matches by word list: no live database',
  );
}
const records: MatchRecord[] = [];
const t0 = Date.now();
for (let g = 0; g < GAMES; g++) {
  const [wa, wb] = PAIRS[g % PAIRS.length]!;
  let now = 7_000_000 + g * 1_000_000;
  let done = false;
  const room = new Room(`calib${g}`, 'duel', words, now, {
    botProfile: PROFILE,
    onRecord: (rec) => {
      records.push(rec);
      done = true;
    },
  });
  room.addBot(WPM, wa, now, true);
  room.addBot(WPM, wb, now, true);
  while (!done) {
    now += TICK_MS;
    room.tick(now);
  }
  room.close();
}

const rows = groupRows(records).get(`bot:${PROFILE}`) ?? [];
const b = behaviourOf(rows);
const fmt = (v: number, d: number) => (v === Infinity ? '∞' : num(v, d));
// v2.20: one value / target pair per weapon next to the pooled one (tp/min has per-weapon targets).
const byWeapon = WEAPON_IDS.map((w) => ({ w, b: behaviourOf(rows.filter((r) => r.p.weapon === w)), t: behaviourTargets(WPM, w) }));
let outside = 0;
const inRange = (v: number, t: [number, number] | undefined) => !t || (Number.isFinite(v) && v >= t[0] && v <= t[1]);
const range = (t: [number, number] | undefined, d: number) => (t ? `${fmt(t[0], d)} – ${fmt(t[1], d)}` : '');
const table = BEHAVIOUR_COLUMNS.map((c) => {
  const t = TARGETS[c.key];
  const v = b[c.key];
  const ok = inRange(v, t);
  if (!ok) outside++;
  const per = byWeapon.flatMap(({ b: wb, t: wt }) => {
    // A weapon with no rows for a column (frost never faces frost here) is "–", not a miss.
    const ok = !Number.isFinite(wb[c.key]) || inRange(wb[c.key], wt[c.key]);
    return [`${fmt(wb[c.key], c.digits)}${ok ? '' : ' ✗'}`, range(wt[c.key], c.digits)];
  });
  return [c.head, fmt(v, c.digits), range(t, c.digits), ok ? '' : '✗', ...per];
});
const avgLen = records.reduce((s, r) => s + r.durationMs, 0) / Math.max(1, records.length) / 1000;
console.log(
  `TypeWizard calibration [bot:${PROFILE}] — ${GAMES} duels at ${WPM} WPM on ${WORDS} (${words.length} words) (${PAIRS.map((p) => p.join('/')).join(', ')} in turn), ` +
    `${rows.length} player rows, avg match ${avgLen.toFixed(1)} s (${Date.now() - t0} ms)`,
);
printTable(['column', `bot:${PROFILE}`, 'human target', '', ...byWeapon.flatMap(({ w, b: wb }) => [`${w} (${wb.rows})`, `target ${w}`])], table);
console.log(outside ? `${outside} column(s) outside the target range` : 'every column inside the target range');
