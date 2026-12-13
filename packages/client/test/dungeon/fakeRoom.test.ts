import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  DUNGEON,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  FROST_THAW_SHATTER_DMG,
  MONSTERS,
  RAGE_MAX,
  RAGE_MISS,
  SHIELD_MS,
  SHOT_BASE_MS,
  SHOT_SPEED,
  STAGES,
  TELEPORT_DELAY_MS,
  VINE_DPS_PER_LAYER,
  VINE_LIFESTEAL,
  VINE_WAKE_MS,
  WEAPONS,
  moveAt,
  moveEnd,
  scaledDamage,
  spawnEdge,
  summarize,
  walkSpeed,
  type DungeonBolt,
  type DungeonS2C,
  type DungeonState,
  type DungeonWeaponId,
  type MatchEvent,
  type MonsterMove,
} from '@typewizard/shared';
import { FAKE_TICK_MS, FakeDungeonRoom, restOfPath, route } from '../../src/dungeon/fakeRoom.js';

/**
 * docs/SPEC-pve-m1-slice.md §2.2, docs/SPEC-pve-m2-stage1.md: the fake room speaks the contract (messages, their order) and
 * follows the rules closely enough for the screen: the whole first stage, sides, the stumpback's blows and summons
 * (docs/SPEC-pve-stump-summon.md), places for two sizes, ways that only `moveAt` reads, the inscription and dgEnd's numbers.
 * What the client is told and when (docs/SPEC-pve-full-view.md §4: every monster from the moment it enters) is
 * fullView.test.ts's.
 */

/** A new seed every run unless SEED is set (the server tests' rule): a failure prints how to replay it. */
const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000);
afterEach((t) => {
  if (!t.passed) console.log(`# ${t.name} failed — replay with SEED=${SEED} npm test`);
});

const DEF = STAGES['woods-1'];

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

function room(weapon: DungeonWeaponId = 'wand', seed = SEED, firstWave = 0) {
  let now = 1_000_000;
  const out: DungeonS2C[] = [];
  /** Every monster's latest way as the messages told it (dgSpawn, then dgMove), and all of them in order. */
  const moves = new Map<number, MonsterMove>();
  const history = new Map<number, MonsterMove[]>();
  const r = new FakeDungeonRoom(
    () => now,
    seeded(seed),
    (m) => {
      if (m.t === 'dgSpawn') moves.set(m.monster.id, m.monster.move);
      if (m.t === 'dgMove') moves.set(m.monsterId, m.move);
      if (m.t === 'dgSpawn' || m.t === 'dgMove') {
        const id = m.t === 'dgSpawn' ? m.monster.id : m.monsterId;
        history.set(id, [...(history.get(id) ?? []), m.t === 'dgSpawn' ? m.monster.move : m.move]);
      }
      out.push(m);
    },
    undefined,
    firstWave,
  );
  const step = (ms: number) => {
    for (let t = 0; t < ms; t += FAKE_TICK_MS) {
      now += FAKE_TICK_MS;
      r.tick();
    }
  };
  const take = () => out.splice(0);
  const submit = (text: string) => r.receive({ t: 'submit', text, cts: 0 });
  r.receive({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon });
  return { r, out, step, take, submit, moves, history, now: () => now, st: () => r.state! };
}
type Room = ReturnType<typeof room>;

/** Until the first monster is out (and the countdown is over). */
function toFirstMonster(g: Room) {
  for (let i = 0; i < 200 && !g.st().monsters.length; i++) g.step(FAKE_TICK_MS);
  assert.ok(g.st().monsters.length > 0, `SEED=${SEED}: a monster came out`);
}

const kinds = (ms: DungeonS2C[]) =>
  ms.filter((m) => m.t !== 'dgTick').map((m) => (m.t === 'dgAction' ? `dgAction:${m.kind}` : m.t === 'dgRename' ? `dgRename:${m.on}` : m.t === 'dgFeedback' ? `dgFeedback:${m.kind}` : m.t === 'dgWindup' || m.t === 'dgStrike' ? `${m.t}:${m.attack}` : m.t));

const nearest = (st: DungeonState, pred: (m: DungeonState['monsters'][number]) => boolean = () => true) => {
  const home = st.circles[st.wizard.circleId]!;
  return st.monsters.filter((m) => m.name && pred(m)).sort((a, b) => Math.hypot(a.x - home.x, a.y - home.y) - Math.hypot(b.x - home.x, b.y - home.y))[0];
};

/** HP kept full, every mossling shot at once, until the stumpback is out. */
function toBoss(g: Room) {
  for (let i = 0; i < 6000; i++) {
    g.step(FAKE_TICK_MS);
    g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
    const st = g.st();
    if (st.monsters.some((m) => m.kind === 'stump')) return st.monsters.find((m) => m.kind === 'stump')!;
    const m = nearest(st);
    if (m && st.phase === 'playing') g.submit(m.name);
  }
  assert.fail(`SEED=${SEED}: the stumpback never came`);
}

test('fake room: a start with a weapon outside DUNGEON_WEAPONS (or an unknown stage) gets no answer', () => {
  const out: DungeonS2C[] = [];
  const r = new FakeDungeonRoom(() => 0, seeded(SEED), (m) => out.push(m));
  r.receive({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'sword' as DungeonWeaponId });
  r.receive({ t: 'dungeon', op: 'start', stage: 'nowhere' as 'woods-1', weapon: 'wand' });
  assert.equal(out.length, 0);
});

test('fake room: dgWelcome first (countdown, three circles named within circleNameLen, the wizard on the start circle, no inscription); then playing and wave 0', () => {
  const g = room();
  const [w] = g.take();
  assert.equal(w!.t, 'dgWelcome');
  if (w!.t !== 'dgWelcome') return;
  assert.equal(w.state.phase, 'countdown');
  assert.equal(w.state.wave, -1);
  assert.equal(w.state.inscription, null);
  assert.equal(w.state.circles.length, DEF.circles.length);
  assert.equal(w.state.wizard.circleId, DEF.start);
  const names = w.state.circles.flatMap((c) => [c.name, c.nextName]);
  assert.equal(new Set(names).size, names.length, 'names and next names all differ');
  for (const n of names) assert.ok(n.length >= DEF.circleNameLen[0] && n.length <= DEF.circleNameLen[1], `M2 §4.4: ${n}`);
  g.step(DUNGEON.COUNTDOWN_MS + FAKE_TICK_MS);
  const ks = kinds(g.take());
  assert.deepEqual(ks.slice(0, 3), ['dgPhase', 'dgWave', 'dgSpawn'], `SEED=${SEED}`);
});

test('fake room: route() bends round every circle in the way — no segment cuts into one, it ends at the goal', () => {
  const rnd = seeded(SEED);
  const discs = DEF.circles.map((c) => ({ x: c.x, y: c.y, r: DUNGEON.CIRCLE_R + 20 }));
  const segIn = (a: number[], b: number[], d: { x: number; y: number; r: number }) => {
    const vx = b[0]! - a[0]!;
    const vy = b[1]! - a[1]!;
    const l2 = vx * vx + vy * vy;
    const t = l2 ? Math.max(0, Math.min(1, ((d.x - a[0]!) * vx + (d.y - a[1]!) * vy) / l2)) : 0;
    return Math.hypot(a[0]! + t * vx - d.x, a[1]! + t * vy - d.y) < d.r - 1e-6;
  };
  for (let i = 0; i < 400; i++) {
    const pick = () => {
      for (;;) {
        const p = { x: rnd() * DEF.field.w, y: rnd() * DEF.field.h };
        if (discs.every((d) => Math.hypot(p.x - d.x, p.y - d.y) >= d.r)) return p;
      }
    };
    const from = pick();
    // half the time a goal on a circle's rim (a place at its edge)
    let goal = pick();
    if (i % 2) {
      const d = discs[i % 3]!;
      const a = rnd() * Math.PI * 2;
      goal = { x: d.x + d.r * Math.cos(a), y: d.y + d.r * Math.sin(a) };
    }
    const path = route(from, goal, discs);
    assert.deepEqual(path[0], [from.x, from.y]);
    assert.deepEqual(path[path.length - 1], [goal.x, goal.y]);
    for (let k = 1; k < path.length; k++) for (const d of discs) assert.ok(!segIn(path[k - 1]!, path[k]!, d), `SEED=${SEED} #${i}: segment ${k} cuts into a circle`);
  }
});

