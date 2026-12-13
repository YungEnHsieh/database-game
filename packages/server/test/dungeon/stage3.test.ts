/**
 * docs/SPEC-pve-stage3.md 怎麼驗收 3 (server) and §5 (the sim on woods-3): random whole runs of woods-3 (the client's view,
 * nobody stuck) in which two greathorns are out and two charge lines stand at once; two greathorns marking the same circle
 * (each its own dgWindup and dgStrike, neither cancelling the other, each blow judged on its own under the shield's rules);
 * one winded while the other dashes; the entry lock and the reward (§6); a run with no boss ends as any other (§2); the sim
 * plays woods-3 to the end and names its last segment for the boss segment (§5). No rule of the room changed for the stage
 * (§3: every monster is judged on its own). Fake clock, seeded rng (a failure prints SEED). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUNGEON_REWARDS,
  MONSTERS,
  RAGE_MAX,
  SHIELD_BREAK_INVULN_MS,
  STAGES,
  TICK_MS,
  inRange,
  moveAt,
  moveEnd,
  spawnEdge,
  xpSplit,
  type DungeonS2C,
  type DungeonWeaponId,
  type Side,
  type SpawnDef,
  type StageDef,
} from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { discsFor, spawnPoint, type Pt } from '../../src/dungeon/geometry.js';
import { words } from '../support/duel.js';
import { SEED, seeded } from '../support/seed.js';
import { POLICIES, POLICY_IDS } from './sim/policies.js';
import { MAX_RUN_MS, lastSegment, simulate } from './sim/run.js';
import { checkGeometry, clientMirror, entryLog, onSpawnLine, run, simAct, steered, type Dg, type Run } from './support.js';
import { fakeClient, ofType, quickStage, runsHarness } from './entrance-support.js';

const S3 = STAGES['woods-3'];
const stag = MONSTERS.stag;
const charge = stag.charge!;
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** woods-3's ground as it is (no boss), one wave of these spawns. */
const only3 = (spawns: SpawnDef[]): StageDef => ({ ...S3, waves: [{ spawns, limitMs: 0 }] });
/** The charges of monster `id` wound up (dgWindup), and its blows that landed (dgStrike), from log index `from` on. */
const windupsOf = (r: Run, id: number, from = 0) => r.all('dgWindup', from).filter((w) => w.monsterId === id && w.attack === 'charge');
const strikesOf = (r: Run, id: number, from = 0) => r.all('dgStrike', from).filter((s) => s.monsterId === id);
/** The messages naming monster `id` from log index `from` on (dgTick left out), with their index. */
function about(r: Run, id: number, from = 0) {
  const out: { i: number; at: number; msg: DungeonS2C }[] = [];
  for (let i = from; i < r.log.length; i++) {
    const { at, msg } = r.log[i]!;
    const mine = msg.t === 'dgSpawn' ? msg.monster.id === id : msg.t === 'dgBolt' ? msg.bolt.monsterId === id : 'monsterId' in msg && msg.monsterId === id;
    if (mine) out.push({ i, at, msg });
  }
  return out;
}

/**
 * A steered draw that puts a monster of `radius` entering from `side` on the next tick where `ok` holds: the room draws its
 * spawn point first, uniformly over the qualifying part of the stage's spawn line (kept on the field), the wizard on his
 * circle and the monsters out now as bodies to keep clear of — the first of 1000 evenly spaced draws that does. (Call it
 * on the tick before the spawn, with the monsters out standing still.)
 */
function drawFor(r: Run, side: Side, radius: number, ok: (p: Pt) => boolean): number {
  const { field, circles } = r.room.stage;
  const ends = spawnEdge(circles, side, radius).map((q) => ({ x: Math.max(0, Math.min(field.w, q.x)), y: Math.max(0, Math.min(field.h, q.y)) })) as [Pt, Pt];
  const bodies = r.room.monsters.map((m) => ({ ...r.pos(m), r: m.def.radius }));
  for (let k = 0; k < 1000; k++) {
    const v = (k + 0.5) / 1000;
    const p = spawnPoint(() => v, ends, r.circle(), discsFor(circles, radius), bodies, radius);
    if (ok(p)) return v;
  }
  throw new Error('fixture: no such spawn point');
}

/**
 * Two greathorns from the bottom, the second `gap` ms after the first, both entering within their trigger of the bottom
 * circle I stand on (the first left of it, the second right of it): each telegraphs as it enters (docs/SPEC-pve-stage2.md
 * decision 16). Both are made tough; `heal` keeps me up. Returns the run (just after the second entered) and the two.
 */
