/**
 * How human each bot profile plays (spec v2.33.5). Every real duel since MIN_VERSION is replayed K times with the bot in the
 * real player's seat (that match's word list, the player's measured WPM and weapon); the opponent is the old live bot
 * (approximated) where it was a bot, else the same profile. A real player's replays form the bot's "shadow" of that player.
 *
 *  1. Metrics (body / decision / outcome, scripts/human2/likeness.mjs) pooled per player; z = (mean over the shadows − mean
 *     over the real players) / the spread between real players; a metric's score is 100 × exp(−z² / 2).
 *  2. Decision timing (決策時機): the real decisions' log-likelihood under the bot's own action frequencies per state, 0 = the overall
 *     shares, 100 = the real players' own (cross validated) table.
 *  3. Classifier: can a logistic regression on per-match metrics tell a real match from a replay (AUC, 0.5 = no)?
 *
 * Run with: MATCH_DB_FILE=<snapshot> npm run likeness -w @typewizard/server
 *   (env: PROFILES=human,human2 K=10 B=200 MIN_VERSION=2.31.0 MIN_MATCHES=5, PATCH / PATCH_FILE as in botcompare)
 *
 * v2.35.0: every replay runs on its own fixed random sequence (from the match id and k), the same for every profile and every run:
 * two profiles meet the same luck in each replay, so their difference is the profiles' and a rerun gives the same numbers. K 3 → 10.
 *
 * The B bootstrap samples (each refits the classifier 25 times: most of the time) are split over WORKERS worker threads (default
 * min(8, cores − 1); WORKERS=1: all in this thread). A worker is this file again: it replays the profile itself (the replays are
 * seeded, so it gets the same ones) and scores its share of the samples (drawn from the same sequence); the numbers are the same
 * as with one thread.
 */
import { TICK_MS, eventPid, parseWordListId, type BotProfileId, type MatchEvent, type MatchRecord, type WeaponId } from '@typewizard/shared';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { BOT_PROFILES, parseBotProfile, patchProfile } from '../src/Bot.js';
import { Room } from '../src/Room.js';
import { readEvents } from '../src/db/read.js';
import { loadWordLists, resolveWordList } from '../src/words.js';
// @ts-expect-error plain JS shared with the CLI scripts
import { METRICS, classifier, collect, decisionScore, pool } from '../../../scripts/human2/likeness.mjs';
import { behaviourOf, likenessFile, noGuide, noPhone, readLiveMatches, type Behaviour } from '@typewizard/analytics';

// PROFILES, else BOT_PROFILE (what the report's run button sets), else human and human2
const PROFILES = (process.env.PROFILES ?? process.env.BOT_PROFILE ?? 'human,human2').split(',').map((p) => parseBotProfile(p.trim()));
const K = Number(process.env.K ?? 10);
const MIN_MATCHES = Number(process.env.MIN_MATCHES ?? 5);
const verKey = (v: string) => v.split('.').map(Number).reduce((a, x) => a * 1000 + (x || 0), 0);
const MIN_VERSION = verKey(process.env.MIN_VERSION ?? '2.31.0');
const WORKERS = Math.max(1, Math.floor(Number(process.env.WORKERS ?? Math.min(8, availableParallelism() - 1))) || 1);
/** In a worker: the profile to replay and the bootstrap samples [from, to) to score. */
const JOB = isMainThread ? null : (workerData as { profile: BotProfileId; from: number; to: number });
const PATCH = process.env.PATCH_FILE ? readFileSync(process.env.PATCH_FILE, 'utf8') : process.env.PATCH;
if (PATCH) for (const [id, p] of Object.entries(JSON.parse(PATCH))) patchProfile(BOT_PROFILES[parseBotProfile(id)], p as object);
// The bot real players met in their bot duels (the live bot up to v2.33.3, `human`, exactly):
// the opponent in replays of those duels. It rides in the optimal slot.
patchProfile(BOT_PROFILES.optimal, { body: { ...BOT_PROFILES.human.body }, brain: { ...BOT_PROFILES.human.brain } });
if (!process.env.MATCH_DB_FILE) throw new Error('set MATCH_DB_FILE');

