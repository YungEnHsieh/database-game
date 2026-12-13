import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DUNGEON_VIEW, MONSTERS, NO_COSMETICS, STAGES, inFrame, moveAt, type DungeonMonster, type DungeonS2C, type DungeonState, type DungeonWeaponId, type StageId } from '@typewizard/shared';
import { APPEAR_MS, appearK, camera, plateShown } from '../../src/dungeon/camera.js';
import { FAKE_TICK_MS, FakeDungeonRoom } from '../../src/dungeon/fakeRoom.js';
import { DungeonModel, summonAt } from '../../src/dungeon/model.js';

/**
 * docs/SPEC-pve-full-view.md (怎麼驗收 4), the client's half: no light, no fog, no exposure. A monster farther than 400 (the
 * old vision) from every circle is drawn whole and named; the model knows a monster the moment its dgSpawn arrives; the fake
 * room sends what the server sends, in the appendix's order (dgSpawn at entry, before anything else carrying the id; a
 * spore: dgWindup with `from` → dgStrike; a charge: dgWindup with `line` → dgStrike). docs/SPEC-pve-stump-summon.md
 * (怎麼驗收 3): the summon's telegraph shows and a control takes it away.
 */

const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);
afterEach((t) => {
  if (!t.passed) console.log(`# ${t.name} failed — replay with SEED=${SEED} npm test`);
});

/** The radius every circle lit before docs/SPEC-pve-full-view.md (nothing depends on it now: only these tests name it). */
const OLD_VISION = 400;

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
  /** The tick it was sent in (ticks counted from the start). */
  tick: number;
  m: DungeonS2C;
}

/**
 * docs/SPEC-pve-full-view.md §4: every message checked in order — a monster's id only after its dgSpawn (one each, with no
 * `born`, no `exposedUntil`), no exception; a spore's dgWindup says where it leaves from; no dgStrike carries `exposedUntil`.
 */
function checkTold(log: Logged[]): Set<number> {
  const told = new Set<number>();
  const ok = (id: number | null, what: string) => assert.ok(id === null || told.has(id), `SEED=${SEED}: ${what} about monster ${id} before its dgSpawn`);
  for (const { m } of log) {
    switch (m.t) {
      case 'dgSpawn':
        assert.ok(!told.has(m.monster.id), `SEED=${SEED}: told of ${m.monster.id} twice`);
        assert.ok(!('born' in m) && !('exposedUntil' in m.monster), 'no born, no exposedUntil');
        if (m.from !== undefined) ok(m.from, 'dgSpawn from');
        told.add(m.monster.id);
        break;
      case 'dgWindup':
        ok(m.monsterId, `dgWindup ${m.attack}`);
        if (m.attack === 'shot') assert.ok(m.from, 'a spore says where it leaves from');
        break;
      case 'dgStrike':
        ok(m.monsterId, m.t);
        assert.ok(!('exposedUntil' in m), 'no exposedUntil');
        break;
      case 'dgMove':
      case 'dgStance':
      case 'dgStatus':
      case 'dgGone':
        ok(m.monsterId, m.t);
        break;
      case 'dgRename':
        if (m.on === 'monster') ok(m.id, m.t);
        break;
      case 'dgBolt':
        ok(m.bolt.monsterId, m.t);
        break;
      case 'dgBoltResult':
        ok(m.monsterId, m.t);
        break;
      case 'dgTick':
        for (const [id] of m.monsters) ok(id, m.t);
        break;
    }
  }
  return told;
}