test('fake room: every wave enters from the sides its data names, at the times it names (M2 §2.1, §2.2; docs/SPEC-pve-view-35.md §3: the boss wave’s two mosslings at 8 and 14 s too)', () => {
  const g = room();
  const seen: { wave: number; side: string; at: number }[] = [];
  let wave = -1;
  const waveStart: number[] = [];
  // until the boss wave's last spawn is in (the stumpback, then its wave's own two mosslings: the wave is not cleared before)
  const bossSpawns = DEF.waves[DEF.bossWave!]!.spawns;
  assert.deepEqual(bossSpawns.map((s) => [s.atMs, s.kind, s.side]), [[0, 'stump', 'top'], [8000, 'mossling', 'left'], [14_000, 'mossling', 'right']]);
  for (let i = 0; i < 6000 && seen.filter((x) => x.wave === DEF.bossWave).length < bossSpawns.length; i++) {
    g.step(FAKE_TICK_MS);
    g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
    for (const m of g.take()) {
      if (m.t === 'dgWave') {
        wave = m.wave;
        waveStart[wave] = g.now();
      }
      if (m.t === 'dgSpawn' && m.from === undefined) {
        const { x, y } = m.monster;
        const r = MONSTERS[m.monster.kind].radius;
        // docs/SPEC-pve-vision.md §3: on that side's spawn line (just outside the camera's frame)
        const st = g.st();
        const side =
          (['top', 'right', 'bottom', 'left'] as const).find((sd) => {
            const [a, b] = spawnEdge(st.circles, sd, r);
            return sd === 'top' || sd === 'bottom' ? Math.abs(y - a.y) < 1e-6 && x >= a.x - 1e-6 && x <= b.x + 1e-6 : Math.abs(x - a.x) < 1e-6 && y >= a.y - 1e-6 && y <= b.y + 1e-6;
          }) ?? '?';
        seen.push({ wave, side, at: g.now() - waveStart[wave]! });
        const home = g.st().circles[g.st().wizard.circleId]!;
        assert.ok(Math.hypot(x - home.x, y - home.y) >= DUNGEON.SPAWN_MIN_DIST, `SEED=${SEED}: (${x}, ${y}) too near the wizard`);
      }
    }
    // shoot the newest out: waves clear early, and the next waves come sooner
    const m = nearest(g.st());
    if (m) g.submit(m.name);
  }
  for (const [w, def] of DEF.waves.entries()) {
    const got = seen.filter((s) => s.wave === w);
    assert.equal(got.length, def.spawns.length, `SEED=${SEED}: wave ${w + 1} count`);
    for (const [i, sp] of def.spawns.entries()) {
      assert.equal(got[i]!.side, sp.side, `SEED=${SEED}: wave ${w + 1} #${i + 1} side`);
      assert.ok(got[i]!.at >= sp.atMs && got[i]!.at < sp.atMs + 2 * FAKE_TICK_MS, `SEED=${SEED}: wave ${w + 1} #${i + 1} at ${got[i]!.at} (data ${sp.atMs})`);
    }
  }
});

test('fake room: a shot is dgBolt then the monster\'s dgRename; a bolt enough to fell it empties the name; the arrival is dgBoltResult then dgGone; chars counts it', () => {
  const g = room();
  toFirstMonster(g);
  g.take();
  const st = g.st();
  const m = st.monsters[0]!;
  const home = st.circles[st.wizard.circleId]!;
  const name = m.name;
  const at = moveAt(g.moves.get(m.id)!, g.now());
  g.submit(name);
  const ms = g.take();
  assert.deepEqual(kinds(ms), ['dgBolt', 'dgRename:monster'], `SEED=${SEED}`);
  const bolt = ms[0]!.t === 'dgBolt' ? ms[0]!.bolt : null;
  assert.ok(bolt);
  // §4.3: aimed where moveAt puts it now; the flight time fixed at the launch
  assert.ok(Math.abs(bolt.x - at.x) < 1e-9 && Math.abs(bolt.y - at.y) < 1e-9);
  const d = Math.hypot(at.x - home.x, at.y - home.y);
  assert.equal(bolt.arriveAt - bolt.launchAt, Math.round((SHOT_BASE_MS + d / SHOT_SPEED) / WEAPONS.wand.speedMul));
  const rn = ms[1]!;
  assert.ok(rn.t === 'dgRename' && rn.name === '' && rn.graceNames.length === 0);
  g.submit(name);
  assert.deepEqual(kinds(g.take()), ['dgMiss'], 'its old name no longer counts');
  g.step(bolt.arriveAt - g.now() + FAKE_TICK_MS);
  const after = kinds(g.take()).filter((k) => k === 'dgBoltResult' || k === 'dgGone' || k === 'dgScorch');
  assert.deepEqual(after.slice(0, 2), ['dgBoltResult', 'dgGone'], `SEED=${SEED}`);
  g.r.receive({ t: 'dungeon', op: 'set', hp: 0 });
  const end = g.take().find((x) => x.t === 'dgEnd');
  assert.ok(end && end.t === 'dgEnd');
  assert.equal(end.chars, name.length, 'the shot counts its letters, the typo none');
  assert.equal(end.submits, 2);
  assert.equal(end.misses, 1);
});

test('fake room: the fire staff\'s arrival is dgBoltResult, dgScorch (SCORCH_R), dgGone', () => {
  const g = room('fire');
  toFirstMonster(g);
  g.take();
  const m = g.st().monsters[0]!;
  g.submit(m.name);
  const bolt = g.take().find((x) => x.t === 'dgBolt');
  assert.ok(bolt && bolt.t === 'dgBolt');
  g.step(bolt.bolt.arriveAt - g.now() + FAKE_TICK_MS);
  const ms = g.take();
  const seq = kinds(ms).filter((k) => k === 'dgBoltResult' || k === 'dgGone' || k === 'dgScorch');
  assert.deepEqual(seq.slice(0, 3), ['dgBoltResult', 'dgScorch', 'dgGone'], `SEED=${SEED}`);
  const sc = ms.find((x) => x.t === 'dgScorch');
  assert.ok(sc && sc.t === 'dgScorch' && sc.scorch.r === DUNGEON.SCORCH_R);
});

test('fake room: another circle is teleportBegin then its dgRename, landing TELEPORT_DELAY_MS later (every monster gets a new way); my own is a shield, again on cooldown only dgFeedback', () => {
  const g = room();
  toFirstMonster(g);
  g.step(2000);
  g.take();
  const st = g.st();
  const other = st.circles.find((c) => c.id !== st.wizard.circleId)!;
  g.submit(other.name);
  let ms = g.take();
  assert.deepEqual(kinds(ms), ['dgAction:teleportBegin', 'dgRename:circle']);
  const tb = ms[0]!;
  assert.ok(tb.t === 'dgAction' && tb.at! - tb.startedAt! === TELEPORT_DELAY_MS && tb.to === other.id);
  const rn = ms[1]!;
  assert.ok(rn.t === 'dgRename' && rn.id === other.id && rn.nextName !== undefined && rn.graceNames.length === 1);
  g.step(TELEPORT_DELAY_MS + FAKE_TICK_MS);
  ms = g.take();
  assert.ok(kinds(ms).includes('dgAction:teleport'));
  assert.equal(st.wizard.circleId, other.id);
  // M2 §3.4: the landing turns every monster — a dgMove each, right after it
  const turned = new Set(ms.filter((m) => m.t === 'dgMove').map((m) => (m.t === 'dgMove' ? m.monsterId : 0)));
  for (const m of st.monsters) assert.ok(turned.has(m.id), `SEED=${SEED}: monster ${m.id} got a new way`);
  const mine = st.circles.find((c) => c.id === st.wizard.circleId)!;
  g.submit(mine.name);
  assert.deepEqual(kinds(g.take()), ['dgAction:shield', 'dgRename:circle']);
  g.submit(mine.name);
  assert.deepEqual(kinds(g.take()), ['dgFeedback:shieldCd']);
});

test('fake room: CAPS without full resonance is dgFeedback rageNotFull then a dgMiss that takes nothing; a typo takes RAGE_MISS', () => {
  const g = room();
  g.step(DUNGEON.COUNTDOWN_MS + FAKE_TICK_MS);
  g.take();
  const st = g.st();
  st.wizard.rage = 50;
  const other = st.circles.find((c) => c.id !== st.wizard.circleId)!;
  g.submit(other.name.toUpperCase());
  const ms = g.take();
  assert.deepEqual(kinds(ms), ['dgFeedback:rageNotFull', 'dgMiss']);
  assert.ok(ms[1]!.t === 'dgMiss' && ms[1]!.rage === 50);
  g.submit('zzzzqq');
  const miss = g.take()[0]!;
  assert.ok(miss.t === 'dgMiss' && miss.rage === 50 - RAGE_MISS);
  st.wizard.rage = RAGE_MAX;
  g.submit('zzzzqq');
  const full = g.take()[0]!;
  assert.ok(full.t === 'dgMiss' && full.rage === RAGE_MAX, 'full resonance does not drop');
});

