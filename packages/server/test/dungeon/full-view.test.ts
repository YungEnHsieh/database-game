/**
 * docs/SPEC-pve-full-view.md 怎麼驗收 3 (server): no vision — a client is told of every monster the moment it enters
 * (dgSpawn on that tick, however far from the circles; nothing carries its id before), dgTick and dgWelcome list every
 * monster out, nothing of the old vision is sent (no `born`, `exposedUntil`, `vision`, `darkWindups`), and the spawn
 * points are where a fixed seed puts them (written-out coordinates: along each side's line as the code before
 * docs/SPEC-pve-full-view.md drew them, the lines themselves at the 35° frame of docs/SPEC-pve-view-35.md §1). (Spawn
 * lines: world.test.ts, full-view-contract.test.ts; the stumpback's summons: stump-summon.test.ts.) Fake clock, seeded rng
 * (a failure prints SEED). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUNGEON, MONSTERS, STAGES, TELEPORT_DELAY_MS, TICK_MS, dungeonFrame, inFrame, moveAt, type DungeonS2C, type MonsterKind, type SpawnDef, type StageDef, type StageId } from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { SEED } from '../support/seed.js';
import { checkGeometry, clientMirror, run, simAct, stageWith, steered, type Dg, type Run } from './support.js';

const S1 = STAGES['woods-1'];
const S2 = STAGES['woods-2'];
const S3 = STAGES['woods-3'];
/** The old vision (docs/SPEC-pve-vision.md): what used to be the dark began this far from every circle. */
const OLD_VISION = 400;
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
/** How far `p` is from the nearest circle's centre. */
const far = (r: Run, p: { x: number; y: number }) => Math.min(...r.room.circles.map((c) => Math.hypot(p.x - c.x, p.y - c.y)));
/** woods-2, one wave of these spawns; the wizard on circle `start`. */
const woods2 = (spawns: SpawnDef[], start = S2.start): StageDef => ({ ...S2, start, waves: [{ spawns, limitMs: 0 }], bossWave: 0 });
/** The id a message names (the monster it is about), if any. */
function idOf(msg: DungeonS2C): number | undefined {
  if (msg.t === 'dgSpawn') return msg.monster.id;
  if (msg.t === 'dgRename') return msg.on === 'monster' ? msg.id : undefined;
  if (msg.t === 'dgBolt') return msg.bolt.monsterId ?? undefined;
  return 'monsterId' in msg && typeof msg.monsterId === 'number' ? msg.monsterId : undefined;
}
/** The messages naming monster `id` (dgTick aside), with their log index. */
const naming = (r: Run, id: number) => r.log.flatMap((l, i) => (idOf(l.msg) === id ? [{ i, ...l }] : []));