type C = ReturnType<typeof collect>;
interface Seat { player: string; pid: string; matchId: string; weapon: WeaponId; wpm: number; list: string; opp: { bot: boolean; weapon: WeaponId; wpm: number } }

// ---------------------------------------------------------------- the real side
const db = new DatabaseSync(process.env.MATCH_DB_FILE, { readOnly: true });
// docs/SPEC-mobile-playable.md §1.8: no match a phone-mode player was in (noPhone)
const matches = (db.prepare(`SELECT id, version, word_list, duration_ms FROM matches WHERE mode = 'duel' AND humans + bots = 2 AND duration_ms > 8000${noPhone(db, 'main', 'matches')}${noGuide(db, 'main', 'matches')}`).all() as { id: string; version: string; word_list: string; duration_ms: number }[]).filter((m) => verKey(m.version) >= MIN_VERSION);
const playersOf = db.prepare('SELECT pid, human, weapon, seat, wpm, bot_wpm, result, shots, hits, dmg_dealt, dodge_rate, keystrokes, coalesce(user_id, client_hash) player FROM match_players WHERE match_id = ? ORDER BY seat');
type Row = { pid: string; human: number; weapon: WeaponId; seat: number; wpm: number | null; bot_wpm: number | null; result: string; shots: number; hits: number; dmg_dealt: number; dodge_rate: number | null; keystrokes: number; player: string };
const real = new Map<string, C[]>();
const seats: Seat[] = [];
for (const m of matches) {
  const pl = playersOf.all(m.id) as Row[];
  if (pl.length !== 2) continue;
  // the old row shape: the stored pid column (rename / vine: the doer)
  const ev = readEvents(db, m.id).map((e) => ({ seq: e.seq, t: e.t, type: e.type, pid: eventPid(e), ...e }));
  for (const p of pl) {
    if (!p.human || p.wpm == null || p.keystrokes < 30) continue;
    const o = pl.find((q) => q.pid !== p.pid)!;
    const rec = { win: p.result === 'win', shots: p.shots, hits: p.hits, dmgDealt: p.dmg_dealt, dodgeRate: p.dodge_rate, durationMs: m.duration_ms };
    const c = collect({ id: m.id, pl, ev, rec }, p.pid);
    (real.get(p.player) ?? real.set(p.player, []).get(p.player)!).push(c);
    seats.push({ player: p.player, pid: p.pid, matchId: m.id, weapon: p.weapon, wpm: p.wpm, list: m.word_list, opp: { bot: !o.human, weapon: o.weapon, wpm: o.human ? (o.wpm ?? p.wpm) : (o.bot_wpm ?? o.wpm ?? p.wpm) } });
  }
}
// v2.35.0: the real records of these duels, for the report's 像不像真人 metrics (behaviourOf) next to the replays'
const liveById = new Map<string, MatchRecord>(
  [...readLiveMatches(db, 'main', { noGuide: true }), ...readLiveMatches(db, 'main', { privateOnly: true, noGuide: true })].map((m) => [(m as MatchRecord & { id: string }).id, m as MatchRecord]),
);
db.close();
const players = [...real.keys()].filter((p) => real.get(p)!.length >= MIN_MATCHES);
if (isMainThread) console.log(`真人：${matches.length} 場（v${process.env.MIN_VERSION ?? '2.31.0'} 以後），${players.length} 位玩家打了 ${MIN_MATCHES} 場以上（${players.map((p) => real.get(p)!.length).join('、')} 場）；每場重播 ${K} 次`);

