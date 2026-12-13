/**
 * Match tables shared by `npm run stats`, `npm run calibrate` (server/test) and the
 * report (v2.12.1: moved here from server/test/statsTable.ts, names unchanged):
 * grouping (humans, bots per profile) and the per-group summaries of MatchRecords.
 */
import { WEAPONS, WEAPON_IDS, quantile, type MatchRecord, type PlayerRecord, type WeaponId } from '@typewizard/shared';

export interface Row {
  m: MatchRecord;
  p: PlayerRecord;
}

export const groupOf = (p: PlayerRecord) => (p.human ? 'human' : `bot:${p.botProfile ?? '?'}`);

/** Player rows per group, humans first, then bots by profile. */
export function groupRows(matches: readonly MatchRecord[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const m of matches) {
    for (const p of m.players) {
      const g = groupOf(p);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push({ m, p });
    }
  }
  const order = [...groups.keys()].sort((a, b) => (a === 'human' ? -1 : b === 'human' ? 1 : a.localeCompare(b)));
  return new Map(order.map((g) => [g, groups.get(g)!]));
}

export const med = (a: number[]) => (a.length ? quantile([...a].sort((x, y) => x - y), 0.5) : NaN);
export const num = (v: number, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '–');
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const div = (n: number, d: number) => (d > 0 ? n / d : NaN);

export function printTable(head: string[], rows: string[][]): void {
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c]!.length)));
  const line = (r: string[]) => '| ' + r.map((v, c) => v.padEnd(widths[c]!)).join(' | ') + ' |';
  console.log(line(head));
  console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
  for (const r of rows) console.log(line(r));
}

/** Wins / games per weapon of one side's player rows. */
export interface WinCount {
  wins: number;
  games: number;
}

/** Humans vs bots: only matches with both; per side the win count by the side's weapon. */
export function mixedWinRates(matches: readonly MatchRecord[]): { matches: number; human: Record<WeaponId, WinCount>; bot: Record<WeaponId, WinCount> } {
  const mixed = matches.filter((m) => m.players.some((p) => p.human) && m.players.some((p) => !p.human));
  const side = (human: boolean) => {
    const rows = mixed.flatMap((m) => m.players.filter((p) => p.human === human));
    return Object.fromEntries(
      WEAPON_IDS.map((w) => {
        const r = rows.filter((p) => p.weapon === w);
        return [w, { wins: r.filter((p) => p.result === 'win').length, games: r.length }];
      }),
    ) as Record<WeaponId, WinCount>;
  };
  return { matches: mixed.length, human: side(true), bot: side(false) };
}

// ---------------------------------------------------------------- behaviour (v2.11.1)

/** The behaviour columns calibration compares against the human targets (spec v2.11.1 §3). */
export interface Behaviour {
  rows: number;
  /** Median of the rows' wpm. */
  wpm: number;
  /** v2.21.2: median of the rows' wpmIntra (rows summarized before v2.21.2 have none until db:rebuild). */
  wpmIntra: number;
  /** Median of the rows' wordMs.median. */
  wordMs: number;
  /** All successful submits / all submits. */
  accuracy: number;
  /** Median of the rows' reaction.median. */
  reaction: number;
  /** Pooled over all incoming shots. */
  dodgeRate: number;
  shieldRate: number;
  ignoreRate: number;
  /** All teleports / all minutes played. */
  tpPerMin: number;
  /** teleportsUnderFire / teleports. */
  underFire: number;
  /** Median of the rows' stayMs.median. */
  stayMs: number;
  /** stackLeave at1 / at2, rows facing a frost opponent only. */
  at1ToAt2: number;
  /** frozenByStacks per row facing a frost opponent. */
  frozenByStacks: number;
  /** v2.18.4: thawsDealt (shatter the ice) per row playing frost. */
  thawsDealt: number;
  /** v2.31: stunsDealt per row playing thunder; vineDealt and healed per row playing vine. */
  stunsDealt: number;
  vineDealt: number;
  healed: number;
  /** rageFullMs / durationMs, pooled. */
  rageFull: number;
  /** v2.20: ultimates that landed on an island nobody stood on when fired / all ultimates (ultsAtEmptyIsland / ults). */
  ultEmpty: number;
  /** v2.20: shields raised per row (per player per game). */
  shieldsPerGame: number;
  /**
   * v2.34.3: the same counts per minute of those rows' matches (a longer match has more of everything, so per game mixes in
   * the match length): frozenByStacks, thawsDealt, stunsDealt, vineDealt, healed, shieldsUsed. Not in BEHAVIOUR_COLUMNS
   * (calibrate keeps the per-game ones and their targets); the report's 像不像真人 scorecard reads these.
   */
  frozenPerMin: number;
  thawsPerMin: number;
  stunsPerMin: number;
  vinePerMin: number;
  healedPerMin: number;
  shieldsPerMin: number;
  /**
   * v2.35.0: ultEmpty split by whether the ultimate needs aim: `ultAimedEmpty` the empty-island share of the single-target ones
   * (wand, frost, thunder); `globalUltAtEnemy` the share of the fire / vine ones (they reach every island) typed at the enemy's
   * island (1 − their empty share; a duel's only other player is the enemy). Not in BEHAVIOUR_COLUMNS (calibrate keeps ultEmpty).
   */
  ultAimedEmpty: number;
  globalUltAtEnemy: number;
}