function twoStags(seed: number, gap: number) {
  const st = steered(seed);
  const r = run({ seed, rng: st.rng, stage: only3([{ atMs: 0, kind: 'stag', side: 'bottom' }, { atMs: gap, kind: 'stag', side: 'bottom' }]), check: checkGeometry });
  const mirror = clientMirror(r);
  const home = r.circle();
  assert.equal(home.id, S3.start, 'fixture: I start on the bottom circle');
  const inTrigger = (p: Pt) => dist(p, home) < charge.trigger - 20;
  // (one draw for the spawn point; its name draws from the same rng after it)
  st.next.push(drawFor(r, 'bottom', stag.radius, (p) => inTrigger(p) && p.x < home.x - 150));
  r.play();
  r.spawned(1);
  const a = tough(r.room.monsters[0]!);
  r.until(() => (heal(r), mirror.check(r.clock.now), r.clock.now + TICK_MS >= r.room.playStartedAt + gap), gap + TICK_MS, 'the second is due');
  st.next.push(drawFor(r, 'bottom', stag.radius, (p) => inTrigger(p) && p.x > home.x + 150));
  r.spawned(2);
  mirror.check(r.clock.now);
  const b = tough(r.room.monsters[1]!);
  assert.deepEqual([a.kind, b.kind], ['stag', 'stag']);
  return { r, mirror, a, b, home };
}

test('stage 3 怎麼驗收 3: two greathorns marking the same circle — each its own dgWindup (dgMove, then the line), each its own dgStrike; neither cancels or moves the other; no shield: 250 per blow; a shield: the first blow breaks it, a second within its 0.5 s of invulnerability is blocked too (no rage), one after it hits', () => {
  // the second 50 ms after the first (its blow lands within the first's half second, either one first), or 1 s after
  const cases = [
    { gap: TICK_MS, shield: false },
    { gap: TICK_MS, shield: true },
    { gap: 1000, shield: true },
  ];
  for (const [n, c] of cases.entries()) {
    const { r, mirror, a, b, home } = twoStags(SEED + n, c.gap);
    const w = r.room.wizard;
    // (no shield: no healing while the blows land — the two may land a tick apart, and the second must find the HP the
    // first left: at the 35° camera, docs/SPEC-pve-view-35.md §1, the bottom line is farther off and the two dashes differ more)
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => ((c.shield ? heal(r) : undefined), mirror.check(r.clock.now), cond()), ms, what);
    // both telegraph at once, at the same circle, each with its own line
    assert.deepEqual([a.state, b.state], ['charge', 'charge'], 'fixture: each telegraphs as it enters');
    const [wa, wb] = [windupsOf(r, a.id), windupsOf(r, b.id)];
    assert.deepEqual([wa.length, wb.length], [1, 1], 'one dgWindup each');
    assert.deepEqual([wa[0]!.circleId, wb[0]!.circleId], [home.id, home.id], 'both mark my circle');
    assert.notDeepEqual(wa[0]!.line, wb[0]!.line, 'two lines');
    assert.deepEqual([a.windup?.landsAt, b.windup?.landsAt], [wa[0]!.landsAt, wb[0]!.landsAt], 'the first kept its wind-up when the second appeared');
    // the client holds both
    const st = r.room.state(r.clock.now);
    const held = st.monsters.filter((m) => m.windup?.attack === 'charge').map((m) => m.id);
    assert.deepEqual(held.sort((x, y) => x - y), [a.id, b.id], 'the client holds both lines');
    // the second's entry and telegraph sent nothing about the first
    const bFirst = r.log.findIndex((l) => l.msg.t === 'dgWindup' && l.msg.monsterId === b.id) - 1;
    assert.deepEqual(about(r, a.id, bFirst).map((x) => x.msg.t), [], 'nothing about the first since the second appeared');
    // the blows, in the order they land
    const first = wa[0]!.landsAt <= wb[0]!.landsAt ? a : b;
    const second = first === a ? b : a;
    const [l1, l2] = first === a ? [wa[0]!.landsAt, wb[0]!.landsAt] : [wb[0]!.landsAt, wa[0]!.landsAt];
    if (c.shield) {
      r.room.set(undefined, 0, r.clock.now);
      r.submit(home.name);
      assert(w.shieldUntil > l1, 'fixture: my shield is up when the first lands');
    }
    const from = r.log.length;
    until(() => strikesOf(r, a.id, from).length === 1 && strikesOf(r, b.id, from).length === 1, 4000, 'both blows land');
    assert.equal(r.all('dgStatus').filter((s) => s.cancelled).length, 0, 'nothing cancelled');
    const s1 = strikesOf(r, first.id, from)[0]!;
    const s2 = strikesOf(r, second.id, from)[0]!;
    assert.deepEqual([s1.attack, s1.circleId, s2.attack, s2.circleId], ['charge', home.id, 'charge', home.id]);
    const i1 = r.log.findIndex((l) => l.msg === s1);
    const i2 = r.log.findIndex((l) => l.msg === s2);
    assert.deepEqual([r.log[i1]!.ev, r.log[i2]!.ev], [l1, l2], 'each lands when its own wind-up said');
    assert(i1 < i2, 'in the order they land');
    if (!c.shield) {
      assert.deepEqual([s1.result, s1.dmg, s2.result, s2.dmg], ['hit', charge.dmg, 'hit', charge.dmg], '250 each');
      assert.equal(s2.hp, s1.hp - charge.dmg, 'two blows, two losses');
    } else {
      assert.deepEqual([s1.result, s1.dmg, s1.shieldUntil], ['blocked', 0, l1 + SHIELD_BREAK_INVULN_MS], 'the first breaks the shield');
      assert(w.shieldBroken);
      if (l2 < l1 + SHIELD_BREAK_INVULN_MS) {
        assert.equal(c.gap, TICK_MS, 'fixture: within the half second');
        assert.deepEqual([s2.result, s2.dmg, s2.rage], ['blocked', 0, s1.rage], 'the second blocked too, no rage for it');
      } else {
        assert.equal(c.gap, 1000, 'fixture: after the half second');
        assert.deepEqual([s2.result, s2.dmg, s2.hp], ['hit', charge.dmg, s1.hp - charge.dmg], 'the shield is gone: the second hits');
      }
    }
    // each dashes on and stands winded where its own line ends
    until(() => a.state === 'winded' && b.state === 'winded', 3000, 'both winded');
    assert.deepEqual([r.pos(a).x, r.pos(a).y], wa[0]!.line!.to);
    assert.deepEqual([r.pos(b).x, r.pos(b).y], wb[0]!.line!.to);
    // and goes on by itself: each telegraphs again right after its own winded stand
    until(() => windupsOf(r, a.id).length === 2 && windupsOf(r, b.id).length === 2, charge.windedMs + 1000, 'both telegraph again');
    for (const [m, wu] of [[a, wa[0]!], [b, wb[0]!]] as const) {
      const ws = r.all('dgStance').filter((s) => s.monsterId === m.id).at(-1)!;
      assert.equal(ws.stance.since, moveEnd({ at: wu.line!.dashAt, speed: charge.speed, path: [wu.line!.from, wu.line!.to] }));
      assert.equal(windupsOf(r, m.id)[1]!.line!.dashAt, ws.stance.until + charge.telegraphMs);
    }
  }
});