// ---------------------------------------------------------------- the replays
const lists = loadWordLists();
const wordsFor = (id: string) => {
  const pick = parseWordListId(id);
  return (pick && pick.kind !== 'custom' ? resolveWordList(pick, lists) : null) ?? lists.std;
};
// v2.35.0: every replay's record and the bot's player in it (the bot in the real player's seat), per profile
const replayRows = new Map<BotProfileId, { m: MatchRecord; p: MatchRecord['players'][number] }[]>();
/** v2.35.0: a fixed random sequence per replay (mulberry32 seeded from the match id and k): Math.random during the replay only. */
function seeded(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// and the scoring itself (the classifier, the decision timing's folds) on a fixed sequence too, so a rerun repeats exactly
Math.random = seeded('likeness');
function replay(s: Seat, profile: BotProfileId, k: number): C {
  const real = Math.random;
  Math.random = seeded(`${s.matchId}:${s.pid}:${k}`);
  try {
    return replayOnce(s, profile, k);
  } finally {
    Math.random = real;
  }
}
function replayOnce(s: Seat, profile: BotProfileId, k: number): C {
  let now = 7_000_000 + k * 1_000_000;
  let rec: MatchRecord | null = null;
  let ev: MatchEvent[] = [];
  const room: Room = new Room(`lk-${s.matchId}-${k}`, 'duel', wordsFor(s.list), now, { botProfile: profile, rng: Math.random, onRecord: (r) => ((rec = r), (ev = [...room.events])) });
  // (rng: the replay's seeded Math.random; without it the island names come from crypto, different every run)
  const clamp = (w: number) => Math.max(15, Math.min(120, Math.round(w)));
  const a = room.addBot(clamp(s.wpm), s.weapon, now, true, 1, profile);
  room.addBot(clamp(s.opp.wpm), s.opp.weapon, now, true, 1, s.opp.bot ? 'optimal' : profile);
  while (!rec) {
    now += TICK_MS;
    room.tick(now);
  }
  room.close();
  const r = rec as MatchRecord;
  const me = r.players.find((p) => p.pid === a.id)!;
  (replayRows.get(profile) ?? replayRows.set(profile, []).get(profile)!).push({ m: r, p: me });
  const pl = r.players.map((p, i) => ({ pid: p.pid, human: 0, weapon: p.weapon, seat: i, wpm: p.wpm }));
  return collect({ id: `${s.matchId}-${k}`, pl, ev, rec: { win: me.result === 'win', shots: me.shots, hits: me.hits, dmgDealt: me.dmgDealt, dodgeRate: me.dodgeRate, durationMs: r.durationMs } }, a.id);
}

// ---------------------------------------------------------------- scores
const mean = (a: number[]) => { const v = a.filter(Number.isFinite); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN; };
const sdOf = (a: number[]) => { const v = a.filter(Number.isFinite); const m = mean(v); return Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, v.length - 1)); };
const fmt = (v: number) => (!Number.isFinite(v) ? '–' : Math.abs(v) < 1 ? v.toFixed(3) : Math.abs(v) < 20 ? v.toFixed(1) : String(Math.round(v)));
const MT = METRICS as { key: string; layer: string; label: string; of: (c: C) => number }[];
const B = Number(process.env.B ?? 200);

interface Scores {
  metric: Record<string, { v: number; z: number; score: number }>;
  layers: { body: number; decision: number; outcome: number };
  decision: ReturnType<typeof decisionScore>;
  auc: number;
  top: { name: string; w: number }[];
  /** The model's one number: the mean of 身體, 比例, 結果, 時機 (0–100) and 分辨 (AUC 0.5 → 100, 1 → 0). */
  total: number;
}
const totalOf = (layers: Scores['layers'], timing: number, auc: number) =>
  mean([layers.body, layers.decision, layers.outcome, Math.max(0, Math.min(100, timing)), Math.max(0, Math.min(100, 100 * (1 - (auc - 0.5) / 0.5)))]);

