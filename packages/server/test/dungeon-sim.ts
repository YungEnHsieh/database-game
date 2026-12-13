/**
 * docs/SPEC-pve-m3-sim.md: the dungeon simulator (npm run dungeon:sim). A fake player (test/dungeon/sim/) plays whole
 * runs of a stage on a real `DungeonRoom` — fake clock, seeded rng — for every cell of policy × weapon × WPM, and prints
 * one row per cell. A tool, not a test: no assertions, no network, no database, nothing written.
 *
 * Env (defaults in brackets): STAGE [woods-1], WEAPON [wand] (comma-separated), WPM [15,20,25,30,40,50,60]
 * (comma-separated), ACC [0.92] (chance a word is typed right), LEVEL [1], N [2000] runs per cell (QUICK=1: 200, a feel
 * check only), POLICY [basic,dodge,timed] (comma-separated; `basic` always shoots the nearest monster, `dodge` and `timed`
 * dodge and shoot sporeblooms first unless another monster is within 300 of their circle — sim/policies.ts), SEED [random, printed]. DETAIL=1 adds a second table:
 * where the HP went (mossling blows, stomps; docs/SPEC-pve-stage2.md §5: spores and charges), the spores and charges hit
 * / blocked / missed, and the failed runs' HP when the boss wave started. docs/SPEC-pve-stage3.md §5: a stage with no boss
 * (woods-3) singles out its last wave instead — the columns say `last` where a boss stage's say `boss` (sim/run.ts
 * `lastSegment`).
 *
 * docs/SPEC-pve-full-view.md §6: the fake player aims only at monsters whose centre is inside the camera's frame (the
 * ones a player sees on screen; one that just entered, still outside it, is not). Columns: `plate s` = the median over
 * every mossling that reached a circle of the seconds it had been inside the frame — its name plate on screen — before;
 * `summoned` = monsters summoned per run (docs/SPEC-pve-stump-summon.md; mean).
 *
 * TUNE (what-ifs, comma-separated `path=value`): a numeric path into MONSTERS (`stump.summon.everyMs=8000`,
 * `bloom.shot.cooldownMs=6000`, `stag.hp=1200`), `DUNGEON.<KEY>` (`DUNGEON.SPAWN_MIN_DIST=600`),
 * `W<n>.<kind>=k` (wave n keeps the first k spawns of that kind), `L<n>=ms` (wave n's limit), `T<n>.<i>=ms`
 * (docs/SPEC-pve-stage3.md §5: wave n's spawn i — from 0, in the wave's order — enters ms after the wave started; the
 * wave is then put back in time order, ties keeping their order, so a later key's i counts in that order — e.g.
 * `STAGE=woods-3 TUNE=T5.1=12000` = the second greathorn of woods-3's last wave at 12 s). Keys apply left to right.
 *
 * docs/SPEC-pve-stage2.md §5: `bloom covers` = the circles a sporebloom's range covered when it rooted, the mean over every
 * rooting of the cell's runs (`circlesInRange`; – when none rooted).
 *
 * Two more columns (docs/SPEC-pve-avoid.md §1.5): `overlap %` = of the samples (every 100 ms of play) with two or more
 * monsters out, the share where some pair's centres were less than half their radii's sum apart (pooled over the cell's
 * runs); `longest pair` = each run's longest stretch of one pair overlapping, median / max over the runs (seconds).
 * CAUSES=1 adds a third table: the overlapping pair-samples by cause (sim/run.ts `Overlap`), as shares.
 *
 * WPM is the wpm a player sees on the PvP results screen (sim/run.ts). Three measured columns check it: `shown wpm` =
 * `summarize().wpm` of the same typist typing 3000 PvP words (the standard list) back to back, with draws of its own
 * (should be WPM ± ~1); `run wpm` = the same formula on the run's own keys (median; lower: 4–5-letter names and short
 * waits for a target); `card wpm` = the dungeon result card's, the room's `dgEnd.wpm` (docs/SPEC-pve-card-wpm.md: the
 * same formula on the keys the room was sent; median over the runs that have one). `card wpm` and `run wpm` read the same
 * keys: more than 0.5 apart means the room saw other keys than the typist pressed.
 *
 * The room is the tsc-built one (packages/server/dist; `npm run dungeon:sim` builds it first): the same code as the
 * source, about three times faster than through tsx.
 *
 * The same SEED prints the same stdout (progress and timings go to stderr). Run i of every cell plays from the same seed
 * (SEED and i), so cells differ only by what the cell sets.
 */