test('fake room: the ultimates — at a monster, at another circle, on myself (fire leaves the big scorch round me)', () => {
  const g = room('fire');
  toFirstMonster(g);
  g.take();
  const st = g.st();
  st.wizard.rage = RAGE_MAX;
  g.submit(st.monsters[0]!.name.toUpperCase());
  let ms = g.take();
  assert.deepEqual(kinds(ms), ['dgAction:ult', 'dgBolt', 'dgRename:monster']);
  assert.ok(ms[0]!.t === 'dgAction' && ms[0]!.to === -1 && ms[0]!.rage === 0);
  assert.ok(ms[1]!.t === 'dgBolt' && ms[1]!.bolt.ult);

  st.wizard.rage = RAGE_MAX;
  const other = st.circles.find((c) => c.id !== st.wizard.circleId)!;
  g.submit(other.name.toUpperCase());
  ms = g.take();
  assert.deepEqual(kinds(ms), ['dgAction:ult', 'dgBolt', 'dgRename:circle']);
  assert.ok(ms[0]!.t === 'dgAction' && ms[0]!.to === other.id);
  assert.ok(ms[1]!.t === 'dgBolt' && ms[1]!.bolt.monsterId === null && ms[1]!.bolt.x === other.x && ms[1]!.bolt.y === other.y);

  st.wizard.rage = RAGE_MAX;
  const mine = st.circles.find((c) => c.id === st.wizard.circleId)!;
  g.submit(mine.name.toUpperCase());
  ms = g.take();
  assert.deepEqual(kinds(ms), ['dgAction:ult', 'dgScorch', 'dgRename:circle']);
  const sc = ms[1]!;
  assert.ok(sc.t === 'dgScorch' && sc.scorch.r === DUNGEON.ULT_SCORCH_R && sc.scorch.x === mine.x && sc.scorch.y === mine.y);
  assert.equal(st.wizard.rage, 0);
});

/**
 * M2 §3.4, §4.5: the room's own positions are exactly `moveAt` of the ways it sent; no way cuts into a circle; any two monsters
 * standing at their places keep radiusA + radiusB + MONSTER_SPACE apart, with both sizes on the field.
 */
function checkInvariants(g: Room) {
  const st = g.st();
  const now = g.now();
  for (const m of st.monsters) {
    const mv = g.moves.get(m.id)!;
    const p = moveAt(mv, now);
    assert.ok(Math.abs(p.x - m.x) < 1e-9 && Math.abs(p.y - m.y) < 1e-9, `SEED=${SEED}: monster ${m.id} is where its messages say`);
    const R = DUNGEON.CIRCLE_R + MONSTERS[m.kind].radius;
    for (const c of st.circles) assert.ok(Math.hypot(m.x - c.x, m.y - c.y) >= R - 1e-6, `SEED=${SEED}: monster ${m.id} inside circle ${c.id}`);
  }
  const places = new Map(g.r.places().map((p) => [p.id, p]));
  const standing = st.monsters.filter((m) => {
    const p = places.get(m.id)!;
    const mv = g.moves.get(m.id)!;
    return p.place && now >= moveEnd(mv) && p.mode !== 'summon' && Math.hypot(m.x - p.place.x, m.y - p.place.y) < 1e-6;
  });
  for (let a = 0; a < standing.length; a++)
    for (let b = a + 1; b < standing.length; b++) {
      const p = standing[a]!;
      const q = standing[b]!;
      const need = MONSTERS[p.kind].radius + MONSTERS[q.kind].radius + DUNGEON.MONSTER_SPACE;
      assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= need - 1e-6, `SEED=${SEED}: ${p.kind} ${p.id} and ${q.kind} ${q.id} crowd each other`);
    }
  return standing;
}

test('fake room: a wizard who never types fails; positions are moveAt of the ways sent; no way enters a circle; standing monsters keep their room', () => {
  const g = room();
  let ended: DungeonS2C | undefined;
  for (let i = 0; i < 4000 && !ended; i++) {
    g.step(FAKE_TICK_MS);
    for (const m of g.out) {
      if (m.t !== 'dgMove' && m.t !== 'dgSpawn') continue;
      const path = m.t === 'dgMove' ? m.move.path : m.monster.move.path;
      const kind = m.t === 'dgSpawn' ? m.monster.kind : g.st().monsters.find((x) => x.id === m.monsterId)!.kind;
      const R = DUNGEON.CIRCLE_R + MONSTERS[kind].radius;
      for (const [x, y] of path) for (const c of g.st().circles) assert.ok(Math.hypot(x - c.x, y - c.y) >= R - 1e-6, `SEED=${SEED}: a way's point inside circle ${c.id}`);
    }
    checkInvariants(g);
    ended = g.out.find((m) => m.t === 'dgEnd');
    g.out.splice(0);
  }
  assert.ok(ended && ended.t === 'dgEnd' && ended.result === 'failed', `SEED=${SEED}: failed`);
});

test('fake room: both sizes crowding one circle — the standing rule holds and the stumpback waits outside until there is room', () => {
  const g = room();
  let most = 0;
  let mixed = false;
  for (let i = 0; i < 5200; i++) {
    g.step(FAKE_TICK_MS);
    g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
    g.out.splice(0);
    const standing = checkInvariants(g);
    most = Math.max(most, standing.length);
    if (standing.some((m) => m.kind === 'stump') && standing.some((m) => m.kind === 'mossling')) mixed = true;
  }
  assert.ok(g.st().monsters.some((m) => m.kind === 'stump'), `SEED=${SEED}: the stumpback came at the fourth wave's limit`);
  assert.ok(most >= 20, `SEED=${SEED}: a crowd stood (${most})`);
  assert.ok(mixed, `SEED=${SEED}: the stumpback stood among mosslings`);
});

/** docs/SPEC-pve-stump-summon.md: the dgSpawns of `stump`'s summons in `ms`, by the dgWindup summon each answers. */
const summonsOf = (ms: DungeonS2C[], id: number) => ms.filter((m) => m.t === 'dgSpawn' && m.from === id);

test('fake room: the stumpback summons firstMs after it entered — a one-point dgMove (it was walking), dgWindup summon (circle -1, telegraphMs), then count mosslings round it and no dgStrike, then on its way (docs/SPEC-pve-stump-summon.md)', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const sm = MONSTERS.stump.summon!;
  let spawn: Extract<DungeonS2C, { t: 'dgSpawn' }> | undefined;
  for (let i = 0; i < 200 && !spawn; i++) spawn = until(g, g.now() + FAKE_TICK_MS).find((m) => m.t === 'dgSpawn' && m.monster.kind === 'stump') as typeof spawn;
  assert.ok(spawn, `SEED=${SEED}: the stumpback came`);
  const id = spawn.monster.id;
  // (a dgSpawn goes out as it enters, its way starting then)
  const born = spawn.monster.move.at;
  let ms: DungeonS2C[] = [];
  let wi = -1;
  for (let i = 0; i < 400 && wi < 0; i++) {
    ms.push(...about(until(g, g.now() + FAKE_TICK_MS), id));
    wi = ms.findIndex((m) => m.t === 'dgWindup');
  }
  const w = ms[wi]!;
  assert.ok(w.t === 'dgWindup' && w.attack === 'summon' && w.circleId === -1, `SEED=${SEED}: ${kinds(ms)}`);
  const at = w.landsAt - sm.telegraphMs;
  assert.ok(at - born >= sm.firstMs && at - born < sm.firstMs + FAKE_TICK_MS, `SEED=${SEED}: first summon ${at - born} ms after it entered`);
  const stop = ms[wi - 1];
  assert.ok(stop && stop.t === 'dgMove' && stop.move.path.length === 1 && stop.move.at === at, `SEED=${SEED}: it stops first (a one-point way)`);
  assert.equal(g.st().monsters.find((m) => m.id === id)!.windup?.attack, 'summon');
  // it stands through the telegraph; at landsAt its mosslings come out, then it walks on
  ms = about(until(g, w.landsAt + 2 * FAKE_TICK_MS), id);
  assert.deepEqual(kinds(ms), ['dgSpawn', 'dgSpawn', 'dgMove'], `SEED=${SEED}`);
  const p = moveAt(stop.move, w.landsAt);
  for (const k of summonsOf(ms, id)) {
    assert.ok(k.t === 'dgSpawn' && k.monster.kind === sm.kind && k.monster.move.at === w.landsAt);
    const { x, y } = k.monster;
    const r = MONSTERS.mossling.radius;
    assert.ok(Math.abs(Math.hypot(x - p.x, y - p.y) - (MONSTERS.stump.radius + r + DUNGEON.MONSTER_SPACE)) < 1e-6, `SEED=${SEED}: on the ring round it`);
    assert.ok(x >= r && x <= DEF.field.w - r && y >= r && y <= DEF.field.h - r, 'on the field');
    for (const c of g.st().circles) assert.ok(Math.hypot(x - c.x, y - c.y) >= DUNGEON.CIRCLE_R + r, 'outside every circle');
  }
  const on = ms[2]!;
  assert.ok(on.t === 'dgMove' && on.move.path.length > 1 && on.move.at === w.landsAt, 'on its way from where it stood');
  assert.equal(g.st().monsters.find((m) => m.id === id)!.windup, null);
});