function room(stage: StageId, opts: { weapon?: DungeonWeaponId; firstWave?: number; seed?: number } = {}) {
  let now = 1_000_000;
  let ticks = 0;
  const log: Logged[] = [];
  let read = 0;
  const r = new FakeDungeonRoom(
    () => now,
    seeded(opts.seed ?? SEED),
    (m) => log.push({ at: now, tick: ticks, m }),
    undefined,
    opts.firstWave ?? 0,
  );
  const tick = (keep = true) => {
    now += FAKE_TICK_MS;
    ticks++;
    r.tick();
    if (keep && r.state?.phase === 'playing') r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
  };
  /** Ticks until `pred` holds on a new message (returned), at most `ms` of fake time. */
  const waitFor = (pred: (m: DungeonS2C) => boolean, ms: number, what: string): Logged => {
    for (let t = 0; t <= ms; t += FAKE_TICK_MS) {
      for (; read < log.length; read++) if (pred(log[read]!.m)) return log[read++]!;
      tick();
    }
    assert.fail(`SEED=${SEED}: ${what} never came`);
  };
  const submit = (text: string) => r.receive({ t: 'submit', text, cts: 0 });
  r.receive({ t: 'dungeon', op: 'start', stage, weapon: opts.weapon ?? 'wand' });
  return { r, log, tick, waitFor, submit, now: () => now, ticks: () => ticks, st: () => r.state! };
}

/** Farther than the old vision from every circle: what used to be the dark. */
const far = (circles: readonly { x: number; y: number }[], p: { x: number; y: number }) => circles.every((c) => Math.hypot(c.x - p.x, c.y - p.y) > OLD_VISION);
const about = (log: Logged[], id: number) => log.filter(({ m }) => ('monsterId' in m && m.monsterId === id) || (m.t === 'dgSpawn' && m.monster.id === id) || (m.t === 'dgRename' && m.on === 'monster' && m.id === id));

// ---------------------------------------------------------------- the fake room: what the client is told, and when

test('full view, fake room: dgWelcome has no vision and no dark wind-ups; every monster’s dgSpawn goes out in the tick it enters — outside the frame, far from every circle — before anything else about it; dgTick lists every monster (an idle wizard, every stage, to the failure)', () => {
  for (const stage of Object.keys(STAGES) as StageId[]) {
    const g = room(stage);
    const w = g.log[0]!.m;
    assert.ok(w.t === 'dgWelcome' && !('vision' in w.state) && !('darkWindups' in w.state));
    const frame = camera(STAGES[stage].circles).frame;
    let ended = false;
    let entered = 0;
    for (let i = 0; i < 12_000 && !ended; i++) {
      const from = g.log.length;
      g.tick(false);
      const st = g.st();
      const told = checkTold(g.log);
      for (const { m, at } of g.log.slice(from)) {
        if (m.t === 'dgEnd') ended = true;
        if (m.t === 'dgTick') assert.deepEqual(m.monsters.map(([id]) => id), st.monsters.map((mm) => mm.id), `SEED=${SEED}: ${stage}: dgTick lists every monster`);
        if (m.t !== 'dgSpawn') continue;
        const mm = m.monster;
        // as it enters: at the start of its way, nothing wound up, no stance
        assert.equal(mm.move.at, at);
        assert.deepEqual([mm.x, mm.y], mm.move.path[0]);
        assert.ok(mm.windup === null && mm.stance === undefined && mm.hp === mm.hpMax);
        if (m.from !== undefined) continue;
        // a wave's own: SPAWN_OUT + its radius outside the frame — what used to be the dark, told of all the same
        assert.ok(!inFrame(frame, mm) && far(st.circles, mm), `SEED=${SEED}: ${stage} monster ${mm.id} enters outside the frame`);
        const r = MONSTERS[mm.kind].radius + DUNGEON_VIEW.SPAWN_OUT;
        assert.ok([frame.x0 - mm.x, mm.x - frame.x1, frame.y0 - mm.y, mm.y - frame.y1].some((d) => Math.abs(d - r) < 1e-6), 'on a spawn line');
        entered++;
      }
      // at the end of every tick the client has been told of every monster there is
      for (const mm of st.monsters) assert.ok(told.has(mm.id), `SEED=${SEED}: ${stage} monster ${mm.id} not told of in the tick it entered`);
    }
    assert.ok(ended, `SEED=${SEED}: ${stage}: the idle wizard failed (no hang)`);
    assert.ok(entered > 0);
    const endAt = g.log.findIndex(({ m }) => m.t === 'dgEnd');
    const end = g.log[endAt]!.m;
    assert.ok(end.t === 'dgEnd' && end.result === 'failed');
    assert.equal(endAt, g.log.length - 1, `SEED=${SEED}: ${stage}: nothing follows the dgEnd`);
  }
});