test('full view §4 1: a monster is told of on the tick it enters, from any side, far outside the old vision and outside the frame — dgSpawn (its name, full HP, its route from there, no born); nothing names it before; dgTick and dgWelcome list it at once', () => {
  for (const [n, kind] of (['mossling', 'stump', 'bloom', 'stag', 'mossling', 'bloom', 'stag', 'stump'] as MonsterKind[]).entries()) {
    const side = (['left', 'top', 'right', 'bottom'] as const)[n % 4]!;
    const stage: StageDef = { ...[S1, S2, S3][n % 3]!, waves: [{ spawns: [{ atMs: 400, kind, side }], limitMs: 0 }] };
    const r = run({ seed: SEED + n, stage, check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    const from = r.log.length;
    r.until(() => (mirror.check(r.clock.now), r.room.monsters.length > 0), 1000, 'it enters');
    const m = r.room.monsters[0]!;
    const mine = naming(r, m.id);
    const sp = mine[0]!;
    assert.equal(sp.msg.t, 'dgSpawn', `${kind} from the ${side}: its first message is its dgSpawn`);
    assert.equal(sp.at, r.clock.now, 'on the tick it entered');
    assert.equal(m.born, r.clock.now);
    assert(sp.i >= from, 'not before');
    const s = sp.msg as Dg<'dgSpawn'>;
    const p = moveAt(m.move, m.born);
    assert(far(r, p) > OLD_VISION + 100 && !inFrame(dungeonFrame(stage.circles), p), `fixture: it enters far from every circle (${far(r, p).toFixed(0)}), outside the frame`);
    assert.deepEqual([s.monster.x, s.monster.y], [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10], 'where it enters');
    assert.deepEqual([s.monster.kind, s.monster.name, s.monster.hp, s.monster.hpMax, s.from], [kind, m.name, MONSTERS[kind].hp, MONSTERS[kind].hp, undefined]);
    assert.deepEqual(s.monster.move.path[0], [p.x, p.y], 'its route starts there');
    assert.deepEqual(Object.keys(s).sort(), ['monster', 't'], 'dgSpawn: t and monster only (no born)');
    assert(!('exposedUntil' in s.monster));
    // every dgTick since lists it; dgWelcome too
    r.step(DUNGEON.TICK_SYNC_MS * 2);
    const ticks = r.log.slice(sp.i).filter((l) => l.msg.t === 'dgTick');
    assert(ticks.length >= 2);
    for (const t of ticks) assert.deepEqual((t.msg as Dg<'dgTick'>).monsters.map(([id]) => id), [m.id], 'dgTick lists it');
    assert(!r.log.slice(0, sp.i).some((l) => l.msg.t === 'dgTick' && l.msg.monsters.length), 'no dgTick listed anything before');
    assert.deepEqual(r.room.state().monsters.map((x) => x.id), [m.id], 'dgWelcome lists it');
    mirror.check(r.clock.now);
  }
});

test('full view §4 2: dgTick and dgWelcome list every monster out — a wave from all four sides, all still outside the old vision', () => {
  const sides = ['left', 'top', 'right', 'bottom'] as const;
  const r = run({ seed: SEED, stage: stageWith([{ spawns: Array.from({ length: 8 }, (_, i) => ({ atMs: 0, kind: i % 4 === 3 ? ('stump' as const) : ('mossling' as const), side: sides[i % 4]! })), limitMs: 0 }]), check: checkGeometry });
  const mirror = clientMirror(r);
  r.play();
  r.spawned(8);
  r.step(DUNGEON.TICK_SYNC_MS);
  mirror.check(r.clock.now);
  const ids = r.room.monsters.map((m) => m.id);
  assert.equal(ids.length, 8);
  for (const m of r.room.monsters) assert(far(r, r.pos(m)) > OLD_VISION, 'fixture: every one still outside the old vision');
  assert.deepEqual(r.all('dgSpawn').map((s) => s.monster.id), ids, 'a dgSpawn each, in the order they entered');
  assert.deepEqual(r.last('dgTick')!.monsters, r.room.monsters.map((m) => [m.id, m.hp]), 'dgTick: [id, hp] of every one');
  const st = r.room.state();
  assert.deepEqual(st.monsters.map((m) => m.id), ids, 'dgWelcome: every one');
  assert(!('vision' in st) && !('darkWindups' in st), 'dgWelcome: no vision, no darkWindups');
  // one felled: gone from both
  const gone = r.room.monsters[0]!;
  r.until(() => (heal(r), r.room.monsters.includes(gone) && gone.name && r.submit(gone.name), !r.room.monsters.includes(gone)), 20_000, 'the first is felled');
  r.step(DUNGEON.TICK_SYNC_MS);
  assert(!r.last('dgTick')!.monsters.some(([id]) => id === gone.id) && !r.room.state().monsters.some((m) => m.id === gone.id));
  mirror.check(r.clock.now);
});

test('full view §1 / §4 3 (woods-2): a sporebloom rooted more than 400 from every circle — every message of it is sent (dgSpawn, dgMove / dgStance rooted, dgWindup shot with from); its spore lands hit, blocked, missed: the dgStrike carries no exposedUntil, nor does its state; dgWelcome has no vision and no darkWindups', () => {
  for (const [n, result] of (['hit', 'blocked', 'missed'] as const).entries()) {
    // a bloom entering low on the left, the wizard on the bottom-left circle: it roots at its range, far from every circle
    const st = steered(SEED + n);
    const r = run({ seed: SEED + n, rng: st.rng, stage: woods2([{ atMs: 0, kind: 'bloom', side: 'left' }]), check: checkGeometry });
    const mirror = clientMirror(r);
    st.next.push(0.85);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    until(() => m.state === 'rooted', 30_000, 'it roots');
    assert(far(r, r.pos(m)) > OLD_VISION, `fixture: rooted ${far(r, r.pos(m)).toFixed(0)} from the nearest circle`);
    assert.equal(naming(r, m.id)[0]!.msg.t, 'dgSpawn');
    assert(r.all('dgStance').some((x) => x.monsterId === m.id && x.stance.kind === 'rooted'), 'its rooting is sent');
    until(() => !!m.windup, MONSTERS.bloom.shot!.firstMs + 100, 'its first spore');
    const wu = r.last('dgWindup')!;
    const p = r.pos(m);
    assert.deepEqual([wu.monsterId, wu.attack, wu.circleId, wu.from], [m.id, 'shot', r.room.wizard.circleId, { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }]);
    // dgWelcome in the telegraph: the bloom with its wind-up, in `monsters`
    const s1 = r.room.state();
    assert.deepEqual(s1.monsters.map((x) => [x.id, x.windup?.attack, x.windup?.landsAt, x.stance?.kind]), [[m.id, 'shot', wu.landsAt, 'rooted']]);
    assert.deepEqual(['vision' in s1, 'darkWindups' in s1], [false, false], 'dgWelcome: no vision, no darkWindups');
    const home = r.circle();
    if (result === 'blocked') {
      r.room.set(undefined, 0, r.clock.now);
      r.submit(home.name);
      assert(r.room.wizard.shieldUntil > wu.landsAt, 'fixture: my shield is up when it lands');
    } else if (result === 'missed') {
      r.submit(r.room.circles.find((c) => c.id !== home.id)!.name);
      assert.notEqual(r.room.wizard.teleportTo, null, 'fixture: I leave before it lands');
    }
    const f1 = r.log.length;
    until(() => !m.windup, MONSTERS.bloom.shot!.telegraphMs + TELEPORT_DELAY_MS, 'the spore lands');
    const i = r.log.findIndex((l, k) => k >= f1 && l.msg.t === 'dgStrike' && l.msg.monsterId === m.id);
    const sk = r.log[i]!.msg as Dg<'dgStrike'>;
    assert.equal(r.log[i]!.ev, wu.landsAt, 'it lands when marked');
    assert.equal(sk.result, result);
    assert(far(r, moveAt(m.move, wu.landsAt)) > OLD_VISION, 'fixture: it stood more than 400 from every circle as it landed');
    assert(!('exposedUntil' in sk), 'no exposedUntil on the dgStrike');
    assert.deepEqual(Object.keys(sk).sort(), ['attack', 'circleId', 'dmg', 'hp', 'monsterId', 'rage', 'result', ...(result === 'blocked' ? ['shieldUntil'] : []), 't'].sort());
    assert.equal(r.all('dgSpawn').filter((x) => x.monster.id === m.id).length, 1, 'one dgSpawn: as it entered');
    const sm = r.room.state().monsters.find((x) => x.id === m.id)!;
    assert(!('exposedUntil' in sm) && !('exposedUntil' in m), 'none in its state');
  }
});

test('full view §4 (woods-2): a greathorn telegraphing as it enters, outside the frame — dgSpawn (no wind-up yet), then its dash’s route (dgMove) and its dgWindup with the line, its dgStrike', () => {
  for (let n = 0; n < 2; n++) {
    // the wizard on the top-left circle (1200, 1100), the greathorn from the top: within its trigger as it enters (steered:
    // above the circle — at the 35° camera, docs/SPEC-pve-view-35.md §1, the top line is at y 440.63 − 80 = 360.63, 739.37
    // above the circle, so only its 126 either side of x 1200 are within the trigger's 750: the line runs 800 … 2400, a
    // draw of 0.22 is x 1152 and 0.26 x 1216)
    const st = steered(SEED + n);
    const r = run({ seed: SEED + n, rng: st.rng, stage: woods2([{ atMs: 0, kind: 'stag', side: 'top' }], 0), check: checkGeometry });
    const mirror = clientMirror(r);
    st.next.push(0.22 + 0.04 * n);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    assert(Math.abs(r.pos(m).x - (n ? 1216 : 1152)) < 1e-6 && Math.abs(r.pos(m).y - (1100 - 520 - 80 / 0.574 - 80)) < 1e-6, `fixture: it enters at (${r.pos(m).x}, ${r.pos(m).y})`);
    assert.equal(m.state, 'charge', 'fixture: within its trigger as it enters');
    assert(!inFrame(dungeonFrame(r.room.stage.circles), r.pos(m)), 'fixture: outside the frame');
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    until(() => r.all('dgStrike').length > 0, 10_000, 'its charge passes my circle');
    const mine = naming(r, m.id);
    assert.deepEqual(mine.map((x) => x.msg.t), ['dgSpawn', 'dgMove', 'dgWindup', 'dgStrike'], 'told of, its dash’s route, its telegraph, its blow');
    assert.deepEqual([mine[0]!.at, mine[2]!.at], [m.born, m.born], 'dgSpawn and the telegraph on the tick it entered');
    assert.equal((mine[0]!.msg as Dg<'dgSpawn'>).monster.windup, null, 'decision 16: the dgSpawn carries no wind-up');
    const wu = mine[2]!.msg as Dg<'dgWindup'>;
    assert(wu.line && wu.attack === 'charge');
    assert.equal((mine[1]!.msg as Dg<'dgMove'>).move.charge, true);
    assert(!('exposedUntil' in mine[3]!.msg));
    until(() => r.all('dgStance').some((x) => x.monsterId === m.id), 2000, 'winded');
  }
});

/**
 * Where the 35° frame's spawn lines are (docs/SPEC-pve-view-35.md §1; a body enters 40 + its radius outside the frame:
 * mossling 60, sporebloom 62, stumpback 84):
 *   woods-1 — the width binds: the frame is 1980 wide round x 1600, 610 … 2590
 *   woods-2 — the depth binds: half the frame is 800 × (1640 × 0.574 + 96) / 900 = 922.0978 wide round x 1600; its far
 *     edge is 520 and the top band's ground (80 / 0.574) above the top circles' y 1100
 *   woods-3 — the width binds: 2240 wide round x 1800, 680 … 2920; its far edge is (450 × 1.4 + 32) / 0.574 above y 1600
 */
const W2_HALF = (800 * (1640 * 0.574 + 96)) / 900;
const LINE = {
  'woods-1': { left: 610 - 60, right: 2590 + 60 },
  'woods-2': { left: 1600 - W2_HALF - 60, bloomLeft: 1600 - W2_HALF - 62, bloomRight: 1600 + W2_HALF + 62, bloomTop: 1100 - 520 - 80 / 0.574 - 62 },
  'woods-3': { left: 680 - 60, right: 2920 + 60, bloomTop: 1600 - (450 * 1.4 + 32) / 0.574 - 62, stumpTop: 1600 - (450 * 1.4 + 32) / 0.574 - 84 },
} as const;
/**
 * The first monsters of each stage with seed 1 — [id, kind, x, y, ms after the room was made]. Along its line every one is
 * where the code before docs/SPEC-pve-full-view.md entered it (the same draws: the lines' ends did not move), but woods-2's
 * second mossling, 0.12 further down (the first, which it keeps clear of, walks in from another place); across, on the 35°
 * frame's lines (`LINE`). woods-1's second wave starts 50 ms sooner (its first was cleared a tick earlier).
 */
const ENTRIES: Record<StageId, [number, MonsterKind, number, number, number][]> = {
  'woods-1': [
    [1, 'mossling', LINE['woods-1'].left, 1264.762931340374, 3000],
    [3, 'mossling', LINE['woods-1'].left, 1324.95834373869, 6000],
    [5, 'mossling', LINE['woods-1'].left, 2044.0984699781984, 9000],
    [7, 'mossling', LINE['woods-1'].left, 1504.1791239660233, 12000],
    [9, 'mossling', LINE['woods-1'].left, 1515.6086799362674, 13150],
    [11, 'mossling', LINE['woods-1'].right, 1445.2663311176002, 15150],
    [13, 'mossling', LINE['woods-1'].left, 1841.9733678246848, 17150],
    [15, 'mossling', LINE['woods-1'].right, 1276.399872850161, 19150],
  ],
  'woods-2': [
    [1, 'mossling', LINE['woods-2'].left, 1267.6000726409256, 3000],
    [3, 'mossling', LINE['woods-2'].left, 2001.7052558511634, 3500],
    [4, 'bloom', 1516.0373076796532, LINE['woods-2'].bloomTop, 4000],
    [7, 'mossling', LINE['woods-2'].left, 2042.4867957364768, 7000],
    [9, 'mossling', LINE['woods-2'].left, 1450.6944437045604, 8500],
    [11, 'mossling', LINE['woods-2'].left, 934.9735103081912, 10000],
    [14, 'bloom', LINE['woods-2'].bloomLeft, 1010.9824141487479, 13100],
    [15, 'bloom', LINE['woods-2'].bloomRight, 1356.3580762594938, 13100],
  ],
  'woods-3': [
    [1, 'mossling', LINE['woods-3'].left, 1439.2286596354097, 3000],
    [3, 'mossling', LINE['woods-3'].right, 2321.322854910977, 4500],
    [5, 'mossling', LINE['woods-3'].left, 1510.7896394096315, 6000],
    [6, 'bloom', 2700.8370209485292, LINE['woods-3'].bloomTop, 6000],
    [8, 'mossling', LINE['woods-3'].right, 1661.557538784109, 7500],
    [10, 'mossling', LINE['woods-3'].left, 1035.3249768028036, 9000],
    [12, 'mossling', LINE['woods-3'].right, 1127.6215028949082, 10500],
    [16, 'stump', 1737.6543946564198, LINE['woods-3'].stumpTop, 14950],
  ],
};

test('full view §3 / view 35 §1: the same seed enters its monsters at the same point along each side’s line as before the vision was taken away, the lines at the 35° frame’s — written-out spawn points (seed 1, the three stages, a player typing the nearest name every 30 ticks)', () => {
  // the lines, to four places: 550 / 2650; 617.9022, 615.9022 / 2584.0978, y 378.6272; 620 / 2980, y 384.6899 and 362.6899
  const at4 = (o: Record<string, number>) => Object.values(o).map((v) => Number(v.toFixed(4)));
  assert.deepEqual(at4(LINE['woods-1']), [550, 2650]);
  assert.deepEqual(at4(LINE['woods-2']), [617.9022, 615.9022, 2584.0978, 378.6272]);
  assert.deepEqual(at4(LINE['woods-3']), [620, 2980, 384.6899, 362.6899]);
  for (const id of Object.keys(ENTRIES) as StageId[]) {
    const r = run({ seed: 1, stage: STAGES[id] });
    const t0 = r.clock.now;
    r.play();
    for (let n = 0; !r.room.ended && r.all('dgSpawn').length < ENTRIES[id].length + 4; n++) {
      if (n % 30 === 0) simAct(r);
      r.tick();
    }
    const got = r.log.flatMap((l) => (l.msg.t === 'dgSpawn' ? [[l.msg.monster.id, l.msg.monster.kind, ...l.msg.monster.move.path[0]!, l.at - t0]] : [])).slice(0, ENTRIES[id].length);
    assert.equal(got.length, ENTRIES[id].length, id);
    for (const [k, want] of ENTRIES[id].entries()) {
      const g = got[k] as [number, MonsterKind, number, number, number];
      assert.deepEqual([g[0], g[1], g[4]], [want[0], want[1], want[4]], `${id} entry ${k}: id, kind, time`);
      assert(Math.abs(g[2] - want[2]) < 1e-9 && Math.abs(g[3] - want[3]) < 1e-9, `${id} entry ${k}: (${g[2]}, ${g[3]}), want (${want[2]}, ${want[3]})`);
    }
  }
});

test('full view §4: whole runs of every stage (a player naming the nearest monster, and one who never types) — the client knows every monster out from the tick it enters, nothing names one before its dgSpawn, dgTick and state() list them all, nothing of the old vision is sent (random seeds)', () => {
  let spawns = 0;
  let outside = 0;
  for (const [k, stage] of [S1, S2, S3, S1, S2, S3].entries()) {
    const idle = k >= 3;
    const r = run({ seed: SEED + k, stage, check: checkGeometry });
    const mirror = clientMirror(r);
    const frame = dungeonFrame(stage.circles);
    const told = new Set<number>();
    let read = 0;
    r.play();
    while (!r.room.ended && r.room.phase === 'playing' && r.clock.now < r.room.playStartedAt + 240_000) {
      if (!idle) simAct(r);
      r.tick();
      if (idle) heal(r);
      mirror.check(r.clock.now);
      for (; read < r.log.length; read++) {
        const { msg, at } = r.log[read]!;
        if (msg.t !== 'dgSpawn') continue;
        told.add(msg.monster.id);
        const m = r.mon(msg.monster.id);
        // (one felled within its first tick is gone from the room already)
        if (m) assert.equal(at - m.born < TICK_MS && at >= m.born, true, `SEED=${SEED} ${stage.id}: monster ${m.id}'s dgSpawn on the tick it entered`);
        if (!inFrame(frame, { x: msg.monster.x, y: msg.monster.y })) outside++;
      }
      for (const m of r.room.monsters) assert(told.has(m.id), `SEED=${SEED} ${stage.id}: monster ${m.id} is out, no dgSpawn yet`);
    }
    spawns += mirror.stats().spawns;
  }
  assert(spawns > 100, `${spawns} monsters entered`);
  assert(outside > 50, `${outside} of them told of outside the frame`);
});
