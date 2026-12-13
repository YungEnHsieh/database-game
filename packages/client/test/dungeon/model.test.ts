import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONSTERS, NO_COSMETICS, STAGES, VINE_WAKE_MS, moveAt, type DungeonMonster, type DungeonState, type MonsterMove } from '@typewizard/shared';
import { DungeonModel, GLIDE_MS, endNumbers, frozenAt, stunnedAt, wpmText, type DgEnd } from '../../src/dungeon/model.js';

/** docs/SPEC-pve-m1-slice.md §3, docs/SPEC-pve-m2-stage1.md §3: the client's mirror — positions by `moveAt`, the glide, the reducer. */

const near = (a: { x: number; y: number } | null, x: number, y: number, what: string, eps = 1e-9) => {
  assert.ok(a && Math.abs(a.x - x) < eps && Math.abs(a.y - y) < eps, `${what}: got ${JSON.stringify(a)}, want (${x}, ${y})`);
};

function welcome(): DungeonState {
  return {
    stage: 'woods-1',
    phase: 'countdown',
    phaseEndsAt: 4000,
    now: 1000,
    wave: -1,
    waveEndsAt: 0,
    playStartedAt: 0,
    clearedAt: 0,
    circles: [
      { id: 0, x: 330, y: 350, name: 'amber', nextName: 'cedar', graceNames: [] },
      { id: 1, x: 1270, y: 350, name: 'river', nextName: 'flint', graceNames: [] },
      { id: 2, x: 800, y: 980, name: 'maple', nextName: 'raven', graceNames: [] },
    ],
    monsters: [],
    wizard: {
      nick: 'You',
      weapon: 'wand',
      level: 1,
      hp: 1500,
      hpMax: 1500,
      attack: 100,
      rage: 0,
      input: '',
      circleId: 2,
      teleportTo: null,
      teleportAt: 0,
      landedAt: 1000,
      shieldUntil: 0,
      shieldBroken: false,
      shieldCdUntil: 0,
      cosmetics: NO_COSMETICS,
    },
    bolts: [],
    scorches: [],
    vines: [],
    inscription: null,
  };
}

const mon = (id: number, move: MonsterMove, kind: DungeonMonster['kind'] = 'mossling'): DungeonMonster => {
  const p = moveAt(move, move.at);
  return { id, kind, x: p.x, y: p.y, move, hp: MONSTERS[kind].hp, hpMax: MONSTERS[kind].hp, name: 'lamp', graceNames: [], windup: null, frostStacks: 0, frozenUntil: 0, stunnedUntil: 0 };
};

test('dungeon model: a monster is drawn where moveAt puts it at the server time asked — no delay, no extrapolation', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  const move: MonsterMove = { at: 1000, speed: 60, path: [[0, 0], [600, 0], [600, 600]] };
  m.apply({ t: 'dgSpawn', monster: mon(1, move) }, 1000);
  for (const t of [1000, 1100, 5000, 10_000, 12_345, 20_000, 99_999]) {
    const p = moveAt(move, t);
    near(m.monsterAt(1, t), p.x, p.y, `at ${t}`);
  }
  // past the end: stands at the last point (moveAt clamps), never carried on
  near(m.monsterAt(1, 1_000_000), 600, 600, 'stands at the end');
  // a spawn arriving late is drawn on its way at once (no glide: it was never drawn elsewhere)
  m.apply({ t: 'dgSpawn', monster: mon(2, { at: 1000, speed: 60, path: [[0, 100], [600, 100]] }) }, 1500);
  near(m.monsterAt(2, 1500), 30, 100, 'late spawn');
});