/** Every score from the real players' matches and the bot's replays of them (lists per player; replays per real match). */
function evaluate(realBy: Map<string, C[]>, shadowBy: Map<string, C[][]>, withTop: boolean): Scores {
  const realVals = Object.fromEntries(MT.map((mt) => [mt.key, players.map((p) => mt.of(pool(realBy.get(p)!)))]));
  const metric: Scores['metric'] = {};
  for (const mt of MT) {
    const r = realVals[mt.key]!;
    const b = players.map((p) => mt.of(pool(shadowBy.get(p)!.flat())));
    // spread between real players, floored at 5 % of the mean (two or three players can agree by chance)
    const sd = Math.max(sdOf(r), 0.05 * Math.abs(mean(r)) || 1e-9);
    const z = (mean(b) - mean(r)) / sd;
    metric[mt.key] = { v: mean(b), z, score: 100 * Math.exp((-z * z) / 2) };
  }
  const layerMean = (l: string) => mean(MT.filter((m) => m.layer === l).map((m) => metric[m.key]!.score));
  const layers = { body: layerMean('body'), decision: layerMean('decision'), outcome: layerMean('outcome') };
  const decision = decisionScore(
    players.flatMap((p) => realBy.get(p)!.flatMap((c) => c.decisions)),
    players.flatMap((p) => shadowBy.get(p)!.flat().flatMap((c) => c.decisions)),
  );
  const names = MT.map((m) => m.key).filter((k) => k !== 'win');
  const vec = (c: C) => names.map((k) => MT.find((m) => m.key === k)!.of(c));
  const rows = players.flatMap((p) => [...realBy.get(p)!.map((c) => ({ group: p, human: 1, x: vec(c) })), ...shadowBy.get(p)!.flat().map((c) => ({ group: p, human: 0, x: vec(c) }))]);
  const cl = classifier(rows, names);
  return { metric, layers, decision, auc: cl.auc, top: withTop ? cl.weights.slice(0, 5) : [], total: totalOf(layers, decision.score, cl.auc) };
}
const realVals = Object.fromEntries(MT.map((mt) => [mt.key, players.map((p) => mt.of(pool(real.get(p)!)))]));