test('fake room: the summon’s cap — with two of its own out the next brings one; with three out it waits, and starts the tick after one falls; never more than maxAlive of its own; no blow and summon at once (docs/SPEC-pve-stump-summon.md rules 2, 3, 5)', () => {
  const g = room('wand', SEED, DEF.bossWave);
  const sm = MONSTERS.stump.summon!;
  const stump = stumpOut(g);
  const id = stump.id;
  const all: DungeonS2C[] = [];
  const own = () => g.st().monsters.filter((m) => g.r.places().some((p) => p.id === m.id) && g.history.has(m.id)).filter((m) => all.some((x) => x.t === 'dgSpawn' && x.monster.id === m.id && x.from === id));
  /** Steps on, checking the rules on the way: its own never above maxAlive; a summon never starts during a melee wind-up, nor a wind-up during a summon. */
  let melee: number | null = null;
  let summon: number | null = null;
  const go = (t: number) => {
    while (g.now() < t) {
      const ms = until(g, g.now() + FAKE_TICK_MS);
      all.push(...ms);
      for (const m of ms) {
        if (m.t === 'dgWindup' && m.monsterId === id) {
          if (m.attack === 'melee') {
            assert.ok(summon === null || summon <= g.now(), `SEED=${SEED}: a wind-up during a summon`);
            melee = m.landsAt;
          }
          if (m.attack === 'summon') {
            assert.ok(melee === null || melee <= g.now(), `SEED=${SEED}: a summon during a wind-up`);
            summon = m.landsAt;
          }
        }
        if (m.t === 'dgStrike' && m.monsterId === id) melee = null;
      }
      assert.ok(own().length <= sm.maxAlive, `SEED=${SEED}: ${own().length} of its own out`);
    }
  };
  const windups = () => all.filter((m) => m.t === 'dgWindup' && m.monsterId === id && m.attack === 'summon');
  const waitSummons = (n: number) => {
    for (let i = 0; i < 1200 && windups().length < n; i++) go(g.now() + FAKE_TICK_MS);
    assert.ok(windups().length >= n, `SEED=${SEED}: summon ${n}`);
    const w = windups()[n - 1]!;
    go((w.t === 'dgWindup' ? w.landsAt : 0) + FAKE_TICK_MS);
    return w;
  };
  waitSummons(1);
  assert.equal(summonsOf(all, id).length, sm.count, 'the first brings count');
  const w2 = waitSummons(2);
  assert.ok(w2.t === 'dgWindup');
  const first = windups()[0]!;
  assert.ok(first.t === 'dgWindup' && w2.landsAt - sm.telegraphMs - first.landsAt >= sm.everyMs, `SEED=${SEED}: everyMs after the last one completed`);
  assert.equal(summonsOf(all, id).length, sm.count + (sm.maxAlive - sm.count), 'two out: the next brings one');
  assert.equal(own().length, sm.maxAlive);
  // three out: due again everyMs later, it waits
  go(w2.landsAt + sm.everyMs + 1000);
  assert.equal(windups().length, 2, `SEED=${SEED}: none while maxAlive are out`);
  // one falls: the next starts at once
  const victim = own()[0]!;
  g.submit(victim.name);
  let gone = -1;
  for (let i = 0; i < 200 && windups().length < 3; i++) {
    go(g.now() + FAKE_TICK_MS);
    if (gone < 0 && all.some((m) => m.t === 'dgGone' && m.monsterId === victim.id)) gone = g.now();
  }
  assert.ok(gone > 0 && windups().length === 3, `SEED=${SEED}: felled, then a summon`);
  const w3 = windups()[2]!;
  assert.ok(w3.t === 'dgWindup' && w3.landsAt - sm.telegraphMs - gone <= FAKE_TICK_MS, `SEED=${SEED}: right after it fell`);
  go(w3.landsAt + FAKE_TICK_MS);
  assert.equal(own().length, sm.maxAlive, 'back to maxAlive');
  // its own outlive it
  assert.ok(!all.some((m) => (m.t === 'dgWindup' || m.t === 'dgStrike') && m.attack === 'spike'), 'no root spike');
});

test('fake room: a wizard who shoots the nearest monster clears all five waves (healed after each, the boss wave too), then the inscription: wrong words cost nothing, right ones advance, the last ends it; dgEnd’s numbers', () => {
  const g = room();
  let heals = 0;
  let chars = 0;
  let submits = 0;
  let playingAt = 0;
  let inscriptionAt = 0;
  let order: string[] = [];
  for (let i = 0; i < 8000 && !inscriptionAt; i++) {
    g.step(FAKE_TICK_MS);
    g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
    for (const m of g.take()) {
      if (m.t === 'dgWaveCleared') heals++;
      if (m.t === 'dgPhase' && m.phase === 'playing') playingAt = g.now();
      if (m.t === 'dgWaveCleared' || m.t === 'dgPhase') order.push(m.t === 'dgPhase' ? `dgPhase:${m.phase}` : `dgWaveCleared:${m.wave}`);
      if (m.t === 'dgPhase' && m.phase === 'inscription') inscriptionAt = g.now();
    }
    const st = g.st();
    if (st.phase !== 'playing') continue;
    const m = nearest(st);
    if (m) {
      const name = m.name; // (the submit renames it)
      g.submit(name);
      submits++;
      chars += name.length;
    }
  }
  assert.ok(inscriptionAt, `SEED=${SEED}: reached the inscription`);
  assert.equal(heals, DEF.waves.length, 'every wave healed, the boss wave too');
  order = order.slice(-2);
  assert.deepEqual(order, [`dgWaveCleared:${DEF.bossWave}`, 'dgPhase:inscription']);
  const st = g.st();
  assert.equal(st.phase, 'inscription');
  assert.deepEqual(st.inscription, { words: [...DEF.inscription], done: 0 });
  assert.equal(st.bolts.length, 0);
  assert.equal(st.scorches.length, 0);
  // a while later: still there, ticks still go out, no way to fail
  g.step(3000);
  assert.ok(g.take().some((m) => m.t === 'dgTick'));
  g.r.receive({ t: 'dungeon', op: 'set', rage: 50 });
  g.submit('nope');
  const wrong = g.take();
  assert.deepEqual(kinds(wrong), ['dgMiss']);
  assert.ok(wrong[0]!.t === 'dgMiss' && wrong[0]!.rage === 50, 'a wrong word takes no resonance');
  for (const [i, w] of DEF.inscription.entries()) {
    g.submit(i % 2 ? w.toUpperCase() : w); // any case
    const ms = g.take();
    if (i < DEF.inscription.length - 1) assert.deepEqual(ms, [{ t: 'dgInscribe', done: i + 1 }]);
    else {
      assert.deepEqual(kinds(ms), ['dgInscribe', 'dgPhase', 'dgEnd']);
      const end = ms[2]!;
      assert.ok(end.t === 'dgEnd');
      assert.equal(end.result, 'cleared');
      assert.equal(end.ms, inscriptionAt - playingAt, 'the clock stopped at the last wave cleared');
      assert.equal(end.submits, submits, 'the inscription counts in nothing');
      assert.equal(end.misses, 0);
      assert.equal(end.chars, chars);
      assert.equal(end.wave, DEF.bossWave);
      assert.equal(end.dmgTaken >= 0, true);
    }
  }
  g.step(500);
  assert.equal(g.take().length, 0, 'nothing once it has ended');
});

