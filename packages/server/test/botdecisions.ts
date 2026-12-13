/**
 * Simulated bot duels replayed like real matches (spec v2.32.5 §4): the same event replay as scripts/human2/decisions.mjs, so a
 * bot profile's choices (what it types next, how it answers a flying shot) can be compared with real players' state by state.
 *
 * Run with: OUT=/tmp/bots npm run botdecisions -w @typewizard/server   (env: PROFILES=human,human2 GAMES=1500 WPM=48)
 * Writes OUT/decisions-<profile>.json = { D1, D2, used } (same shape as the real-match file).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { TICK_MS, WEAPON_IDS, type MatchEvent, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { parseBotProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';
// @ts-expect-error plain .mjs shared with the analysis scripts
import { analyseMatch } from '../../../scripts/human2/lib.mjs';

const PROFILES = (process.env.PROFILES ?? 'human,human2').split(',').map((p) => parseBotProfile(p.trim()));
const GAMES = Number(process.env.GAMES ?? 1500);
const WPM = Number(process.env.WPM ?? 48);
const OUT = process.env.OUT ?? '.';
const words = loadWordLists().std;
const combos: [WeaponId, WeaponId][] = [];
for (let i = 0; i < WEAPON_IDS.length; i++) for (let j = i; j < WEAPON_IDS.length; j++) combos.push([WEAPON_IDS[i]!, WEAPON_IDS[j]!]);
mkdirSync(OUT, { recursive: true });

for (const profile of PROFILES) {
  const D1: unknown[] = [];
  const D2: unknown[] = [];
  let used = 0;
  for (let g = 0; g < GAMES; g++) {
    const [wa, wb] = combos[g % combos.length]!;
    let now = 7_000_000 + g * 1_000_000;
    let rec: MatchRecord | null = null;
    let events: MatchEvent[] = [];
    const room: Room = new Room(`dec${g}`, 'duel', words, now, {
      botProfile: profile,
      onRecord: (r) => {
        rec = r;
        events = [...room.events];
      },
    });
    room.addBot(WPM, wa, now, true);
    room.addBot(WPM, wb, now, true);
    while (!rec) {
      now += TICK_MS;
      room.tick(now);
    }
    room.close();
    const r = rec as MatchRecord;
    if (r.durationMs <= 8000) continue;
    analyseMatch({ private: 0, pl: r.players.map((p, seat) => ({ pid: p.pid, human: p.human ? 1 : 0, weapon: p.weapon, seat })), ev: events }, D1, D2);
    used++;
  }
  writeFileSync(`${OUT}/decisions-${profile}.json`, JSON.stringify({ D1, D2, used }));
  console.log(`${profile}: ${used} duels, ${D1.length} decisions, ${D2.length} reactions`);
}
