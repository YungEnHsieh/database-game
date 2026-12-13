/**
 * One matchup at one speed, bot profiles side by side (spec v2.32.5): aggregate numbers over many duels plus a condensed event
 * timeline of a few example duels. Run with: A=frost B=thunder WPM=25 GAMES=600 npm run lowcase -w @typewizard/server
 */
import { TICK_MS, type MatchEvent, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { parseBotProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';

const A = (process.env.A ?? 'frost') as WeaponId;
const B = (process.env.B ?? 'thunder') as WeaponId;
const WPM = Number(process.env.WPM ?? 25);
const GAMES = Number(process.env.GAMES ?? 600);
const SHOW = Number(process.env.SHOW ?? 1);
const PROFILES = (process.env.PROFILES ?? 'human,human2').split(',').map((p) => parseBotProfile(p.trim()));
const words = loadWordLists().std;

function play(profile: ReturnType<typeof parseBotProfile>, g: number): { rec: MatchRecord; events: MatchEvent[] } {
  let now = 7_000_000 + g * 1_000_000;
  let rec: MatchRecord | null = null;
  let events: MatchEvent[] = [];
  const room: Room = new Room(`lc${g}`, 'duel', words, now, {
    botProfile: profile,
    onRecord: (r) => {
      rec = r;
      events = [...room.events];
    },
  });
  room.addBot(WPM, A, now, true);
  room.addBot(WPM, B, now, true);
  while (!rec) {
    now += TICK_MS;
    room.tick(now);
  }
  room.close();
  return { rec: rec as MatchRecord, events };
}

const fields = ['shots', 'hits', 'dodged', 'dmgDealt', 'dmgTaken', 'teleports', 'teleportsUnderFire', 'frozenMs', 'thawsDealt', 'shieldsUsed', 'ults'] as const;
console.log(`${A} (a) vs ${B} (b) at ${WPM} WPM, ${GAMES} duels per profile`);
for (const profile of PROFILES) {
  const sum: Record<string, number> = {};
  let aWins = 0;
  let dur = 0;
  const examples: { rec: MatchRecord; events: MatchEvent[] }[] = [];
  for (let g = 0; g < GAMES; g++) {
    const m = play(profile, g);
    const [pa, pb] = m.rec.players;
    if (pa!.result === 'win') aWins++;
    dur += m.rec.durationMs;
    for (const f of fields) {
      sum[`a.${f}`] = (sum[`a.${f}`] ?? 0) + (pa as unknown as Record<string, number>)[f]!;
      sum[`b.${f}`] = (sum[`b.${f}`] ?? 0) + (pb as unknown as Record<string, number>)[f]!;
    }
    if (examples.length < SHOW && g % 7 === 0) examples.push(m);
  }
  console.log(`\n[${profile}] ${A} wins ${((100 * aWins) / GAMES).toFixed(0)}%, avg ${(dur / GAMES / 1000).toFixed(0)} s`);
  console.log(['', ...fields].map((x) => x.padStart(10)).join(''));
  for (const side of ['a', 'b'] as const) console.log([side === 'a' ? A : B, ...fields.map((f) => (sum[`${side}.${f}`]! / GAMES).toFixed(1))].map((x) => String(x).padStart(10)).join(''));
  for (const m of examples) {
    const name = (pid: string) => (pid === m.rec.players[0]!.pid ? A : B);
    console.log(`\n  example duel (${m.rec.players[0]!.result === 'win' ? A : B} won, ${(m.rec.durationMs / 1000).toFixed(0)} s):`);
    let shown = 0;
    for (const e of m.events) {
      const t = (e.t / 1000).toFixed(1).padStart(5);
      let line = '';
      if (e.type === 'shot' && !e.seed) line = `${name(e.pid)} fires${e.ult ? ' ULT' : ''} at island ${e.to}${e.aimed ? '' : ' (empty)'}`;
      else if (e.type === 'shotResult') line = `  → ${e.result}${e.dmg ? ` −${e.dmg}` : ''}${e.stacks ? ` (stacks ${e.stacks})` : ''}${e.frozenUntil ? ' FROZEN' : ''}${e.stunnedUntil ? ' STUNNED' : ''}`;
      else if (e.type === 'teleport') line = `${name(e.pid)} teleports ${e.from}→${e.to}${e.underFire ? ' (under fire)' : ''}`;
      else if (e.type === 'shield') line = `${name(e.pid)} shields`;
      else if (e.type === 'death') line = `${name(e.pid)} DIES`;
      if (line && shown++ < 40) console.log(`   ${t}s ${line}`);
    }
  }
}
