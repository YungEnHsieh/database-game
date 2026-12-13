import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  DUNGEON,
  MONSTERS,
  RAGE_MAX,
  STAGES,
  chargeStrikeAt,
  circlesInRange,
  inRange,
  moveEnd,
  stanceAt,
  type DungeonS2C,
  type DungeonState,
  type DungeonWeaponId,
  type MonsterMove,
} from '@typewizard/shared';
import { FAKE_TICK_MS, FakeDungeonRoom } from '../../src/dungeon/fakeRoom.js';
import { DungeonModel } from '../../src/dungeon/model.js';

/**
 * docs/SPEC-pve-stage2.md (appendix, who does what — client 6, 7): the fake room's sporebloom and greathorn speak the two
 * tables of the appendix, message for message and in their order; the model rebuilds stances, the red line and the dash
 * from a `dgWelcome`. Every wait is on a condition (a message, a time the messages gave), never on a guessed duration.
 */

const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);
afterEach((t) => {
  if (!t.passed) console.log(`# ${t.name} failed — replay with SEED=${SEED} npm test`);
});

const DEF = STAGES['woods-2'];
const SHOT = MONSTERS.bloom.shot!;
const CHARGE = MONSTERS.stag.charge!;

/** mulberry32 */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Logged {
  at: number;
  m: DungeonS2C;
}

function room(weapon: DungeonWeaponId = 'wand', seed = SEED, firstWave = 0) {
  let now = 1_000_000;
  const log: Logged[] = [];
  let read = 0;
  const r = new FakeDungeonRoom(
    () => now,
    seeded(seed),
    (m) => log.push({ at: now, m }),
    undefined,
    firstWave,
  );
  const tick = () => {
    now += FAKE_TICK_MS;
    r.tick();
    // HP kept full: these tests look at the monsters, not at the wizard's death
    if (r.state?.phase === 'playing') r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
  };
  /** Ticks until `pred` holds on a new message (returned), at most `ms` of fake time. */
  const waitFor = (pred: (m: DungeonS2C, at: number) => boolean, ms: number, what: string): Logged => {
    for (let t = 0; t <= ms; t += FAKE_TICK_MS) {
      for (; read < log.length; read++) if (pred(log[read]!.m, log[read]!.at)) return log[read++]!;
      tick();
    }
    assert.fail(`SEED=${SEED}: ${what} never came`);
  };
  /** Ticks until the fake time is at least `t`. */
  const until = (t: number) => {
    while (now < t) tick();
  };
  const submit = (text: string) => r.receive({ t: 'submit', text, cts: 0 });
  r.receive({ t: 'dungeon', op: 'start', stage: 'woods-2', weapon });
  return { r, log, tick, waitFor, until, submit, now: () => now, st: () => r.state! };
}
type Room = ReturnType<typeof room>;

/** The messages about monster `id` logged from index `from` on (the wave's other monsters filtered out). */
const about = (g: Room, id: number, from = 0): Logged[] =>
  g.log.slice(from).filter(({ m }) => ('monsterId' in m && m.monsterId === id) || (m.t === 'dgSpawn' && m.monster.id === id) || (m.t === 'dgGone' && m.monsterId === id));
const kindOf = ({ m }: Logged): string =>
  m.t === 'dgWindup' || m.t === 'dgStrike' ? `${m.t}:${m.attack}` : m.t === 'dgStance' ? `dgStance:${m.stance.kind}` : m.t === 'dgMove' && m.move.charge ? 'dgMove:charge' : m.t;

const circle = (g: Room, id: number) => g.st().circles.find((c) => c.id === id)!;
const mine = (g: Room) => circle(g, g.st().wizard.circleId);
const monster = (g: Room, id: number) => g.st().monsters.find((m) => m.id === id);
const spawnOf = (g: Room, kind: 'bloom' | 'stag') =>
  g.waitFor((m) => m.t === 'dgSpawn' && m.monster.kind === kind, 60_000, `a ${kind}`).m as Extract<DungeonS2C, { t: 'dgSpawn' }>;

/** Full resonance, then `name` in CAPS: the frost staff's ultimate at that monster (it freezes it where it lands). */
function freezeUlt(g: Room, id: number) {
  g.r.receive({ t: 'dungeon', op: 'set', rage: RAGE_MAX });
  g.submit(monster(g, id)!.name.toUpperCase());
  const b = g.log.findLast(({ m }) => m.t === 'dgBolt');
  assert.ok(b && b.m.t === 'dgBolt' && b.m.bolt.monsterId === id && b.m.bolt.ult, `SEED=${SEED}: the ultimate left`);
  return b.m.bolt;
}

/** A monster made sturdy enough that a frost ultimate holds it without felling it (the controls are under test, not HP). */
function sturdy(g: Room, id: number) {
  const m = monster(g, id)!;
  m.hp = m.hpMax = 50_000;
}