// 95 % intervals: B bootstrap samples, resampling each real player's matches (with their replays) with replacement
type CI = [number, number];
const pct = (a: number[], q: number) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))]! : NaN; };
const results: Record<string, Scores & { ci: Record<'body' | 'decision' | 'outcome' | 'timing' | 'auc' | 'total', CI> }> = {};
/** The profile's replays of every real seat, per player. */
function shadowOf(profile: BotProfileId): Map<string, C[][]> {
  const shadow = new Map<string, C[][]>();
  for (const s of seats) {
    if (!players.includes(s.player)) continue;
    const reps: C[] = [];
    for (let k = 0; k < K; k++) reps.push(replay(s, profile, k));
    (shadow.get(s.player) ?? shadow.set(s.player, []).get(s.player)!).push(reps);
  }
  return shadow;
}
/** Bootstrap samples [from, to): each player's matches (with their replays) drawn with replacement, the draws from one fixed sequence. */
function bootstrap(shadow: Map<string, C[][]>, from: number, to: number): Scores[] {
  let seed = 20261105;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out: Scores[] = [];
  for (let b = 0; b < to; b++) {
    const rb = new Map<string, C[]>();
    const sb = new Map<string, C[][]>();
    for (const p of players) {
      const n = real.get(p)!.length;
      const idx = Array.from({ length: n }, () => Math.floor(rnd() * n));
      if (b < from) continue;
      rb.set(p, idx.map((i) => real.get(p)![i]!));
      sb.set(p, idx.map((i) => shadow.get(p)![i]!));
    }
    if (b >= from) out.push(evaluate(rb, sb, false));
  }
  return out;
}
/** The samples split over WORKERS threads (this one included when WORKERS = 1), in order. */
async function bootstrapAll(profile: BotProfileId, shadow: () => Map<string, C[][]>): Promise<Scores[]> {
  if (WORKERS <= 1 || B < 2) return bootstrap(shadow(), 0, B);
  const n = Math.min(WORKERS, B);
  const parts = await Promise.all(
    Array.from({ length: n }, (_, w) => {
      const from = Math.floor((w * B) / n);
      const to = Math.floor(((w + 1) * B) / n);
      return new Promise<Scores[]>((done, fail) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { profile, from, to } });
        worker.once('message', (m: Scores[]) => done(m));
        worker.once('error', fail);
        worker.once('exit', (code) => code !== 0 && fail(new Error(`likeness worker ${w} exited ${code}`)));
      });
    }),
  );
  return parts.flat();
}
if (JOB) {
  parentPort!.postMessage(bootstrap(shadowOf(JOB.profile), JOB.from, JOB.to));
  process.exit(0);
}
for (const profile of PROFILES) {
  const t0 = Date.now();
  // the workers start first (each replays the profile itself), this thread replays and scores the full sample meanwhile
  let shadow: Map<string, C[][]> | null = null;
  const bootP = bootstrapAll(profile, () => (shadow ??= shadowOf(profile)));
  shadow ??= shadowOf(profile);
  const full = evaluate(real, shadow, true);
  const boot = await bootP;
  const ci = (f: (x: Scores) => number): CI => [pct(boot.map(f), 0.025), pct(boot.map(f), 0.975)];
  results[profile] = {
    ...full,
    ci: { body: ci((x) => x.layers.body), decision: ci((x) => x.layers.decision), outcome: ci((x) => x.layers.outcome), timing: ci((x) => x.decision.score), auc: ci((x) => x.auc), total: ci((x) => x.total) },
  };
  console.error(`${profile}: ${[...shadow.values()].reduce((a, c) => a + c.flat().length, 0)} 場重播，bootstrap ${B} 次（${Math.min(WORKERS, Math.max(1, B))} 個執行緒），${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
}

const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)));
console.log(`\n${pad('指標', 30)}${pad('真人（玩家平均 / 範圍）', 26)}${PROFILES.map((p) => pad(`${p}（z、分）`, 22)).join('')}`);
for (const layer of ['body', 'decision', 'outcome']) {
  console.log(`— ${{ body: '身體', decision: '動作比例', outcome: '結果' }[layer]}`);
  for (const mt of (METRICS as { key: string; layer: string; label: string }[]).filter((m) => m.layer === layer)) {
    const r = realVals[mt.key]!.filter(Number.isFinite);
    const head = `${fmt(mean(r))}（${fmt(Math.min(...r))}–${fmt(Math.max(...r))}）`;
    console.log(pad(mt.label, 30) + pad(head, 26) + PROFILES.map((p) => { const x = results[p]!.metric[mt.key]!; return pad(`${fmt(x.v)}（${x.z >= 0 ? '+' : ''}${x.z.toFixed(1)}、${Math.round(x.score)}）`, 22); }).join(''));
  }
}
console.log('');
const withCi = (v: number, c: CI, d = 0) => `${d ? v.toFixed(d) : v < 0 ? '< 0' : Math.round(v)}（${d ? c[0].toFixed(d) : Math.round(c[0])}–${d ? c[1].toFixed(d) : Math.round(c[1])}）`;
console.log(pad('總分', 30) + ' '.repeat(26) + PROFILES.map((p) => pad(withCi(results[p]!.total, results[p]!.ci.total), 22)).join(''));
for (const layer of ['body', 'decision', 'outcome'] as const) {
  console.log(pad(`${{ body: '身體', decision: '動作比例', outcome: '結果' }[layer]}指標平均分`, 30) + ' '.repeat(26) + PROFILES.map((p) => pad(withCi(results[p]!.layers[layer], results[p]!.ci[layer]), 22)).join(''));
}
console.log(pad('決策時機（同狀態選一樣）', 30) + ' '.repeat(26) + PROFILES.map((p) => pad(withCi(results[p]!.decision.score, results[p]!.ci.timing), 22)).join(''));
console.log(pad('分辨器 AUC（0.5 = 分不出）', 30) + ' '.repeat(26) + PROFILES.map((p) => pad(withCi(results[p]!.auc, results[p]!.ci.auc, 2), 22)).join(''));
console.log(`（括號：95% 區間，bootstrap ${B} 次，每位真人的對局連同重播一起重抽）`);
// v2.35.0: the report's 像不像真人 metrics (analytics behaviourOf, the per-minute counts) of the real players' seats and of the
// replays (the bot at the player's WPM and weapon, so at the same speed); 中點 = (bot + real) / 2, the target of a half step
{
  const realRows = seats
    .filter((s) => players.includes(s.player))
    .flatMap((s) => {
      const m = liveById.get(s.matchId);
      const p = m?.players.find((q) => q.pid === s.pid);
      return m && p ? [{ m, p }] : [];
    });
  const KEYS: [keyof Behaviour, string][] = [
    ['wpm', '速度 (WPM)'], ['reaction', '被打後反應 (ms)'], ['dodgeRate', '閃避率'], ['shieldRate', '開盾率'], ['ignoreRate', '無視率'],
    ['tpPerMin', '每分鐘傳送'], ['underFire', '被打時傳送比例'], ['stayMs', '停在一座島 (ms)'], ['at1ToAt2', '冰霜 1 層→2 層'],
    ['frozenPerMin', '每分鐘被凍'], ['thawsPerMin', '每分鐘擊碎'], ['stunsPerMin', '每分鐘僵直'], ['rageFull', '怒氣滿的時間比例'],
    ['ultAimedEmpty', '要瞄準的大招落空率'], ['globalUltAtEnemy', '火杖／藤杖大招打敵人島'], ['shieldsPerMin', '每分鐘開盾'],
  ];
  const R = behaviourOf(realRows as never);
  const P = PROFILES.map((p) => behaviourOf((replayRows.get(p) ?? []) as never));
  console.log(`\n像不像真人的指標（報表的 behaviourOf；真人 ${realRows.length} 筆，重播 ${PROFILES.map((p) => replayRows.get(p)?.length ?? 0).join(' / ')} 筆）`);
  console.log(pad('指標', 24) + pad('真人', 12) + PROFILES.map((p) => pad(p, 12) + pad('中點', 12)).join(''));
  for (const [k, label] of KEYS) {
    console.log(pad(label, 24) + pad(fmt(R[k] as number), 12) + P.map((b) => pad(fmt(b[k] as number), 12) + pad(fmt(((b[k] as number) + (R[k] as number)) / 2), 12)).join(''));
  }
}
for (const p of PROFILES) console.log(`${p} 最容易露餡：${results[p]!.top.map((t) => `${(METRICS as { key: string; label: string }[]).find((m) => m.key === t.name)!.label}（${t.w > 0 ? '真人較高' : '機器人較高'}）`).join('、')}`);

// ---------------------------------------------------------------- saved for the report (機器人平衡 tab)
// LABEL names the profiles in the report (e.g. LABEL='human2 新模型' with a PATCH); default the profile id.
const file = likenessFile();
const runs = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]) : [];
const M = METRICS as { key: string; layer: string; label: string }[];
runs.push({
  at: new Date().toISOString(),
  version: JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version,
  minVersion: process.env.MIN_VERSION ?? '2.31.0',
  K,
  matches: matches.length,
  players: players.map((p) => real.get(p)!.length),
  metrics: M.map((m) => ({ key: m.key, layer: m.layer, label: m.label })),
  real: Object.fromEntries(M.map((m) => { const r = realVals[m.key]!.filter(Number.isFinite); return [m.key, { mean: mean(r), min: Math.min(...r), max: Math.max(...r) }]; })),
  profiles: PROFILES.map((p) => {
    const x = results[p]!;
    return {
      id: p,
      // SETUP (the report's set-up id; the run buttons set it) names a single-profile run; default the profile.
      setup: process.env.SETUP && PROFILES.length === 1 ? process.env.SETUP : p,
      label: (process.env.LABEL || process.env.SIM_NOTE) && PROFILES.length === 1 ? (process.env.LABEL || process.env.SIM_NOTE)! : p,
      layers: x.layers,
      decision: x.decision,
      auc: x.auc,
      total: x.total,
      ci: x.ci,
      bootstrap: B,
      top: x.top.map((t) => ({ key: t.name, label: M.find((m) => m.key === t.name)!.label, dir: t.w > 0 ? '真人較高' : '機器人較高' })),
      metrics: x.metric,
    };
  }),
});
writeFileSync(file, JSON.stringify(runs, null, 1));
console.log(`\n寫入 ${file}（第 ${runs.length} 筆）`);