test('fake room: a blow lands on the circle — teleported away before it: missed; shield up: blocked (+RES_BLOCK, the shield breaks); else hit (+HP lost × RES_PER_HP_LOST)', () => {
  const g = room();
  const st = () => g.st();
  const nextWindup = () => {
    for (let i = 0; i < 2000; i++) {
      g.step(FAKE_TICK_MS);
      const w = g.out.find((m) => m.t === 'dgWindup' && m.attack === 'melee' && m.circleId === st().wizard.circleId);
      g.out.splice(0);
      if (w && w.t === 'dgWindup') return w;
    }
    assert.fail(`SEED=${SEED}: no wind-up`);
  };
  const strikeOf = (id: number) => {
    for (let i = 0; i < 100; i++) {
      g.step(FAKE_TICK_MS);
      const s = g.out.find((m) => m.t === 'dgStrike' && m.monsterId === id);
      g.out.splice(0);
      if (s && s.t === 'dgStrike') return s;
    }
    assert.fail(`SEED=${SEED}: no strike`);
  };
  // dodge
  let w = nextWindup();
  st().wizard.hp = st().wizard.hpMax;
  const away = st().circles.find((c) => c.id !== st().wizard.circleId)!;
  const hpBefore = st().wizard.hp;
  const rageBefore = st().wizard.rage;
  g.submit(away.name);
  let s = strikeOf(w.monsterId);
  assert.equal(s.result, 'missed', `SEED=${SEED}`);
  assert.equal(s.attack, 'melee');
  assert.equal(s.hp, hpBefore);
  assert.equal(s.rage, rageBefore, 'dodging gives nothing');
  // blocked
  w = nextWindup();
  const mine = st().circles.find((c) => c.id === st().wizard.circleId)!;
  st().wizard.shieldCdUntil = 0;
  st().wizard.rage = 0;
  g.submit(mine.name);
  s = strikeOf(w.monsterId);
  assert.equal(s.result, 'blocked', `SEED=${SEED}`);
  assert.equal(s.rage, DUNGEON.RES_BLOCK);
  assert.equal(st().wizard.shieldBroken, true);
  // hit
  st().wizard.shieldUntil = 0;
  st().wizard.rage = 0;
  w = nextWindup();
  const hp = st().wizard.hp;
  const rage0 = st().wizard.rage;
  s = strikeOf(w.monsterId);
  assert.equal(s.result, 'hit', `SEED=${SEED}`);
  // (another monster's blow may land in between: at least this one's)
  assert.equal(s.dmg, MONSTERS.mossling.melee!.dmg);
  assert.ok(s.hp <= hp - MONSTERS.mossling.melee!.dmg);
  assert.ok(Math.abs(s.rage - rage0 - (hp - s.hp) * DUNGEON.RES_PER_HP_LOST) < 1e-9, `rage ${rage0} → ${s.rage} for ${hp - s.hp} HP lost`);
});

test('fake room: dgEnd counts every judged submit (both dgFeedback kinds too) but only typos as misses, and only the letters of submits that worked; HP set to 0 fails at once', () => {
  const g = room();
  g.submit('early'); // during the countdown: ignored
  g.step(DUNGEON.COUNTDOWN_MS + FAKE_TICK_MS);
  const st = g.st();
  const mine = st.circles.find((c) => c.id === st.wizard.circleId)!;
  const shieldWord = mine.name;
  g.submit(shieldWord); // shield
  g.submit(st.circles.find((c) => c.id === st.wizard.circleId)!.name); // on cooldown: dgFeedback shieldCd
  g.submit(st.circles.find((c) => c.id !== st.wizard.circleId)!.name.toUpperCase()); // rageNotFull
  g.submit('qqzzx'); // a typo
  g.take();
  g.r.receive({ t: 'dungeon', op: 'set', hp: 0 });
  const ms = g.take();
  assert.deepEqual(kinds(ms), ['dgPhase', 'dgEnd']);
  const end = ms[1]!;
  assert.ok(end.t === 'dgEnd' && end.result === 'failed');
  assert.equal(end.submits, 4);
  assert.equal(end.misses, 1);
  assert.equal(end.chars, shieldWord.length);
  g.step(500);
  assert.equal(g.take().filter((m) => m.t === 'dgTick').length, 0, 'no ticks once it has ended');
});

test('fake room: a scorch that burns a monster low enough for the bolts in flight empties its name; overlapping scorches burn as one', () => {
  const g = room('fire');
  toFirstMonster(g);
  g.take();
  const st = g.st();
  const m = st.monsters[0]!;
  m.hp = m.hpMax = 170; // tougher than a mossling, so one bolt (110) does not doom it
  g.submit(m.name);
  const rn = g.take().find((x) => x.t === 'dgRename');
  assert.ok(rn && rn.t === 'dgRename' && rn.name !== '', 'one 110 bolt does not fell 170 HP: a new name');
  const now = g.now();
  st.scorches.push({ id: 999, x: m.x, y: m.y, r: 500, from: now, until: now + 100_000 }, { id: 998, x: m.x, y: m.y, r: 500, from: now, until: now + 100_000 });
  const hp0 = m.hp;
  g.step(500);
  const lost = hp0 - m.hp;
  assert.ok(lost >= 25 && lost <= 35, `two scorches burn as one: ${lost} in half a second (SCORCH_DPS 60)`);
  let renamed = false;
  for (let i = 0; i < 120 && !renamed && m.hp > 0; i++) {
    g.step(FAKE_TICK_MS);
    renamed = g.take().some((x) => x.t === 'dgRename' && x.on === 'monster' && x.id === m.id && x.name === '');
  }
  assert.ok(renamed, `SEED=${SEED}: the name went once the bolt in flight could fell it`);
});

test('fake room: dgTick every DUNGEON.TICK_SYNC_MS with [id, hp] only (counted in ticks: a timer a millisecond off never skips one)', () => {
  let now = 1_000_000;
  const out: DungeonS2C[] = [];
  const r = new FakeDungeonRoom(() => now, seeded(SEED), (m) => out.push(m));
  r.receive({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'wand' });
  const every = Math.max(1, Math.round(DUNGEON.TICK_SYNC_MS / FAKE_TICK_MS));
  for (let i = 1; i <= 600; i++) {
    now += FAKE_TICK_MS + (i % 2 ? -1 : 1);
    r.receive({ t: 'dungeon', op: 'set', hp: 99_999 }); // kept alive (none after the end)
    r.tick();
    assert.equal(out.filter((m) => m.t === 'dgTick').length, Math.floor(i / every), `tick ${i}`);
  }
  const ticks = out.filter((m) => m.t === 'dgTick');
  const last = ticks[ticks.length - 1]!;
  assert.ok(last.t === 'dgTick' && last.monsters.length > 0 && last.monsters.every((x) => x.length === 2));
});

// ---------------------------------------------------------------- docs/SPEC-pve-staffs.md: the five staffs, the two controls

/** The boss wave started at once (`firstWave`), until the stumpback is out; HP kept full. */
function stumpOut(g: Room) {
  for (let i = 0; i < 200; i++) {
    g.step(FAKE_TICK_MS);
    const s = g.st().monsters.find((m) => m.kind === 'stump');
    if (s) return s;
  }
  assert.fail(`SEED=${SEED}: the stumpback never came`);
}

const keep = (g: Room) => g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });

/** Step (HP kept full) until server time `t`; every message on the way, dgTick left out. */
function until(g: Room, t: number) {
  const out: DungeonS2C[] = [];
  while (g.now() < t) {
    g.step(FAKE_TICK_MS);
    keep(g);
    out.push(...g.take().filter((m) => m.t !== 'dgTick'));
  }
  return out;
}

/** Submit `text`; the dgBolt it made. */
function shoot(g: Room, text: string): DungeonBolt {
  g.submit(text);
  const b = g.take().find((m) => m.t === 'dgBolt');
  assert.ok(b && b.t === 'dgBolt', `SEED=${SEED}: ${text} made a bolt`);
  return b.bolt;
}

/** The messages about monster `id` (and every dgBoltResult at it, dgVine), as `t` names. */
const about = (ms: DungeonS2C[], id: number) =>
  ms.filter((m) => ('monsterId' in m && m.monsterId === id) || (m.t === 'dgSpawn' && m.from === id) || m.t === 'dgVine');

test('fake room: restOfPath — the rest of a way from where it is, the same points ahead', () => {
  const mv: MonsterMove = { at: 1000, speed: 100, path: [[0, 0], [100, 0], [100, 100]] };
  assert.deepEqual(restOfPath(mv, 1000), [[0, 0], [100, 0], [100, 100]]);
  assert.deepEqual(restOfPath(mv, 1500), [[50, 0], [100, 0], [100, 100]]);
  assert.deepEqual(restOfPath(mv, 2500), [[100, 50], [100, 100]]);
  assert.deepEqual(restOfPath(mv, 9000), [[100, 100]]);
});