test('stage 2 fake room: a sporebloom walks its way cut at its range, roots there (dgStance), marks my circle firstMs later and then every cooldownMs; the spore lands telegraphMs after (hit)', () => {
  const g = room();
  const sp = spawnOf(g, 'bloom');
  const id = sp.monster.id;
  const c = mine(g);
  const path = sp.monster.move.path;
  const [ex, ey] = path[path.length - 1]!;
  assert.ok(sp.monster.stance === undefined && sp.monster.windup === null, 'appendix: a dgSpawn carries no stance, no wind-up');
  if (path.length > 1) {
    assert.ok(inRange({ x: ex, y: ey }, c, SHOT.range), `SEED=${SEED}: its way ends in range`);
    assert.ok(Math.abs(Math.hypot(ex - c.x, ey - c.y) - SHOT.range) < 0.02, 'cut at its range (a hundredth inside)');
  }
  const rooted = g.waitFor((m) => m.t === 'dgStance' && m.monsterId === id, 60_000, 'its rooting');
  assert.ok(rooted.m.t === 'dgStance' && rooted.m.stance.kind === 'rooted' && rooted.m.stance.until === 0);
  assert.equal(rooted.m.stance.since, rooted.at);
  assert.ok(rooted.at >= moveEnd(sp.monster.move), 'rooted once its way is walked');
  const w1 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its first cast');
  assert.ok(w1.m.t === 'dgWindup' && w1.m.attack === 'shot' && w1.m.line === undefined);
  assert.equal(w1.m.circleId, g.st().wizard.circleId, 'it marks the circle I stand on');
  assert.equal(w1.m.landsAt, w1.at + SHOT.telegraphMs);
  assert.ok(w1.at >= rooted.at + SHOT.firstMs && w1.at < rooted.at + SHOT.firstMs + FAKE_TICK_MS, `decision 2: firstMs after rooting (${w1.at - rooted.at})`);
  const s1 = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 10_000, 'its spore');
  assert.ok(s1.m.t === 'dgStrike' && s1.m.attack === 'shot' && s1.m.circleId === w1.m.circleId);
  assert.ok(s1.at >= w1.m.landsAt && s1.at < w1.m.landsAt + FAKE_TICK_MS);
  assert.equal(s1.m.result, 'hit', `SEED=${SEED}: I stood there, no shield`);
  assert.equal(s1.m.dmg, SHOT.dmg);
  const w2 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its second cast');
  assert.ok(w2.at - w1.at >= SHOT.cooldownMs && w2.at - w1.at < SHOT.cooldownMs + FAKE_TICK_MS, `decision 1: cast to cast cooldownMs (${w2.at - w1.at})`);
  // it never moved after rooting
  assert.ok(!about(g, id, g.log.indexOf(rooted)).some(({ m }) => m.t === 'dgMove'), 'rooted: no dgMove');
});

test('stage 2 fake room: teleported away while a spore is marked — it lands where it was (missed); in range of the new circle the bloom stays put, out of range it uproots after that dgStrike, walks again (cut at range) and roots anew', () => {
  const seen = { stay: false, uproot: false };
  for (let k = 0; k < 40 && !(seen.stay && seen.uproot); k++) {
    const g = room('wand', SEED + k);
    const id = spawnOf(g, 'bloom').monster.id;
    const w1 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its cast');
    assert.ok(w1.m.t === 'dgWindup');
    const pos = monster(g, id)!;
    const near = circlesInRange(pos, DEF.circles, SHOT.range);
    // the branch this seed has not shown yet, if it can (a circle out of its range, or another one in it)
    const out = DEF.circles.map((_, i) => i).filter((i) => !near.includes(i));
    const inn = near.filter((i) => i !== g.st().wizard.circleId);
    const wantUproot = !seen.uproot && out.length > 0 ? true : !seen.stay && inn.length > 0 ? false : out.length > 0;
    const to = wantUproot ? out[0] : inn[0];
    if (to === undefined) continue;
    const from = g.log.length;
    g.submit(circle(g, to).name);
    g.waitFor((m) => m.t === 'dgAction' && m.kind === 'teleport', 2_000, 'the landing');
    const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 5_000, 'the spore');
    assert.ok(strike.m.t === 'dgStrike' && strike.m.result === 'missed' && strike.m.circleId === w1.m.circleId, `SEED=${SEED + k}: it lands on the circle it marked`);
    const before = about(g, id, from).filter((l) => l.at < strike.at || l === strike);
    assert.deepEqual(before.map(kindOf), ['dgStrike:shot'], `SEED=${SEED + k}: nothing about it at the landing`);
    if (!wantUproot) {
      seen.stay = true;
      const next = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 10_000, 'its next cast');
      assert.ok(next.m.t === 'dgWindup' && next.m.circleId === to, 'the next spore aims at my new circle');
      assert.deepEqual(about(g, id, from).map(kindOf), ['dgStrike:shot', 'dgWindup:shot'], `SEED=${SEED + k}: it never moved`);
      continue;
    }
    seen.uproot = true;
    const after = about(g, id, g.log.indexOf(strike) + 1);
    assert.ok(after[0] && after[0].at === strike.at && kindOf(after[0]) === 'dgStance:uprooting', `SEED=${SEED + k}: dgStance uprooting right after the dgStrike`);
    const up = after[0].m;
    assert.ok(up.t === 'dgStance' && up.stance.since === strike.at && up.stance.until === strike.at + SHOT.uprootMs);
    const walk = g.waitFor((m) => m.t === 'dgMove' && m.monsterId === id, 5_000, 'its walk');
    assert.ok(walk.m.t === 'dgMove' && walk.at >= up.stance.until && walk.at < up.stance.until + FAKE_TICK_MS, 'it walks once uprooted (no dgStance for the end)');
    const p = walk.m.move.path;
    assert.ok(inRange({ x: p[p.length - 1]![0], y: p[p.length - 1]![1] }, circle(g, to), SHOT.range), 'its way ends in range of my new circle');
    const re = g.waitFor((m) => m.t === 'dgStance' && m.monsterId === id, 60_000, 'its rooting again');
    assert.ok(re.m.t === 'dgStance' && re.m.stance.kind === 'rooted' && re.at >= moveEnd(walk.m.move));
    const w2 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 10_000, 'its cast from there');
    assert.ok(w2.m.t === 'dgWindup' && w2.m.circleId === to && w2.at >= re.at + SHOT.firstMs, 'firstMs again after rooting anew');
  }
  assert.ok(seen.stay && seen.uproot, `SEED=${SEED}: both landings shown (stay ${seen.stay}, uproot ${seen.uproot})`);
});

