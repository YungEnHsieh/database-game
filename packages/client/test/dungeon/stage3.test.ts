import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DUNGEON_REWARDS, DUNGEON_VIEW, STAGES, WORLD_H, WORLD_W, inFrame, type ChargeLine, type DungeonS2C, type MeDungeon, type StageId } from '@typewizard/shared';
import { camera, plateShown, project } from '../../src/dungeon/camera.js';
import { mapNodes, stageAt, stageMonsters, stageNumber, stagePath } from '../../src/dungeon/chapterLayout.js';
import { FAKE_TICK_MS, FakeDungeonRoom } from '../../src/dungeon/fakeRoom.js';
import { DungeonModel, bossOf, waveBanner } from '../../src/dungeon/model.js';

/**
 * docs/SPEC-pve-stage3.md (怎麼驗收 4, appendix 誰做什麼 → 客戶端): 鹿徑 has no boss — no monster gets the big bar and its last
 * wave is announced as any other, while woods-1 and woods-2 keep theirs; the fake room runs the whole stage, two greathorns
 * out at once in the last wave, each with its own red line and dash; node 3 of the chapter map; the camera for the rhombus.
 */

const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);
afterEach((t) => {
  if (!t.passed) console.log(`# ${t.name} failed — replay with SEED=${SEED} npm test`);
});

const DEF = STAGES['woods-3'];
const LAST = DEF.waves.length - 1;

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

// ---------------------------------------------------------------------------------------------------- no boss

test('stage 3: no boss — no wave has one, every banner is the wave’s number (the last one “Wave 5”)', () => {
  assert.equal(DEF.bossWave, undefined);
  assert.equal(DEF.boss, undefined);
  for (let i = 0; i < DEF.waves.length; i++) {
    assert.equal(bossOf(DEF, i), null);
    assert.deepEqual(waveBanner(DEF, i), { boss: null, n: i + 1 });
  }
  assert.deepEqual(waveBanner(DEF, LAST), { boss: null, n: 5 });
});

test('stages 1 and 2: the boss wave’s banner is still the boss (stumpback, greathorn), the other waves their number', () => {
  const want: Record<Exclude<StageId, 'woods-3'>, string> = { 'woods-1': 'stump', 'woods-2': 'stag' };
  for (const [id, boss] of Object.entries(want) as [Exclude<StageId, 'woods-3'>, string][]) {
    const def = STAGES[id];
    assert.equal(def.bossWave, def.waves.length - 1, `${id}: the last wave`);
    for (let i = 0; i < def.waves.length; i++) {
      if (i === def.bossWave) {
        assert.equal(bossOf(def, i), boss);
        assert.deepEqual(waveBanner(def, i), { boss });
      } else {
        assert.equal(bossOf(def, i), null);
        assert.deepEqual(waveBanner(def, i), { boss: null, n: i + 1 });
      }
    }
  }
});

test('model: a stage with only one of the two boss fields has no boss either (both or neither, the contract says)', () => {
  assert.equal(bossOf({ bossWave: 4 }, 4), null);
  assert.equal(bossOf({ boss: 'stag' }, 4), null);
});

// ---------------------------------------------------------------------------------------------------- the fake room

interface Logged {
  at: number;
  m: DungeonS2C;
}

function room(seed: number, firstWave = 0) {
  let now = 1_000_000;
  const log: Logged[] = [];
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
    // HP kept full: the run is under test, not the wizard's death
    if (r.state?.phase === 'playing') r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
  };
  const submit = (text: string) => r.receive({ t: 'submit', text, cts: 0 });
  r.receive({ t: 'dungeon', op: 'start', stage: 'woods-3', weapon: 'wand' });
  return { r, log, tick, submit, now: () => now, st: () => r.state! };
}

/**
 * A whole woods-3 (from `firstWave`): the nearest monster shot, but in the last wave the greathorns left alone until two red
 * lines were on the ground at once; the inscription typed. Every message goes through a model, checked as it comes.
 */