import { DUNGEON_WEAPONS, MONSTERS, STAGES, type DungeonWeaponId, type StageId } from '@typewizard/shared';
import { wilson } from '@typewizard/analytics';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadWordLists } from '../src/words.js';
import { POLICIES, POLICY_IDS, type PolicyId } from './dungeon/sim/policies.js';
import { lastSegment, modelWpm, pvpWpm, simulate, type SimResult, type SimRoomClass } from './dungeon/sim/run.js';

const env = process.env;
const fail = (msg: string): never => {
  console.error(`dungeon:sim: ${msg}`);
  process.exit(1);
};
const listOf = (v: string | undefined, d: string) => (v || d).split(',').map((x) => x.trim()).filter(Boolean);

const STAGE_ID = (env.STAGE || 'woods-1') as StageId;
const stage = STAGES[STAGE_ID] ?? fail(`no stage "${STAGE_ID}" (${Object.keys(STAGES).join(', ')})`);
const WEAPONS_RUN = listOf(env.WEAPON, 'wand') as DungeonWeaponId[];
for (const w of WEAPONS_RUN) if (!DUNGEON_WEAPONS.includes(w)) fail(`no dungeon weapon "${w}" (${DUNGEON_WEAPONS.join(', ')})`);
const WPMS = listOf(env.WPM, '15,20,25,30,40,50,60').map(Number);
for (const v of WPMS) if (!(v > 0)) fail(`WPM must be positive numbers`);
const POLICY_RUN = listOf(env.POLICY, 'basic,dodge,timed') as PolicyId[];
for (const p of POLICY_RUN) if (!POLICY_IDS.includes(p)) fail(`no policy "${p}" (${POLICY_IDS.join(', ')})`);
const ACC = Number(env.ACC ?? 0.92);
if (!(ACC > 0 && ACC <= 1)) fail('ACC must be in (0, 1]');
const LEVEL = Number(env.LEVEL ?? 1);
if (!Number.isInteger(LEVEL) || LEVEL < 1) fail('LEVEL must be a whole number from 1');
const N = Number(env.N ?? (env.QUICK === '1' ? 200 : 2000));
if (!Number.isInteger(N) || N < 1) fail('N must be a whole number from 1');
const SEED = env.SEED !== undefined && env.SEED !== '' ? Number(env.SEED) >>> 0 : Date.now() % 1_000_000;
const DETAIL = env.DETAIL === '1';
const CAUSES = env.CAUSES === '1';

/** Run i's seed: the same in every cell. */
function runSeed(i: number): number {
  let h = Math.imul(SEED ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  return h >>> 0;
}

function gitDescribe(): string {
  try {
    return execFileSync('git', ['describe', '--tags', '--always', '--dirty'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

/** The q-quantile (nearest rank) of `xs`; NaN when empty. */
function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}
const clock = (ms: number) => (Number.isNaN(ms) ? '–' : `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`);
const num = (v: number, d = 0) => (Number.isNaN(v) ? '–' : v.toFixed(d));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function printTable(head: string[], rows: string[][]): void {
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c]!.length)));
  const line = (r: string[]) => '| ' + r.map((v, c) => v + ' '.repeat(widths[c]! - v.length)).join(' | ') + ' |';
  console.log(line(head));
  console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
  for (const r of rows) console.log(line(r));
}