// docs/SPEC-pve-spore-flies.md changed the rule this test first wrote down (a control cancelled the spore being marked).
test('stage 2 fake room (docs/SPEC-pve-spore-flies.md): a control cancels no spore already cast — dgBoltResult, dgStatus with no cancelled, no dgMove; the spore lands at its landsAt (dgStrike); the next cast cooldownMs after the last cast, and not before the control ends', () => {
  const g = room('frost');
  const id = spawnOf(g, 'bloom').monster.id;
  const w1 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its cast');
  assert.ok(w1.m.t === 'dgWindup');
  sturdy(g, id);
  const from = g.log.length;
  const bolt = freezeUlt(g, id);
  assert.ok(bolt.arriveAt < w1.m.landsAt, 'the ultimate lands during the telegraph');
  const st = g.waitFor((m) => m.t === 'dgStatus' && m.monsterId === id, 5_000, 'the freeze');
  assert.ok(st.m.t === 'dgStatus' && st.m.cancelled === undefined && st.m.frozenUntil > st.at, `SEED=${SEED}: frozen, nothing cancelled`);
  const at = about(g, id, from).filter((l) => l.at === st.at);
  assert.deepEqual(at.map(kindOf), ['dgBoltResult', 'dgStatus'], `SEED=${SEED}: no dgMove (it stands rooted)`);
  assert.deepEqual(monster(g, id)!.windup, { attack: 'shot', circleId: w1.m.circleId, landsAt: w1.m.landsAt }, 'its spore is still in flight');
  const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 5_000, 'the spore');
  assert.ok(strike.m.t === 'dgStrike' && strike.m.attack === 'shot' && strike.m.circleId === w1.m.circleId && strike.m.result === 'hit' && strike.m.dmg === SHOT.dmg);
  assert.ok(strike.at >= w1.m.landsAt && strike.at < w1.m.landsAt + FAKE_TICK_MS, `SEED=${SEED}: at its landsAt (${strike.at - w1.m.landsAt} ms after)`);
  const next = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 20_000, 'its next cast');
  assert.ok(next.at >= w1.at + SHOT.cooldownMs && next.at < w1.at + SHOT.cooldownMs + FAKE_TICK_MS, `SEED=${SEED}: cooldownMs from the cast, not from the control (${next.at - w1.at})`);
  assert.ok(next.at >= st.m.frozenUntil);
  const between = about(g, id, from).filter((l) => l.at < next.at).map(kindOf);
  assert.deepEqual(between.filter((k) => k === 'dgStrike:shot').length, 1, 'the spore lands once');
  assert.ok(!between.includes('dgMove') && !between.includes('dgStance:uprooting'), 'still in range: it stays rooted');
  // a freeze that outlasts the cooldown: the next cast waits for its end
  g.until(next.at + SHOT.cooldownMs - 600);
  const f2 = g.log.length;
  freezeUlt(g, id);
  const st2 = g.waitFor((m) => m.t === 'dgStatus' && m.monsterId === id, 5_000, 'the second freeze');
  assert.ok(st2.m.t === 'dgStatus' && st2.m.cancelled === undefined);
  if (st2.at < next.at + SHOT.cooldownMs && st2.m.frozenUntil > next.at + SHOT.cooldownMs) {
    const late = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 20_000, 'the cast after the freeze');
    assert.ok(late.at >= st2.m.frozenUntil && late.at < st2.m.frozenUntil + FAKE_TICK_MS, `SEED=${SEED}: at the freeze's end`);
    assert.ok(!about(g, id, f2).some((l) => l.at < late.at && kindOf(l) === 'dgWindup:shot'));
  }
});