test('dungeon model: a new way (dgMove) is glided onto over GLIDE_MS — no jump, then exactly on it', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgSpawn', monster: mon(1, { at: 1000, speed: 100, path: [[0, 0], [1000, 0]] }) }, 1000);
  near(m.monsterAt(1, 1500), 50, 0, 'before the new way');
  // the server turned it at 1480 at (48, 0) — 20 ms before the message arrived (1500): on the new way it is 2 units on
  const next: MonsterMove = { at: 1480, speed: 100, path: [[48, 0], [48, 1000]] };
  m.apply({ t: 'dgMove', monsterId: 1, move: next }, 1500);
  near(m.monsterAt(1, 1500), 50, 0, 'the moment it arrives: where it was drawn');
  // halfway through the glide: the new way's point plus half the gap (2, −2)
  const half = moveAt(next, 1500 + GLIDE_MS / 2);
  near(m.monsterAt(1, 1500 + GLIDE_MS / 2), half.x + 1, half.y - 1, 'halfway');
  for (const t of [1500 + GLIDE_MS, 1700, 3000]) {
    const p = moveAt(next, t);
    near(m.monsterAt(1, t), p.x, p.y, `on the new way at ${t}`);
  }
  // continuous: frame to frame it never moves more than walking plus the gap spread over the glide
  let prev = m.monsterAt(1, 1490)!;
  let worst = 0;
  for (let t = 1491; t <= 1700; t++) {
    const p = m.monsterAt(1, t)!;
    worst = Math.max(worst, Math.hypot(p.x - prev.x, p.y - prev.y));
    prev = p;
  }
  assert.ok(worst <= 0.1 + Math.hypot(2, 2) / GLIDE_MS + 1e-9, `largest 1 ms step ${worst}`);
  assert.equal(GLIDE_MS, 100);
});

test('dungeon model: dgSpawn.from marks a summoned monster; only the boss wave’s own monsters get the big bar', () => {
  const m = new DungeonModel();
  const def = STAGES['woods-1'];
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  m.apply({ t: 'dgWave', wave: 0, waveEndsAt: 29_000 }, 4000);
  m.apply({ t: 'dgSpawn', monster: mon(1, { at: 4000, speed: 60, path: [[20, 500]] }) }, 4000);
  assert.equal(m.monsters.get(1)!.boss, false);
  m.apply({ t: 'dgWave', wave: def.bossWave, waveEndsAt: 0 }, 9000);
  assert.equal(m.waveAt, 9000);
  m.apply({ t: 'dgSpawn', monster: mon(2, { at: 9000, speed: 30, path: [[800, 44]] }, 'stump') }, 9000);
  const boss = m.monsters.get(2)!;
  assert.equal(boss.boss, true);
  assert.equal(boss.from, undefined);
  m.apply({ t: 'dgSpawn', monster: mon(3, { at: 9500, speed: 60, path: [[880, 44]] }), from: 2 }, 9500);
  assert.equal(m.monsters.get(3)!.from, 2);
  assert.equal(m.monsters.get(3)!.boss, false, 'summoned: no big bar');
  const fx = m.drainFx().filter((f) => f.kind === 'spawn');
  assert.deepEqual(fx, [{ kind: 'spawn', id: 1 }, { kind: 'spawn', id: 2 }, { kind: 'spawn', id: 3, from: 2 }]);
});

test('dungeon model: dgTick carries [id, hp] only; a wind-up keeps its attack', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgSpawn', monster: mon(4, { at: 1000, speed: 30, path: [[800, 44], [800, 600]] }, 'stump') }, 1000);
  m.apply({ t: 'dgTick', now: 1100, hp: 1400, rage: 7, monsters: [[4, 1200]] }, 1100);
  assert.equal(m.monsters.get(4)!.hp, 1200);
  assert.equal(m.wizard!.hp, 1400);
  assert.equal(m.wizard!.rage, 7);
  m.apply({ t: 'dgMove', monsterId: 4, move: { at: 2000, speed: 30, path: [[800, 74]] } }, 2000);
  m.apply({ t: 'dgWindup', monsterId: 4, attack: 'melee', circleId: 2, landsAt: 3200 }, 2000);
  assert.deepEqual(m.monsters.get(4)!.windup, { attack: 'melee', circleId: 2, landsAt: 3200 });
  near(m.monsterAt(4, 3000), 800, 74, 'stands still while it winds up');
  m.apply({ t: 'dgStrike', monsterId: 4, attack: 'melee', circleId: 2, result: 'missed', dmg: 0, hp: 1400, rage: 7 }, 3200);
  assert.equal(m.monsters.get(4)!.windup, null);
  const strike = m.drainFx().find((f) => f.kind === 'strike');
  assert.ok(strike && strike.kind === 'strike' && strike.msg.attack === 'melee');
});