test('fake room: frost — stacks slow the walk (dgStatus, then the rest of its way at walkSpeed), the third freezes it where it is; held until it runs out, then on its way (docs/SPEC-pve-staffs.md §1.2, §1.3)', () => {
  const g = room('frost', SEED, DEF.bossWave);
  const stump = stumpOut(g);
  g.take();
  const at0 = g.now();
  // three bolts at once (renamed after each): they arrive in one tick, in launch order
  const bolts = [shoot(g, stump.name), shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name), shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name)];
  const t = Math.max(...bolts.map((b) => b.arriveAt));
  assert.ok(t - at0 < MONSTERS.stump.summon!.firstMs, 'they land before its first summon');
  const before = g.moves.get(stump.id)!;
  const ms = about(until(g, t), stump.id);
  assert.deepEqual(kinds(ms), ['dgBoltResult', 'dgStatus', 'dgMove', 'dgBoltResult', 'dgStatus', 'dgMove', 'dgBoltResult', 'dgStatus', 'dgMove'], `SEED=${SEED}`);
  const st = ms.filter((m) => m.t === 'dgStatus');
  const mv = ms.filter((m) => m.t === 'dgMove');
  assert.deepEqual(st.map((m) => m.t === 'dgStatus' && m.frostStacks), [1, 2, 0]);
  let prev = before;
  for (const [i, m] of mv.entries()) {
    assert.ok(m.t === 'dgMove');
    const p = moveAt(prev, m.move.at);
    assert.ok(Math.hypot(m.move.path[0]![0] - p.x, m.move.path[0]![1] - p.y) < 1e-6, `SEED=${SEED}: way ${i} starts where it was`);
    if (i < 2) {
      assert.equal(m.move.speed, walkSpeed(MONSTERS.stump, i + 1), 'slower by a quarter a stack');
      assert.deepEqual(m.move.path.slice(1), prev.path.slice(prev.path.length - (m.move.path.length - 1)), 'the same way on');
    } else assert.equal(m.move.path.length, 1, 'frozen: a one-point way');
    prev = m.move;
  }
  const frozen = st[2]!;
  assert.ok(frozen.t === 'dgStatus' && frozen.frozenUntil === frozen.at + FROST_STACK_FREEZE_MS && frozen.stunnedUntil === 0);
  // held: nothing about it until the freeze runs out (no message says so), then a way on at its own speed (no stacks)
  const held = about(until(g, frozen.frozenUntil - FAKE_TICK_MS), stump.id);
  assert.deepEqual(kinds(held), [], `SEED=${SEED}: still while frozen`);
  const after = about(until(g, frozen.frozenUntil + 2 * FAKE_TICK_MS), stump.id);
  // (the stumpback enters farther off at the 35° camera — docs/SPEC-pve-view-35.md §1 — so on some seeds the bolts land late
  // enough for its first summon, firstMs after it entered, to come due while it is frozen: it then starts the tick after it
  // is let go — a one-point way and the wind-up — and only then)
  const due = before.at + MONSTERS.stump.summon!.firstMs;
  assert.deepEqual(kinds(after), due <= g.now() ? ['dgMove', 'dgMove', 'dgWindup:summon'] : ['dgMove'], `SEED=${SEED}: first summon due ${due - frozen.frozenUntil} ms after the freeze`);
  if (after.length > 1) {
    const [, stop, wu] = after;
    assert.ok(stop!.t === 'dgMove' && stop.move.path.length === 1, 'it stands still to summon');
    assert.ok(wu!.t === 'dgWindup' && wu.landsAt === stop.move.at + MONSTERS.stump.summon!.telegraphMs && stop.move.at > frozen.frozenUntil, 'the summon begins after it is let go');
  }
  const on = after[0]!;
  assert.ok(on.t === 'dgMove' && on.move.speed === MONSTERS.stump.speed && on.move.path.length > 1);
  assert.deepEqual(on.move.path[0], prev.path[0], 'from where it stood');
});

test('fake room: frost — the ultimate freezes; any bolt on the frozen one shatters it (+FROST_THAW_SHATTER_DMG, frozenUntil = now, no stack) and lets it go; a stack fades FROST_STACK_DECAY_MS after the last change', () => {
  const g = room('frost', SEED, DEF.bossWave);
  const stump = stumpOut(g);
  g.take();
  const w = g.st().wizard;
  w.rage = RAGE_MAX;
  const ult = shoot(g, stump.name.toUpperCase());
  const bolt = shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name);
  assert.equal(ult.arriveAt, bolt.arriveAt, 'launched together, aimed at one point');
  const hp0 = g.st().monsters.find((m) => m.id === stump.id)!.hp;
  const ms = about(until(g, bolt.arriveAt), stump.id);
  assert.deepEqual(kinds(ms), ['dgBoltResult', 'dgStatus', 'dgMove', 'dgBoltResult', 'dgStatus', 'dgMove'], `SEED=${SEED}`);
  const [r1, s1, m1, r2, s2, m2] = ms;
  assert.ok(r1!.t === 'dgBoltResult' && r1!.shatter === undefined);
  assert.ok(s1!.t === 'dgStatus' && s1!.frozenUntil === s1!.at + WEAPONS.frost.ult.freezeMs! && s1!.frostStacks === 0);
  assert.ok(m1!.t === 'dgMove' && m1!.move.path.length === 1);
  const shatter = scaledDamage(FROST_THAW_SHATTER_DMG, w.attack);
  assert.ok(r2!.t === 'dgBoltResult' && r2!.shatter === shatter);
  assert.equal(r2!.t === 'dgBoltResult' && r2!.hp, hp0 - scaledDamage(WEAPONS.frost.ult.power!, w.attack) - scaledDamage(WEAPONS.frost.power, w.attack) - shatter);
  assert.ok(s2!.t === 'dgStatus' && s2!.frozenUntil === s2!.at && s2!.frostStacks === 0, 'thawed, no stack');
  assert.ok(m2!.t === 'dgMove' && m2!.move.path.length > 1, 'on its way again');
  // one stack, then it fades
  const b = shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name);
  const hit = about(until(g, b.arriveAt), stump.id).find((m) => m.t === 'dgStatus');
  assert.ok(hit && hit.t === 'dgStatus' && hit.frostStacks === 1);
  const fade = about(until(g, hit.at + FROST_STACK_DECAY_MS + FAKE_TICK_MS), stump.id).filter((m) => m.t === 'dgStatus');
  assert.equal(fade.length, 1, `SEED=${SEED}`);
  assert.ok(fade[0]!.t === 'dgStatus' && fade[0]!.frostStacks === 0 && fade[0]!.at - hit.at >= FROST_STACK_DECAY_MS && fade[0]!.at - hit.at < FROST_STACK_DECAY_MS + FAKE_TICK_MS);
});

test('fake room: a control cancels the blow being wound up — the summon: its telegraph goes, no mosslings, the next not before everyMs from then; melee: no dgStrike, rest restMs from then (docs/SPEC-pve-staffs.md §1.2, docs/SPEC-pve-stump-summon.md rule 4)', () => {
  const g = room('frost', SEED, DEF.bossWave);
  const stump = stumpOut(g);
  const def = MONSTERS.stump;
  const w = g.st().wizard;
  // the summon: frozen during its telegraph — the ultimate sent so that it lands a little after the summon's start (its first
  // is firstMs after it entered; a bolt's flight is fixed at its launch)
  const born = g.out.find((m) => m.t === 'dgSpawn' && m.monster.id === stump.id);
  assert.ok(born && born.t === 'dgSpawn');
  const start = born.monster.move.at + def.summon!.firstMs;
  const home = () => g.st().circles.find((c) => c.id === w.circleId)!;
  const flight = () => {
    const m = g.st().monsters.find((x) => x.id === stump.id)!;
    return Math.round((SHOT_BASE_MS + Math.hypot(m.x - home().x, m.y - home().y) / SHOT_SPEED) / WEAPONS.frost.speedMul);
  };
  const seen: DungeonS2C[] = [];
  while (g.now() + flight() < start + 300) seen.push(...until(g, g.now() + FAKE_TICK_MS));
  w.rage = RAGE_MAX;
  const ult = shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name.toUpperCase());
  seen.push(...until(g, ult.arriveAt - FAKE_TICK_MS));
  const summon = about(seen, stump.id).find((m) => m.t === 'dgWindup' && m.attack === 'summon');
  assert.ok(summon && summon.t === 'dgWindup', `SEED=${SEED}: it began a summon`);
  assert.ok(ult.arriveAt > summon.landsAt - def.summon!.telegraphMs && ult.arriveAt < summon.landsAt, 'the freeze lands during the telegraph');
  let ms = about(until(g, ult.arriveAt), stump.id);
  const st = ms.find((m) => m.t === 'dgStatus');
  assert.ok(st && st.t === 'dgStatus' && st.cancelled === 'summon', `SEED=${SEED}`);
  assert.ok(!ms.some((m) => m.t === 'dgMove'), 'it stood already: no dgMove');
  assert.equal(g.st().monsters.find((m) => m.id === stump.id)!.windup, null);
  ms = about(until(g, st.at + def.summon!.everyMs - FAKE_TICK_MS), stump.id);
  assert.ok(!ms.some((m) => m.t === 'dgSpawn'), 'no mosslings came out');
  assert.ok(!ms.some((m) => m.t === 'dgWindup' && m.attack === 'summon'), 'no summon before everyMs from the freeze');
  assert.ok(ms.some((m) => m.t === 'dgMove' && m.move.at >= st.frozenUntil), 'on its way once thawed');
  const again = about(until(g, st.at + def.summon!.everyMs + 2 * FAKE_TICK_MS), stump.id).find((m) => m.t === 'dgWindup' && m.attack === 'summon');
  assert.ok(again, `SEED=${SEED}: it tries again everyMs after the cancel`);
  until(g, (again.t === 'dgWindup' ? again.landsAt : 0) + FAKE_TICK_MS);
  // the melee blow: frozen while it raises its arm at the circle's edge
  let melee: Extract<DungeonS2C, { t: 'dgWindup' }> | undefined;
  for (let i = 0; i < 2000 && !melee; i++) melee = about(until(g, g.now() + FAKE_TICK_MS), stump.id).find((m) => m.t === 'dgWindup' && m.attack === 'melee') as typeof melee;
  assert.ok(melee, `SEED=${SEED}: it reached the edge`);
  w.rage = RAGE_MAX;
  const ult2 = shoot(g, g.st().monsters.find((m) => m.id === stump.id)!.name.toUpperCase());
  assert.ok(ult2.arriveAt < melee.landsAt, 'the freeze lands during the wind-up');
  ms = about(until(g, ult2.arriveAt), stump.id);
  const st2 = ms.find((m) => m.t === 'dgStatus');
  assert.ok(st2 && st2.t === 'dgStatus' && st2.cancelled === 'melee', `SEED=${SEED}`);
  assert.ok(!ms.some((m) => m.t === 'dgMove'), 'standing at its place: no dgMove');
  ms = about(until(g, st2.frozenUntil + def.melee!.restMs + def.melee!.windupMs), stump.id);
  const ni = ms.findIndex((m) => m.t === 'dgWindup');
  const next = ms[ni];
  assert.ok(next && next.t === 'dgWindup' && next.attack === 'melee', `SEED=${SEED}: it raises its arm again`);
  assert.ok(next.landsAt - def.melee!.windupMs >= Math.max(st2.frozenUntil, st2.at + def.melee!.restMs), 'not before the freeze ends and its rest is over');
  assert.ok(!ms.slice(0, ni).some((m) => m.t === 'dgStrike'), 'the cancelled blow never lands');
});