const facesFrost = ({ m, p }: Row) => m.players.some((o) => o.pid !== p.pid && o.weapon === 'frost');

/** v2.35.0: an ultimate that reaches every island (no aim needed): the fire staff's scorchAll, the vine staff's seedAll (v2.37 dropped seedAll; v2.39 brings it back). */
const globalUlt = (w: WeaponId) => !!(WEAPONS[w].ult.scorchAll || WEAPONS[w].ult.seedAll);

export function behaviourOf(rows: readonly Row[]): Behaviour {
  const ps = rows.map((r) => r.p);
  const incoming = sum(ps.map((p) => p.incoming));
  const pooled = (k: 'dodgeRate' | 'shieldRate' | 'ignoreRate') => div(sum(ps.map((p) => (p[k] ?? 0) * p.incoming)), incoming);
  const minutes = sum(rows.map((r) => r.m.durationMs)) / 60_000;
  const teleports = sum(ps.map((p) => p.teleports));
  const frost = rows.filter(facesFrost).map((r) => r.p);
  const frostRows = ps.filter((p) => p.weapon === 'frost');
  const thunderRows = ps.filter((p) => p.weapon === 'thunder');
  const vineRows = ps.filter((p) => p.weapon === 'vine');
  const minsOf = (rs: readonly Row[]) => sum(rs.map((r) => r.m.durationMs)) / 60_000;
  const perMin = (rs: readonly Row[], k: (p: PlayerRecord) => number) => div(sum(rs.map((r) => k(r.p))), minsOf(rs));
  const playing = (w: WeaponId) => rows.filter((r) => r.p.weapon === w);
  return {
    rows: rows.length,
    wpm: med(ps.flatMap((p) => (p.wpm === null ? [] : [p.wpm]))),
    wpmIntra: med(ps.flatMap((p) => (p.wpmIntra == null ? [] : [p.wpmIntra]))),
    wordMs: med(ps.flatMap((p) => (p.wordMs ? [p.wordMs.median] : []))),
    accuracy: div(sum(ps.map((p) => (p.accuracy ?? 0) * p.submits)), sum(ps.map((p) => p.submits))),
    reaction: med(ps.flatMap((p) => (p.reaction ? [p.reaction.median] : []))),
    dodgeRate: pooled('dodgeRate'),
    shieldRate: pooled('shieldRate'),
    ignoreRate: pooled('ignoreRate'),
    tpPerMin: div(teleports, minutes),
    underFire: div(sum(ps.map((p) => p.teleportsUnderFire)), teleports),
    stayMs: med(ps.flatMap((p) => (p.stayMs ? [p.stayMs.median] : []))),
    at1ToAt2: div(sum(frost.map((p) => p.stackLeave.at1)), sum(frost.map((p) => p.stackLeave.at2))),
    frozenByStacks: div(sum(frost.map((p) => p.frozenByStacks)), frost.length),
    thawsDealt: div(sum(frostRows.map((p) => p.thawsDealt ?? 0)), frostRows.length),
    stunsDealt: div(sum(thunderRows.map((p) => p.stunsDealt ?? 0)), thunderRows.length),
    vineDealt: div(sum(vineRows.map((p) => p.vineDealt ?? 0)), vineRows.length),
    healed: div(sum(vineRows.map((p) => p.healed ?? 0)), vineRows.length),
    rageFull: div(sum(rows.map((r) => r.p.rageFullMs)), sum(rows.map((r) => r.m.durationMs))),
    ultEmpty: div(sum(ps.map((p) => p.ultsAtEmptyIsland)), sum(ps.map((p) => p.ults))),
    shieldsPerGame: div(sum(ps.map((p) => p.shieldsUsed)), ps.length),
    frozenPerMin: perMin(rows.filter(facesFrost), (p) => p.frozenByStacks),
    thawsPerMin: perMin(playing('frost'), (p) => p.thawsDealt ?? 0),
    stunsPerMin: perMin(playing('thunder'), (p) => p.stunsDealt ?? 0),
    vinePerMin: perMin(playing('vine'), (p) => p.vineDealt ?? 0),
    healedPerMin: perMin(playing('vine'), (p) => p.healed ?? 0),
    shieldsPerMin: perMin(rows, (p) => p.shieldsUsed),
    ultAimedEmpty: div(sum(ps.filter((p) => !globalUlt(p.weapon)).map((p) => p.ultsAtEmptyIsland)), sum(ps.filter((p) => !globalUlt(p.weapon)).map((p) => p.ults))),
    globalUltAtEnemy: 1 - div(sum(ps.filter((p) => globalUlt(p.weapon)).map((p) => p.ultsAtEmptyIsland)), sum(ps.filter((p) => globalUlt(p.weapon)).map((p) => p.ults))),
  };
}