test('stage 3 怎麼驗收 3: one greathorn winded while the other dashes — the dash and its blow send nothing about the winded one, its stand runs out as it began, then it telegraphs on its own', () => {
  for (let n = 0; n < 2; n++) {
    // the first telegraphs at 0 (dash 2 s, winded from ~2.6 s to ~5.1 s); the second at 1.5 s (dash from 3.5 s)
    const { r, mirror, a, b, home } = twoStags(SEED + 10 + n, 1500);
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    until(() => a.state === 'winded', 4000, 'the first is winded');
    const aw = r.all('dgStance').filter((s) => s.monsterId === a.id).at(-1)!;
    const stance = { ...a.stance! };
    const bw = windupsOf(r, b.id)[0]!;
    const bEnd = moveEnd(b.move);
    assert(aw.stance.since < bw.line!.dashAt && bEnd < aw.stance.until, `fixture: the second dashes (${bw.line!.dashAt}–${bEnd}) while the first stands winded (${aw.stance.since}–${aw.stance.until})`);
    const from = r.log.length;
    until(() => b.state === 'winded', 3000, 'the second dashed');
    const sb = strikesOf(r, b.id, from);
    assert.deepEqual([sb.length, sb[0]!.result, sb[0]!.dmg, sb[0]!.circleId], [1, 'hit', charge.dmg, home.id], 'the second struck');
    assert.deepEqual(about(r, a.id, from).map((x) => x.msg.t), [], 'nothing about the winded one');
    assert.deepEqual([a.state, a.stance], ['winded', stance], 'still winded, the same stand');
    // the first goes on when its own stand is over: its next telegraph then
    until(() => windupsOf(r, a.id).length === 2, aw.stance.until - r.clock.now + TICK_MS, 'the first telegraphs again');
    assert.equal(windupsOf(r, a.id)[1]!.line!.dashAt, aw.stance.until + charge.telegraphMs, 'at the end of its own stand');
    assert.deepEqual(about(r, a.id, from).map((x) => x.msg.t), ['dgMove', 'dgWindup'], 'and nothing else');
  }
});