test('fake room: thunder — a normal bolt arrives castMs after launch whatever the distance; the ultimate strikes markMs later where the monster is then and stuns it stunMs (a one-point way), at a circle: the monster nearest it (docs/SPEC-pve-staffs.md §1.4)', () => {
  const g = room('thunder', SEED, DEF.bossWave);
  const stump = stumpOut(g);
  g.take();
  const b = shoot(g, stump.name);
  assert.equal(b.arriveAt - b.launchAt, WEAPONS.thunder.castMs);
  until(g, b.arriveAt);
  const w = g.st().wizard;
  w.rage = RAGE_MAX;
  // CAPS at another circle: the monster nearest that circle is marked (the only one: the stumpback), then that circle is renamed
  const other = g.st().circles.find((c) => c.id !== w.circleId)!;
  g.submit(other.name.toUpperCase());
  const cast = g.take().filter((m) => m.t !== 'dgTick');
  assert.deepEqual(kinds(cast), ['dgAction:ult', 'dgBolt', 'dgRename:circle'], `SEED=${SEED}`);
  const ult = cast[1]!.t === 'dgBolt' ? cast[1]!.bolt : null;
  assert.ok(ult && ult.monsterId === stump.id && ult.ult && ult.arriveAt - ult.launchAt === WEAPONS.thunder.ult.markMs);
  const ms = about(until(g, ult.arriveAt), stump.id);
  const res = ms.find((m) => m.t === 'dgBoltResult');
  assert.ok(res && res.t === 'dgBoltResult' && res.result === 'hit');
  // where its way (the one before the strike stopped it) put it at the strike
  const ways = g.history.get(stump.id)!.filter((mv) => mv.at < ult.arriveAt);
  const p = moveAt(ways[ways.length - 1]!, ult.arriveAt);
  const st = ms.find((m) => m.t === 'dgStatus');
  assert.ok(st && st.t === 'dgStatus' && st.stunnedUntil === st.at + WEAPONS.thunder.ult.stunMs!, `SEED=${SEED}`);
  assert.ok(Math.hypot(res.x - p.x, res.y - p.y) < 1e-6, 'struck where it stands now');
  const mv = ms.filter((m) => m.t === 'dgMove');
  for (const m of mv) assert.ok(m.t === 'dgMove' && m.move.path.length === 1, 'stopped');
  const held = about(until(g, st.stunnedUntil - FAKE_TICK_MS), stump.id);
  assert.ok(!held.some((m) => m.t === 'dgMove' || m.t === 'dgWindup'), `SEED=${SEED}: still while stunned`);
  const after = about(until(g, st.stunnedUntil + 2 * FAKE_TICK_MS), stump.id);
  assert.ok(after.some((m) => m.t === 'dgMove' || m.t === 'dgWindup'), `SEED=${SEED}: going again`);
});

test('fake room: vine — a seed grows a patch where it lands (dgVine after dgBoltResult); awake, it bites VINE_DPS_PER_LAYER a second and heals half; asleep (shield up) it does not; gone after VINE_PATCH_MS; CAPS on my circle seeds its centre (docs/SPEC-pve-staffs.md §1.5)', () => {
  for (const shield of [false, true]) {
    const g = room('vine');
    toFirstMonster(g);
    g.take();
    const st = g.st();
    const m = st.monsters[0]!;
    // tough enough to outlive the seed (docs/SPEC-vine-buff.md: a seed of 120 fells a mossling) and walk out of the patch
    m.hp = 1000;
    const b = shoot(g, m.name);
    assert.equal(b.arriveAt - b.launchAt, Math.round((SHOT_BASE_MS + Math.hypot(b.x - st.circles[st.wizard.circleId]!.x, b.y - st.circles[st.wizard.circleId]!.y) / SHOT_SPEED) / WEAPONS.vine.speedMul));
    while (g.now() < b.arriveAt) g.step(FAKE_TICK_MS);
    const ms = about(g.take().filter((x) => x.t !== 'dgTick'), m.id);
    assert.deepEqual(kinds(ms).slice(0, 2), ['dgBoltResult', 'dgVine'], `SEED=${SEED}`);
    const res = ms[0]!;
    const v = ms[1]!.t === 'dgVine' ? ms[1]!.vine : null;
    assert.ok(res.t === 'dgBoltResult' && v && v.x === res.x && v.y === res.y && v.r === DUNGEON.VINE_R && v.until - v.from === DUNGEON.VINE_PATCH_MS);
    assert.ok(res.t === 'dgBoltResult' && res.hp === 1000 - WEAPONS.vine.power);
    if (shield) g.submit(st.circles[st.wizard.circleId]!.name);
    st.wizard.hp = 1000;
    // while it walks out of the patch: bitten (awake) or not (asleep)
    let inside = 0;
    const hp0 = m.hp;
    const others0 = new Map(st.monsters.filter((x) => x !== m).map((x) => [x.id, x.hp]));
    for (let i = 0; i < 100; i++) {
      const p = moveAt(g.moves.get(m.id)!, g.now());
      if (Math.hypot(p.x - v.x, p.y - v.y) > v.r) break;
      g.step(FAKE_TICK_MS);
      inside += FAKE_TICK_MS;
    }
    const lost = hp0 - m.hp;
    // another monster may cross the patch on its way in: the patch bites it too, and that heals as well
    const lostOthers = st.monsters.filter((x) => x !== m).reduce((sum, x) => sum + (others0.get(x.id) ?? MONSTERS[x.kind].hp) - x.hp, 0);
    if (shield) {
      assert.ok(inside > 0 && inside <= SHIELD_MS + VINE_WAKE_MS, 'inside only while asleep');
      assert.equal(lost, 0, `SEED=${SEED}: asleep under the shield, no bite`);
      assert.equal(st.wizard.hp, 1000);
    } else {
      const want = (scaledDamage(VINE_DPS_PER_LAYER, st.wizard.attack) * inside) / 1000;
      assert.ok(Math.abs(lost - want) <= 1.01, `SEED=${SEED}: bit ${lost} in ${inside} ms (want ${want})`);
      assert.ok(Math.abs(st.wizard.hp - 1000 - (lost + lostOthers) * VINE_LIFESTEAL) <= 1, `SEED=${SEED}: healed ${st.wizard.hp - 1000} for ${lost} + ${lostOthers}`);
    }
    g.step(DUNGEON.VINE_PATCH_MS);
    assert.equal(g.st().vines.length, 0, 'gone at until');
  }
  // CAPS on my circle with no monster out (the first one felled by seeds before the second comes; its name is put away once
  // enough are in flight): one seed lands on its centre
  const g = room('vine');
  toFirstMonster(g);
  const st = g.st();
  const first = st.monsters[0]!;
  for (let k = 0; k < 3 && first.name; k++) shoot(g, first.name);
  for (let i = 0; i < 400 && st.monsters.length; i++) until(g, g.now() + FAKE_TICK_MS);
  g.take();
  assert.equal(st.monsters.length, 0, `SEED=${SEED}: none out`);
  st.wizard.rage = RAGE_MAX;
  const mine = st.circles[st.wizard.circleId]!;
  g.submit(mine.name.toUpperCase());
  const cast = g.take();
  assert.deepEqual(kinds(cast), ['dgAction:ult', 'dgBolt', 'dgRename:circle']);
  const b = cast[1]!.t === 'dgBolt' ? cast[1]!.bolt : null;
  assert.ok(b && b.monsterId === null && b.x === mine.x && b.y === mine.y && b.ult);
  while (g.now() < b.arriveAt) g.step(FAKE_TICK_MS);
  const land = g.take().filter((m) => m.t === 'dgBoltResult' || m.t === 'dgVine');
  assert.deepEqual(kinds(land), ['dgBoltResult', 'dgVine']);
  assert.ok(land[1]!.t === 'dgVine' && land[1]!.vine.x === mine.x && land[1]!.vine.y === mine.y);
});