test('full view, fake room: a submit naming a monster still outside the frame hits it — dgBolt and its dgRename, no second dgSpawn', () => {
  const g = room('woods-1');
  const sp = g.waitFor((m) => m.t === 'dgSpawn', 20_000, 'the first monster');
  assert.ok(sp.m.t === 'dgSpawn');
  const target = sp.m.monster;
  assert.ok(far(g.st().circles, target));
  const from = g.log.length;
  g.submit(target.name);
  assert.deepEqual(
    g.log.slice(from).map(({ m }) => (m.t === 'dgRename' ? `dgRename:${m.on}` : m.t)),
    ['dgBolt', 'dgRename:monster'],
    `SEED=${SEED}`,
  );
  checkTold(g.log);
});

test('full view, fake room: a sporebloom — dgSpawn as it enters, then dgWindup (shot, `from` where it stands) → dgStrike with no exposedUntil, wherever it rooted', () => {
  // woods-2's second wave brings sporeblooms; they root at their range (500) from the wizard's circle: past the old vision
  const g = room('woods-2', { firstWave: 1 });
  const shot = g.waitFor((m) => m.t === 'dgWindup' && m.attack === 'shot', 60_000, 'a spore');
  assert.ok(shot.m.t === 'dgWindup');
  const id = shot.m.monsterId;
  const bloom = g.st().monsters.find((m) => m.id === id)!;
  assert.ok(shot.m.from && Math.hypot(shot.m.from.x - bloom.x, shot.m.from.y - bloom.y) < 1e-6, 'from where it stands');
  const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 5000, 'its spore');
  assert.ok(strike.m.t === 'dgStrike' && strike.m.attack === 'shot' && !('exposedUntil' in strike.m));
  assert.equal(strike.at, shot.m.landsAt);
  const mine = about(g.log, id).map(({ m }) => m.t);
  assert.equal(mine[0], 'dgSpawn', `SEED=${SEED}: ${mine}`);
  assert.equal(mine.filter((t) => t === 'dgSpawn').length, 1);
  assert.ok(mine.indexOf('dgWindup') < mine.indexOf('dgStrike'));
  assert.equal(g.st().monsters.find((m) => m.id === id) && 'exposedUntil' in g.st().monsters.find((m) => m.id === id)!, false);
  // the model draws its flight from the messages alone
  const model = new DungeonModel();
  for (const { m, at } of g.log) {
    if (m === strike.m) assert.deepEqual(model.shotsAt(strike.at - 1), [{ id, from: shot.m.from, circleId: shot.m.circleId, landsAt: shot.m.landsAt }]);
    model.apply(m, at);
  }
  assert.equal(model.shotsAt(strike.at).some((s) => s.id === id && s.landsAt === shot.m.landsAt), false, 'landed');
  checkTold(g.log);
});

test('full view, fake room: the greathorn — dgSpawn as it enters (the big bar with it), then dgWindup (charge, its line) → dgStrike', () => {
  const g = room('woods-2', { firstWave: STAGES['woods-2'].bossWave });
  g.st().wizard.circleId = 0;
  const sp = g.waitFor((m) => m.t === 'dgSpawn' && m.monster.kind === 'stag', 20_000, 'the greathorn');
  assert.ok(sp.m.t === 'dgSpawn');
  const id = sp.m.monster.id;
  const model = new DungeonModel();
  for (const { m, at } of g.log) model.apply(m, at);
  assert.equal(model.monsters.get(id)?.boss, true, 'the big bar from its dgSpawn, outside the frame');
  const w = g.waitFor((m) => m.t === 'dgWindup' && m.attack === 'charge', 60_000, 'its first charge');
  assert.ok(w.m.t === 'dgWindup' && w.m.monsterId === id && w.m.line);
  const strike = g.waitFor((m) => m.t === 'dgStrike' && m.monsterId === id, 10_000, 'the dash through the circle');
  assert.ok(strike.m.t === 'dgStrike' && strike.m.attack === 'charge');
  const mine = about(g.log, id).map(({ m }) => m.t);
  assert.equal(mine[0], 'dgSpawn', `SEED=${SEED}: ${mine}`);
  assert.equal(mine.filter((t) => t === 'dgSpawn').length, 1);
  checkTold(g.log);
});