test('dungeon model: phase inscription clears bolts and scorches and opens the stage’s words; dgInscribe counts; a wrong word is an inscription miss', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  m.apply({ t: 'dgBolt', bolt: { id: 9, monsterId: 1, fromCircle: 2, x: 6, y: 450, weapon: 'fire', ult: false, word: 'lamp', launchAt: 4100, arriveAt: 4900 } }, 4100);
  m.apply({ t: 'dgScorch', scorch: { id: 3, x: 1, y: 1, r: 90, from: 4100, until: 99_000 } }, 4100);
  m.apply({ t: 'dgMiss', rage: 0 }, 4200);
  m.apply({ t: 'dgPhase', phase: 'inscription', phaseEndsAt: 0 }, 50_000);
  assert.equal(m.phase, 'inscription');
  assert.equal(m.bolts.size, 0);
  assert.equal(m.scorches.length, 0);
  assert.deepEqual(m.inscription, { words: [...STAGES['woods-1'].inscription], done: 0 });
  assert.equal(m.inscriptionSince, 50_000);
  m.apply({ t: 'dgInscribe', done: 1 }, 51_000);
  m.apply({ t: 'dgMiss', rage: 0 }, 52_000);
  assert.equal(m.inscription!.done, 1);
  const fx = m.drainFx();
  assert.deepEqual(
    fx.filter((f) => f.kind === 'miss' || f.kind === 'inscribe'),
    [{ kind: 'miss', inscription: false }, { kind: 'inscribe', done: 1 }, { kind: 'miss', inscription: true }],
  );
  // a welcome in the middle of one carries it
  const st = welcome();
  st.phase = 'inscription';
  st.inscription = { words: ['let', 'the'], done: 1 };
  m.apply({ t: 'dgWelcome', state: st }, 60_000);
  assert.deepEqual(m.inscription, { words: ['let', 'the'], done: 1 });
});

test('dungeon model: the result card’s numbers are worked out as dgEnd says (accuracy); its WPM is the server’s dgEnd.wpm, null shown as —', () => {
  const end: DgEnd = { t: 'dgEnd', result: 'cleared', ms: 180_000, wave: 4, submits: 200, misses: 10, chars: 900, wpm: 52.3, dmgTaken: 640 };
  const n = endNumbers(end);
  assert.equal(n.ms, 180_000);
  assert.equal(n.accuracy, 0.95);
  // docs/SPEC-pve-card-wpm.md §1: as sent, never worked out from chars and ms (900 / 5 / 3 would be 60)
  assert.equal(n.wpm, 52.3);
  assert.equal(wpmText(n.wpm), '52.3');
  assert.equal(n.dmgTaken, 640);
  const none = endNumbers({ ...end, result: 'failed', ms: 0, submits: 0, misses: 0, chars: 0, wpm: null });
  assert.equal(none.accuracy, null);
  assert.equal(none.wpm, null);
  assert.equal(wpmText(none.wpm), '—');
  assert.equal(wpmText(40), '40.0');
  // a dgEnd from a server older than the field: nothing to show
  const { wpm: _, ...old } = end;
  assert.equal(endNumbers(old as DgEnd).wpm, null);
});