/** A random player: shots, ultimates (often), teleports now and then (as stage2.test.ts's). */
function randomPlay(r: Run, rng: () => number, next: { shot: number; hop: number }): void {
  const w = r.room.wizard;
  if (w.teleportTo !== null) return;
  if (r.clock.now >= next.hop) {
    next.hop = r.clock.now + 1500 + rng() * 5000;
    const others = r.room.circles.filter((c) => c.id !== w.circleId);
    return r.submit(others[Math.floor(rng() * others.length)]!.name);
  }
  if (r.clock.now < next.shot) return;
  next.shot = r.clock.now + 150 + rng() * 700;
  const ts = r.room.monsters.filter((m) => m.name);
  if (!ts.length) return;
  const t = ts[Math.floor(rng() * ts.length)]!;
  if (rng() < 0.25) {
    r.room.set(undefined, RAGE_MAX, r.clock.now);
    return r.submit(t.name.toUpperCase());
  }
  r.submit(t.name);
}

test('stage 3 怎麼驗收 3: whole runs of woods-3 (five staffs, a random player kept alive) — the client’s view equals the room’s, no monster 5 s neither walking, placed, held nor striking / rooted / uprooting / charging / winded, a rooted bloom always covers my circle; two greathorns out at once and two charge lines at once (random seeds)', () => {
  const RUNS = 60;
  const STUCK_MS = 5000;
  const weapons: DungeonWeaponId[] = ['wand', 'fire', 'frost', 'thunder', 'vine'];
  const shot = MONSTERS.bloom.shot!;
  let longest = 0;
  let twoOut = 0;
  let twoLines = 0;
  let twoLinesClient = 0;
  let runsTwoLines = 0;
  for (let i = 0; i < RUNS; i++) {
    const rng = seeded(SEED + 3000 + i);
    const weapon = weapons[i % weapons.length]!;
    const r = run({ seed: SEED + i, weapon, stage: S3 });
    const mirror = clientMirror(r);
    r.play();
    const next = { shot: r.clock.now + 300, hop: r.clock.now + 1500 + rng() * 5000 };
    const idle = new Map<number, number>();
    const fresh = new Set<number>();
    let lastWaveAt = 0;
    let lines = 0;
    while (!r.room.ended && r.room.phase === 'playing' && !(lastWaveAt && r.clock.now > lastWaveAt + 60_000)) {
      r.tick();
      heal(r);
      const now = r.clock.now;
      checkGeometry(r.room);
      mirror.check(now);
      if (!lastWaveAt && r.room.wave === S3.waves.length - 1) lastWaveAt = now;
      const w = r.room.wizard;
      const ms = r.room.monsters;
      if (ms.filter((m) => m.kind === 'stag').length >= 2) twoOut++;
      if (ms.filter((m) => m.windup?.attack === 'charge').length >= 2) (twoLines++, lines++);
      const st = r.room.state(now);
      if (st.monsters.filter((m) => m.windup?.attack === 'charge').length >= 2) twoLinesClient++;
      for (const m of ms) {
        // (four times the HP, as stage2.test.ts's random runs: the field stays full, the first greathorn lives on)
        if (!fresh.has(m.id)) (fresh.add(m.id), (m.hp = m.hpMax = m.def.hp * 4));
        if (m.state === 'rooted' && !m.windup) assert(inRange(r.pos(m), r.room.circles[w.circleId]!, shot.range), `SEED=${SEED} run ${i}: bloom ${m.id} rooted out of range`);
        const p = moveAt(m.move, now);
        const ok =
          (m.state === 'walk' && moveEnd(m.move) > now) ||
          m.state === 'held' ||
          m.state === 'windup' ||
          m.state === 'summon' ||
          m.state === 'rooted' ||
          m.state === 'uproot' ||
          m.state === 'charge' ||
          m.state === 'winded' ||
          (m.state !== 'walk' && !!m.place && Math.hypot(p.x - m.place.x, p.y - m.place.y) < 1e-6);
        if (ok) idle.delete(m.id);
        else {
          const since = idle.get(m.id) ?? now;
          idle.set(m.id, since);
          longest = Math.max(longest, now - since);
          assert(now - since < STUCK_MS, `SEED=${SEED} run ${i} (${weapon}): monster ${m.id} (${m.kind}, ${m.state}) stuck ${now - since} ms`);
        }
      }
      randomPlay(r, rng, next);
    }
    assert(lastWaveAt > 0, `SEED=${SEED} run ${i}: the last wave was reached`);
    if (lines) runsTwoLines++;
  }
  console.log(`# stage 3 whole runs: ${RUNS} runs; ticks with two greathorns out ${twoOut}, with two charge lines ${twoLines} (the client holding both ${twoLinesClient}), in ${runsTwoLines} runs; the longest stretch doing nothing: ${longest} ms`);
  assert(twoOut > 0, 'two greathorns were out at once');
  assert(twoLines > 0 && twoLinesClient === twoLines, 'two charge lines stood at once, the client holding both');
});