interface Cell {
  policy: PolicyId;
  weapon: DungeonWeaponId;
  wpm: number;
  runs: SimResult[];
}

const built = new URL('../dist/dungeon/DungeonRoom.js', import.meta.url);
if (!existsSync(fileURLToPath(built))) fail('packages/server/dist is not built: run `npm run dungeon:sim` (it builds the server first)');
const Room = (await import(built.href)).DungeonRoom as SimRoomClass;

const words = loadWordLists().std;
// What-if overrides for tuning — TUNE='bloom.shot.cooldownMs=8000,stag.hp=2000,W4.mossling=8' (a wave keeps the first n spawns of a kind)
if (env.TUNE) {
  const { MONSTERS: MM, DUNGEON: DD } = await import('@typewizard/shared');
  for (const kv of env.TUNE.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = kv.split('=') as [string, string];
    const wm = /^W(\d)\.(\w+)$/.exec(k);
    if (wm) {
      const wave = (stage.waves as unknown as { spawns: { kind: string }[] }[])[Number(wm[1]) - 1]!;
      let left = Number(v);
      wave.spawns = wave.spawns.filter((sp) => sp.kind !== wm[2] || left-- > 0);
      continue;
    }
    const tm = /^T(\d)\.(\d+)$/.exec(k);
    if (tm) {
      const wave = (stage.waves as unknown as { spawns: { atMs: number }[] }[])[Number(tm[1]) - 1];
      const i = Number(tm[2]);
      if (!wave || !wave.spawns[i]) fail(`TUNE: no spawn ${i} in wave ${tm[1]}`);
      if (!(Number(v) >= 0)) fail(`TUNE: ${k} must be a time from 0`);
      // a copy of that spawn at its new time; the room reads a wave's spawns in time order
      const moved = wave!.spawns.map((sp, j) => (j === i ? { ...sp, atMs: Number(v) } : sp));
      wave!.spawns = moved.map((sp, j) => ({ sp, j })).sort((a, b) => a.sp.atMs - b.sp.atMs || a.j - b.j).map((e) => e.sp);
      continue;
    }
    const lm = /^L(\d)$/.exec(k);
    if (lm) {
      (stage.waves as unknown as { limitMs: number }[])[Number(lm[1]) - 1]!.limitMs = Number(v);
      continue;
    }
    const top = k.startsWith('DUNGEON.');
    const path = (top ? k.slice('DUNGEON.'.length) : k).split('.');
    let o: Record<string, unknown> = (top ? DD : MM) as unknown as Record<string, unknown>;
    for (const part of path.slice(0, -1)) {
      o = o[part] as Record<string, unknown>;
      if (!o || typeof o !== 'object') fail(`TUNE: no ${k}`);
    }
    if (!(path.at(-1)! in o) || typeof o[path.at(-1)!] !== 'number') fail(`TUNE: no number at ${k}`);
    o[path.at(-1)!] = Number(v);
  }
  console.error('TUNE', env.TUNE);
}
const t0 = Date.now();
const cells: Cell[] = [];
for (const policy of POLICY_RUN) {
  for (const weapon of WEAPONS_RUN) {
    for (const wpm of WPMS) {
      const c0 = Date.now();
      const runs: SimResult[] = [];
      for (let i = 0; i < N; i++) runs.push(simulate({ stage, weapon, level: LEVEL, wpm, acc: ACC, policy: POLICIES[policy], seed: runSeed(i), words, Room }));
      cells.push({ policy, weapon, wpm, runs });
      const ms = Date.now() - c0;
      console.error(`  ${policy} ${weapon} ${wpm} WPM: ${N} runs in ${(ms / 1000).toFixed(1)} s (${(ms / N).toFixed(1)} ms per run)`);
    }
  }
}