test('dungeon model: the reducer follows a run (spawn, rename, bolt, result, gone, strike, teleport, end)', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgTick', now: 1, hp: 1, rage: 1, monsters: [] }, 0);
  assert.equal(m.wizard, null, 'nothing before a dgWelcome');
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  assert.equal(m.phase, 'countdown');
  assert.equal(m.circles.length, 3);
  m.apply({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  m.apply({ t: 'dgWave', wave: 0, waveEndsAt: 29000 }, 4000);
  m.apply({ t: 'dgTick', now: 4000, hp: 1500, rage: 0, monsters: [] }, 4000);
  m.apply({ t: 'dgSpawn', monster: mon(7, { at: 4000, speed: 60, path: [[0, 450], [600, 450]] }) }, 4030);
  near(m.monsterAt(7, 4100), 6, 450, 'on its way');
  m.apply({ t: 'dgBolt', bolt: { id: 9, monsterId: 7, fromCircle: 2, x: 6, y: 450, weapon: 'wand', ult: false, word: 'lamp', launchAt: 4100, arriveAt: 4900 } }, 4100);
  m.apply({ t: 'dgRename', on: 'monster', id: 7, name: '', graceNames: [], at: 4100 }, 4100);
  assert.equal(m.monsters.get(7)!.name, '');
  assert.equal(m.bolts.size, 1);
  m.apply({ t: 'dgBoltResult', boltId: 9, monsterId: 7, result: 'hit', x: 54, y: 450, dmg: 140, hp: 0, rage: 14 }, 4900);
  m.apply({ t: 'dgGone', monsterId: 7, cause: 'bolt' }, 4900);
  assert.equal(m.bolts.size, 0);
  assert.equal(m.monsters.size, 0);
  assert.equal(m.wizard!.rage, 14);
  m.apply({ t: 'dgAction', kind: 'shield', from: 2, to: 2, word: 'maple', until: 8000, cdUntil: 9000 }, 5000);
  m.apply({ t: 'dgRename', on: 'circle', id: 2, name: 'raven', nextName: 'flint', graceNames: [{ name: 'maple', until: 5500 }], at: 5000 }, 5000);
  assert.equal(m.circle(2)!.name, 'raven');
  assert.equal(m.circle(2)!.nextName, 'flint');
  m.apply({ t: 'dgStrike', monsterId: 8, attack: 'melee', circleId: 2, result: 'blocked', dmg: 0, hp: 1500, rage: 22, shieldUntil: 5600 }, 5100);
  assert.equal(m.wizard!.shieldBroken, true);
  assert.equal(m.wizard!.shieldUntil, 5600);
  m.apply({ t: 'dgAction', kind: 'teleportBegin', from: 2, to: 0, word: 'amber', startedAt: 6000, at: 6300 }, 6000);
  assert.equal(m.wizard!.teleportTo, 0);
  assert.equal(m.wizard!.circleId, 2, 'still on the old circle during the channel');
  m.apply({ t: 'dgAction', kind: 'teleport', from: 2, to: 0, word: 'amber', at: 6300 }, 6300);
  assert.equal(m.wizard!.circleId, 0);
  assert.equal(m.wizard!.teleportTo, null);
  m.apply({ t: 'dgPhase', phase: 'failed', phaseEndsAt: 0 }, 7000);
  m.apply({ t: 'dgEnd', result: 'failed', ms: 3000, wave: 0, submits: 3, misses: 0, chars: 13, wpm: 41.2, dmgTaken: 60 }, 7000);
  assert.equal(m.end!.result, 'failed');
  assert.equal(m.endAt, 7000);
  const fx = m.drainFx().map((f) => f.kind);
  assert.deepEqual(fx, ['welcome', 'phase', 'wave', 'spawn', 'bolt', 'rename', 'boltResult', 'gone', 'shield', 'rename', 'strike', 'teleportBegin', 'teleport', 'phase', 'end']);
  assert.deepEqual(m.drainFx(), []);
});

test('dungeon model: dgStatus sets the stacks and controls; a freeze or stun runs out by the time alone; a cancelled blow drops the wind-up (docs/SPEC-pve-staffs.md §1.2, §1.7)', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgSpawn', monster: mon(4, { at: 1000, speed: 30, path: [[800, 44], [800, 600]] }, 'stump') }, 1000);
  m.apply({ t: 'dgStatus', monsterId: 4, frostStacks: 1, frozenUntil: 0, stunnedUntil: 0, at: 1500 }, 1500);
  assert.equal(m.monsters.get(4)!.frostStacks, 1);
  m.apply({ t: 'dgMove', monsterId: 4, move: { at: 2000, speed: 30, path: [[800, 74]] } }, 2000);
  m.apply({ t: 'dgWindup', monsterId: 4, attack: 'summon', circleId: -1, landsAt: 3500 }, 2000);
  m.drainFx();
  m.apply({ t: 'dgStatus', monsterId: 4, frostStacks: 0, frozenUntil: 4500, stunnedUntil: 0, cancelled: 'summon', at: 2500 }, 2500);
  const mm = m.monsters.get(4)!;
  assert.equal(mm.windup, null, 'the summon is cancelled: no telegraph any more');
  assert.equal(mm.frostStacks, 0);
  assert.ok(frozenAt(mm, 4499) && !frozenAt(mm, 4500), 'frozen until frozenUntil, by the time alone');
  assert.ok(!stunnedAt(mm, 3000));
  const st = m.drainFx().find((f) => f.kind === 'status');
  assert.ok(st && st.kind === 'status' && st.windup?.attack === 'summon' && st.windup.circleId === -1 && st.was.frostStacks === 1);
  // a shatter: frozenUntil set to that moment (thawed), the stun is its own
  m.apply({ t: 'dgBoltResult', boltId: 1, monsterId: 4, result: 'hit', x: 800, y: 74, dmg: 280, hp: 1000, rage: 0, shatter: 80 }, 3000);
  m.apply({ t: 'dgStatus', monsterId: 4, frostStacks: 0, frozenUntil: 3000, stunnedUntil: 3800, at: 3000 }, 3000);
  assert.ok(!frozenAt(mm, 3000) && stunnedAt(mm, 3500) && !stunnedAt(mm, 3800));
  assert.equal(mm.hp, 1000);
});