test('stage 2 fake room (docs/SPEC-pve-spore-flies.md): the bloom felled with its spore in flight — dgBoltResult, dgGone, and at its landsAt dgStrike shot with the felled bloom’s id (hit on the marked circle; missed once I left); the state carries the spore meanwhile; the model keeps it past dgGone and drops it at the dgStrike', () => {
  // Pinned next to the run's own seed: seeds where the wave's other monsters cross this spore's flight — 26 (another
  // spore still in flight when this one lands), 36 and 196 (another bloom's spore in flight at the cast or at the
  // fall), 100 (another monster's blow lands in the same tick, before the spore). This test once compared whole lists
  // and my HP as if the bloom were alone, and failed on about one seed in five.
  const runs = [SEED, 26, 36, 100, 196].flatMap((s) => [{ seed: s, away: false }, { seed: s + 1, away: true }]);
  for (const { seed, away } of runs) {
    const g = room('wand', seed);
    const model = new DungeonModel();
    let read = 0;
    const feed = () => {
      for (; read < g.log.length; read++) model.apply(g.log[read]!.m, g.log[read]!.at);
    };
    const id = spawnOf(g, 'bloom').monster.id;
    // The wave has other blooms (and biters): on about one seed in five another spore is in flight or another blow lands
    // in the same tick. Everything below is about THIS bloom's spore — the others are filtered out, not assumed away.
    const shots = (m: DungeonModel, t: number) => m.shotsAt(t).filter((s) => s.id === id);
    const carried = () => (g.st().spores ?? []).filter((s) => s.monsterId === id);
    const w1 = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its cast');
    assert.ok(w1.m.t === 'dgWindup' && w1.m.from);
    const home = w1.m.circleId;
    feed();
    assert.deepEqual(shots(model, g.now()), [{ id, from: w1.m.from, circleId: home, landsAt: w1.m.landsAt }]);
    const from = g.log.length;
    monster(g, id)!.hp = 1;
    g.submit(monster(g, id)!.name);
    const gone = g.waitFor((m) => m.t === 'dgGone' && m.monsterId === id, 3_000, 'its fall');
    assert.ok(gone.at < w1.m.landsAt, `SEED=${SEED}: fixture — felled with its spore in flight`);
    assert.equal(monster(g, id), undefined);
    assert.equal(g.st().phase, 'playing', 'fixture: the wave has other monsters');
    assert.deepEqual(carried(), [{ monsterId: id, circleId: home, landsAt: w1.m.landsAt, from: w1.m.from }], 'the state carries the spore whose bloom has left');
    feed();
    assert.equal(model.monsters.has(id), false);
    assert.deepEqual(shots(model, g.now()), [{ id, from: w1.m.from, circleId: home, landsAt: w1.m.landsAt }], 'the model keeps the spore past its bloom’s dgGone');
    // a client taken back to the run now draws it too
    const back = new DungeonModel();
    back.apply({ t: 'dgWelcome', state: structuredClone(g.st()) }, g.now());
    assert.deepEqual(shots(back, g.now()), [{ id, from: w1.m.from, circleId: home, landsAt: w1.m.landsAt }]);
    if (away) {
      g.submit(g.st().circles.find((c) => c.id !== home)!.name);
      const landed = g.waitFor((m) => m.t === 'dgAction' && m.kind === 'teleport', 2_000, 'the landing');
      assert.ok(landed.at < w1.m.landsAt, `SEED=${SEED}: fixture — I left before it lands`);
    }
    const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 5_000, 'the spore');
    assert.ok(strike.m.t === 'dgStrike');
    // my HP right before it landed: full at the start of every tick (the harness), less the other monsters' blows that
    // landed earlier in the same tick
    const earlier = g.log.slice(0, g.log.indexOf(strike)).filter((l) => l.at === strike.at && l.m.t === 'dgStrike');
    const hp = earlier.reduce((h, l) => h - (l.m.t === 'dgStrike' ? l.m.dmg : 0), g.st().wizard.hpMax);
    assert.ok(strike.at >= w1.m.landsAt && strike.at < w1.m.landsAt + FAKE_TICK_MS, `SEED=${SEED}: at its landsAt`);
    assert.deepEqual(
      [strike.m.attack, strike.m.circleId, strike.m.result, strike.m.dmg, strike.m.hp],
      away ? ['shot', home, 'missed', 0, hp] : ['shot', home, 'hit', SHOT.dmg, hp - SHOT.dmg],
    );
    // the server's order (spore-flies.test.ts): the bolt's result, dgGone, later the dgStrike — nothing else names the bloom
    assert.deepEqual(about(g, id, from).map(kindOf).filter((k) => k !== 'dgBolt' && k !== 'dgRename'), ['dgBoltResult', 'dgGone', 'dgStrike:shot']);
    assert.deepEqual(carried(), [], 'landed: the state carries it no more');
    assert.ok(g.st().spores === undefined || g.st().spores!.length > 0, 'no spore left: no field (never an empty list)');
    assert.equal(shots(model, g.now() - FAKE_TICK_MS).length, strike.at - FAKE_TICK_MS < w1.m.landsAt ? 1 : 0);
    feed();
    assert.equal(model.spores.has(id), false, 'the dgStrike removes it');
    const fx = model.drainFx().filter((f) => f.kind === 'strike' && f.msg.monsterId === id);
    assert.equal(fx.length, 1, 'the scene is told of the landing');
    g.until(g.now() + SHOT.cooldownMs);
    assert.equal(g.log.filter(({ m }) => m.t === 'dgStrike' && m.monsterId === id).length, 1, 'it lands once');
  }
});