test('fake room: vine — the ultimate throws up to VINE_ULT_SEEDS seeds, one per monster: the typed one first, the rest nearest my circle (or the typed circle), names not put away first; every dgBolt, then the renames; a patch where each lands, no resonance (docs/SPEC-pve-staffs.md §1.5)', () => {
  const g = room('vine', SEED, 3);
  for (let i = 0; i < 2000 && g.st().monsters.length < 7; i++) until(g, g.now() + FAKE_TICK_MS);
  const st = g.st();
  assert.ok(st.monsters.length >= 7, `SEED=${SEED}: seven out`);
  g.take();
  /** The order worked out here: names not put away first, near to far from `c` (the ways sent), then a smaller id. */
  const order = (c: { x: number; y: number }, but?: number) => {
    const d = (id: number) => {
      const p = moveAt(g.moves.get(id)!, g.now());
      return Math.hypot(p.x - c.x, p.y - c.y);
    };
    return st.monsters
      .filter((m) => m.id !== but)
      .sort((a, b) => Number(!a.name) - Number(!b.name) || d(a.id) - d(b.id) || a.id - b.id)
      .map((m) => m.id);
  };
  const mine = st.circles[st.wizard.circleId]!;
  // at the monster farthest from me: it, then the four nearest me
  const typed = order(mine).at(-1)!;
  const want = [typed, ...order(mine, typed).slice(0, DUNGEON.VINE_ULT_SEEDS - 1)];
  // tough enough that no seed of this ultimate fells one (so no name is put away at the cast); full again before the second part
  const hp0 = new Map(st.monsters.map((m) => [m.id, m.hp]));
  for (const m of st.monsters) m.hp = 10_000;
  st.wizard.rage = RAGE_MAX;
  g.submit(st.monsters.find((m) => m.id === typed)!.name.toUpperCase());
  let cast = g.take().filter((m) => m.t !== 'dgTick');
  assert.deepEqual(kinds(cast), ['dgAction:ult', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgRename:monster'], `SEED=${SEED}`);
  assert.ok(cast[0]!.t === 'dgAction' && cast[0]!.to === -1 && st.wizard.rage === 0);
  const bolts = cast.flatMap((m) => (m.t === 'dgBolt' ? [m.bolt] : []));
  assert.deepEqual(bolts.map((b) => b.monsterId), want, `SEED=${SEED}`);
  assert.ok(cast[6]!.t === 'dgRename' && cast[6]!.id === typed);
  for (const b of bolts) assert.ok(b.ult && b.weapon === 'vine');
  // each lands on its own (its own flight), a patch right after its result, and no resonance
  const last = Math.max(...bolts.map((b) => b.arriveAt));
  let rage = st.wizard.rage;
  const seen: DungeonS2C[] = [];
  while (g.now() < last) {
    const ms = until(g, g.now() + FAKE_TICK_MS);
    const landed = ms.filter((m) => m.t === 'dgBoltResult' && bolts.some((b) => b.id === m.boltId));
    if (landed.length && !ms.some((m) => m.t === 'dgStrike')) assert.equal(st.wizard.rage, rage, `SEED=${SEED}: an ultimate seed gives no resonance`);
    rage = st.wizard.rage;
    seen.push(...ms);
  }
  for (const b of bolts) {
    const i = seen.findIndex((m) => m.t === 'dgBoltResult' && m.boltId === b.id);
    assert.ok(i >= 0, 'it landed');
    const res = seen[i]!;
    const v = seen[i + 1]!;
    assert.ok(res.t === 'dgBoltResult' && v.t === 'dgVine' && v.vine.x === res.x && v.vine.y === res.y);
  }
  for (const m of st.monsters) m.hp = hp0.get(m.id) ?? MONSTERS[m.kind].hp;
  // two names put away (seeds at the two nearest until enough to fell each), then CAPS on my circle: the named
  // ones first, the put-away ones last; every dgBolt, the circle renamed after them
  for (const id of order(mine).slice(0, 2)) {
    const m = st.monsters.find((x) => x.id === id)!;
    for (let k = 0; k < 3 && m.name; k++) shoot(g, m.name);
    assert.equal(m.name, '', `SEED=${SEED}: put away`);
  }
  const all = order(mine);
  assert.ok(all.length >= 6, `SEED=${SEED}: still six out`);
  assert.deepEqual(all.slice(-2).map((id) => st.monsters.find((m) => m.id === id)!.name), ['', '']);
  st.wizard.rage = RAGE_MAX;
  g.submit(mine.name.toUpperCase());
  cast = g.take().filter((m) => m.t !== 'dgTick');
  const k = kinds(cast);
  assert.deepEqual(k.slice(0, 6), ['dgAction:ult', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt'], `SEED=${SEED}`);
  assert.equal(k.at(-1), 'dgRename:circle');
  assert.ok(k.slice(6, -1).every((x) => x === 'dgRename:monster'), 'only a felled one emptied');
  assert.deepEqual(cast.flatMap((m) => (m.t === 'dgBolt' ? [m.bolt.monsterId] : [])), all.slice(0, DUNGEON.VINE_ULT_SEEDS), `SEED=${SEED}`);
});

test('fake room: dgEnd.wpm is the server’s measure (summarize’s wpm of the same keys and submits during play); nothing typed: null (docs/SPEC-pve-card-wpm.md)', () => {
  const g = room();
  toFirstMonster(g);
  const events: MatchEvent[] = [];
  let cts = 1_700_000_000_000;
  let buf = '';
  const type = (word: string, pause: number, ok: boolean) => {
    cts += pause;
    for (let i = 1; i <= word.length; i++) {
      if (i > 1) cts += 140;
      const text = word.slice(0, i);
      events.push({ seq: events.length, t: 0, type: 'input', pid: 'p', cts, len: i, delta: i - buf.length, caps: false });
      g.r.receive({ t: 'input', text, cts });
      buf = text;
    }
    cts += 140;
    events.push({ seq: events.length, t: 0, type: 'submit', pid: 'p', cts, outcome: ok ? 'ok' : 'miss' });
    g.r.receive({ t: 'submit', text: word, cts });
    buf = '';
    g.step(FAKE_TICK_MS);
    g.r.receive({ t: 'dungeon', op: 'set', hp: 99_999 });
  };
  type('qzxv', 400, false);
  type(nearest(g.st())!.name, 500, true);
  type('zzqj', 3000, false);
  type('vjqzx', 350, false);
  g.take();
  g.r.receive({ t: 'dungeon', op: 'set', hp: 0 });
  const end = g.take().find((m) => m.t === 'dgEnd');
  assert.ok(end?.t === 'dgEnd');
  const meta = { mode: 'duel' as const, islands: 0, islandNames: [], durationMs: 0, players: [{ pid: 'p', nick: 'P', human: true, clientId: null, userAgent: null, botProfile: null, botWpm: null, weapon: 'wand' as const, joinedAtMs: 0 }] };
  const want = summarize(events, meta).players[0]!.wpm;
  assert.ok(want !== null && want > 0);
  assert.equal(end.wpm, want);
  assert.equal(g.r.wpm, want, 'what the entrance dev stub ends its own runs with');
  // a new run starts from nothing
  const idle = room();
  toFirstMonster(idle);
  idle.take();
  idle.r.receive({ t: 'dungeon', op: 'set', hp: 0 });
  const none = idle.take().find((m) => m.t === 'dgEnd');
  assert.ok(none?.t === 'dgEnd');
  assert.equal(none.wpm, null);
});