function wholeRun(seed: number, firstWave = 0) {
  const g = room(seed, firstWave);
  const model = new DungeonModel();
  const rng = seeded(seed ^ 0x3a3a);
  const stags = new Set<number>();
  /** Each greathorn's dash as its dgMove said, and the wind-up it has out (its own line). */
  const dash = new Map<number, [number, number][]>();
  const out = new Map<number, { circleId: number; landsAt: number; line: ChargeLine }>();
  const dashes = new Map<number, number>();
  const strikes = new Map<number, number>();
  /** Greathorns felled with a wind-up of theirs out (that line never lands). */
  const goneMidLine = new Set<number>();
  let read = 0;
  let next = 0;
  let lastWaveAt = Infinity;
  let mostStags = 0;
  let twoLines: { id: number; line: ChargeLine }[] | null = null;
  const banners: { wave: number; banner: ReturnType<typeof waveBanner> }[] = [];
  for (let i = 0; i < 60_000 && g.st().phase !== 'inscription'; i++) {
    g.tick();
    for (; read < g.log.length; read++) {
      const { m, at } = g.log[read]!;
      model.apply(m, at);
      if (m.t === 'dgWave' && m.wave === LAST) lastWaveAt = at;
      if (m.t === 'dgWave') banners.push({ wave: m.wave, banner: waveBanner(STAGES[model.stage!], model.wave) });
      if (m.t === 'dgSpawn' && m.monster.kind === 'stag') stags.add(m.monster.id);
      if (m.t === 'dgMove' && m.move.charge) {
        dash.set(m.monsterId, m.move.path);
        dashes.set(m.monsterId, (dashes.get(m.monsterId) ?? 0) + 1);
      }
      if (m.t === 'dgWindup' && m.attack === 'charge') {
        // the appendix's order: the dash's way (dgMove, charge) right before its own dgWindup, the same line
        const prev = g.log[read - 1]!;
        assert.ok(prev.at === at && prev.m.t === 'dgMove' && prev.m.monsterId === m.monsterId && prev.m.move.charge, `SEED=${seed}: greathorn ${m.monsterId}'s dash right before its wind-up`);
        assert.ok(m.line, `SEED=${seed}: a charge's wind-up carries its line`);
        assert.deepEqual(dash.get(m.monsterId), [m.line.from, m.line.to], `SEED=${seed}: greathorn ${m.monsterId}'s dash is its own line`);
        assert.ok(!out.has(m.monsterId), `SEED=${seed}: greathorn ${m.monsterId} winds up again before its last one landed`);
        out.set(m.monsterId, { circleId: m.circleId, landsAt: m.landsAt, line: m.line });
      }
      if (m.t === 'dgStrike' && m.attack === 'charge') {
        const w = out.get(m.monsterId);
        assert.ok(w, `SEED=${seed}: greathorn ${m.monsterId} struck with no wind-up of its own out`);
        assert.equal(m.circleId, w.circleId, `SEED=${seed}: it lands on the circle it marked`);
        assert.ok(at >= w.landsAt && at < w.landsAt + FAKE_TICK_MS, `SEED=${seed}: at its own landsAt`);
        out.delete(m.monsterId);
        strikes.set(m.monsterId, (strikes.get(m.monsterId) ?? 0) + 1);
      }
      if (m.t === 'dgStatus' && m.cancelled === 'charge') out.delete(m.monsterId);
      if (m.t === 'dgGone' && out.delete(m.monsterId)) goneMidLine.add(m.monsterId);
    }
    // §2: never a big bar on this stage
    for (const x of model.monsters.values()) assert.equal(x.boss, false, `SEED=${seed}: ${x.kind} ${x.id} flagged boss`);
    const lines = model.chargeLines();
    const live = [...model.monsters.values()].filter((x) => x.kind === 'stag');
    mostStags = Math.max(mostStags, live.length);
    if (!twoLines && lines.length >= 2) {
      assert.equal(new Set(lines.map((l) => l.id)).size, lines.length, `SEED=${seed}: one line per greathorn`);
      twoLines = lines.map((l) => ({ id: l.id, line: l.line }));
    }
    const st = g.st();
    if (st.phase !== 'playing' || g.now() < next) continue;
    next = g.now() + 200 + rng() * 300;
    const home = st.circles.find((c) => c.id === st.wizard.circleId)!;
    // (at most 90 s: a seed that never shows two lines fails on it below, not by running on)
    const holdStags = st.wave === LAST && !twoLines && g.now() < lastWaveAt + 90_000;
    // two greathorns marking a wizard who never moves can fall into turns (one telegraphs as the other lands, round after
    // round); a teleport now and then breaks that up, as a player does
    if (holdStags && st.wizard.teleportTo === null && rng() < 0.15) {
      const others = st.circles.filter((c) => c.id !== st.wizard.circleId);
      g.submit(others[Math.floor(rng() * others.length)]!.name);
      continue;
    }
    const target = st.monsters
      .filter((x) => x.name && !(holdStags && x.kind === 'stag'))
      .sort((a, b) => Math.hypot(a.x - home.x, a.y - home.y) - Math.hypot(b.x - home.x, b.y - home.y))[0];
    if (target) g.submit(target.name);
  }
  return { g, model, stags, dashes, strikes, goneMidLine, mostStags, twoLines, banners };
}