test('stage 2 fake room: the greathorn walks its way cut at its trigger, then telegraphs — dgMove (the dash: charge, from dashAt) then dgWindup charge with its line; it passes the circle at chargeStrikeAt (dgStrike), stands winded from the dash’s end (dgStance), then telegraphs or walks again', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const sp = spawnOf(g, 'stag');
  const id = sp.monster.id;
  const c = mine(g);
  const path = sp.monster.move.path;
  if (path.length > 1) assert.ok(inRange({ x: path[path.length - 1]![0], y: path[path.length - 1]![1] }, c, CHARGE.trigger), `SEED=${SEED}: cut at its trigger`);
  const dash = g.waitFor((m) => m.t === 'dgMove' && m.monsterId === id && !!m.move.charge, 60_000, 'its telegraph');
  const ms = about(g, id).filter((l) => l.at === dash.at);
  const i = ms.indexOf(dash);
  assert.equal(kindOf(ms[i + 1]!), 'dgWindup:charge', `SEED=${SEED}: the dash's way, then its dgWindup`);
  const wu = ms[i + 1]!.m;
  assert.ok(dash.m.t === 'dgMove' && wu.t === 'dgWindup' && wu.line);
  const move = dash.m.move;
  const line = wu.line;
  assert.equal(line.dashAt, dash.at + CHARGE.telegraphMs);
  assert.deepEqual([move.at, move.speed, move.path], [line.dashAt, CHARGE.speed, [line.from, line.to]], 'decision 6: the dash is the line from dashAt at charge.speed');
  assert.equal(wu.circleId, c.id);
  const from = { x: line.from[0], y: line.from[1] };
  assert.ok(inRange(from, c, CHARGE.trigger), 'it telegraphs within its trigger');
  const len = Math.hypot(line.to[0] - line.from[0], line.to[1] - line.from[1]);
  const d0 = Math.hypot(c.x - from.x, c.y - from.y);
  assert.ok(len <= CHARGE.length + 1e-6 && len >= d0 + DUNGEON.CIRCLE_R + MONSTERS.stag.radius - 1e-6, `SEED=${SEED}: through the circle and past it (${len})`);
  const ux = (line.to[0] - from.x) / len;
  const uy = (line.to[1] - from.y) / len;
  assert.ok(Math.abs((c.x - from.x) * uy - (c.y - from.y) * ux) < 1e-6, 'the line goes through its centre');
  assert.equal(wu.landsAt, chargeStrikeAt(from, c, line.dashAt, CHARGE.speed));
  const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 10_000, 'the dash through the circle');
  assert.ok(strike.m.t === 'dgStrike' && strike.m.attack === 'charge' && strike.m.result === 'hit' && strike.m.dmg === CHARGE.dmg, `SEED=${SEED}`);
  assert.ok(strike.at >= wu.landsAt && strike.at < wu.landsAt + FAKE_TICK_MS);
  assert.ok(!about(g, id).some((l) => l.at > dash.at && l.at < strike.at), 'nothing at dashAt (the way was sent with the telegraph)');
  const winded = g.waitFor((m) => m.t === 'dgStance' && m.monsterId === id, 5_000, 'its winding');
  assert.ok(winded.m.t === 'dgStance' && winded.m.stance.kind === 'winded');
  assert.equal(winded.m.stance.since, moveEnd(move), 'winded from the dash’s end');
  assert.equal(winded.m.stance.until, moveEnd(move) + CHARGE.windedMs);
  const next = g.waitFor((m) => (m.t === 'dgMove' || m.t === 'dgWindup' || m.t === 'dgStance') && m.monsterId === id, 20_000, 'what it does next');
  assert.ok(next.m.t === 'dgMove' && next.at >= winded.m.stance.until && next.at < winded.m.stance.until + FAKE_TICK_MS, `SEED=${SEED}: it moves once winded is over, no dgStance for the end`);
});