const segments = stage.waves.length;
// docs/SPEC-pve-stage3.md §5: the segment singled out — the boss wave, or with no boss the last wave
const seg = lastSegment(stage);
const segName = seg.boss ? 'boss' : 'last';
console.log(
  `TypeWizard dungeon sim — stage ${stage.id}, level ${LEVEL}, ACC ${ACC}, N ${N} runs per cell, SEED=${SEED}${env.TUNE ? `, TUNE ${env.TUNE}` : ''}, ${gitDescribe()}` +
    ` (clear % with its Wilson 95 % band; times and damage over cleared runs; "died in" = failed runs by segment 1–${segments}, ${seg.boss ? `segment ${seg.wave + 1} the boss` : `segment ${segments} the last, no boss`};` +
    ` shown wpm = the PvP results' wpm of this typist on PvP words, run wpm = the same formula on the runs' own keys, card wpm = the dungeon card's (dgEnd.wpm); the last two medians over all runs;` +
    ` overlap % = samples with some pair of monsters overlapping, of those with two or more out; longest pair = median / max over runs, s;` +
    ` bloom covers = circles within a sporebloom's range when it rooted, mean over all rootings;` +
    ` plate s = median seconds a mossling was inside the camera's frame (its name plate on screen) before it reached a circle; summoned = per run, mean)`,
);
printTable(
  ['policy', 'weapon', 'WPM', 'shown wpm', 'run wpm', 'card wpm', 'clear % [95%]', 'time med', 'time P90', 'dmg med', 'died in (segment: runs)', 'ults', 'teleports', 'shields', 'timeouts', 'overlap %', 'longest pair', 'bloom covers', 'plate s', 'summoned'],
  cells.map(({ policy, weapon, wpm, runs }) => {
    const won = runs.filter((r) => r.result === 'cleared');
    const failed = runs.filter((r) => r.result === 'failed');
    const iv = wilson(won.length, runs.length);
    const died = Array.from({ length: segments }, (_, s) => failed.filter((r) => r.wave === s).length);
    return [
      policy,
      weapon,
      String(wpm),
      num(pvpWpm(modelWpm(wpm, words), words, runSeed(1_000_000 + wpm)), 1),
      num(quantile(runs.flatMap((r) => (r.runWpm === null ? [] : [r.runWpm])), 0.5), 1),
      num(quantile(runs.flatMap((r) => (r.cardWpm === null ? [] : [r.cardWpm])), 0.5), 1),
      `${iv.p.toFixed(1)} [${iv.lo.toFixed(1)}–${iv.hi.toFixed(1)}]`,
      clock(quantile(won.map((r) => r.ms), 0.5)),
      clock(quantile(won.map((r) => r.ms), 0.9)),
      num(quantile(won.map((r) => r.dmgTaken), 0.5)),
      died.map((n, s) => `${s + 1}:${n}`).join(' '),
      num(mean(runs.map((r) => r.ults)), 1),
      num(mean(runs.map((r) => r.teleports)), 1),
      num(mean(runs.map((r) => r.shields)), 1),
      String(runs.length - won.length - failed.length),
      num((100 * runs.reduce((n, r) => n + r.overlap.overlapped, 0)) / Math.max(1, runs.reduce((n, r) => n + r.overlap.samples, 0)), 2),
      `${num(quantile(runs.map((r) => r.overlap.longestMs), 0.5) / 1000, 1)} / ${num(Math.max(...runs.map((r) => r.overlap.longestMs)) / 1000, 1)}`,
      num(runs.reduce((n, r) => n + r.rootCover, 0) / runs.reduce((n, r) => n + r.rootings, 0), 2),
      num(quantile(runs.flatMap((r) => r.plateMs), 0.5) / 1000, 1),
      num(mean(runs.map((r) => r.summoned)), 2),
    ];
  }),
);