test('stage 3 fake room: a whole run — five waves, the last two greathorns out at once with two red lines, each its own wind-up, dash and strike; no boss; the inscription; cleared', () => {
  const run = wholeRun(SEED);
  const { g, model } = run;
  assert.equal(g.st().phase, 'inscription', `SEED=${SEED}: every wave was cleared`);
  // the banners as each wave began: 1 … 5, never a boss's name
  assert.deepEqual(
    run.banners.map((b) => b.wave),
    [0, 1, 2, 3, 4],
  );
  for (const b of run.banners) assert.deepEqual(b.banner, { boss: null, n: b.wave + 1 }, `SEED=${SEED}: wave ${b.wave + 1}'s banner`);
  // three greathorns in all (wave 3's and the last wave's two), two of them out at once, two lines on the ground at once
  assert.equal(run.stags.size, 3, `SEED=${SEED}: three greathorns`);
  assert.ok(run.mostStags >= 2, `SEED=${SEED}: two greathorns out at once (${run.mostStags})`);
  assert.ok(run.twoLines, `SEED=${SEED}: two red lines at once`);
  assert.ok(run.twoLines.every((l) => run.stags.has(l.id)), 'both lines are greathorns’');
  assert.notDeepEqual(run.twoLines[0]!.line, run.twoLines[1]!.line, `SEED=${SEED}: each its own line`);
  // the two of the last wave (left alone until both lines were down): each telegraphed and dashed its own way, and its
  // line landed (dgStrike) unless it was felled before
  for (const { id } of run.twoLines) {
    assert.ok((run.dashes.get(id) ?? 0) > 0, `SEED=${SEED}: greathorn ${id} dashed`);
    assert.ok((run.strikes.get(id) ?? 0) > 0 || run.goneMidLine.has(id), `SEED=${SEED}: greathorn ${id} struck`);
  }
  // the inscription, then cleared
  assert.deepEqual(g.st().inscription, { words: [...DEF.inscription], done: 0 });
  const from = g.log.length;
  for (const w of DEF.inscription) g.submit(w);
  const tail = g.log.slice(from).map(({ m }) => m);
  for (const m of tail) model.apply(m, g.now());
  const end = tail.find((m) => m.t === 'dgEnd');
  assert.ok(end && end.t === 'dgEnd' && end.result === 'cleared', `SEED=${SEED}: cleared`);
  assert.equal(end.wave, LAST);
  assert.equal(model.phase, 'cleared');
});

test('stage 3 fake room: the last wave on its own (random seeds) — the second greathorn from the bottom 20 s after the first from the top (docs/SPEC-pve-view-35.md §3); two lines at once (the wizard teleporting now and then); never a boss', () => {
  for (let k = 0; k < 3; k++) {
    const seed = SEED + 1 + k;
    const run = wholeRun(seed, LAST);
    assert.equal(run.g.st().phase, 'inscription', `SEED=${seed}: the last wave was cleared`);
    assert.deepEqual(run.banners, [{ wave: LAST, banner: { boss: null, n: 5 } }]);
    assert.equal(run.stags.size, 2, `SEED=${seed}`);
    assert.ok(run.mostStags === 2 && run.twoLines, `SEED=${seed}: both out, two lines at once`);
    // when each entered (its dgSpawn) and from where (its first way's start, outside the frame)
    const spawnLog = run.g.log.filter(({ m }) => m.t === 'dgSpawn' && m.monster.kind === 'stag');
    const spawns = spawnLog.map(({ m }) => (m.t === 'dgSpawn' ? m : null)!);
    const wave = run.g.log.find(({ m }) => m.t === 'dgWave')!.at;
    assert.deepEqual(
      spawnLog.map((s) => s.at - wave),
      [0, 20_000],
      `SEED=${seed}: at 0 and 20 s`,
    );
    const frame = camera(DEF.circles).frame;
    const [a, b] = spawns.map((s) => s.monster.move.path[0]!);
    assert.ok(a![1] < frame.y0, `SEED=${seed}: the first from the top (${a![1]})`);
    assert.ok(b![1] > frame.y1, `SEED=${seed}: the second from the bottom (${b![1]})`);
  }
});