test('stage 2 fake room: teleported once the line is drawn — no message about the greathorn at the landing, it dashes the same line and misses', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const id = spawnOf(g, 'stag').monster.id;
  const wu = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its telegraph');
  assert.ok(wu.m.t === 'dgWindup' && wu.m.line);
  const other = DEF.circles.findIndex((_, i) => i !== wu.m.circleId);
  const from = g.log.length;
  g.submit(circle(g, other).name);
  const land = g.waitFor((m) => m.t === 'dgAction' && m.kind === 'teleport', 2_000, 'the landing');
  assert.ok(land.at < wu.m.line.dashAt, 'landed before the dash');
  const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 10_000, 'the dash');
  assert.ok(strike.m.t === 'dgStrike' && strike.m.result === 'missed' && strike.m.circleId === wu.m.circleId, `SEED=${SEED}`);
  assert.deepEqual(about(g, id, from).filter((l) => l.at <= strike.at).map(kindOf), ['dgStrike:charge'], 'the line does not change');
});

test('stage 2 fake room: a control during the telegraph cancels the charge — dgBoltResult, dgStatus cancelled charge, a one-point dgMove where it stands; no dgStrike; once free it telegraphs again (no cooldown)', () => {
  const g = room('frost', SEED, DEF.bossWave);
  const id = spawnOf(g, 'stag').monster.id;
  const wu = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its telegraph');
  assert.ok(wu.m.t === 'dgWindup' && wu.m.line);
  const from = g.log.length;
  const bolt = freezeUlt(g, id);
  assert.ok(bolt.arriveAt < wu.m.line.dashAt, 'the ultimate lands during the telegraph');
  const st = g.waitFor((m) => m.t === 'dgStatus' && m.monsterId === id, 5_000, 'the freeze');
  assert.ok(st.m.t === 'dgStatus' && st.m.cancelled === 'charge');
  const at = about(g, id, from).filter((l) => l.at === st.at);
  assert.deepEqual(at.map(kindOf), ['dgBoltResult', 'dgStatus', 'dgMove'], `SEED=${SEED}`);
  const stop = at[2]!.m;
  assert.ok(stop.t === 'dgMove' && !stop.move.charge && stop.move.path.length === 1);
  assert.deepEqual(stop.move.path[0], wu.m.line.from, 'it stands where it telegraphed');
  const again = g.waitFor((m, t) => m.t === 'dgMove' && m.monsterId === id && t > st.at, 10_000, 'its next move');
  assert.ok(again.m.t === 'dgMove' && again.m.move.charge, 'still within its trigger: it telegraphs again');
  assert.ok(again.at >= st.m.frozenUntil && again.at < st.m.frozenUntil + FAKE_TICK_MS, 'decision 12: as soon as the freeze is over');
  assert.ok(!about(g, id, from).some((l) => l.at < again.at && l.m.t === 'dgStrike'), 'the cancelled charge never lands');
});

test('stage 2 fake room: a control during the dash cancels nothing — dgStatus with no cancelled, no dgMove; it still passes the circle (dgStrike), stands winded at the end, and moves again once both are over', () => {
  const g = room('frost', SEED, DEF.bossWave);
  const id = spawnOf(g, 'stag').monster.id;
  const wu = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its telegraph');
  assert.ok(wu.m.t === 'dgWindup' && wu.m.line);
  const line = wu.m.line;
  const dash: MonsterMove = { at: line.dashAt, speed: CHARGE.speed, path: [line.from, line.to], charge: true };
  // launched so that the ultimate lands just after the dash starts (its flight fixed at launch: the match's formula)
  const flight = (d: number) => Math.round(500 + d / 1.2);
  const c = mine(g);
  const d = Math.hypot(line.from[0] - c.x, line.from[1] - c.y);
  g.until(line.dashAt + 2 * FAKE_TICK_MS - flight(d));
  const from = g.log.length;
  const bolt = freezeUlt(g, id);
  assert.ok(bolt.arriveAt >= line.dashAt && bolt.arriveAt < moveEnd(dash), `SEED=${SEED}: it lands mid-dash (${bolt.arriveAt - line.dashAt})`);
  const st = g.waitFor((m) => m.t === 'dgStatus' && m.monsterId === id, 5_000, 'the freeze');
  assert.ok(st.m.t === 'dgStatus' && st.m.cancelled === undefined && st.m.frozenUntil > st.at);
  assert.deepEqual(about(g, id, from).filter((l) => l.at === st.at).map(kindOf).filter((k) => k !== 'dgStrike:charge'), ['dgBoltResult', 'dgStatus'], 'no dgMove: the dash runs on');
  const winded = g.waitFor((m) => m.t === 'dgStance' && m.monsterId === id, 5_000, 'its winding');
  assert.ok(winded.m.t === 'dgStance' && winded.m.stance.since === moveEnd(dash), 'the dash ran to its end');
  assert.ok(about(g, id, from).some(({ m }) => m.t === 'dgStrike') || g.log.some(({ m }) => m.t === 'dgStrike' && m.monsterId === id), 'it passed the circle (dgStrike)');
  const next = g.waitFor((m) => (m.t === 'dgMove' || m.t === 'dgWindup') && m.monsterId === id, 20_000, 'its next move');
  assert.ok(next.at >= Math.max(winded.m.stance.until, st.m.frozenUntil), `SEED=${SEED}: decision 11: winded and free both`);
});