test('stage 3 §4 / §2: woods-3 — five waves on time from their sides (nothing cleared: each on its limit); the last wave is announced as any other; a player who types the nearest name (kept alive) clears all five, types the inscription and the run is cleared — no boss needed', () => {
  const total = S3.waves.reduce((n, w) => n + w.spawns.length, 0);
  {
    const r = run({ seed: SEED, stage: S3, check: checkGeometry });
    const entries = entryLog(r);
    r.play();
    while (!r.room.ended && entries.out.filter((e) => e.from === undefined).length < total) {
      r.tick();
      heal(r);
      entries.read();
    }
    const waves = r.log.filter((l) => l.msg.t === 'dgWave');
    assert.equal(waves.length, 5);
    const starts: number[] = [];
    let start = r.room.playStartedAt;
    for (const [k, l] of waves.entries()) {
      const msg = l.msg as Dg<'dgWave'>;
      assert.equal(msg.wave, k);
      assert(l.at >= start && l.at < start + TICK_MS, `wave ${k} on its limit`);
      // §2: the last wave's message is the others' (no next limit: 0)
      assert.deepEqual(Object.keys(msg).sort(), ['t', 'wave', 'waveEndsAt']);
      assert.equal(msg.waveEndsAt, k < 4 ? start + S3.waves[k]!.limitMs : 0);
      starts.push(start);
      start += S3.waves[k]!.limitMs;
    }
    const spawns = entries.out.filter((e) => e.from === undefined);
    assert.equal(spawns.length, total);
    let k = 0;
    for (const [wi, wv] of S3.waves.entries()) {
      for (const s of wv.spawns) {
        const e = spawns[k++]!;
        const due = starts[wi]! + s.atMs;
        assert(e.born >= due && e.born < due + TICK_MS, `wave ${wi} spawn at ${s.atMs} entered ${e.born - due} ms late`);
        assert.equal(e.kind, s.kind);
        assert(onSpawnLine(r, e, s.side, MONSTERS[e.kind].radius), `wave ${wi}: (${e.x}, ${e.y}) is not on the ${s.side} spawn line`);
      }
    }
    // §4, docs/SPEC-pve-view-35.md §3: the second greathorn 20 s after the first, from the bottom
    const stags = spawns.filter((e) => e.kind === 'stag').slice(1);
    assert.equal(stags[1]!.born - stags[0]!.born, 20_000);
  }
  for (let n = 0; n < 2; n++) {
    const r = run({ seed: SEED + 10 + n, stage: S3, weapon: n ? 'fire' : 'wand' });
    r.play();
    r.until(() => (heal(r), simAct(r), r.room.phase !== 'playing'), 15 * 60_000, 'every wave cleared');
    assert.equal(r.room.phase, 'inscription');
    assert.equal(r.all('dgWaveCleared').length, 5);
    r.until(() => (simAct(r), r.room.ended), 60_000, 'the inscription typed');
    assert.equal(r.room.result, 'cleared');
    assert.deepEqual(r.all('dgInscribe').map((x) => x.done), [1, 2, 3, 4, 5, 6, 7, 8]);
    const end = r.last('dgEnd')!;
    assert.deepEqual([end.result, end.wave], ['cleared', 4]);
  }
});

