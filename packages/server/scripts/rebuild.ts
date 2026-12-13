/**
 * Re-derives every cached summary (match_players columns + summary, matches
 * hp_timeline / first_hit_ms) from the stored events with the current
 * `summarize` (spec v2.12 §4.5) — run it after changing a metric definition.
 * Imported JSONL matches have no events and are left as they are.
 * v2.16: ends with the xp invariant check (users.xp = SUM(match_players.xp_gain)).
 * v2.18: and the coin invariants (coinMismatches). docs/SPEC-pve-entrance.md §1.7: both count the dungeon runs too.
 * Run with: npm run db:rebuild [path]
 */
import { resolve } from 'node:path';
import { openDb } from '../src/db/open.js';
import { coinMismatches, rebuildSummaries, xpMismatches } from '../src/db/read.js';
import { matchDbFile } from '../src/matchlog.js';

const file = process.argv[2] ? resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2]) : matchDbFile();
const db = openDb(file);
const t0 = performance.now();
const n = rebuildSummaries(db);
console.log(`rebuilt ${n} matches in ${(performance.now() - t0).toFixed(0)} ms — ${file}`);
// v2.16 §2: users.xp = SUM(match_players.xp_gain) — reported, never fixed here.
const users = Number((db.prepare('SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL').get() as { n: number }).n);
const bad = xpMismatches(db);
const badCoins = coinMismatches(db);
db.close();
if (!bad.length) console.log(`xp invariant ok — ${users} accounts, users.xp = SUM(match_players.xp_gain) + SUM(dungeon_runs.xp_gain) for every one`);
else {
  console.log(`xp invariant: ${bad.length} of ${users} accounts do not match (users.xp vs SUM(xp_gain)):`);
  for (const b of bad) console.log(`  user ${b.userId}: xp ${b.xp}, sum ${b.sum}`);
}
// v2.18 §2: users.coins = SUM(ledger), ledger match = SUM(coin_gain), equipped ⊆ owned (+ ledger dungeon = SUM(dungeon_runs.coin_gain)).
if (!badCoins.length) console.log(`coin invariants ok — ${users} accounts`);
else {
  console.log(`coin invariants: ${badCoins.length} problem(s):`);
  for (const b of badCoins) console.log(`  user ${b.userId}: rule ${b.rule} — ${b.detail}`);
}