test('stage 2 fake room: a whole run with teleports and shots — every sporebloom and greathorn keeps the tables’ order (spawn in range, cast only rooted, cast to cast, the dash before its wind-up, winded from its end)', () => {
  const g = room('wand');
  const rng = seeded(SEED ^ 0x5eed);
  const stance = new Map<number, { kind: string; since: number }>();
  const lastCast = new Map<number, number>();
  const lastCancel = new Map<number, number>();
  const charge = new Map<number, MonsterMove>();
  const kinds = new Map<number, string>();
  let read = 0;
  let next = 0;
  let saw = { inRangeSpawn: false, winded: 0, casts: 0 };
  for (let i = 0; i < 12_000 && g.st().phase !== 'inscription'; i++) {
    g.tick();
    const st = g.st();
    if (st.phase === 'playing' && g.now() >= next) {
      next = g.now() + 300 + rng() * 900;
      // (a sporebloom is shot only once it has cast, a greathorn once it has dashed: they enter further out since
      // docs/SPEC-pve-vision.md §3 and the greathorn has 1000 HP — random shots felled them first for some seeds)
      const live = st.monsters.filter((m) => m.name && (m.kind !== 'bloom' || lastCast.has(m.id)) && (m.kind !== 'stag' || charge.has(m.id)));
      if (rng() < 0.15) {
        const c = st.circles.filter((x) => x.id !== st.wizard.circleId)[Math.floor(rng() * (st.circles.length - 1))]!;
        g.submit(c.name);
      } else if (live.length) g.submit(live[Math.floor(rng() * live.length)]!.name);
    }
    for (; read < g.log.length; read++) {
      const { m, at } = g.log[read]!;
      if (m.t === 'dgSpawn') {
        kinds.set(m.monster.id, m.monster.kind);
        if ((m.monster.kind === 'bloom' || m.monster.kind === 'stag') && m.monster.move.path.length === 1) {
          // decision 16: entering in range — rooted (or the telegraph) right after, at the same moment
          const nxt = g.log.slice(read + 1).find((l) => 'monsterId' in l.m && l.m.monsterId === m.monster.id);
          assert.ok(nxt && nxt.at === at, `SEED=${SEED}: something follows an in-range spawn at once`);
          assert.equal(kindOf(nxt), m.monster.kind === 'bloom' ? 'dgStance:rooted' : 'dgMove:charge');
          saw.inRangeSpawn = true;
        }
      }
      if (!('monsterId' in m) || m.monsterId === null) continue;
      const id = m.monsterId;
      const kind = kinds.get(id);
      if (m.t === 'dgStance') {
        stance.set(id, { kind: m.stance.kind, since: m.stance.since });
        if (m.stance.kind === 'winded') {
          saw.winded++;
          assert.equal(m.stance.since, moveEnd(charge.get(id)!), `SEED=${SEED}: winded from the dash's end`);
        }
      }
      if (m.t === 'dgMove') {
        if (m.move.charge) charge.set(id, m.move);
        if (kind === 'bloom') stance.delete(id);
      }
      if (m.t === 'dgStatus' && m.cancelled) lastCancel.set(id, at);
      if (m.t === 'dgWindup' && m.attack === 'shot') {
        saw.casts++;
        const s = stance.get(id);
        assert.ok(s && s.kind === 'rooted', `SEED=${SEED}: a cast only while rooted`);
        assert.ok(at >= s.since + SHOT.firstMs, 'firstMs after rooting');
        assert.ok(at >= (lastCast.get(id) ?? -Infinity) + SHOT.cooldownMs && at >= (lastCancel.get(id) ?? -Infinity) + SHOT.cooldownMs, 'cooldownMs from the last cast or cancel');
        // `st` is the state after the whole tick: a bloom felled later in the tick it cast in is not in it any more (that
        // made this fail for a few seeds) — then there is no position left to check
        const at0 = st.monsters.find((x) => x.id === id);
        if (at0) assert.ok(inRange(at0, circle(g, m.circleId), SHOT.range), `SEED=${SEED}: its mark is in range (bloom ${id} at ${at0.x}, ${at0.y})`);
        lastCast.set(id, at);
      }
      if (m.t === 'dgWindup' && m.attack === 'charge') {
        const prev = g.log[read - 1]!;
        assert.ok(prev.at === at && prev.m.t === 'dgMove' && prev.m.monsterId === id && prev.m.move.charge, `SEED=${SEED}: the dash's way right before its wind-up`);
        assert.deepEqual(prev.m.move.path, [m.line!.from, m.line!.to]);
      }
    }
  }
  assert.equal(g.st().phase, 'inscription', `SEED=${SEED}: every wave was cleared`);
  assert.ok(saw.casts > 0 && saw.winded > 0, `SEED=${SEED}: blooms cast (${saw.casts}), the greathorn dashed (${saw.winded})`);
});