test('stage 3 §6: woods-3 is shut until woods-2 is cleared (woods-1 alone is not enough), then open; its reward — first clear 300 XP / 100 coins, a repeat 5 × 12 + 30 = 90 XP / 16 coins, a failure 12 per wave cleared and no coins', () => {
  assert.deepEqual(xpSplit(DUNGEON_REWARDS['woods-3'].repeatXp, S3.waves.length), { perWave: 12, clear: 30 });
  const h = runsHarness({ stages: { 'woods-1': quickStage(1), 'woods-2': quickStage(1, 'woods-2'), 'woods-3': quickStage(5, 'woods-3') } });
  const user = h.account();
  const c = fakeClient();
  const end = () => ofType(c.got, 'dgEnd').at(-1)!;
  assert.equal(h.runs.canEnter('woods-3', h.runs.cleared(user.userId)), false, 'shut at first');
  const r1 = h.enter(c, user);
  h.until(() => !r1.live, 120_000, 'woods-1 cleared', r1);
  assert.equal(h.runs.canEnter('woods-3', h.runs.cleared(user.userId)), false, 'shut with only woods-1 cleared');
  const r2 = h.enter(c, user, 'woods-2');
  h.until(() => !r2.live, 120_000, 'woods-2 cleared', r2);
  assert.equal(h.runs.canEnter('woods-3', h.runs.cleared(user.userId)), true, 'open once woods-2 is');
  // a failure first: three waves cleared, then the wizard stops typing
  const r3 = h.enter(c, user, 'woods-3');
  h.until(() => r3.room.wavesCleared === 3, 120_000, 'three waves cleared', r3);
  h.until(() => !r3.live, 900_000, 'the wizard falls');
  let a = end().award!;
  assert.equal(end().result, 'failed');
  assert.deepEqual(a.xp, { perWave: 12, waves: 36, clear: 0, firstClear: 0, total: 36 });
  assert.deepEqual([a.coins.total, a.firstClear], [0, false]);
  const r4 = h.enter(c, user, 'woods-3');
  h.until(() => !r4.live, 120_000, 'woods-3 cleared', r4);
  a = end().award!;
  assert.deepEqual([end().result, a.firstClear, a.xp.total, a.coins.total], ['cleared', true, 300, 100]);
  const r5 = h.enter(c, user, 'woods-3');
  h.until(() => !r5.live, 120_000, 'woods-3 cleared again', r5);
  a = end().award!;
  assert.deepEqual(a.xp, { perWave: 12, waves: 60, clear: 30, firstClear: 0, total: 90 });
  assert.deepEqual(a.coins, { clear: 16, firstClear: 0, total: 16 });
  assert.equal(h.row(r5.id)!.stage, 'woods-3');
  assert.equal(h.runs.canEnter('woods-3', h.runs.cleared(user.userId)), true, 'it stays open');
});

test('stage 3 §5: STAGE=woods-3 — each policy plays woods-3 to the end (cleared or failed, never stuck); the charges of both greathorns are counted; the sim’s boss segment is the last wave (no boss)', () => {
  assert.deepEqual(lastSegment(S3), { wave: 4, boss: false });
  assert.deepEqual(lastSegment(STAGES['woods-1']), { wave: 4, boss: true });
  assert.deepEqual(lastSegment(STAGES['woods-2']), { wave: 4, boss: true });
  for (const policy of POLICY_IDS) {
    let charges = 0;
    for (let i = 0; i < 4; i++) {
      const wpm = [30, 40, 50, 80][i % 4]!;
      const seed = SEED + i;
      const r = simulate({ stage: S3, weapon: 'wand', level: 1, wpm, acc: 0.92, policy: POLICIES[policy], seed, words, maxMs: MAX_RUN_MS });
      assert.notEqual(r.result, 'timeout', `${policy} run ${i} (${wpm} WPM, seed ${seed}) still going after ${MAX_RUN_MS} ms`);
      if (r.result === 'cleared') assert.equal(r.wave, S3.waves.length - 1, 'cleared in the last wave');
      const n = r.charges.hit + r.charges.blocked + r.charges.missed;
      charges += n;
      const chargeDmg = r.dmgByWave.reduce((k, d) => k + d.charge, 0);
      assert(chargeDmg <= r.charges.hit * charge.dmg && (r.charges.hit === 0 || chargeDmg > (r.charges.hit - 1) * charge.dmg), `${chargeDmg} HP lost to ${r.charges.hit} charges`);
      assert(r.dmgByWave.every((d) => d.melee.bloom === 0 && d.melee.stag === 0), 'no melee from the bloom or the greathorn');
    }
    assert(charges > 0, `${policy}: charges landed`);
  }
});