if (DETAIL) {
  const boss = seg.wave;
  const which = seg.boss ? 'the boss segment' : `the last segment (${segments}; no boss)`;
  // docs/SPEC-pve-stage3.md §5: a greathorn before that segment (woods-3's third wave) — its charges get a column of their own
  const earlyCharge = stage.waves.slice(0, boss).some((wv) => wv.spawns.some((sp) => MONSTERS[sp.kind].charge));
  console.log(
    `\nwhere the HP went (mean HP lost per run, all runs): mossling blows / stomps (stumpback melee) / spores / charges, in segments 1–${boss} and in ${which}; ` +
      `spores and charges per run that hit / were blocked / missed (the wizard elsewhere); ` +
      `failed runs' HP when ${which} began (median, those that reached it); result-card accuracy (median, cleared runs)`,
  );
  printTable(
    [
      'policy',
      'weapon',
      'WPM',
      'waves: moss',
      'waves: stomp',
      'waves: spore',
      ...(earlyCharge ? ['waves: charge'] : []),
      `${segName}: moss`,
      `${segName}: stomp`,
      `${segName}: spore`,
      `${segName}: charge`,
      'spores hit/blocked/missed',
      'charges hit/blocked/missed',
      `failed: HP at ${segName}`,
      'accuracy',
    ],
    cells.map(({ policy, weapon, wpm, runs }) => {
      const sum = (f: (r: SimResult) => number) => num(mean(runs.map(f)));
      const won = runs.filter((r) => r.result === 'cleared');
      const failedAtBoss = runs.filter((r) => r.result !== 'cleared' && r.hpAtWave[boss]! >= 0);
      const waves = (f: (d: SimResult['dmgByWave'][number]) => number) => sum((r) => r.dmgByWave.slice(0, boss).reduce((a, d) => a + f(d), 0));
      const landed = (f: (r: SimResult) => SimResult['spores']) => (['hit', 'blocked', 'missed'] as const).map((k) => num(mean(runs.map((r) => f(r)[k])), 2)).join(' / ');
      return [
        policy,
        weapon,
        String(wpm),
        waves((d) => d.melee.mossling),
        waves((d) => d.melee.stump),
        waves((d) => d.shot),
        ...(earlyCharge ? [waves((d) => d.charge)] : []),
        sum((r) => r.dmgByWave[boss]!.melee.mossling),
        sum((r) => r.dmgByWave[boss]!.melee.stump),
        sum((r) => r.dmgByWave[boss]!.shot),
        sum((r) => r.dmgByWave[boss]!.charge),
        landed((r) => r.spores),
        landed((r) => r.charges),
        `${num(quantile(failedAtBoss.map((r) => r.hpAtWave[boss]!), 0.5))} (${failedAtBoss.length})`,
        `${num(100 * quantile(won.map((r) => 1 - r.misses / Math.max(1, r.submits)), 0.5), 1)}%`,
      ];
    }),
  );
}
if (CAUSES) {
  console.log(
    `\nwhy monsters overlapped (docs/SPEC-pve-avoid.md §0): the overlapping pair-samples by cause, as shares — both on their entry route and already ` +
      `nearer than rA + rB + MONSTER_SPACE when the later one entered / both on their entry route, far apart then / one or both re-routed / one or both standing`,
  );
  printTable(
    ['policy', 'weapon', 'WPM', 'pair-samples', 'entry, close', 'entry, met later', 're-routed', 'standing'],
    cells.map(({ policy, weapon, wpm, runs }) => {
      const sum = (k: keyof SimResult['overlap']['causes']) => runs.reduce((n, r) => n + r.overlap.causes[k], 0);
      const all = sum('entryClose') + sum('entryMet') + sum('rerouted') + sum('standing');
      const pct = (k: keyof SimResult['overlap']['causes']) => `${num((100 * sum(k)) / Math.max(1, all), 1)}%`;
      return [policy, weapon, String(wpm), String(all), pct('entryClose'), pct('entryMet'), pct('rerouted'), pct('standing')];
    }),
  );
}
console.error(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