test('full view, fake room: a stumpback far from every circle — its summon’s dgWindup is sent, and its mosslings’ dgSpawn (`from` its id) come at landsAt', () => {
  const g = room('woods-1', { firstWave: STAGES['woods-1'].bossWave });
  const sp = g.waitFor((m) => m.t === 'dgSpawn' && m.monster.kind === 'stump', 20_000, 'the stumpback');
  assert.ok(sp.m.t === 'dgSpawn');
  const id = sp.m.monster.id;
  const sm = MONSTERS.stump.summon!;
  const w = g.waitFor((m) => m.t === 'dgWindup' && m.attack === 'summon' && m.monsterId === id, sm.firstMs + 2000, 'its first summon');
  assert.ok(w.m.t === 'dgWindup');
  // (it walks 30 a second from outside the frame: still far out)
  assert.ok(far(g.st().circles, g.st().monsters.find((m) => m.id === id)!), `SEED=${SEED}: still far from every circle`);
  const landsAt = w.m.landsAt;
  const kid = g.waitFor((m) => m.t === 'dgSpawn' && m.from === id, sm.telegraphMs + 2000, 'a summoned moss');
  assert.equal(kid.at, landsAt, 'told of the moment it comes out');
  checkTold(g.log);
});

// ---------------------------------------------------------------- the model and what the scene draws from it

function welcome(stage: StageId, extra: Partial<DungeonState> = {}): DungeonState {
  const def = STAGES[stage];
  return {
    stage,
    phase: 'playing',
    phaseEndsAt: 0,
    now: 1000,
    wave: 0,
    waveEndsAt: 30_000,
    playStartedAt: 1000,
    clearedAt: 0,
    circles: def.circles.map((c, id) => ({ id, x: c.x, y: c.y, name: `c${id}xx`, nextName: `n${id}xx`, graceNames: [] })),
    monsters: [],
    wizard: { nick: 'You', weapon: 'wand', level: 1, hp: 1500, hpMax: 1500, attack: 100, rage: 0, input: '', circleId: def.start, teleportTo: null, teleportAt: 0, landedAt: 1000, shieldUntil: 0, shieldBroken: false, shieldCdUntil: 0, cosmetics: NO_COSMETICS },
    bolts: [],
    scorches: [],
    vines: [],
    inscription: null,
    ...extra,
  };
}

const monster = (id: number, kind: DungeonMonster['kind'], path: [number, number][], at: number, speed = MONSTERS[kind].speed): DungeonMonster => ({
  id,
  kind,
  x: path[0]![0],
  y: path[0]![1],
  move: { at, speed, path },
  hp: MONSTERS[kind].hp,
  hpMax: MONSTERS[kind].hp,
  name: 'lamp',
  graceNames: [],
  windup: null,
  frostStacks: 0,
  frozenUntil: 0,
  stunnedUntil: 0,
});