test('stage 2 model: rebuilt from a dgWelcome (a run taken back) — a rooted bloom, the greathorn’s red line and its dash, winded; the big bar is the greathorn’s alone', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const id = spawnOf(g, 'stag').monster.id;
  const wu = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its telegraph');
  assert.ok(wu.m.t === 'dgWindup' && wu.m.line);
  const line = wu.m.line;
  const welcomeAt = (t: number): DungeonModel => {
    const state: DungeonState = structuredClone(g.st());
    state.now = t;
    const model = new DungeonModel();
    model.apply({ t: 'dgWelcome', state }, t);
    return model;
  };
  // telegraphing: the line and the dash still to come
  let model = welcomeAt(g.now());
  let m = model.monsters.get(id)!;
  assert.ok(m.boss, 'the greathorn has the big bar');
  assert.deepEqual(m.windup?.line, line, 'the red line');
  assert.ok(m.move.charge && m.move.at === line.dashAt && g.now() < line.dashAt, 'its dash, not started');
  // mid-dash
  g.until(line.dashAt + 100);
  model = welcomeAt(g.now());
  m = model.monsters.get(id)!;
  assert.ok(m.move.charge && g.now() < moveEnd(m.move), `SEED=${SEED}: dashing`);
  const p = model.monsterAt(id, g.now())!;
  assert.ok(Math.hypot(p.x - line.from[0], p.y - line.from[1]) > 1, 'it is on its way along the line');
  // winded
  const winded = g.waitFor((x) => x.t === 'dgStance' && x.monsterId === id, 5_000, 'its winding');
  assert.ok(winded.m.t === 'dgStance');
  g.tick();
  model = welcomeAt(g.now());
  assert.equal(stanceAt(model.monsters.get(id)!.stance, g.now()), 'winded');
  // the blooms of the boss wave (8 s in): rooted ones come back rooted, none has the big bar
  const bloom = g.waitFor((x) => x.t === 'dgStance' && x.stance.kind === 'rooted', 60_000, 'a rooted bloom');
  assert.ok(bloom.m.t === 'dgStance');
  g.tick();
  model = welcomeAt(g.now());
  const b = model.monsters.get(bloom.m.monsterId)!;
  assert.equal(stanceAt(b.stance, g.now()), 'rooted');
  for (const x of model.monsters.values()) assert.equal(x.boss, x.kind === 'stag', `decision 14: ${x.kind}`);
});

test('stage 2 model: dgStance replaces the stance; dgWindup keeps the line; a cancelled charge drops it; dgMove keeps `charge`', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const model = new DungeonModel();
  let read = 0;
  const feed = () => {
    for (; read < g.log.length; read++) model.apply(g.log[read]!.m, g.log[read]!.at);
  };
  const id = spawnOf(g, 'stag').monster.id;
  const wu = g.waitFor((m) => m.t === 'dgWindup' && m.monsterId === id, 60_000, 'its telegraph');
  feed();
  assert.ok(wu.m.t === 'dgWindup');
  const m = model.monsters.get(id)!;
  assert.deepEqual(m.windup?.line, wu.m.line);
  assert.ok(m.move.charge);
  const fx = model.drainFx();
  assert.ok(fx.some((f) => f.kind === 'windup' && f.attack === 'charge'));
  model.apply({ t: 'dgStatus', monsterId: id, frostStacks: 0, frozenUntil: g.now() + 2000, stunnedUntil: 0, cancelled: 'charge', at: g.now() }, g.now());
  assert.equal(model.monsters.get(id)!.windup, null, 'the line goes with the wind-up');
  model.apply({ t: 'dgStance', monsterId: id, stance: { kind: 'winded', since: g.now(), until: g.now() + 2500 }, at: g.now() }, g.now());
  assert.equal(stanceAt(model.monsters.get(id)!.stance, g.now() + 2499), 'winded');
  assert.equal(stanceAt(model.monsters.get(id)!.stance, g.now() + 2500), null, 'a timed stance runs out with no message');
  const st = model.drainFx().find((f) => f.kind === 'stance');
  assert.ok(st && st.kind === 'stance' && st.stance.kind === 'winded');
});