/**
 * v2.20: every group followed by one sub-group per weapon the rows played
 * (`human` → `human`, `human wand`, `human fire`, `human frost`).
 */
export function withWeaponGroups(groups: Map<string, Row[]>): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const [g, rows] of groups) {
    out.set(g, rows);
    for (const w of WEAPON_IDS) {
      const sub = rows.filter((r) => r.p.weapon === w);
      if (sub.length) out.set(`${g} ${w}`, sub);
    }
  }
  return out;
}

export const BEHAVIOUR_COLUMNS: { key: Exclude<keyof Behaviour, 'rows'>; head: string; digits: number }[] = [
  { key: 'wpm', head: 'wpm', digits: 1 },
  { key: 'wpmIntra', head: 'wpm intra', digits: 1 },
  { key: 'wordMs', head: 'wordMs', digits: 0 },
  { key: 'accuracy', head: 'accuracy', digits: 3 },
  { key: 'reaction', head: 'reaction', digits: 0 },
  { key: 'dodgeRate', head: 'dodge', digits: 3 },
  { key: 'shieldRate', head: 'shield', digits: 3 },
  { key: 'ignoreRate', head: 'ignore', digits: 3 },
  { key: 'tpPerMin', head: 'tp/min', digits: 2 },
  { key: 'underFire', head: 'tp under fire', digits: 3 },
  { key: 'stayMs', head: 'stay ms', digits: 0 },
  { key: 'at1ToAt2', head: 'at1/at2 (frost)', digits: 2 },
  { key: 'frozenByStacks', head: 'frozen/game (frost)', digits: 2 },
  { key: 'thawsDealt', head: 'thaws/game (frost)', digits: 2 },
  { key: 'stunsDealt', head: '僵直/game (thunder)', digits: 2 },
  { key: 'vineDealt', head: '藤 DoT/game (vine)', digits: 1 },
  { key: 'healed', head: '吸血/game (vine)', digits: 1 },
  { key: 'rageFull', head: 'rageFull/dur', digits: 3 },
  { key: 'ultEmpty', head: 'ult empty', digits: 3 },
  { key: 'shieldsPerGame', head: 'shields/game', digits: 2 },
];