test('dungeon model: vine patches come with dgVine and go at `until` (next dgTick) or at the inscription; awake by shared vinesAwake, from the landing (docs/SPEC-pve-staffs.md §1.5)', () => {
  const m = new DungeonModel();
  m.apply({ t: 'dgWelcome', state: welcome() }, 1000);
  m.apply({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  m.apply({ t: 'dgVine', vine: { id: 5, x: 400, y: 600, r: 90, from: 5000, until: 20_000 } }, 5000);
  assert.equal(m.vines.length, 1);
  assert.equal(m.drainFx().at(-1)!.kind, 'vine');
  assert.ok(m.vinesAwake(5000), 'stood since the start (landedAt 1000)');
  m.apply({ t: 'dgAction', kind: 'teleportBegin', from: 2, to: 0, word: 'amber', startedAt: 6000, at: 6300 }, 6000);
  assert.ok(!m.vinesAwake(6100), 'asleep from the cast');
  m.apply({ t: 'dgAction', kind: 'teleport', from: 2, to: 0, word: 'amber', at: 6300 }, 6320);
  assert.equal(m.wizard!.landedAt, 6300);
  assert.ok(!m.vinesAwake(6300 + VINE_WAKE_MS - 1) && m.vinesAwake(6300 + VINE_WAKE_MS));
  m.apply({ t: 'dgAction', kind: 'shield', from: 0, to: 0, word: 'cedar', until: 9000, cdUntil: 12_000 }, 8500);
  assert.ok(!m.vinesAwake(8900) && !m.vinesAwake(9000 + VINE_WAKE_MS - 1) && m.vinesAwake(9000 + VINE_WAKE_MS), 'the shield sleeps them until its end + VINE_WAKE_MS');
  m.apply({ t: 'dgTick', now: 19_900, hp: 1500, rage: 0, monsters: [] }, 19_900);
  assert.equal(m.vines.length, 1);
  m.apply({ t: 'dgTick', now: 20_000, hp: 1500, rage: 0, monsters: [] }, 20_000);
  assert.equal(m.vines.length, 0, 'gone at until, no message');
  m.apply({ t: 'dgVine', vine: { id: 6, x: 400, y: 600, r: 90, from: 21_000, until: 36_000 } }, 21_000);
  m.apply({ t: 'dgPhase', phase: 'inscription', phaseEndsAt: 0 }, 22_000);
  assert.equal(m.vines.length, 0);
});

test('dungeon model: error dungeon_off marks the server as having no dungeon', () => {
  const m = new DungeonModel();
  m.apply({ t: 'error', code: 'room_full' }, 0);
  assert.equal(m.off, false);
  m.apply({ t: 'error', code: 'dungeon_off' }, 0);
  assert.equal(m.off, true);
});

test('dungeon model (docs/SPEC-pve-spore-flies.md): a spore is kept from its dgWindup to its dgStrike — not dropped by the bloom’s dgStatus (frozen, stunned) nor by its dgGone; dropped by its dgStrike, by a dgTick past its landsAt, by the inscription; a dgWelcome brings the living blooms’ (their wind-up) and the ownerless ones (`spores`)', () => {
  const bloomAt = (id: number, x: number, y: number) => mon(id, { at: 1000, speed: MONSTERS.bloom.speed, path: [[x, y]] }, 'bloom');
  const start = () => {
    const m = new DungeonModel();
    m.apply({ t: 'dgWelcome', state: { ...welcome(), stage: 'woods-2', phase: 'playing', phaseEndsAt: 0, wave: 0 } }, 1000);
    m.apply({ t: 'dgSpawn', monster: bloomAt(7, 100, 200) }, 1000);
    m.apply({ t: 'dgSpawn', monster: bloomAt(8, 900, 200) }, 1000);
    m.apply({ t: 'dgWindup', monsterId: 7, attack: 'shot', circleId: 2, landsAt: 5000, from: { x: 100, y: 200 } }, 3000);
    m.apply({ t: 'dgWindup', monsterId: 8, attack: 'shot', circleId: 2, landsAt: 5600, from: { x: 900, y: 200 } }, 3600);
    return m;
  };
  const s7 = { id: 7, from: { x: 100, y: 200 }, circleId: 2, landsAt: 5000 };
  const s8 = { id: 8, from: { x: 900, y: 200 }, circleId: 2, landsAt: 5600 };
  const strike = (monsterId: number) => ({ t: 'dgStrike' as const, monsterId, attack: 'shot' as const, circleId: 2, result: 'hit' as const, dmg: 90, hp: 1410, rage: 0 });
  let m = start();
  assert.deepEqual(m.shotsAt(3700), [s7, s8]);
  // frozen, stunned: the spore flies on (and the bloom's wind-up stays: nothing was cancelled)
  m.apply({ t: 'dgStatus', monsterId: 7, frostStacks: 0, frozenUntil: 6000, stunnedUntil: 0, at: 3800 }, 3800);
  m.apply({ t: 'dgStatus', monsterId: 8, frostStacks: 0, frozenUntil: 0, stunnedUntil: 4600, at: 3800 }, 3800);
  assert.deepEqual(m.shotsAt(3900), [s7, s8]);
  assert.equal(m.monsters.get(7)!.windup?.attack, 'shot');
  // felled: the spore flies on without it
  m.apply({ t: 'dgGone', monsterId: 7, cause: 'bolt' }, 4000);
  assert.equal(m.monsters.has(7), false);
  assert.deepEqual(m.shotsAt(4100), [s7, s8], 'kept past dgGone');
  m.drainFx();
  // its dgStrike (the bloom unknown by now) removes it, and only it
  m.apply(strike(7), 5000);
  assert.deepEqual(m.shotsAt(5001), [s8]);
  assert.equal(m.wizard!.hp, 1410);
  assert.deepEqual(m.drainFx().map((f) => f.kind), ['strike'], 'the landing reaches the scene');
  m.apply(strike(8), 5600);
  assert.deepEqual([m.spores.size, m.monsters.get(8)!.windup], [0, null]);
  // past its landsAt nothing is drawn; the next dgTick forgets a spore whose dgStrike never came
  m = start();
  m.apply({ t: 'dgGone', monsterId: 7, cause: 'bolt' }, 4000);
  assert.deepEqual(m.shotsAt(5000), [s8], 'not shown from its landsAt on');
  m.apply({ t: 'dgTick', now: 5100, hp: 1500, rage: 0, monsters: [[8, 200]] }, 5100);
  assert.deepEqual([...m.spores.keys()], [8]);
  // the stage cleared: a spore still in flight never lands
  m = start();
  m.apply({ t: 'dgGone', monsterId: 7, cause: 'bolt' }, 4000);
  m.apply({ t: 'dgGone', monsterId: 8, cause: 'bolt' }, 4100);
  assert.equal(m.shotsAt(4200).length, 2);
  m.apply({ t: 'dgPhase', phase: 'inscription', phaseEndsAt: 0 }, 4200);
  assert.deepEqual(m.shotsAt(4300), []);
  // taken back to a run: a living bloom's spore is its wind-up (from where it stands), an ownerless one comes in `spores`
  m = new DungeonModel();
  const alive = { ...bloomAt(8, 900, 200), windup: { attack: 'shot' as const, circleId: 2, landsAt: 5600 } };
  m.apply({ t: 'dgWelcome', state: { ...welcome(), stage: 'woods-2', phase: 'playing', phaseEndsAt: 0, wave: 0, now: 4200, monsters: [alive], spores: [{ monsterId: 7, circleId: 2, landsAt: 5000, from: { x: 100, y: 200 } }] } }, 4200);
  assert.deepEqual(m.shotsAt(4200).sort((a, b) => a.id - b.id), [s7, s8]);
  m.apply(strike(7), 5000);
  assert.deepEqual(m.shotsAt(5001), [s8]);
  // a new run forgets them
  m.apply({ t: 'dgWelcome', state: welcome() }, 9000);
  assert.equal(m.spores.size, 0);
});