test('full view, scene rules: a monster farther than 400 from every circle is known as soon as its dgSpawn arrives — its body whole (in over APPEAR_MS, then opaque) and its name showing, wherever it walks; every update applies', () => {
  for (const stage of Object.keys(STAGES) as StageId[]) {
    const def = STAGES[stage];
    const m = new DungeonModel();
    m.apply({ t: 'dgWelcome', state: welcome(stage) }, 1000);
    const frame = camera(def.circles).frame;
    // entering on the left spawn line, walking in along the frame's edge region: never within 400 of a circle
    const y = (frame.y0 + frame.y1) / 2;
    const path: [number, number][] = [[frame.x0 - 62, y], [frame.x0 + 60, y]];
    m.apply({ t: 'dgSpawn', monster: monster(7, 'mossling', path, 1000, 100) }, 1000);
    const mm = m.monsters.get(7);
    assert.ok(mm, 'known at once');
    for (const t of [1000, 1500, 2220, 5000]) {
      const p = m.monsterAt(7, t)!;
      assert.ok(far(m.circles, p), `${stage}: far from every circle at ${t}`);
      assert.equal(plateShown(mm.name), true, 'named');
    }
    assert.deepEqual(m.drainFx().filter((f) => f.kind === 'spawn'), [{ kind: 'spawn', id: 7 }]);
    m.apply({ t: 'dgRename', on: 'monster', id: 7, name: 'fern', graceNames: [], at: 3000 }, 3000);
    m.apply({ t: 'dgStatus', monsterId: 7, frostStacks: 1, frozenUntil: 0, stunnedUntil: 0, at: 3000 }, 3000);
    assert.equal(mm.name, 'fern');
    assert.equal(mm.frostStacks, 1);
    assert.equal(plateShown(mm.name), true);
    // a welcome back to a run: its monsters known the same
    const r = new DungeonModel();
    r.apply({ t: 'dgWelcome', state: welcome(stage, { monsters: [monster(8, 'bloom', [[frame.x0 + 10, y]], 1000)] }) }, 1000);
    assert.ok(r.monsters.has(8) && plateShown(r.monsters.get(8)!.name));
  }
  // the body: nothing to do with where it is — in over APPEAR_MS from the first frame it is drawn, opaque from then on
  assert.equal(appearK(0), 0);
  assert.equal(appearK(APPEAR_MS / 2), 0.5);
  assert.equal(appearK(APPEAR_MS), 1);
  assert.equal(appearK(60_000), 1);
  assert.ok(APPEAR_MS >= 150 && APPEAR_MS <= 250, 'about 0.2 s');
  // a name put away (a doomed monster) shows nothing
  assert.equal(plateShown(''), false);
});

test('full view, scene rules: a spore’s flight and a charge’s line come from their monster’s dgWindup and end with its dgStrike (which carries the line); a wind-up of a monster the model does not know is ignored', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome('woods-2') }, 1000);
  m.apply({ t: 'dgSpawn', monster: monster(40, 'bloom', [[600, 1500]], 1000) }, 1000);
  m.apply({ t: 'dgSpawn', monster: monster(60, 'stag', [[1200, 350]], 1000) }, 1000);
  m.drainFx();
  m.apply({ t: 'dgWindup', monsterId: 40, attack: 'shot', circleId: 2, landsAt: 4000, from: { x: 600, y: 1500 } }, 2000);
  assert.deepEqual(m.shotsAt(3000), [{ id: 40, from: { x: 600, y: 1500 }, circleId: 2, landsAt: 4000 }]);
  assert.deepEqual(m.shotsAt(4000), [], 'landed');
  assert.deepEqual(m.drainFx(), [{ kind: 'windup', id: 40, attack: 'shot', circleId: 2, landsAt: 4000 }]);
  m.apply({ t: 'dgStrike', monsterId: 40, attack: 'shot', circleId: 2, result: 'hit', dmg: 90, hp: 1410, rage: 9 }, 4000);
  assert.equal(m.monsters.get(40)!.windup, null);
  assert.equal(m.wizard!.hp, 1410);
  assert.equal('exposedUntil' in m.monsters.get(40)!, false);
  const line = { from: [1200, 350] as [number, number], to: [1200, 1250] as [number, number], dashAt: 6000 };
  m.apply({ t: 'dgWindup', monsterId: 60, attack: 'charge', circleId: 0, landsAt: 6500, line }, 5000);
  assert.deepEqual(m.chargeLines(), [{ id: 60, circleId: 0, line, radius: MONSTERS.stag.radius }]);
  m.drainFx();
  m.apply({ t: 'dgStrike', monsterId: 60, attack: 'charge', circleId: 0, result: 'missed', dmg: 0, hp: 1410, rage: 9 }, 6500);
  assert.deepEqual(m.chargeLines(), []);
  const s = m.drainFx().find((f) => f.kind === 'strike');
  assert.ok(s && s.kind === 'strike' && s.line && s.line.dashAt === 6000);
  // never sent (docs/SPEC-pve-full-view.md §4): an id with no dgSpawn — nothing drawn, nothing kept, no throw
  m.apply({ t: 'dgWindup', monsterId: 99, attack: 'shot', circleId: 2, landsAt: 9000, from: { x: 1, y: 2 } }, 7000);
  m.apply({ t: 'dgWindup', monsterId: 98, attack: 'charge', circleId: 0, landsAt: 9000, line }, 7000);
  assert.deepEqual([m.shotsAt(8000), m.chargeLines(), m.drainFx()], [[], [], []]);
  assert.equal(m.monsters.has(99), false);
});