// ---------------------------------------------------------------------------------------------------- the chapter map

test('chapter map: node 3 is woods-3 — under fog until woods-2 is cleared, then open, then cleared; node 4 under fog until woods-3 is cleared, then "soon"', () => {
  const at = '2026-11-27T10:00:00.000Z';
  const rec = (cleared: boolean) => ({ clearedAt: cleared ? at : null, clears: cleared ? 1 : 0, bestMs: cleared ? 190_000 : null });
  const d = (n: number): MeDungeon => ({ stages: { 'woods-1': rec(n >= 1), 'woods-2': rec(n >= 2), 'woods-3': rec(n >= 3) }, live: null, grimoire: { known: 0, total: 1789, points: 0, full: 0 } });
  const node = (n: number, i: number) => mapNodes(d(n), 'woods')[i]!;
  assert.equal(node(0, 2).stage, 'woods-3');
  assert.deepEqual([0, 1, 2, 3].map((n) => node(n, 2).state), ['fog', 'fog', 'open', 'cleared']);
  assert.deepEqual([0, 1, 2, 3].map((n) => node(n, 3).state), ['fog', 'fog', 'fog', 'soon'], 'node 4 has no stage yet');
  assert.equal(node(3, 3).stage, null);
  // its 備戰室: the address, the number, the monsters met, the numbers it reads (§6)
  assert.equal(stageAt('woods', 3), 'woods-3');
  assert.equal(stagePath('woods-3'), '/chapter/woods/3');
  assert.equal(stageNumber('woods-3'), 3);
  assert.deepEqual(stageMonsters('woods-3'), ['mossling', 'bloom', 'stump', 'stag']);
  assert.equal(DEF.waves.length, 5);
  assert.deepEqual(DUNGEON_REWARDS['woods-3'], { repeatXp: 90, repeatCoins: 16, firstXp: 300, firstCoins: 100 });
});

// ---------------------------------------------------------------------------------------------------- the camera

test('camera: the rhombus — scale 0.7143 (the width binds: 1600 / 2240, docs/SPEC-pve-view-35.md §1); MARGIN round all four circles and the centre in the frame; a monster at the centre (450 from the nearest circle: the old dark hole) is named (docs/SPEC-pve-full-view.md §2, §5)', () => {
  const { circles, field } = DEF;
  const cam = camera(circles);
  assert.ok(Math.abs(cam.scale - 0.7143) < 5e-5 && Math.abs(cam.scale - 1600 / 2240) < 1e-12, `scale ${cam.scale}`);
  const mid = { x: 1800, y: 1600 };
  assert.ok(Math.min(...circles.map((c) => Math.hypot(c.x - mid.x, c.y - mid.y))) > 400);
  assert.equal(inFrame(cam.frame, mid), true);
  assert.equal(plateShown('moss'), true);
  const onScreen = (p: { x: number; y: number }) => p.x >= -1e-6 && p.x <= WORLD_W + 1e-6 && p.y >= -1e-6 && p.y <= WORLD_H + 1e-6;
  for (const c of circles) {
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const p = project(c.x + dx * DUNGEON_VIEW.MARGIN, c.y + dy * DUNGEON_VIEW.MARGIN, cam);
      assert.ok(onScreen(p), `(${p.x}, ${p.y})`);
    }
  }
  const pm = project(mid.x, mid.y, cam);
  assert.ok(Math.abs(pm.x - WORLD_W / 2) < 1e-9 && onScreen(pm), 'the centre in the middle of the frame');
  // the ground (3600 × 3200) runs past every edge of the frame
  const tl = project(0, 0, cam);
  const br = project(field.w, field.h, cam);
  assert.ok(tl.x < 0 && tl.y < 0 && br.x > WORLD_W && br.y > WORLD_H);
});