test('stump summon, scene rules: the telegraph shows from its dgWindup to landsAt, not while held; a control’s cancel takes it at once; it is over by its landsAt (the next dgTick drops it)', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome('woods-1') }, 1000);
  m.apply({ t: 'dgSpawn', monster: monster(3, 'stump', [[1600, 1300]], 1000) }, 1000);
  m.apply({ t: 'dgWindup', monsterId: 3, attack: 'summon', circleId: -1, landsAt: 3500 }, 2000);
  const mm = m.monsters.get(3)!;
  assert.equal(summonAt(mm, 2000), 0);
  assert.equal(summonAt(mm, 2750), 0.5);
  assert.equal(summonAt(mm, 3500), null, 'over at landsAt');
  m.apply({ t: 'dgTick', now: 3600, hp: 1500, rage: 0, monsters: [[3, 1500]] }, 3600);
  assert.equal(mm.windup, null, 'dropped once over (no dgStrike for a summon)');
  // the next one, cancelled by a freeze
  m.apply({ t: 'dgWindup', monsterId: 3, attack: 'summon', circleId: -1, landsAt: 15_000 }, 13_500);
  assert.ok(summonAt(mm, 14_000)! > 0);
  m.apply({ t: 'dgStatus', monsterId: 3, frostStacks: 0, frozenUntil: 17_000, stunnedUntil: 0, cancelled: 'summon', at: 14_000 }, 14_000);
  assert.equal(summonAt(mm, 14_000), null, 'cancelled: gone at once');
  // (held without a cancel — never sent so — would hide it too)
  assert.equal(summonAt({ ...mm, windup: { attack: 'summon', circleId: -1, landsAt: 20_000 }, stunnedUntil: 19_000 }, 18_000), null);
  // a kind that does not summon never shows one
  assert.equal(summonAt({ kind: 'mossling', windup: { attack: 'summon', circleId: -1, landsAt: 20_000 }, frozenUntil: 0, stunnedUntil: 0 }, 19_000), null);
});

test('full view, fake room: a wizard who shoots any name the model knows (and teleports now and then) clears every stage; every message keeps the order', () => {
  for (const stage of Object.keys(STAGES) as StageId[]) {
    const g = room(stage);
    const model = new DungeonModel();
    const rng = seeded(SEED ^ 0xc1ea);
    let read = 0;
    let next = 0;
    for (let i = 0; i < 40_000 && g.st().phase !== 'inscription'; i++) {
      g.tick();
      for (; read < g.log.length; read++) model.apply(g.log[read]!.m, g.log[read]!.at);
      // the model's monsters are the room's, every tick
      assert.deepEqual([...model.monsters.keys()].sort((a, b) => a - b), g.st().monsters.map((m) => m.id).sort((a, b) => a - b), `SEED=${SEED}: ${stage}`);
      if (model.phase !== 'playing' || g.now() < next) continue;
      next = g.now() + 250 + rng() * 500;
      const seen = [...model.monsters.values()].filter((m) => plateShown(m.name));
      const w = model.wizard!;
      if (seen.length && rng() < 0.9) g.submit(seen[Math.floor(rng() * seen.length)]!.name);
      else if (w.teleportTo === null) {
        const others = model.circles.filter((c) => c.id !== w.circleId);
        g.submit(others[Math.floor(rng() * others.length)]!.name);
      }
    }
    assert.equal(g.st().phase, 'inscription', `SEED=${SEED}: ${stage} cleared`);
    checkTold(g.log);
  }
});
